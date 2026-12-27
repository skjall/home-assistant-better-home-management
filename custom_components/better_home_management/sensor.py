"""One sensor per room: what Better Home Management sets the room to, and why."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.const import UnitOfTemperature
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import BetterHomeManagementConfigEntry
from .coordinator import BetterHomeManagementCoordinator
from .entity import BetterHomeManagementEntity

# The result is calculated once by the coordinator; the entities only read it.
PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BetterHomeManagementConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add a set point sensor for every room on the plan."""
    coordinator = entry.runtime_data
    async_add_entities(
        SetPointSensor(coordinator, area_id) for area_id in coordinator.house.area_ids
    )


class SetPointSensor(BetterHomeManagementEntity, SensorEntity):
    """The temperature the room's thermostats are set to; unknown while not set."""

    _attr_device_class = SensorDeviceClass.TEMPERATURE
    _attr_native_unit_of_measurement = UnitOfTemperature.CELSIUS

    def __init__(
        self, coordinator: BetterHomeManagementCoordinator, area_id: str
    ) -> None:
        """Bind the sensor to its room."""
        super().__init__(coordinator, area_id, translation_key="set_point")

    @property
    def native_value(self) -> float | None:
        """Return what the room is set to, if it is set."""
        done = self.coordinator.steps.get(self._area_id or "")
        return done.set_point if done else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Say why, and the target from outside it started from."""
        done = self.coordinator.steps.get(self._area_id or "")
        if done is None:
            return {}
        return {"reason": done.reason, "target": done.control.target}
