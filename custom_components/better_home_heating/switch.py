"""The one switch: let the cold count, or ignore it everywhere."""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import BetterHomeHeatingConfigEntry
from .coordinator import BetterHomeHeatingCoordinator
from .entity import BetterHomeHeatingEntity

# Every write goes through the coordinator's store; one at a time is enough.
PARALLEL_UPDATES = 1


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BetterHomeHeatingConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the switch."""
    async_add_entities([ActiveSwitch(entry.runtime_data)])


class ActiveSwitch(BetterHomeHeatingEntity, SwitchEntity):
    """Off: no room counts as affected, whatever is open."""

    def __init__(self, coordinator: BetterHomeHeatingCoordinator) -> None:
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
