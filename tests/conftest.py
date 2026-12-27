"""Shared fixtures: an invented flat with three rooms and a hall."""

from __future__ import annotations

from typing import Any

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.better_home_management.const import (
    DOMAIN,
    STORAGE_KEY,
    STORAGE_VERSION,
)
from custom_components.better_home_management.model import migrate_v2, migrate_v3

WINDOW = "binary_sensor.kitchen_window"
FRONT_DOOR = "binary_sensor.front_door"
KITCHEN_DOOR = "binary_sensor.kitchen_door"
LIVING_DOOR = "binary_sensor.living_door"


def house_dict() -> dict[str, Any]:
    """The invented flat as the only floor of a house, drawn as walls."""
    house = migrate_v3(migrate_v2(house_v2_dict()))
    # The window counts at once, so a test need not wait for it.
    house["floors"][0]["openings"][0]["open_delay"] = 0
    return house


def house_v2_dict() -> dict[str, Any]:
    """The invented flat as a version 2 store held it: room outlines."""
    flat = flat_dict()
    enabled = flat.pop("enabled")
    return {"enabled": enabled, "floors": [{"id": "floor_1", **flat}]}


def flat_dict() -> dict[str, Any]:
    """Kitchen and living room off a hall; the bedroom off the living room.

    The kitchen and living room doors have a contact, the bedroom door has
    none. This is the shape a version 1 store held: one plan per house.
    """
    return {
        "enabled": True,
        "plan": {"width": 1000, "height": 700, "svg": None},
        "rooms": [
            {"area_id": "hall", "shape": [[0, 0], [200, 0], [200, 700], [0, 700]]},
            {
                "area_id": "kitchen",
                "shape": [[200, 0], [600, 0], [600, 300], [200, 300]],
                "temperature_entity_id": "sensor.kitchen_temperature",
            },
            {
                "area_id": "living",
                "shape": [[200, 300], [600, 300], [600, 700], [200, 700]],
            },
            {
                "area_id": "bedroom",
                "shape": [[600, 300], [1000, 300], [1000, 700], [600, 700]],
            },
        ],
        "doors": [
            {
                "id": "d_kitchen",
                "areas": ["hall", "kitchen"],
                "entity_id": KITCHEN_DOOR,
                "line": [[200, 100], [200, 180]],
            },
            {
                "id": "d_living",
                "areas": ["hall", "living"],
                "entity_id": LIVING_DOOR,
                "line": [[200, 400], [200, 480]],
            },
            {
                "id": "d_bedroom",
                "areas": ["living", "bedroom"],
                "entity_id": None,
                "line": [[600, 400], [600, 480]],
            },
        ],
        "openings": [
            {
                "id": "o_window",
                "area_id": "kitchen",
                "entity_id": WINDOW,
                "delay": 0,
                "line": [[300, 0], [400, 0]],
            },
            {
                "id": "o_front",
                "area_id": "hall",
                "entity_id": FRONT_DOOR,
                "delay": 60,
                "line": [[0, 300], [0, 380]],
            },
        ],
        "radiators": [
            {
                "id": "h_kitchen",
                "area_id": "kitchen",
                "entity_id": "climate.kitchen_radiator",
                "line": [[300, 290], [400, 290]],
            }
        ],
    }


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations: None) -> None:
    """Make the custom integration loadable in every test."""


@pytest.fixture
def areas(hass: HomeAssistant) -> None:
    """The areas the invented flat consists of."""
    registry = ar.async_get(hass)
    for area_id, name in (
        ("hall", "Hall"),
        ("kitchen", "Kitchen"),
        ("living", "Living"),
        ("bedroom", "Bedroom"),
    ):
        registry.async_create(name)
        assert registry.async_get_area(area_id) is not None


@pytest.fixture
def contacts(hass: HomeAssistant) -> None:
    """Every contact closed."""
    for entity_id in (WINDOW, FRONT_DOOR, KITCHEN_DOOR, LIVING_DOOR):
        hass.states.async_set(entity_id, "off")


@pytest.fixture
def mock_config_entry() -> MockConfigEntry:
    """The single entry."""
    return MockConfigEntry(
        domain=DOMAIN, title="Better Home Management", unique_id=DOMAIN, data={}
    )


@pytest.fixture
async def setup_entry(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mock_config_entry: MockConfigEntry,
    areas: None,
    contacts: None,
) -> MockConfigEntry:
    """The integration, set up with the invented flat."""
    hass_storage[STORAGE_KEY] = {
        "version": STORAGE_VERSION,
        "key": STORAGE_KEY,
        "data": house_dict(),
    }
    mock_config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    return mock_config_entry
