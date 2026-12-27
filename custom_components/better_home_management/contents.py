"""What is in a room, for its card: the devices, by kind, and its humidity.

Read from Home Assistant's registries and the plan when somebody looks at the
room. It takes no part in what is calculated: a plug that reports its power
every few seconds must not set thermostats.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable
from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.sensor import SensorDeviceClass
from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    ConfigEntry,
    ConfigEntryChange,
)
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_UNIT_OF_MEASUREMENT,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    UnitOfPower,
)
from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, State, callback
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util.unit_conversion import PowerConverter

from .const import DOMAIN, SIGNAL_RESULT
from .control import BY_HAND, COLD_THROUGH_DOORS, WINDOW_OPEN
from .devices import one_device

if TYPE_CHECKING:
    from .coordinator import BetterHomeManagementCoordinator

OTHER: Final = "other"
HEATING: Final = "heating"
PLUG: Final = "plug"
WINDOW: Final = "window"
MEDIA: Final = "media"
OFFLINE: Final = "offline"
TV: Final = "tv"
SPEAKER: Final = "speaker"

# What an entity makes a device, by its domain or, for a binary sensor, its
# device class. The first kind found is what the device is: a thermostat with
# a boost switch is a thermostat. What can raise an alarm is that before all.
_DOMAINS: Final = {
    "climate": HEATING,
    "media_player": MEDIA,
    "vacuum": "vacuum",
    "lock": "lock",
    "cover": "cover",
    "camera": "camera",
    "light": "light",
    "fan": "fan",
    "switch": "switch",
}
_SENSES: Final = {
    "smoke": "smoke",
    "gas": "gas",
    "carbon_monoxide": "gas",
    "moisture": "water",
    "window": WINDOW,
    "door": "door",
    "garage_door": "door",
    "opening": "door",
    "motion": "motion",
    "occupancy": "motion",
    "presence": "motion",
}
_LEADS: Final = tuple(
    dict.fromkeys(
        (
            "smoke",
            "gas",
            "water",
            TV,
            SPEAKER,
            *_DOMAINS.values(),
            PLUG,
            *_SENSES.values(),
        )
    )
)

# What is worth saying about a kind, by state; any other state is the normal
# one, or unknown, and says nothing.
_ON: Final = {STATE_ON: "on"}
_PLAYS: Final = {**_ON, "playing": "on", "buffering": "on"}
_OPEN: Final = {STATE_ON: "open"}
_ALARM: Final = {STATE_ON: "alarm"}
_SAYS: Final[dict[str, dict[str, str]]] = {
    "light": _ON,
    PLUG: _ON,
    "switch": _ON,
    "fan": _ON,
    TV: _PLAYS,
    SPEAKER: _PLAYS,
    MEDIA: _PLAYS,
    "vacuum": {"cleaning": "on"},
    "lock": {"unlocked": "unlocked", "open": "unlocked"},
    WINDOW: _OPEN,
    "door": _OPEN,
    "motion": {STATE_ON: "detected"},
    "smoke": _ALARM,
    "gas": _ALARM,
    "water": _ALARM,
}
# Switched on the card itself; anything else opens its own dialog.
_SWITCHED: Final = frozenset({"light", PLUG})


@dataclass(frozen=True, slots=True)
class Device:
    """One thing in a room, by the entity that stands for it."""

    entity_id: str
    name: str
    kind: str
    # What deviates from the normal, or None.
    state: str | None
    # Whether it is on, for what the card switches; None while not known.
    switched: bool | None
    # Watts, for a plug that measures them.
    power: int | None


@dataclass(frozen=True, slots=True)
class Heating:
    """What the room's heating is set to, and why, where that is known."""

    state: str
    temperature: float | None


@dataclass(frozen=True, slots=True)
class Contents:
    """All a room's card shows beside the result."""

    humidity: float | None
    heating: Heating | None
    devices: tuple[Device, ...]


def _known(state: State | None) -> State | None:
    unknown = state is None or state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN)
    return None if unknown else state


def _offline(state: State | None) -> str | None:
    """Say of an entity that is not there that it is not."""
    return OFFLINE if state and state.state == STATE_UNAVAILABLE else None


def _number(state: State | None) -> float | None:
    if (known := _known(state)) is None:
        return None
    try:
        return float(known.state)
    except ValueError:
        return None


