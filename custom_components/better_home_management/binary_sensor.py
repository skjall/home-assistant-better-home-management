"""One binary sensor per room: is the cold reaching it through open doors."""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import BetterHomeManagementConfigEntry
from .coordinator import BetterHomeManagementCoordinator
from .entity import BetterHomeManagementEntity
from .model import OUTSIDE
from .zones import ProblemKind, SourceKind

# The result is calculated once by the coordinator; the entities only read it.
PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BetterHomeManagementConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add a sensor for every room on the plan."""
    coordinator = entry.runtime_data
    async_add_entities(
        ColdRoomSensor(coordinator, area_id) for area_id in coordinator.house.area_ids
    )


class ColdRoomSensor(BetterHomeManagementEntity, BinarySensorEntity):
    """On while cold from an open opening or a cold room reaches the room."""

    _attr_device_class = BinarySensorDeviceClass.COLD

    def __init__(
        self, coordinator: BetterHomeManagementCoordinator, area_id: str
    ) -> None:
        """Bind the sensor to its room."""
        super().__init__(coordinator, area_id, translation_key="cold")

    @property
    def is_on(self) -> bool:
        """Return whether the room is affected."""
        return self._area_id in self.coordinator.data.affected

    @property
    def available(self) -> bool:
        """A room whose area was deleted cannot say anything about itself."""
        return super().available and not any(
            problem.kind is ProblemKind.UNKNOWN_AREA
            and problem.object_id == self._area_id
            for problem in self.coordinator.data.problems
        )

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Say where the cold comes from, so automations can explain it."""
        if self._area_id is None:
            return {}
        cause = self.coordinator.data.affected.get(self._area_id)
        if cause is None:
            return {}
        house = self.coordinator.house
        doors = {door.id: door for door in house.doors}
        if cause.kind is SourceKind.OPENING:
            opening = next((o for o in house.openings if o.id == cause.source), None)
            source = opening.entity_id if opening else None
        elif cause.kind is SourceKind.OUTSIDE:
            # The door to outside the cold came in through.
            door = doors.get(cause.doors[0])
            source = door.entity_id if door else None
        else:
            source = None
        return {
            "source": source,
            # The room marked cold the cold comes from, when it is one.
            "cold_room": cause.source if cause.kind is SourceKind.COLD_ROOM else None,
            "path": [area for area in cause.areas if area != OUTSIDE],
            # The contacts of the open doors the cold passes; a door set to
            # stand open without a contact has none to name.
            "doors": [
                entity_id
                for d in cause.doors
                if d in doors and (entity_id := doors[d].entity_id)
            ],
        }
