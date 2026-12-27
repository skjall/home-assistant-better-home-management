"""Keeps the house, watches its contacts and recalculates on every change."""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import TYPE_CHECKING, Any

import probatio
from homeassistant.components.climate import (
    ATTR_TARGET_TEMP_HIGH,
    ATTR_TARGET_TEMP_LOW,
    DEFAULT_MAX_TEMP,
    DEFAULT_MIN_TEMP,
    SERVICE_SET_TEMPERATURE,
)
from homeassistant.components.climate import DOMAIN as CLIMATE_DOMAIN
from homeassistant.components.cover import (
    ATTR_CURRENT_POSITION,
    CoverEntityFeature,
    CoverState,
)
from homeassistant.components.number import (
    ATTR_MAX,
    ATTR_MIN,
    ATTR_VALUE,
    SERVICE_SET_VALUE,
)
from homeassistant.components.number import DOMAIN as NUMBER_DOMAIN
from homeassistant.components.switch import DOMAIN as SWITCH_DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SUPPORTED_FEATURES,
    ATTR_TEMPERATURE,
    SERVICE_TURN_OFF,
    SERVICE_TURN_ON,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, State, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import (
    EventStateChangedData,
    async_track_point_in_utc_time,
    async_track_state_change_event,
)
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator
from homeassistant.util import dt as dt_util

from .const import (
    DOMAIN,
    LEGACY_STORAGE_KEY,
    SIGNAL_RESULT,
    STORAGE_KEY,
    STORAGE_VERSION,
)
from .control import (
    COLD_THROUGH_DOORS,
    FROST,
    GRACE,
    WINDOW_OPEN,
    Flag,
    Heater,
    RoomControl,
    Sent,
    Step,
    step,
)
from .devices import one_device
from .layout import tidy_house
from .mesh import MeshReader
from .mesh_log import MeshLog
from .model import (
    HandInCold,
    House,
    Room,
    house_from_dict,
    house_to_dict,
    migrate_v1,
    migrate_v2,
    migrate_v3,
)
from .rejoin import Rejoins
from .remote_temperature import Told, tell
from .svg import clean_or_raise
from .zones import (
    Cause,
    Contact,
    ContactState,
    Cover,
    Problem,
    ProblemKind,
    Reading,
    Result,
    SourceKind,
    Thermostat,
    calculate,
)

if TYPE_CHECKING:
    from . import BetterHomeManagementConfigEntry

_LOGGER = logging.getLogger(__name__)

# What is kept for the rooms set from outside.
_CONTROL_KEY = f"{STORAGE_KEY}.control"

# What a cover can say; one driven by radio may never know where it stands.
_COVER_STATES = frozenset({*(str(state) for state in CoverState), STATE_UNKNOWN})

# How the number a thermostat takes the temperature of its room by is called in
# the id its integration gives it; its entity id is the user's to change.
_REMOTE_TEMPERATURE = re.compile(r"(?:^|[-_])remote_temperature(?:[-_]|$)")

# How a room heated in spite of the cold is marked, by how the cold comes in.
_HEATED = {
    WINDOW_OPEN: ProblemKind.HEATED_WINDOW_OPEN,
    COLD_THROUGH_DOORS: ProblemKind.HEATED_COLD_THROUGH_DOORS,
}


@dataclass(slots=True)
class _Order:
    """What a thermostat is to be set to, and its window switches."""

    value: float | None = None
    windows: dict[str, bool] = field(default_factory=dict)