class RoomReader:
    """Reads one room, and knows which entities it read."""

    def __init__(
        self,
        hass: HomeAssistant,
        coordinator: BetterHomeManagementCoordinator,
        area_id: str,
    ) -> None:
        """Take the room to read."""
        self.hass = hass
        self.coordinator = coordinator
        self.area_id = area_id
        self.read: set[str] = set()

    def _state(self, entity_id: str) -> State | None:
        self.read.add(entity_id)
        return self.hass.states.get(entity_id)

    def contents(self) -> Contents:
        """Read the room as it is now."""
        devices = (
            *(d for group in self._entities() for d in self._devices(group)),
            *self._unregistered(),
        )
        return Contents(
            humidity=self._humidity(),
            heating=self._heating([d for d in devices if d.kind == HEATING]),
            devices=devices,
        )

    def _placed(self) -> dict[str, str | None]:
        """Return the room the plan puts an entity in; None for a door's contact."""
        house = self.coordinator.house
        return {
            **{h.entity_id: h.area_id for h in house.radiators if h.entity_id},
            **{t.entity_id: t.area_id for t in house.room_thermostats if t.entity_id},
            **{o.entity_id: o.area_id for o in house.openings if o.entity_id},
            **{d.entity_id: None for d in house.doors if d.entity_id},
        }

    def _entities(self) -> list[list[er.RegistryEntry]]:
        """Return the room's entities, those of one device together.

        The plan goes before the registry: a radiator is in the room it is
        drawn in, with all its device has. The contacts of doors between rooms
        are in neither.
        """
        placed = self._placed()
        known = dr.async_get(self.hass)
        registry = er.async_get(self.hass)
        same: dict[str, frozenset[str]] = {}

        def one(device_id: str) -> frozenset[str]:
            if device_id not in same:
                same[device_id] = one_device(self.hass, device_id)
            return same[device_id]

        rooms: dict[frozenset[str], set[str | None]] = defaultdict(set)
        for entity_id, area_id in placed.items():
            planned = registry.async_get(entity_id)
            if planned and planned.device_id:
                rooms[one(planned.device_id)].add(area_id)
        groups: dict[frozenset[str], list[er.RegistryEntry]] = defaultdict(list)
        for entry in registry.entities.values():
            if entry.entity_id in placed:
                area = placed[entry.entity_id]
            elif (
                entry.entity_category
                or entry.disabled_by
                or entry.hidden_by
                or entry.platform == DOMAIN
            ):
                continue
            elif entry.device_id and len(rooms[one(entry.device_id)]) == 1:
                (area,) = rooms[one(entry.device_id)]
            else:
                device = known.async_get(entry.device_id) if entry.device_id else None
                area = entry.area_id or (device.area_id if device else None)
            if area == self.area_id:
                key = (
                    one(entry.device_id)
                    if entry.device_id
                    else frozenset({entry.entity_id})
                )
                groups[key].append(entry)
        return list(groups.values())

    def _unregistered(self) -> list[Device]:
        """Return what the plan has in the room that is in no registry."""
        registry = er.async_get(self.hass)
        windows = {o.entity_id for o in self.coordinator.house.openings}
        return [
            Device(
                entity_id=entity_id,
                name=state.name,
                kind=WINDOW if entity_id in windows else HEATING,
                state=_offline(state),
                switched=None,
                power=None,
            )
            for entity_id, area_id in self._placed().items()
            if area_id == self.area_id
            and registry.async_get(entity_id) is None
            and (state := self._state(entity_id))
        ]

    def _kind(self, entry: er.RegistryEntry, *, measures_power: bool) -> str:
        if entry.entity_id in {o.entity_id for o in self.coordinator.house.openings}:
            return WINDOW
        device_class = entry.device_class or entry.original_device_class
        if entry.domain == "binary_sensor":
            return _SENSES.get(device_class or "", OTHER)
        kind = _DOMAINS.get(entry.domain, OTHER)
        if kind == MEDIA and device_class in (TV, SPEAKER):
            return device_class
        # Many plugs are only a switch that measures what goes through it.
        if kind == "switch" and (device_class == "outlet" or measures_power):
            return PLUG
        return kind

    def _devices(self, entries: list[er.RegistryEntry]) -> list[Device]:
        """Return what a device is on the card: once, or once per outlet."""
        meters = [
            e.entity_id
            for e in entries
            if (e.device_class or e.original_device_class) == SensorDeviceClass.POWER
        ]
        kinds = {
            e.entity_id: self._kind(e, measures_power=bool(meters)) for e in entries
        }
        found = set(kinds.values())
        lead = next((k for k in _LEADS if k in found), OTHER)
        leading = self._of_one(
            [e for e in entries if kinds[e.entity_id] == lead], meters
        )
        device = (
            dr.async_get(self.hass).async_get(leading[0].device_id)
            if leading[0].device_id
            else None
        )
        if lead == OTHER:
            # A scene or a template in the room is no device.
            if device is None:
                return []
            leading = leading[:1]
        planned = {o.entity_id for o in self.coordinator.house.openings}
        result = []
        for entry in leading:
            raw = self._state(entry.entity_id)
            state = _known(raw)
            says = _SAYS.get(lead, {}).get(state.state) if state else None
            name = (device.name_by_user or device.name) if device else None
            if name is None or len(leading) > 1:
                named = self.hass.states.get(entry.entity_id)
                name = named.name if named else entry.entity_id
            result.append(
                Device(
                    entity_id=entry.entity_id,
                    name=name,
                    kind=lead,
                    # The plan says how its own windows are.
                    state=_offline(raw)
                    or (None if entry.entity_id in planned else says),
                    switched=(
                        state.state == STATE_ON if state and lead in _SWITCHED else None
                    ),
                    # With several outlets it is not known whose power it is.
                    power=(
                        self._power(meters[0])
                        if lead == PLUG and len(leading) == len(meters) == 1
                        else None
                    ),
                )
            )
        return result

    def _of_one(
        self, leading: list[er.RegistryEntry], meters: list[str]
    ) -> list[er.RegistryEntry]:
        """Keep what one integration has of a device two of them have.

        Each of them gives the same lamp. The one on the plan is it, else the
        one that measures the power, else the one that has more of it.
        """
        registry = er.async_get(self.hass)
        placed = self._placed()
        measuring = {e.device_id for m in meters if (e := registry.async_get(m))}
        by_entry: dict[str | None, list[er.RegistryEntry]] = defaultdict(list)
        for entry in leading:
            by_entry[entry.device_id].append(entry)
        return max(
            by_entry.values(),
            key=lambda found: (
                any(e.entity_id in placed for e in found),
                found[0].device_id in measuring,
                len(found),
            ),
            default=[],
        )

    def _power(self, entity_id: str) -> int | None:
        state = self._state(entity_id)
        value = _number(state)
        if state is None or value is None:
            return None
        unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
        if unit not in PowerConverter.VALID_UNITS:
            return None
        return round(PowerConverter.convert(value, unit, UnitOfPower.WATT))

    def _humidity(self) -> float | None:
        """Read the area's humidity sensor, else its room thermostat's."""
        area = ar.async_get(self.hass).async_get_area(self.area_id)
        if area and area.humidity_entity_id:
            return _number(self._state(area.humidity_entity_id))
        registry = er.async_get(self.hass)
        for thermostat in self.coordinator.house.room_thermostats:
            if thermostat.area_id != self.area_id or not thermostat.entity_id:
                continue
            entry = registry.async_get(thermostat.entity_id)
            if entry is None or entry.device_id is None:
                continue
            for sibling in er.async_entries_for_device(registry, entry.device_id):
                state = self.hass.states.get(sibling.entity_id)
                if state and state.attributes.get(ATTR_DEVICE_CLASS) == "humidity":
                    return _number(self._state(sibling.entity_id))
        return None

    def _heating(self, devices: list[Device]) -> Heating | None:
        """Say what the heating is set to: by this integration, else by itself."""
        if not devices:
            return None
        result = self.coordinator.data
        reading = result.temperatures.get(self.area_id)
        heaters = [
            result.thermostats[h]
            for h in (reading.heaters if reading else ())
            if h in result.thermostats
        ]
        if heaters and all(h.off for h in heaters):
            return Heating("off", None)
        heating = any(h.heating for h in heaters)
        if step := self.coordinator.steps.get(self.area_id):
            why = {
                WINDOW_OPEN: "lowered",
                COLD_THROUGH_DOORS: "lowered",
                BY_HAND: BY_HAND,
            }.get(step.reason, "target")
            return Heating("heating" if heating else why, step.set_point)
        own = next((h.target for h in heaters if h.target is not None), None)
        if own is None and not heating:
            return None
        return Heating("heating" if heating else "target", own)


