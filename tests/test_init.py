"""Setup, the entities, and how they follow the contacts."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from freezegun.api import FrozenDateTimeFactory
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import STATE_OFF, STATE_ON, STATE_UNAVAILABLE
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import label_registry as lr
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed,
)

from custom_components.better_home_management.const import (
    DOMAIN,
    LEGACY_STORAGE_KEY,
    PANEL_URL,
    STORAGE_KEY,
    STORAGE_VERSION,
)
from custom_components.better_home_management.diagnostics import (
    async_get_config_entry_diagnostics,
)
from custom_components.better_home_management.model import OUTSIDE

from .conftest import (
    FRONT_DOOR,
    KITCHEN_DOOR,
    LIVING_DOOR,
    WINDOW,
    flat_dict,
    house_dict,
    house_v2_dict,
)


def cold(hass: HomeAssistant, entry: MockConfigEntry, area: str) -> Any:
    entity_id = er.async_get(hass).async_get_entity_id(
        "binary_sensor", DOMAIN, f"{entry.entry_id}_{area}_cold"
    )
    assert entity_id is not None
    return hass.states.get(entity_id)


def switch_id(hass: HomeAssistant, entry: MockConfigEntry) -> str:
    entity_id = er.async_get(hass).async_get_entity_id(
        "switch", DOMAIN, f"{entry.entry_id}_active"
    )
    assert entity_id is not None
    return entity_id


async def test_setup_adds_a_sensor_per_room_and_the_panel(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    assert setup_entry.state is ConfigEntryState.LOADED
    for area in ("hall", "kitchen", "living", "bedroom"):
        assert cold(hass, setup_entry, area).state == STATE_OFF
    assert PANEL_URL in hass.data["frontend_panels"]
    entity = er.async_get(hass).async_get(cold(hass, setup_entry, "kitchen").entity_id)
    assert entity is not None
    assert entity.device_id is not None


async def test_the_sensors_follow_the_contacts(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()
    assert cold(hass, setup_entry, "kitchen").state == STATE_ON
    assert cold(hass, setup_entry, "hall").state == STATE_OFF

    hass.states.async_set(KITCHEN_DOOR, "on")
    hass.states.async_set(LIVING_DOOR, "on")
    await hass.async_block_till_done()
    living = cold(hass, setup_entry, "living")
    assert living.state == STATE_ON
    assert living.attributes["source"] == WINDOW
    assert living.attributes["path"] == ["kitchen", "hall", "living"]
    assert living.attributes["doors"] == [KITCHEN_DOOR, LIVING_DOOR]
    assert cold(hass, setup_entry, "hall").attributes["doors"] == [KITCHEN_DOOR]
    # The bedroom door has no contact, so it counts as closed.
    assert cold(hass, setup_entry, "bedroom").state == STATE_OFF


async def test_a_cold_room_says_it_is_where_the_cold_comes_from(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    house = house_dict()
    next(r for r in house["floors"][0]["rooms"] if r["area_id"] == "hall")["cold"] = (
        True
    )
    await setup_entry.runtime_data.async_save(house)
    hass.states.async_set(KITCHEN_DOOR, "on")
    await hass.async_block_till_done()
    kitchen = cold(hass, setup_entry, "kitchen")
    assert kitchen.state == STATE_ON
    assert kitchen.attributes["source"] is None
    assert kitchen.attributes["cold_room"] == "hall"
    assert kitchen.attributes["path"] == ["hall", "kitchen"]
    assert cold(hass, setup_entry, "hall").state == STATE_ON
    assert cold(hass, setup_entry, "living").state == STATE_OFF


async def test_cold_from_outside_names_the_door_it_came_in_through(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    house = house_dict()
    house["floors"][0]["doors"][0]["areas"] = ["kitchen", OUTSIDE]
    await setup_entry.runtime_data.async_save(house)
    hass.states.async_set(KITCHEN_DOOR, "on")
    await hass.async_block_till_done()
    kitchen = cold(hass, setup_entry, "kitchen")
    assert kitchen.state == STATE_ON
    assert kitchen.attributes["source"] == KITCHEN_DOOR
    assert kitchen.attributes["cold_room"] is None
    assert kitchen.attributes["path"] == ["kitchen"]
    assert kitchen.attributes["doors"] == [KITCHEN_DOOR]


async def test_a_unit_marked_cold_takes_its_label_from_the_area_registry(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    label = lr.async_get(hass).async_create("Halls")
    ar.async_get(hass).async_update("hall", labels={label.label_id})
    house = house_dict()
    house["units"] = [{"label_id": label.label_id, "cold": True}]
    await setup_entry.runtime_data.async_save(house)
    await hass.async_block_till_done()
    assert cold(hass, setup_entry, "hall").state == STATE_ON
    assert cold(hass, setup_entry, "kitchen").state == STATE_OFF


async def test_a_contact_in_an_unknown_state_counts_as_closed(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    hass.states.async_set(WINDOW, "on")
    hass.states.async_set(KITCHEN_DOOR, "unknown")
    await hass.async_block_till_done()
    assert cold(hass, setup_entry, "kitchen").state == STATE_ON
    assert cold(hass, setup_entry, "hall").state == STATE_OFF


async def test_the_front_door_counts_after_its_delay_exactly(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    hass.states.async_set(FRONT_DOOR, "on")
    await hass.async_block_till_done()
    assert cold(hass, setup_entry, "hall").state == STATE_OFF

    freezer.tick(timedelta(seconds=61))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert cold(hass, setup_entry, "hall").state == STATE_ON


async def test_a_deleted_area_makes_its_sensor_unavailable(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    ar.async_get(hass).async_delete("bedroom")
    await hass.async_block_till_done()
    assert cold(hass, setup_entry, "bedroom").state == STATE_UNAVAILABLE


async def test_the_switch_turns_the_calculation_off_and_on(
    hass: HomeAssistant, setup_entry: MockConfigEntry, hass_storage: dict[str, Any]
) -> None:
    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()
    switch = switch_id(hass, setup_entry)

    await hass.services.async_call(
        "switch", "turn_off", {"entity_id": switch}, blocking=True
    )
    await hass.async_block_till_done()
    assert hass.states.get(switch).state == STATE_OFF
    assert cold(hass, setup_entry, "kitchen").state == STATE_OFF
    assert hass_storage[STORAGE_KEY]["data"]["enabled"] is False

    await hass.services.async_call(
        "switch", "turn_on", {"entity_id": switch}, blocking=True
    )
    await hass.async_block_till_done()
    assert cold(hass, setup_entry, "kitchen").state == STATE_ON


async def test_a_store_that_no_longer_validates_is_retried_not_replaced(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mock_config_entry: MockConfigEntry,
    areas: None,
) -> None:
    broken = house_dict()
    broken["floors"][0]["doors"][0]["areas"] = ["hall"]
    hass_storage[STORAGE_KEY] = {
        "version": STORAGE_VERSION,
        "key": STORAGE_KEY,
        "data": broken,
    }
    mock_config_entry.add_to_hass(hass)
    await hass.config_entries.async_setup(mock_config_entry.entry_id)
    assert mock_config_entry.state is ConfigEntryState.SETUP_RETRY
    assert hass_storage[STORAGE_KEY]["data"] == broken


async def test_the_house_stored_under_the_old_name_is_taken_over_once(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mock_config_entry: MockConfigEntry,
    areas: None,
    contacts: None,
) -> None:
    hass_storage[LEGACY_STORAGE_KEY] = {
        "version": STORAGE_VERSION,
        "key": LEGACY_STORAGE_KEY,
        "data": house_dict(),
    }
    mock_config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    assert mock_config_entry.runtime_data.house.rooms
    assert hass_storage[STORAGE_KEY]["data"]["floors"]
    assert LEGACY_STORAGE_KEY not in hass_storage


async def test_unload_removes_the_panel_and_stops_watching(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert setup_entry.state is ConfigEntryState.NOT_LOADED
    assert PANEL_URL not in hass.data["frontend_panels"]
    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()


async def test_diagnostics_never_carry_ids_or_the_plan(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()
    diagnostics = await async_get_config_entry_diagnostics(hass, setup_entry)
    text = str(diagnostics)
    for secret in ("kitchen", "hall", WINDOW, KITCHEN_DOOR):
        assert secret not in text
    assert diagnostics["house"]["floors"][0]["rooms"][0]["point"] == "**REDACTED**"
    assert diagnostics["result"]["affected"]


async def test_a_room_taken_off_the_plan_takes_its_device(
    hass: HomeAssistant, setup_entry: MockConfigEntry, hass_storage: dict[str, Any]
) -> None:
    from homeassistant.helpers import device_registry as dr

    from custom_components.better_home_management import (
        async_remove_config_entry_device,
    )

    registry = dr.async_get(hass)
    bedroom_id = (DOMAIN, f"{setup_entry.entry_id}_bedroom")

    def bedroom() -> dr.DeviceEntry | None:
        return next(
            (
                d
                for d in dr.async_entries_for_config_entry(
                    registry, setup_entry.entry_id
                )
                if bedroom_id in d.identifiers
            ),
            None,
        )

    device = bedroom()
    assert device is not None
    assert not await async_remove_config_entry_device(hass, setup_entry, device)

    house = house_dict()
    house["floors"][0]["rooms"] = house["floors"][0]["rooms"][:3]
    house["floors"][0]["doors"] = house["floors"][0]["doors"][:2]
    await setup_entry.runtime_data.async_save(house)
    await hass.async_block_till_done()
    assert bedroom() is None
    assert await async_remove_config_entry_device(hass, setup_entry, device)


async def test_rooms_read_their_sensor_and_heating_and_report_what_is_missing(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    coordinator = setup_entry.runtime_data
    temps = coordinator.data.temperatures
    assert temps["kitchen"].value is None
    missing = {
        p.object_id for p in coordinator.data.problems if p.kind == "missing_entity"
    }
    assert {"kitchen", "h_kitchen"} <= missing

    hass.states.async_set(
        "climate.kitchen_radiator",
        "heat",
        {"hvac_modes": ["off", "heat"], "current_temperature": 21.0},
    )
    hass.states.async_set("sensor.kitchen_temperature", "22.5")
    await hass.async_block_till_done()
    coordinator._async_recalculate()
    kitchen = coordinator.data.temperatures["kitchen"]
    assert kitchen.value == 22.5
    assert kitchen.heaters == ("climate.kitchen_radiator",)
    thermostat = coordinator.data.thermostats["climate.kitchen_radiator"]
    assert (thermostat.target, thermostat.heating, thermostat.off) == (
        None,
        False,
        False,
    )

    # How it is set and whether it heats comes with every state change.
    hass.states.async_set(
        "climate.kitchen_radiator",
        "heat",
        {
            "hvac_modes": ["off", "heat"],
            "current_temperature": 21.0,
            "temperature": 22.0,
            "hvac_action": "heating",
        },
    )
    await hass.async_block_till_done()
    thermostat = coordinator.data.thermostats["climate.kitchen_radiator"]
    assert (thermostat.target, thermostat.heating) == (22.0, True)
    # The kitchen radiator is driven by the kitchen's one thermostat.
    assert coordinator.data.radiators == {"h_kitchen": "climate.kitchen_radiator"}

    # The sensor is watched: a new value is picked up without anything else.
    hass.states.async_set("sensor.kitchen_temperature", "19")
    await hass.async_block_till_done()
    assert coordinator.data.temperatures["kitchen"].value == 19.0

    # Without the sensor the thermostat's own reading counts.
    hass.states.async_set("sensor.kitchen_temperature", "unavailable")
    await hass.async_block_till_done()
    assert coordinator.data.temperatures["kitchen"].value == 21.0


async def test_a_room_thermostat_on_the_wall_measures_and_never_heats(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    coordinator = setup_entry.runtime_data
    entities = er.async_get(hass)
    for unique_id, entity_id in (
        ("rt", "climate.living_rt"),
        ("hk", "climate.living_hk"),
    ):
        entry = entities.async_get_or_create(
            "climate", "test", unique_id, suggested_object_id=entity_id[8:]
        )
        entities.async_update_entity(entry.entity_id, area_id="living")
    modes = {"hvac_modes": ["off", "heat"]}
    hass.states.async_set(
        "climate.living_rt", "heat", {**modes, "current_temperature": 20.5}
    )
    hass.states.async_set(
        "climate.living_hk", "heat", {**modes, "current_temperature": 25.0}
    )
    coordinator._async_recalculate()
    # Not drawn: thermostats of the area alone heat nothing on the plan.
    assert coordinator.data.temperatures["living"].heaters == ()

    house = house_dict()
    house["floors"][0]["room_thermostats"] = [
        {
            "id": "t_living",
            "area_id": "living",
            "entity_id": "climate.living_rt",
            "line": [[300, 500], [306, 500]],
        },
        {"id": "t_gone", "area_id": "bedroom", "entity_id": "climate.gone"},
    ]
    house["floors"][0]["radiators"].append(
        {"id": "h_living", "area_id": "living", "entity_id": "climate.living_hk"}
    )
    await coordinator.async_save(house)
    await hass.async_block_till_done()
    living = coordinator.data.temperatures["living"]
    assert living.heaters == ("climate.living_hk",)
    assert living.value == 20.5
    assert living.source == "climate.living_rt"
    missing = {
        p.object_id for p in coordinator.data.problems if p.kind == "missing_entity"
    }
    assert "t_gone" in missing
    assert "t_living" not in missing

    # It is watched like any room sensor.
    hass.states.async_set(
        "climate.living_rt", "heat", {**modes, "current_temperature": 19.0}
    )
    await hass.async_block_till_done()
    assert coordinator.data.temperatures["living"].value == 19.0


async def test_a_room_device_is_named_after_its_area(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    from homeassistant.helpers import device_registry as dr

    registry = dr.async_get(hass)
    kitchen_id = (DOMAIN, f"{setup_entry.entry_id}_kitchen")

    def name() -> str | None:
        return next(
            (
                d.name
                for d in dr.async_entries_for_config_entry(
                    registry, setup_entry.entry_id
                )
                if kitchen_id in d.identifiers
            ),
            None,
        )

    assert name() == "Kitchen Better Home Management"
    ar.async_get(hass).async_update("kitchen", name="Cooking")
    await hass.async_block_till_done()
    assert name() == "Cooking Better Home Management"


async def test_a_version_1_store_loads_as_the_first_floor(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mock_config_entry: MockConfigEntry,
    areas: None,
    contacts: None,
) -> None:
    hass_storage[STORAGE_KEY] = {"version": 1, "key": STORAGE_KEY, "data": flat_dict()}
    mock_config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    house = mock_config_entry.runtime_data.house
    assert [floor.id for floor in house.floors] == ["floor_1"]
    assert house.area_ids == ["hall", "kitchen", "living", "bedroom"]
    assert cold(hass, mock_config_entry, "bedroom").state == STATE_OFF


async def test_a_version_2_store_loads_with_its_outlines_as_walls(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    mock_config_entry: MockConfigEntry,
    areas: None,
    contacts: None,
) -> None:
    hass_storage[STORAGE_KEY] = {
        "version": 2,
        "key": STORAGE_KEY,
        "data": house_v2_dict(),
    }
    mock_config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    house = mock_config_entry.runtime_data.house
    assert house.floors[0].walls
    assert all(room.point for room in house.rooms)
    assert cold(hass, mock_config_entry, "bedroom").state == STATE_OFF


async def test_a_window_waits_to_open_and_to_shut(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    house = house_dict()
    house["floors"][0]["openings"][0] |= {"open_delay": 10, "close_delay": 20}
    await setup_entry.runtime_data.async_save(house)

    async def after(seconds: int) -> str:
        freezer.tick(timedelta(seconds=seconds))
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
        return cold(hass, setup_entry, "kitchen").state

    hass.states.async_set(WINDOW, "on")
    assert await after(5) == STATE_OFF
    assert await after(6) == STATE_ON
    hass.states.async_set(WINDOW, "off")
    assert await after(10) == STATE_ON
    assert await after(11) == STATE_OFF
