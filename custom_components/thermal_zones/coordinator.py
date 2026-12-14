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
from homeassistant.helpers.event import (
    EventStateChangedData,
    async_track_point_in_utc_time,
    async_track_state_change_event,
)
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator
from homeassistant.util import dt as dt_util

from .const import DOMAIN, STORAGE_KEY, STORAGE_VERSION
from .model import House, house_from_dict, house_to_dict
from .svg import clean_or_raise
from .zones import Contact, ContactState, Result, calculate

if TYPE_CHECKING:
    from . import ThermalZonesConfigEntry

_LOGGER = logging.getLogger(__name__)


class ThermalZonesCoordinator(DataUpdateCoordinator[Result]):
    """Owns the house and the current result.

    Nothing is polled. The result changes when a contact changes, when an
    opening's delay runs out, or when the user saves a new house - each of
    those recalculates at once and pushes to every listener.
    """

    config_entry: ThermalZonesConfigEntry

    def __init__(self, hass: HomeAssistant, entry: ThermalZonesConfigEntry) -> None:
        """Prepare the store; nothing is read until async_load."""
        super().__init__(hass, _LOGGER, config_entry=entry, name=entry.title)
        self.store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self.house = House()
        self._unsub_contacts: CALLBACK_TYPE | None = None
        self._unsub_timer: CALLBACK_TYPE | None = None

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
        self.config_entry.async_on_unload(
            self.hass.bus.async_listen(
                ar.EVENT_AREA_REGISTRY_UPDATED, self._async_recalculate
            )
        )
        self.config_entry.async_on_unload(self._stop)

    @callback
    def _watch(self) -> None:
        if self._unsub_contacts:
            self._unsub_contacts()
        self._unsub_contacts = async_track_state_change_event(
            self.hass, sorted(self.house.watched_entities), self._async_recalculate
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
        result = calculate(self.house, self._contact, known, dt_util.utcnow())
        self._schedule(result.next_check)
        return result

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
        plan = dict(raw.get("plan") or {})
        if plan.get("svg"):
            plan["svg"] = clean_or_raise(plan["svg"])
        try:
            house = house_from_dict({**raw, "plan": plan})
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
