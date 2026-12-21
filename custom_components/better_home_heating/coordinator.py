"""Keeps the house, watches its contacts and recalculates on every change."""

from __future__ import annotations

import logging
from dataclasses import replace
from datetime import datetime
from typing import TYPE_CHECKING, Any

import probatio
from homeassistant.const import STATE_ON, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import (
    EventStateChangedData,
    async_track_point_in_utc_time,
    async_track_state_change_event,
)
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator
from homeassistant.util import dt as dt_util

from .const import DOMAIN, STORAGE_KEY, STORAGE_VERSION
from .model import House, Room, house_from_dict, house_to_dict, migrate_v1
from .svg import clean_or_raise
from .zones import Contact, ContactState, Reading, Result, Thermostat, calculate

if TYPE_CHECKING:
    from . import BetterHomeHeatingConfigEntry

_LOGGER = logging.getLogger(__name__)


class BetterHomeHeatingCoordinator(DataUpdateCoordinator[Result]):
    """Owns the house and the current result.

    Nothing is polled. The result changes when a contact changes, when an
    opening's delay runs out, or when the user saves a new house - each of
    those recalculates at once and pushes to every listener.
    """

    config_entry: BetterHomeHeatingConfigEntry

    def __init__(
        self, hass: HomeAssistant, entry: BetterHomeHeatingConfigEntry
    ) -> None:
        """Prepare the store; nothing is read until async_load."""
        super().__init__(hass, _LOGGER, config_entry=entry, name=entry.title)
        self.store: Store[dict[str, Any]] = _HouseStore(
            hass, STORAGE_VERSION, STORAGE_KEY
        )
        self.house = House()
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
        raw = await self.store.async_load()
        self.house = house_from_dict(raw or {})

    async def _async_update_data(self) -> Result:
        """Calculate; the refresh machinery calls this on first refresh."""
        return self._calculate()

    @callback
    def async_start(self) -> None:
        """Watch the contacts and areas; call after the platforms are set up."""
        self._watch()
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
        watched = frozenset(self.house.watched_entities) | self._measured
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
        known = {area.id for area in ar.async_get(self.hass).async_list_areas()}
        readings = {room.area_id: self._reading(room) for room in self.house.rooms}
        result = calculate(self.house, self._contact, known, dt_util.utcnow(), readings)
        self._measured = frozenset(
            e for r in readings.values() for e in (*r.heaters, *r.sources)
        )
        if self._unsub_contacts:
            self._watch()
        self._schedule(result.next_check)
        return result

    def _area_of(self, entity_id: str) -> str | None:
        entry = er.async_get(self.hass).async_get(entity_id)
        if entry is None:
            return None
        if entry.area_id:
            return entry.area_id
        device = dr.async_get(self.hass).async_get(entry.device_id or "")
        return device.area_id if device else None

    def _reading(self, room: Room) -> Reading:
        """Read what a room measures and heats with.

        What the room names on the plan comes first, else what Home Assistant
        assigns to the area: its temperature sensor, its heating thermostats.
        Thermostats of radiators drawn in the room always count. Nothing is
        guessed from other sensors that happen to sit in the room.
        """
        states = self.hass.states
        placed = [
            h for h in self.house.radiators if h.area_id == room.area_id and h.entity_id
        ]
        missing = [h.id for h in placed if states.get(h.entity_id or "") is None]
        if any(
            e and states.get(e) is None
            for e in (room.temperature_entity_id, *room.heating_entity_ids)
        ):
            missing.append(room.area_id)
        if room.heating_entity_ids:
            heaters = list(room.heating_entity_ids)
        else:
            heaters = [
                s.entity_id
                for s in states.async_all("climate")
                if "heat" in (s.attributes.get("hvac_modes") or [])
                and self._area_of(s.entity_id) == room.area_id
            ]
        heaters += [
            h.entity_id for h in placed if h.entity_id and h.entity_id not in heaters
        ]
        found = [s for h in dict.fromkeys(heaters) if h and (s := states.get(h))]
        area = ar.async_get(self.hass).async_get_area(room.area_id)
        sensor = room.temperature_entity_id or (
            area.temperature_entity_id if area else None
        )
        sensor_state = states.get(sensor) if sensor else None
        value = _number(sensor_state.state) if sensor_state else None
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
            missing=tuple(missing),
            sources=(sensor,) if sensor else (),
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
        await self._async_store(house)
        return house

    async def async_set_enabled(self, enabled: bool) -> None:
        """Switch the whole calculation on or off, and keep that choice."""
        await self._async_store(replace(self.house, enabled=enabled))

    async def _async_store(self, house: House) -> None:
        rooms_changed = house.area_ids != self.house.area_ids
        await self.store.async_save(house_to_dict(house))
        self.house = house
        if rooms_changed:
            # A room more or less is an entity more or less: let the entry set
            # its platforms up again rather than patching entities by hand.
            self.hass.config_entries.async_schedule_reload(self.config_entry.entry_id)
        else:
            self._watch()
            self._async_recalculate()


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
            return migrate_v1(old_data)
        raise NotImplementedError(old_major_version)