class BetterHomeManagementCoordinator(DataUpdateCoordinator[Result]):
    """Owns the house and the current result.

    Nothing is polled. The result changes when a contact changes, when an
    opening's delay runs out, or when the user saves a new house - each of
    those recalculates at once and pushes to every listener.
    """

    config_entry: BetterHomeManagementConfigEntry

    def __init__(
        self, hass: HomeAssistant, entry: BetterHomeManagementConfigEntry
    ) -> None:
        """Prepare the store; nothing is read until async_load."""
        super().__init__(hass, _LOGGER, config_entry=entry, name=entry.title)
        self.store: Store[dict[str, Any]] = _HouseStore(
            hass, STORAGE_VERSION, STORAGE_KEY
        )
        self.house = House()
        # Set when it asks for a reload itself: the panel then stays up.
        self.reloading = False
        # Rooms set from outside, kept across restarts; what each got last.
        self._control_store: Store[dict[str, Any]] = Store(hass, 1, _CONTROL_KEY)
        self.controls: dict[str, RoomControl] = {}
        # Set once it is unloaded: what still comes in changes nothing.
        self.stopped = False
        # What each thermostat is still to be set to, and those being set.
        self._orders: dict[str, _Order] = {}
        self._at_work: set[str] = set()
        self.steps: dict[str, Step] = {}
        # What each thermostat that takes it was told of its room. Not kept: after
        # a restart it is told at once.
        self._told: dict[str, Told] = {}

        # The radio mesh, read on request; it keeps the last Zigbee map.
        @callback
        def tell_pages() -> None:
            async_dispatcher_send(hass, SIGNAL_RESULT, self.data)

        self.mesh = MeshReader(hass, tell_pages)
        # How good its links were, written down.
        self.mesh_log = MeshLog(hass, self.mesh)
        # The Zigbee devices joining anew through another router.
        self.rejoins = Rejoins(hass, self.mesh, tell_pages)
        self._unsub_contacts: CALLBACK_TYPE | None = None
        self._unsub_timer: CALLBACK_TYPE | None = None
        # Contacts plus the sensors and thermostats the rooms are read from.
        self._watched: frozenset[str] = frozenset()
        self._measured: frozenset[str] = frozenset()

    async def async_load(self) -> None:
        """Read the stored house.

        A store that no longer validates is not silently replaced by an empty
        house - that would drop the user's drawing. It raises, and setup
        reports it.
        """
        raw = await self._load_or_take_over(
            self.store, _HouseStore(self.hass, STORAGE_VERSION, LEGACY_STORAGE_KEY)
        )
        # Outer walls run along their outer face, also in what was stored
        # before they did.
        self.house = tidy_house(house_from_dict(raw or {}))
        self.controls = _controls_from_dict(
            await self._control_store.async_load() or {}
        )

    async def _load_or_take_over(
        self, store: Store[dict[str, Any]], legacy: Store[dict[str, Any]]
    ) -> dict[str, Any] | None:
        """Load a store; empty, take over what the old name stored, once."""
        data = await store.async_load()
        if data is not None:
            return data
        data = await legacy.async_load()
        if data is None:
            return None
        await store.async_save(data)
        await legacy.async_remove()
        _LOGGER.info("Took over %s from %s", store.key, legacy.key)
        return data

    async def _async_update_data(self) -> Result:
        """Calculate; the refresh machinery calls this on first refresh."""
        return self._calculate()

    @callback
    def async_start(self) -> None:
        """Watch the contacts and areas; call after the platforms are set up."""
        self._watch()
        self.mesh_log.async_start()
        # Areas and entities moving between them change what a room measures.
        self.config_entry.async_on_unload(
            self.hass.bus.async_listen(
                ar.EVENT_AREA_REGISTRY_UPDATED, self._async_recalculate
            )
        )
        self.config_entry.async_on_unload(
            self.hass.bus.async_listen(
                er.EVENT_ENTITY_REGISTRY_UPDATED, self._async_recalculate
            )
        )
        self.config_entry.async_on_unload(self._stop)

    @callback
    def _watch(self) -> None:
        watched = (
            frozenset(self.house.watched_entities | self.house.covers) | self._measured
        )
        if self._unsub_contacts and watched == self._watched:
            return
        if self._unsub_contacts:
            self._unsub_contacts()
        self._watched = watched
        self._unsub_contacts = async_track_state_change_event(
            self.hass, sorted(watched), self._async_recalculate
        )

    @callback
    def _stop(self) -> None:
        for unsub in (self._unsub_contacts, self._unsub_timer):
            if unsub:
                unsub()
        self._unsub_contacts = self._unsub_timer = None

    @callback
    def _async_recalculate(
        self, _: Event[EventStateChangedData] | Event[Any] | datetime | None = None
    ) -> None:
        if not self.stopped:
            self.async_set_updated_data(self._calculate())

    def _contact(self, entity_id: str) -> Contact | None:
        state = self.hass.states.get(entity_id)
        if state is None:
            return None
        if state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN):
            kind = ContactState.UNAVAILABLE
        elif state.state == STATE_ON:
            kind = ContactState.OPEN
        else:
            kind = ContactState.CLOSED
        return Contact(kind, state.last_changed)

    def _calculate(self) -> Result:
        areas = ar.async_get(self.hass).async_list_areas()
        known = {area.id for area in areas}
        labels = {area.id: area.labels for area in areas}
        readings = {room.area_id: self._reading(room) for room in self.house.rooms}
        result = calculate(
            self.house,
            self._contact,
            known,
            dt_util.utcnow(),
            readings,
            labels,
            self.data.counting if self.data else None,
        )
        numbers = self._remote_temperatures(readings)
        self._measured = frozenset(
            e for r in readings.values() for e in (*r.heaters, *r.on_wall, *r.sources)
        ) | {*self._window_switches().values(), *numbers.values()}
        if self._unsub_contacts:
            self._watch()
        due = self._control(result, readings, labels)
        refused, tell_again = self._tell_temperatures(readings, numbers)
        heated = tuple(
            Problem(_HEATED[done.despite], area_id)
            for area_id, done in self.steps.items()
            if done.despite
        )
        result = replace(
            result,
            problems=(*result.problems, *heated, *refused),
            covers={e: self._cover(e) for e in sorted(self.house.covers)},
        )
        self._schedule(
            min((t for t in (result.next_check, due, tell_again) if t), default=None)
        )
        return result

    def _cover(self, entity_id: str) -> Cover:
        """Read a window's cover; one that is not there reports nothing."""
        state = self.hass.states.get(entity_id)
        attrs = state.attributes if state else {}
        features = CoverEntityFeature(int(attrs.get(ATTR_SUPPORTED_FEATURES) or 0))
        position = _number(attrs.get(ATTR_CURRENT_POSITION))
        return Cover(
            state=state.state if state and state.state in _COVER_STATES else None,
            position=None if position is None else round(position),
            settable=CoverEntityFeature.SET_POSITION in features,
            stops=CoverEntityFeature.STOP in features,
        )

    def room_control(self, area_id: str) -> RoomControl:
        """Return a room's settings; a room never set has the defaults."""
        return self.controls.get(area_id) or RoomControl()

    def _control(
        self,
        result: Result,
        readings: dict[str, Reading],
        labels: dict[str, set[str]],
    ) -> datetime | None:
        """Set the thermostats of every steered room; say when to look again."""
        now = dt_util.utcnow()
        steps: dict[str, Step] = {}
        changed = False
        due: datetime | None = None
        orders: dict[str, _Order] = {}
        rooms = {room.area_id: room for room in self.house.rooms}
        for area_id, control in self.controls.items():
            reading = readings.get(area_id)
            still_open = self._still_open(control.ways)
            if reading is None or not control.steered or not self.house.enabled:
                # Not steered now: a cold spell it saw begin is forgotten, so
                # the next one waits the reaction time again.
                if control.despite_cold and not still_open:
                    control = replace(control, despite_cold=False)
                    self.controls[area_id] = control
                    changed = True
                if control.cold_since is not None:
                    control = replace(control, cold_since=None)
                    self.controls[area_id] = control
                    changed = True
                if flags := self._told_shut(control, set(), now, orders):
                    due = min(d for d in (due, now + GRACE) if d)
                if flags != control.flags:
                    self.controls[area_id] = replace(control, flags=flags)
                    changed = True
                continue
            heaters = [
                h
                for e in (*reading.heaters, *reading.on_wall)
                if (h := self._heater(e))
            ]
            named = {h.switch for h in heaters if h.switch}
            flags = self._told_shut(control, named, now, orders)
            if flags.keys() - named:
                due = min(d for d in (due, now + GRACE) if d)
            control = replace(control, flags=flags)
            cause = result.affected.get(area_id)
            steps[area_id] = done = step(
                control,
                _cold(cause),
                heaters,
                now,
                hand_in_cold=self.house.hand_in_cold(
                    rooms[area_id], labels.get(area_id, ())
                )
                is HandInCold.ALLOWED,
                ways=(cause.source, *cause.doors) if cause else (),
                still_open=still_open,
            )
            if done.due and (due is None or done.due < due):
                due = done.due
            if done.control != self.controls[area_id]:
                self.controls[area_id] = done.control
                changed = True
            for entity_id, value in done.send.items():
                orders.setdefault(entity_id, _Order()).value = value
            for switch, on in done.windows.items():
                thermostat = done.control.flags[switch].thermostat
                orders.setdefault(thermostat, _Order()).windows[switch] = on
        for thermostat, order in orders.items():
            self._give(thermostat, order)
        self.steps = steps
        if changed:
            self._control_store.async_delay_save(self._controls_to_dict, 1)
        return due

    def _tell_temperatures(
        self, readings: dict[str, Reading], numbers: dict[str, str]
    ) -> tuple[list[Problem], datetime | None]:
        """Tell the thermostats that take it what the sensor of their room says.

        Without that sensor nothing is sent: the thermostats then go back to
        their own. Return those that do not take it, and when to tell again.
        """
        now = dt_util.utcnow()
        told: dict[str, Told] = {}
        refused: list[Problem] = []
        due: datetime | None = None
        for reading in readings.values() if self.house.enabled else ():
            if reading.sensed is None:
                continue
            for thermostat in dict.fromkeys(reading.heaters):
                state = self.hass.states.get(thermostat)
                number = self.hass.states.get(numbers.get(thermostat, ""))
                # The number is unknown until it was set for the first time. One
                # drawn in two rooms is told of the first.
                if (
                    state is None
                    or number is None
                    or number.state == STATE_UNAVAILABLE
                    or thermostat in told
                ):
                    continue
                attrs = number.attributes
                done = tell(
                    self._told.get(thermostat),
                    reading.sensed,
                    _measured(state),
                    now,
                    minimum=attrs[ATTR_MIN],
                    maximum=attrs[ATTR_MAX],
                )
                told[thermostat] = done.told
                due = min(d for d in (due, done.due) if d)
                if done.refused:
                    refused += [
                        Problem(ProblemKind.ROOM_TEMPERATURE_REFUSED, r)
                        for r, driver in reading.radiators.items()
                        if driver == thermostat
                    ]
                if done.send:
                    self.hass.async_create_task(
                        self._async_tell(number.entity_id, done.told.value)
                    )
        # One out of reach is told anew as soon as it is back.
        self._told = told
        return refused, due

    def _remote_temperatures(self, readings: dict[str, Reading]) -> dict[str, str]:
        """Return the number by which each thermostat takes its room's temperature.

        A sensor on the thermostat itself is none of the room: it would be told
        its own reading.
        """
        registry = er.async_get(self.hass)
        numbers: dict[str, str] = {}
        for reading in readings.values():
            sensors = {
                s.device_id for e in reading.sources if (s := registry.async_get(e))
            }
            for thermostat in reading.heaters:
                entry = registry.async_get(thermostat)
                if entry is None or entry.device_id is None:
                    continue
                device = one_device(self.hass, entry.device_id)
                if device & sensors:
                    continue
                for one in device:
                    for found in er.async_entries_for_device(registry, one):
                        if found.domain == NUMBER_DOMAIN and _REMOTE_TEMPERATURE.search(
                            found.unique_id
                        ):
                            numbers[thermostat] = found.entity_id
        return numbers

    async def _async_tell(self, number: str, value: float) -> None:
        try:
            await self.hass.services.async_call(
                NUMBER_DOMAIN,
                SERVICE_SET_VALUE,
                {ATTR_ENTITY_ID: number, ATTR_VALUE: value},
                blocking=True,
            )
        except HomeAssistantError as err:
            _LOGGER.warning("Could not set %s to %s °C: %s", number, value, err)

    def _still_open(self, ways: tuple[str, ...]) -> bool:
        """Tell whether nothing the cold came through is reported shut.

        A contact that dropped out has not shut, nor has one still inside its
        opening delay, as after a restart.
        """
        floors = self.house.floors
        entities = {d.id: d.entity_id for f in floors for d in f.doors}
        entities |= {o.id: o.entity_id for f in floors for o in f.openings}
        contacts = [self._contact(e) for way in ways if (e := entities.get(way))]
        return bool(contacts) and not any(
            c and c.state is ContactState.CLOSED for c in contacts
        )

    def _window_switches(self) -> dict[str, str]:
        """Return the window switches of the thermostats that have one."""
        return {
            d.entity_id: d.window_entity_id
            for d in (*self.house.radiators, *self.house.room_thermostats)
            if d.entity_id and d.window_entity_id
        }

    def _heater(self, entity_id: str) -> Heater | None:
        """Read a thermostat, with its window switch if one is named."""
        state = self.hass.states.get(entity_id)
        if state is None:
            return None
        attrs = state.attributes
        point = None
        if state.state not in (STATE_UNAVAILABLE, STATE_UNKNOWN):
            point = _number(attrs.get(ATTR_TEMPERATURE))
            if point is None:
                point = _number(attrs.get(ATTR_TARGET_TEMP_LOW))
        named = self._window_switches().get(entity_id)
        switch = self.hass.states.get(named) if named else None
        known = switch and switch.state in (STATE_ON, STATE_OFF)
        return Heater(
            entity_id,
            point,
            _number(attrs.get("min_temp")) or DEFAULT_MIN_TEMP,
            _number(attrs.get("max_temp")) or DEFAULT_MAX_TEMP,
            _number(attrs.get("target_temp_step")),
            switch.state == STATE_ON if switch and known else None,
            switch.last_changed if switch and known else None,
            named,
        )

    def _told_shut(
        self,
        control: RoomControl,
        named: set[str],
        now: datetime,
        orders: dict[str, _Order],
    ) -> dict[str, Flag]:
        """Turn off the window switches of a room that nothing else would.

        Those are all but the `named` ones: the room is steered no longer, or
        another switch or none is named now. Until it is off, a thermostat
        does not heat, so it is told again and again.
        """
        flags: dict[str, Flag] = {}
        for switch, flag in control.flags.items():
            state = self.hass.states.get(switch)
            if switch in named:
                flags[switch] = flag
            elif state is not None and (flag.on or state.state != STATE_OFF):
                if flag.on or now - flag.at >= GRACE:
                    orders.setdefault(flag.thermostat, _Order()).windows[switch] = False
                    flag = Flag(False, now, flag.thermostat)
                flags[switch] = flag
        return flags

    def _give(self, thermostat: str, order: _Order) -> None:
        """Have an order carried out, after the one the thermostat is at.

        One still waiting is overtaken: only what holds now is sent.
        """
        if waiting := self._orders.get(thermostat):
            if order.value is not None:
                waiting.value = order.value
            waiting.windows |= order.windows
            return
        self._orders[thermostat] = order
        if thermostat not in self._at_work:
            self._at_work.add(thermostat)
            self.hass.async_create_task(self._async_carry_out(thermostat))

    async def _async_carry_out(self, thermostat: str) -> None:
        """Set a thermostat and its window switch, one after the other.

        Told a window is open it sets itself down, so that comes last; told it
        is shut it keeps what it has, so its set point comes last then.
        """
        try:
            while order := self._orders.pop(thermostat, None):
                for switch, on in order.windows.items():
                    if not on:
                        await _async_switch(self.hass, switch, False)
                if order.value is not None:
                    await self._async_send(thermostat, order.value)
                for switch, on in order.windows.items():
                    after = self._orders.get(thermostat)
                    if on and not (after and switch in after.windows):
                        await _async_switch(self.hass, switch, True)
        finally:
            self._at_work.discard(thermostat)

    async def async_stop(self, release: bool) -> None:
        """Set nothing any more; `release` also turns the window switches off."""
        self.stopped = True
        self.mesh_log.async_stop()
        await self.rejoins.stop_all()
        await self._control_store.async_save(self._controls_to_dict())
        if release:
            await async_release(self.hass)

    async def _async_send(self, entity_id: str, value: float) -> None:
        """Set one thermostat; one with a range gets the heating end of it."""
        state = self.hass.states.get(entity_id)
        attrs = state.attributes if state else {}
        data: dict[str, Any] = {ATTR_ENTITY_ID: entity_id}
        high = _number(attrs.get(ATTR_TARGET_TEMP_HIGH))
        if attrs.get(ATTR_TEMPERATURE) is None and high is not None:
            data |= {
                ATTR_TARGET_TEMP_LOW: value,
                ATTR_TARGET_TEMP_HIGH: max(high, value),
            }
        else:
            data[ATTR_TEMPERATURE] = value
        try:
            await self.hass.services.async_call(
                CLIMATE_DOMAIN, SERVICE_SET_TEMPERATURE, data, blocking=True
            )
        except HomeAssistantError as err:
            _LOGGER.warning("Could not set %s to %s °C: %s", entity_id, value, err)

    async def async_set_room(self, area_id: str, **changes: Any) -> None:
        """Change a room's settings (RoomControl's fields) and act on them.

        A new target ends a change made by hand at the room's thermostats.
        """
        control = replace(self.room_control(area_id), **changes)
        if "target" in changes:
            control = replace(control, by_hand=None)
        self.controls[area_id] = control
        await self._control_store.async_save(self._controls_to_dict())
        self._async_recalculate()

    def _controls_to_dict(self) -> dict[str, Any]:
        return {
            area_id: {
                "target": c.target,
                "frost": c.frost,
                "reaction": c.reaction,
                "steering": c.steering,
                "by_hand": c.by_hand,
                "cold_since": c.cold_since.isoformat() if c.cold_since else None,
                "despite_cold": c.despite_cold,
                "ways": list(c.ways),
                "sent": {
                    e: {
                        "value": s.value,
                        "at": s.at.isoformat(),
                        "arrived": s.arrived,
                        "before": list(s.before),
                        "shown": s.shown,
                    }
                    for e, s in c.sent.items()
                },
                "flags": {
                    e: {
                        "on": f.on,
                        "at": f.at.isoformat(),
                        "thermostat": f.thermostat,
                    }
                    for e, f in c.flags.items()
                },
            }
            for area_id, c in self.controls.items()
        }

    def _reading(self, room: Room) -> Reading:
        """Read what a room measures and heats with.

        What heats the room are the thermostats of the radiators drawn in it,
        nothing else. It is measured by the sensor the room names, else its
        room thermostat on a wall, else the area's sensor in Home Assistant;
        a room thermostat never heats, it is only set along. Nothing is
        guessed from other sensors that happen to sit in the room.
        """
        states = self.hass.states
        placed = [
            h for h in self.house.radiators if h.area_id == room.area_id and h.entity_id
        ]
        measuring = [
            t
            for t in self.house.room_thermostats
            if t.area_id == room.area_id and t.entity_id
        ]
        not_heating = {t.entity_id for t in self.house.room_thermostats}
        on_wall = dict.fromkeys(t.entity_id for t in measuring)
        missing = [
            d.id
            for d in (*placed, *measuring)
            if states.get(d.entity_id or "") is None
            or (d.window_entity_id and states.get(d.window_entity_id) is None)
        ]
        if (
            room.temperature_entity_id
            and states.get(room.temperature_entity_id) is None
        ):
            missing.append(room.area_id)
        heaters = [h.entity_id for h in placed]
        found = [
            s
            for h in dict.fromkeys(heaters)
            if h and h not in not_heating and (s := states.get(h))
        ]
        area = ar.async_get(self.hass).async_get_area(room.area_id)
        sensor = (
            room.temperature_entity_id
            or (measuring[0].entity_id if measuring else None)
            or (area.temperature_entity_id if area else None)
        )
        sensor_state = states.get(sensor) if sensor else None
        value = sensed = _measured(sensor_state) if sensor_state else None
        if value is None:
            measured = [
                v
                for h in found
                if (v := _number(h.attributes.get("current_temperature"))) is not None
            ]
            value = sum(measured) / len(measured) if measured else None
        return Reading(
            value=value,
            heaters=tuple(h.entity_id for h in found),
            on_wall=tuple(e for e in on_wall if e and states.get(e) is not None),
            missing=tuple(missing),
            sources=(sensor,) if sensor else (),
            sensed=sensed,
            thermostats={
                h.entity_id: Thermostat(
                    target=_number(h.attributes.get("temperature")),
                    heating=h.attributes.get("hvac_action") == "heating",
                    off=h.state == "off",
                )
                for h in found
            },
            radiators={
                h.id: driver
                for h in self.house.radiators
                if h.area_id == room.area_id
                and (
                    driver := h.entity_id
                    or (found[0].entity_id if len(found) == 1 else None)
                )
                and states.get(driver) is not None
            },
        )

    def _schedule(self, when: datetime | None) -> None:
        if self._unsub_timer:
            self._unsub_timer()
            self._unsub_timer = None
        if when is not None:
            self._unsub_timer = async_track_point_in_utc_time(
                self.hass, self._async_recalculate, when
            )

    async def async_save(self, raw: dict[str, Any]) -> House:
        """Validate, clean and store a house the panel sent.

        Raises HomeAssistantError with a translation key; the panel shows the
        message next to what the user was doing, not as a dialog.
        """
        floors = raw.get("floors")
        if isinstance(floors, list):
            raw = {**raw, "floors": [_cleaned(floor) for floor in floors]}
        try:
            house = house_from_dict(raw)
        except probatio.Invalid as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="invalid_house",
                translation_placeholders={"detail": str(err)},
            ) from err
        # Whether it calculates is async_set_enabled's to say: the panel sends
        # what it was when it was opened.
        house = replace(tidy_house(house), enabled=self.house.enabled)
        await self._async_store(house)
        return house

    async def async_set_enabled(self, enabled: bool) -> None:
        """Switch the whole calculation on or off, and keep that choice."""
        await self._async_store(replace(self.house, enabled=enabled))

    async def _async_store(self, house: House) -> None:
        rooms_changed = house.area_ids != self.house.area_ids
        await self.store.async_save(house_to_dict(house))
        # Home Assistant only logs a file it could not write: read it back.
        stored = await _HouseStore(self.hass, STORAGE_VERSION, STORAGE_KEY).async_load()
        if stored is None or house_from_dict(stored) != house:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="not_stored"
            )
        self.house = house
        if rooms_changed:
            # A room more or less is an entity more or less: let the entry set
            # its platforms up again rather than patching entities by hand.
            self.reloading = True
            self.hass.config_entries.async_schedule_reload(self.config_entry.entry_id)
        else:
            self._watch()
            self._async_recalculate()


