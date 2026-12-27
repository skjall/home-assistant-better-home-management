"""Switches: let the cold count in the house, and steer a room or not."""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import BetterHomeManagementConfigEntry
from .coordinator import BetterHomeManagementCoordinator
from .entity import BetterHomeManagementEntity

# Every write goes through the coordinator's store; one at a time is enough.
PARALLEL_UPDATES = 1


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BetterHomeManagementConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the house's switch, and each room's steering."""
    coordinator = entry.runtime_data
    async_add_entities(
        [
            ActiveSwitch(coordinator),
            *(SteeringSwitch(coordinator, a) for a in coordinator.house.area_ids),
        ]
    )


class ActiveSwitch(BetterHomeManagementEntity, SwitchEntity):
    """Off: no room counts as affected, whatever is open."""

    def __init__(self, coordinator: BetterHomeManagementCoordinator) -> None:
        """Bind the switch to the house."""
        super().__init__(coordinator, None, translation_key="active")

    @property
    def is_on(self) -> bool:
        """Return whether the calculation counts."""
        return self.coordinator.data.enabled

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Let the cold count again."""
        await self.coordinator.async_set_enabled(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Ignore the cold everywhere."""
        await self.coordinator.async_set_enabled(False)


class SteeringSwitch(BetterHomeManagementEntity, SwitchEntity):
    """Off: the room's thermostats are left alone, its target is kept."""

    _attr_entity_category = EntityCategory.CONFIG

    def __init__(
        self, coordinator: BetterHomeManagementCoordinator, area_id: str
    ) -> None:
        """Bind the switch to its room."""
        super().__init__(coordinator, area_id, translation_key="steering")

    @property
    def is_on(self) -> bool:
        """Return whether the room is steered when it has a target."""
        return self.coordinator.room_control(self._area_id or "").steering

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Steer the room again."""
        await self.coordinator.async_set_room(self._area_id or "", steering=True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Leave the room's thermostats alone."""
        await self.coordinator.async_set_room(self._area_id or "", steering=False)
