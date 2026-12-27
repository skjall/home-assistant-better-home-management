"""A room's settings: its target, its frost protection, its reaction time.

Which temperature a room should have is decided outside Better Home
Management - by the user, a schedule, an automation - and set here. What the
room then gets is shown by its set point sensor.
"""

from __future__ import annotations

from dataclasses import dataclass

from homeassistant.components.number import (
    NumberDeviceClass,
    NumberEntity,
    NumberEntityDescription,
    NumberMode,
)
from homeassistant.const import EntityCategory, UnitOfTemperature, UnitOfTime
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import BetterHomeManagementConfigEntry
from .const import (
    MAX_DELAY_SECONDS,
    MAX_ROOM_TEMPERATURE,
    MIN_ROOM_TEMPERATURE,
    ROOM_TEMPERATURE_STEP,
)
from .coordinator import BetterHomeManagementCoordinator
from .entity import BetterHomeManagementEntity

# Every write goes through the coordinator's store; one at a time is enough.
PARALLEL_UPDATES = 1


@dataclass(frozen=True, kw_only=True)
class RoomNumberDescription(NumberEntityDescription):
    """A room setting: the field of the room's settings it reads and writes."""

    field: str


def _temperature(
    translation_key: str, category: EntityCategory | None = None
) -> RoomNumberDescription:
    """Describe a room temperature setting, named after its field."""
    return RoomNumberDescription(
        key=translation_key,
        translation_key=translation_key,
        field=translation_key,
        entity_category=category,
        device_class=NumberDeviceClass.TEMPERATURE,
        native_unit_of_measurement=UnitOfTemperature.CELSIUS,
        native_min_value=MIN_ROOM_TEMPERATURE,
        native_max_value=MAX_ROOM_TEMPERATURE,
        native_step=ROOM_TEMPERATURE_STEP,
        mode=NumberMode.BOX,
    )


ROOM_NUMBERS: tuple[RoomNumberDescription, ...] = (
    _temperature(translation_key="target"),
    _temperature(translation_key="frost", category=EntityCategory.CONFIG),
    RoomNumberDescription(
        key="reaction",
        translation_key="reaction",
        field="reaction",
        entity_category=EntityCategory.CONFIG,
        device_class=NumberDeviceClass.DURATION,
        native_unit_of_measurement=UnitOfTime.SECONDS,
        native_min_value=0,
        native_max_value=MAX_DELAY_SECONDS,
        native_step=1,
        mode=NumberMode.BOX,
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: BetterHomeManagementConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the settings of every room on the plan."""
    coordinator = entry.runtime_data
    async_add_entities(
        RoomNumber(coordinator, area_id, description)
        for area_id in coordinator.house.area_ids
        for description in ROOM_NUMBERS
    )


class RoomNumber(BetterHomeManagementEntity, NumberEntity):
    """One setting of a room."""

    entity_description: RoomNumberDescription

    def __init__(
        self,
        coordinator: BetterHomeManagementCoordinator,
        area_id: str,
        description: RoomNumberDescription,
    ) -> None:
        """Bind the setting to its room."""
        super().__init__(coordinator, area_id, translation_key=description.key)
        self.entity_description = description

    @property
    def native_value(self) -> float | None:
        """Return the setting; a target not set yet is unknown."""
        value = getattr(
            self.coordinator.room_control(self._area_id or ""),
            self.entity_description.field,
        )
        return None if value is None else float(value)

    async def async_set_native_value(self, value: float) -> None:
        """Change the setting; the room acts on it at once."""
        field = self.entity_description.field
        await self.coordinator.async_set_room(
            self._area_id or "", **{field: int(value) if field == "reaction" else value}
        )
