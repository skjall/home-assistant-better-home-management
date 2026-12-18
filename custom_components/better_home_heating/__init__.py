"""Better Home Heating: which rooms cool down through open doors."""

from __future__ import annotations

import probatio
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.typing import ConfigType

from . import panel, websocket
from .const import DOMAIN
from .coordinator import BetterHomeHeatingCoordinator
from .entity import room_identifier

# The typed alias is what the runtime-data rule asks for: the entry carries the
# coordinator, and every module that touches entry.runtime_data knows its type.
type BetterHomeHeatingConfigEntry = ConfigEntry[BetterHomeHeatingCoordinator]

PLATFORMS: list[Platform] = [Platform.BINARY_SENSOR, Platform.SWITCH]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register what lives as long as Home Assistant: commands and files."""
    websocket.async_register(hass)
    await panel.async_serve_files(hass)
    return True


async def async_setup_entry(
    hass: HomeAssistant, entry: BetterHomeHeatingConfigEntry
) -> bool:
    """Load the house, start watching it, and show the panel."""
    coordinator = BetterHomeHeatingCoordinator(hass, entry)
    try:
        await coordinator.async_load()
    except probatio.Invalid as err:
        # The stored house no longer validates. Retrying keeps the drawing on
        # disk untouched, and the reason is shown on the integration's card.
        raise ConfigEntryNotReady(
            translation_domain=DOMAIN,
            translation_key="invalid_store",
            translation_placeholders={"detail": str(err)},
        ) from err
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    _remove_stale_devices(hass, entry)

    @callback
    def _area_renamed(event: Event[ar.EventAreaRegistryUpdatedData]) -> None:
        """Rename a room's device with its area, as it was named after it."""
        area_id = event.data["area_id"]
        if event.data["action"] != "update" or area_id is None:
            return
        area = ar.async_get(hass).async_get_area(area_id)
        if area is None:
            return
        if area_id not in entry.runtime_data.house.area_ids:
            return
        dr.async_get(hass).async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(DOMAIN, room_identifier(entry.entry_id, area_id))},
            entry_type=dr.DeviceEntryType.SERVICE,
            translation_key="room",
            translation_placeholders={"area": area.name},
        )

    entry.async_on_unload(
        hass.bus.async_listen(ar.EVENT_AREA_REGISTRY_UPDATED, _area_renamed)
    )

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    # Watch only once every entity has subscribed, so none misses a change.
    coordinator.async_start()
    await panel.async_register(hass)
    entry.async_on_unload(lambda: panel.async_unregister(hass))
    return True


def _wanted_identifiers(entry: BetterHomeHeatingConfigEntry) -> set[tuple[str, str]]:
    rooms = entry.runtime_data.house.area_ids
    return {(DOMAIN, entry.entry_id)} | {
        (DOMAIN, room_identifier(entry.entry_id, area_id)) for area_id in rooms
    }


def _remove_stale_devices(
    hass: HomeAssistant, entry: BetterHomeHeatingConfigEntry
) -> None:
    """Remove the device of every room that is no longer on the plan."""
    registry = dr.async_get(hass)
    wanted = _wanted_identifiers(entry)
    for device in dr.async_entries_for_config_entry(registry, entry.entry_id):
        if not device.identifiers & wanted:
            registry.async_update_device(
                device.id, remove_config_entry_id=entry.entry_id
            )


async def async_remove_config_entry_device(
    hass: HomeAssistant, entry: BetterHomeHeatingConfigEntry, device: dr.DeviceEntry
) -> bool:
    """Let the user delete a room's device only once it is off the plan."""
    return not device.identifiers & _wanted_identifiers(entry)


async def async_unload_entry(
    hass: HomeAssistant, entry: BetterHomeHeatingConfigEntry
) -> bool:
    """Unload the platforms; everything else was registered with on_unload."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