def _cold(cause: Cause | None) -> str | None:
    """Say why cold comes into a room: its own window, or open doors.

    A room marked cold is not steered by its own coldness; only cold it lets
    through counts.
    """
    if cause is None:
        return None
    if cause.doors:
        return COLD_THROUGH_DOORS
    return WINDOW_OPEN if cause.kind is SourceKind.OPENING else None


async def _async_switch(hass: HomeAssistant, switch: str, on: bool) -> None:
    """Tell a thermostat whether a window is open."""
    service = SERVICE_TURN_ON if on else SERVICE_TURN_OFF
    try:
        await hass.services.async_call(
            SWITCH_DOMAIN, service, {ATTR_ENTITY_ID: switch}, blocking=True
        )
    except HomeAssistantError as err:
        _LOGGER.warning("Could not %s %s: %s", service.replace("_", " "), switch, err)


async def async_release(hass: HomeAssistant) -> None:
    """Turn off every window switch left on, when nobody will be there to do it."""
    store: Store[dict[str, Any]] = Store(hass, 1, _CONTROL_KEY)
    for control in _controls_from_dict(await store.async_load() or {}).values():
        for switch, flag in control.flags.items():
            if flag.on:
                await _async_switch(hass, switch, False)


def _controls_from_dict(raw: dict[str, Any]) -> dict[str, RoomControl]:
    """Read the kept room settings; one that no longer reads is dropped and logged."""
    controls: dict[str, RoomControl] = {}

    def number(raw: Any) -> float | None:
        return None if raw is None else float(raw)

    for area_id, item in raw.items():
        try:
            since = item.get("cold_since")
            controls[area_id] = RoomControl(
                target=number(item.get("target")),
                frost=float(item.get("frost", FROST)),
                reaction=int(item.get("reaction", 0)),
                steering=bool(item.get("steering", True)),
                by_hand=number(item.get("by_hand")),
                cold_since=datetime.fromisoformat(since) if since else None,
                despite_cold=bool(item.get("despite_cold", False)),
                ways=tuple(item.get("ways", ())),
                sent={
                    e: Sent(
                        float(s["value"]),
                        datetime.fromisoformat(s["at"]),
                        s.get("arrived", True),
                        tuple(float(v) for v in s.get("before", ())),
                        number(s.get("shown")),
                    )
                    for e, s in item.get("sent", {}).items()
                },
                flags={
                    e: Flag(
                        bool(f["on"]), datetime.fromisoformat(f["at"]), f["thermostat"]
                    )
                    for e, f in item.get("flags", {}).items()
                },
            )
        except (KeyError, TypeError, ValueError) as err:
            _LOGGER.warning("Dropped the kept settings of %s: %s", area_id, err)
    return controls