@callback
def async_follow_room(
    hass: HomeAssistant,
    coordinator: Callable[[], BetterHomeManagementCoordinator | None],
    area_id: str,
    send: Callable[[dict[str, Any]], None],
) -> CALLBACK_TYPE:
    """Send what is in the room now and after every change, until told to stop.

    `coordinator` is asked each time: the entry may be loaded anew meanwhile.
    """
    last: dict[str, Any] | None = None
    watched: set[str] = set()
    unsub_states: CALLBACK_TYPE | None = None

    @callback
    def look(_: Event[Any] | Any = None) -> None:
        nonlocal last, watched, unsub_states
        if (now := coordinator()) is None:
            return
        reader = RoomReader(hass, now, area_id)
        contents = asdict(reader.contents())
        if unsub_states is None or reader.read != watched:
            if unsub_states:
                unsub_states()
            watched = reader.read
            unsub_states = async_track_state_change_event(hass, sorted(watched), look)
        if contents != last:
            last = contents
            send(contents)

    @callback
    def reloaded(_: ConfigEntryChange, entry: ConfigEntry) -> None:
        if entry.domain == DOMAIN:
            look()

    unsubs = [
        hass.bus.async_listen(ar.EVENT_AREA_REGISTRY_UPDATED, look),
        hass.bus.async_listen(dr.EVENT_DEVICE_REGISTRY_UPDATED, look),
        hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, look),
        async_dispatcher_connect(hass, SIGNAL_RESULT, look),
        # Loaded anew, the entry sends its result before it counts as loaded.
        async_dispatcher_connect(hass, SIGNAL_CONFIG_ENTRY_CHANGED, reloaded),
    ]
    look()

    @callback
    def stop() -> None:
        for unsub in unsubs:
            unsub()
        if unsub_states:
            unsub_states()

    return stop
