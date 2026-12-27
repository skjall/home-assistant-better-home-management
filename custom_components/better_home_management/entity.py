"""Shared base: every entity reads the coordinator's result."""

from __future__ import annotations

from homeassistant.helpers import area_registry as ar
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import BetterHomeManagementCoordinator


def room_identifier(entry_id: str, area_id: str) -> str:
    """Identify a room's device; setup and cleanup must agree on it."""
    return f"{entry_id}_{area_id}"


class BetterHomeManagementEntity(CoordinatorEntity[BetterHomeManagementCoordinator]):
    """Base entity.

    A room's entities hang off a device of their own that sits in that room's
    area, so they show up where the room's other devices are and a template
    can find them with area_entities(). Entities that belong to the whole
    house hang off one device without an area.
    """

    # Without this the device name is repeated in every entity name.
    _attr_has_entity_name = True

    def __init__(
        self,
        coordinator: BetterHomeManagementCoordinator,
        area_id: str | None,
        *,
        translation_key: str,
    ) -> None:
        """Tie the entity to the house, or to one room of it."""
        super().__init__(coordinator)
        self._area_id = area_id
        entry_id = coordinator.config_entry.entry_id
        # The area id is stable across renames of the area; the entry id keeps
        # two installations of the integration apart.
        scope = room_identifier(entry_id, area_id) if area_id else entry_id
        self._attr_unique_id = f"{scope}_{translation_key}"
        self._attr_translation_key = translation_key
        if area_id is None:
            self._attr_device_info = DeviceInfo(
                identifiers={(DOMAIN, entry_id)},
                entry_type=DeviceEntryType.SERVICE,
                translation_key="house",
            )
            return
        area = ar.async_get(coordinator.hass).async_get_area(area_id)
        name = area.name if area else area_id
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, scope)},
            entry_type=DeviceEntryType.SERVICE,
            # Named after its room like any device there, so the house's
            # naming (area, device, what it is) reads right.
            translation_key="room",
            translation_placeholders={"area": name},
            suggested_area=name,
        )