def _measured(state: State) -> float | None:
    """Return the temperature an entity measures: a thermostat's current one."""
    if state.domain == "climate":
        return _number(state.attributes.get("current_temperature"))
    return _number(state.state)


def _number(raw: Any) -> float | None:
    try:
        value = float(raw)
    except TypeError, ValueError:
        return None
    return value if value == value and abs(value) != float("inf") else None


def _cleaned(floor: Any) -> Any:
    """Return a submitted floor with its uploaded plan cleaned."""
    if not isinstance(floor, dict):
        return floor  # the schema refuses it with a reason
    plan = dict(floor.get("plan") or {})
    if plan.get("svg"):
        plan["svg"] = clean_or_raise(plan["svg"])
    return {**floor, "plan": plan}


class _HouseStore(Store[dict[str, Any]]):
    """The stored house, brought up to the current version on load."""

    async def _async_migrate_func(
        self,
        old_major_version: int,
        old_minor_version: int,
        old_data: dict[str, Any],
    ) -> dict[str, Any]:
        if old_major_version == 1:
            return migrate_v3(migrate_v2(migrate_v1(old_data)))
        if old_major_version == 2:
            return migrate_v3(migrate_v2(old_data))
        if old_major_version == 3:
            return migrate_v3(old_data)
        raise NotImplementedError(old_major_version)
