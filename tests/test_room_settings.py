"""A room's settings from outside: its entities, the thermostats, the sensor."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from freezegun.api import FrozenDateTimeFactory
from homeassistant.config_entries import ConfigEntryDisabler
from homeassistant.const import STATE_UNKNOWN
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import label_registry as lr
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed,
    async_mock_service,
)

from custom_components.better_home_management.const import DOMAIN, STORAGE_KEY
from custom_components.better_home_management.control import FROST, GRACE
from custom_components.better_home_management.remote_temperature import AGAIN, REPEAT

from .conftest import KITCHEN_DOOR, WINDOW, house_dict

HEATER = "climate.kitchen_radiator"


def set_point(hass: HomeAssistant, entry: MockConfigEntry, area: str) -> Any:
    entity_id = er.async_get(hass).async_get_entity_id(
        "sensor", DOMAIN, f"{entry.entry_id}_{area}_set_point"
    )
    assert entity_id is not None
    return hass.states.get(entity_id)


def heater(hass: HomeAssistant, temperature: float, **attrs: Any) -> None:
    hass.states.async_set(
        HEATER,
        "heat",
        {
            "hvac_modes": ["off", "heat"],
            "current_temperature": 20.0,
            "temperature": temperature,
            "min_temp": 5,
            "max_temp": 30,
            **attrs,
        },
    )


def room_entity(
    hass: HomeAssistant, entry: MockConfigEntry, platform: str, area: str, key: str
) -> str:
    entity_id = er.async_get(hass).async_get_entity_id(
        platform, DOMAIN, f"{entry.entry_id}_{area}_{key}"
    )
    assert entity_id is not None
    return entity_id


async def set_room(
    hass: HomeAssistant, entry: MockConfigEntry, area: str, key: str, value: float
) -> None:
    await hass.services.async_call(
        "number",
        "set_value",
        {"entity_id": room_entity(hass, entry, "number", area, key), "value": value},
        blocking=True,
    )
    await hass.async_block_till_done()


async def steer(
    hass: HomeAssistant, entry: MockConfigEntry, area: str, on: bool
) -> None:
    await hass.services.async_call(
        "switch",
        "turn_on" if on else "turn_off",
        {"entity_id": room_entity(hass, entry, "switch", area, "steering")},
        blocking=True,
    )
    await hass.async_block_till_done()


async def test_a_room_set_from_outside_gets_its_target_cold_first_then_a_hand(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    calls = async_mock_service(hass, "climate", "set_temperature")
    heater(hass, 18)
    await hass.async_block_till_done()
    assert set_point(hass, setup_entry, "kitchen").state == STATE_UNKNOWN

    await set_room(hass, setup_entry, "kitchen", "target", 21)
    assert calls[-1].data == {"entity_id": HEATER, "temperature": 21}
    sensor = set_point(hass, setup_entry, "kitchen")
    assert (sensor.state, sensor.attributes["reason"]) == ("21.0", "target")
    assert sensor.attributes["target"] == 21
    heater(hass, 21)

    # The window opens: down to the frost protection, back once it shuts.
    freezer.tick(GRACE)
    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()
    assert calls[-1].data["temperature"] == FROST
    assert set_point(hass, setup_entry, "kitchen").attributes["reason"] == "window_open"
    heater(hass, FROST)
    freezer.tick(GRACE)
    hass.states.async_set(WINDOW, "off")
    await hass.async_block_till_done()
    assert calls[-1].data["temperature"] == 21
    heater(hass, 21)

    # Turned by hand: it holds, and is not sent back.
    freezer.tick(GRACE)
    sent = len(calls)
    heater(hass, 23.5)
    await hass.async_block_till_done()
    sensor = set_point(hass, setup_entry, "kitchen")
    assert (sensor.state, sensor.attributes["reason"]) == ("23.5", "by_hand")
    assert len(calls) == sent

    # A new target ends the hand's value.
    await set_room(hass, setup_entry, "kitchen", "target", 20)
    assert calls[-1].data["temperature"] == 20
    assert set_point(hass, setup_entry, "kitchen").attributes["reason"] == "target"

    # Steering off: nothing is set any more, the target is kept.
    await steer(hass, setup_entry, "kitchen", False)
    assert set_point(hass, setup_entry, "kitchen").state == STATE_UNKNOWN
    target = room_entity(hass, setup_entry, "number", "kitchen", "target")
    assert hass.states.get(target).state == "20.0"
    await steer(hass, setup_entry, "kitchen", True)
    assert set_point(hass, setup_entry, "kitchen").state == "20.0"


async def test_a_thermostat_with_a_range_gets_its_heating_end(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    calls = async_mock_service(hass, "climate", "set_temperature")
    heater(hass, None, target_temp_low=16, target_temp_high=20)  # type: ignore[arg-type]
    await set_room(hass, setup_entry, "kitchen", "target", 22)
    assert calls[-1].data == {
        "entity_id": HEATER,
        "target_temp_low": 22,
        "target_temp_high": 22,
    }


async def test_a_thermostat_that_refuses_is_logged(
    hass: HomeAssistant, setup_entry: MockConfigEntry, caplog: pytest.LogCaptureFixture
) -> None:
    async def refuse(call: ServiceCall) -> None:
        raise HomeAssistantError("offline")

    hass.services.async_register("climate", "set_temperature", refuse)
    heater(hass, 18)
    await set_room(hass, setup_entry, "kitchen", "target", 21)
    assert f"Could not set {HEATER} to 21.0 °C: offline" in caplog.text


async def test_a_cold_room_turns_down_the_room_it_opens_into_but_not_itself(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    calls = async_mock_service(hass, "climate", "set_temperature")
    heater(hass, 21)
    await hass.async_block_till_done()
    house = house_dict()
    rooms = {r["area_id"]: r for r in house["floors"][0]["rooms"]}
    rooms["kitchen"]["cold"] = True
    await setup_entry.runtime_data.async_save(house)
    await set_room(hass, setup_entry, "kitchen", "target", 21)
    # Marked cold itself: its own heating is left to its target.
    assert set_point(hass, setup_entry, "kitchen").attributes["reason"] == "target"

    # The hall is the cold one: an open door to it turns the kitchen down.
    rooms["kitchen"]["cold"] = False
    rooms["hall"]["cold"] = True
    await setup_entry.runtime_data.async_save(house)
    freezer.tick(GRACE)
    hass.states.async_set(KITCHEN_DOOR, "on")
    await hass.async_block_till_done()
    assert (
        set_point(hass, setup_entry, "kitchen").attributes["reason"]
        == "cold_through_doors"
    )
    assert calls[-1].data["temperature"] == FROST


async def test_frost_protection_and_reaction_time_are_the_rooms(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    calls = async_mock_service(hass, "climate", "set_temperature")
    heater(hass, 21)
    await set_room(hass, setup_entry, "kitchen", "target", 21)
    await set_room(hass, setup_entry, "kitchen", "frost", 12)
    await set_room(hass, setup_entry, "kitchen", "reaction", 60)
    sent = len(calls)
    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()
    # Not before the cold has lasted the reaction time.
    assert len(calls) == sent
    freezer.tick(60)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert calls[-1].data["temperature"] == 12
    assert set_point(hass, setup_entry, "kitchen").state == "12.0"


async def test_the_target_outlasts_a_restart(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    setup_entry: MockConfigEntry,
) -> None:
    async_mock_service(hass, "climate", "set_temperature")
    heater(hass, 18)
    await set_room(hass, setup_entry, "kitchen", "target", 21)
    kept = hass_storage[f"{STORAGE_KEY}.control"]["data"]
    assert kept["kitchen"]["target"] == 21
    # A broken entry next to it is dropped, not fatal.
    kept["hall"] = {"target": "warm"}
    await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert set_point(hass, setup_entry, "kitchen").attributes["target"] == 21
    assert set_point(hass, setup_entry, "hall").state == STATE_UNKNOWN


async def test_nothing_is_set_while_the_house_is_switched_off(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    calls = async_mock_service(hass, "climate", "set_temperature")
    heater(hass, 18)
    await setup_entry.runtime_data.async_set_enabled(False)
    await set_room(hass, setup_entry, "kitchen", "target", 21)
    assert calls == []
    assert set_point(hass, setup_entry, "kitchen").state == STATE_UNKNOWN


async def test_a_cold_spell_seen_while_not_steered_does_not_skip_the_reaction_time(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    calls = async_mock_service(hass, "climate", "set_temperature")
    heater(hass, 21)
    await set_room(hass, setup_entry, "kitchen", "target", 21)
    await set_room(hass, setup_entry, "kitchen", "reaction", 60)
    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()
    await steer(hass, setup_entry, "kitchen", False)
    hass.states.async_set(WINDOW, "off")
    await hass.async_block_till_done()
    freezer.tick(600)
    await steer(hass, setup_entry, "kitchen", True)
    sent = len(calls)
    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()
    # The new cold waits again; nothing goes down at once.
    assert len(calls) == sent
    assert setup_entry.runtime_data.room_control("kitchen").cold_since is not None


async def test_the_thermostat_on_the_wall_shows_the_rooms_target(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    calls = async_mock_service(hass, "climate", "set_temperature")
    wall = "climate.kitchen_wall"

    def on_wall(low: float) -> None:
        hass.states.async_set(
            wall,
            "heat",
            {"current_temperature": 20, "target_temp_low": low, "target_temp_high": 23},
        )

    def sent() -> list[dict[str, Any]]:
        data = sorted((dict(c.data) for c in calls), key=lambda d: d["entity_id"])
        calls.clear()
        return data

    heater(hass, 16)
    on_wall(16)
    coordinator = setup_entry.runtime_data
    house = house_dict()
    house["floors"][0]["room_thermostats"] = [
        {"id": "t_kitchen", "area_id": "kitchen", "entity_id": wall}
    ]
    await coordinator.async_save(house)
    await hass.async_block_till_done()
    assert coordinator.data.temperatures["kitchen"].heaters == (HEATER,)
    assert sent() == []

    # A new target reaches the wall together with the radiator, at once.
    await set_room(hass, setup_entry, "kitchen", "target", 21)
    assert sent() == [
        {"entity_id": HEATER, "temperature": 21},
        {"entity_id": wall, "target_temp_low": 21, "target_temp_high": 23},
    ]
    heater(hass, 21)
    on_wall(21)
    await hass.async_block_till_done()
    assert sent() == []


async def test_a_hand_on_the_wall_thermostat_holds_for_the_room(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
) -> None:
    calls = async_mock_service(hass, "climate", "set_temperature")
    wall = "climate.kitchen_wall"
    house = house_dict()
    house["floors"][0]["room_thermostats"] = [
        {"id": "t_kitchen", "area_id": "kitchen", "entity_id": wall}
    ]
    # Measured by a sensor of its own, the room still watches its wall.
    hass.states.async_set("sensor.kitchen_temperature", "19")
    kitchen = next(r for r in house["floors"][0]["rooms"] if r["area_id"] == "kitchen")
    kitchen["temperature_entity_id"] = "sensor.kitchen_temperature"
    heater(hass, 21)
    hass.states.async_set(wall, "heat", {"temperature": 21})
    await setup_entry.runtime_data.async_save(house)
    await set_room(hass, setup_entry, "kitchen", "target", 21)
    freezer.tick(GRACE)
    hass.states.async_set(wall, "heat", {"temperature": 19})
    await hass.async_block_till_done()
    assert [dict(c.data) for c in calls] == [{"entity_id": HEATER, "temperature": 19}]
    assert set_point(hass, setup_entry, "kitchen").attributes["reason"] == "by_hand"


async def test_a_room_turned_up_in_the_cold_is_marked_and_its_unit_can_block_it(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    calls = async_mock_service(hass, "climate", "set_temperature")
    heater(hass, 21)
    coordinator = setup_entry.runtime_data

    def marked() -> set[tuple[str, str]]:
        return {
            (str(p.kind), p.object_id)
            for p in coordinator.data.problems
            if p.kind.startswith("heated")
        }

    await set_room(hass, setup_entry, "kitchen", "target", 21)
    freezer.tick(GRACE)
    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()
    heater(hass, FROST)
    await hass.async_block_till_done()
    assert marked() == set()

    freezer.tick(GRACE)
    heater(hass, 23)
    await hass.async_block_till_done()
    assert marked() == {("heated_window_open", "kitchen")}
    assert set_point(hass, setup_entry, "kitchen").state == "23.0"

    # The unit the room is in decides, not the room.
    label = lr.async_get(hass).async_create("Flat").label_id
    ar.async_get(hass).async_update("kitchen", labels={label})
    house = house_dict()
    house["units"] = [{"label_id": label, "hand_in_cold": "blocked"}]
    await coordinator.async_save(house)
    await hass.async_block_till_done()
    assert marked() == set()
    assert calls[-1].data["temperature"] == FROST

    # In no unit, its own setting holds.
    house["units"] = []
    for room in house["floors"][0]["rooms"]:
        if room["area_id"] == "kitchen":
            room["hand_in_cold"] = "blocked"
    await coordinator.async_save(house)
    freezer.tick(GRACE)
    heater(hass, FROST)
    await hass.async_block_till_done()
    freezer.tick(GRACE)
    heater(hass, 24)
    await hass.async_block_till_done()
    assert marked() == set()
    assert calls[-1].data["temperature"] == FROST


async def test_heating_in_the_cold_outlasts_a_contact_dropping_out_and_a_reload(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    async_mock_service(hass, "climate", "set_temperature")
    heater(hass, 21)
    await set_room(hass, setup_entry, "kitchen", "target", 21)
    freezer.tick(GRACE)

    async def window(state: str) -> str:
        hass.states.async_set(WINDOW, state)
        await hass.async_block_till_done()
        freezer.tick(GRACE)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
        return str(set_point(hass, setup_entry, "kitchen").state)

    assert await window("on") == str(FROST)
    heater(hass, FROST)
    await hass.async_block_till_done()
    freezer.tick(GRACE)
    heater(hass, 23)
    await hass.async_block_till_done()
    assert await window("unavailable") == "23.0"
    assert await window("on") == "23.0"

    # Not steered for a while, and loaded again with the contact not there yet.
    await steer(hass, setup_entry, "kitchen", False)
    await steer(hass, setup_entry, "kitchen", True)
    assert set_point(hass, setup_entry, "kitchen").state == "23.0"
    hass.states.async_set(WINDOW, "unavailable")
    await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert await window("on") == "23.0"

    # Reported shut, the next opening turns the room down again.
    assert await window("off") == "23.0"
    assert await window("on") == str(FROST)


SWITCH = "switch.kitchen_window_detection"


async def told(
    hass: HomeAssistant, entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> list[tuple[str, Any]]:
    """Steer the kitchen at 21, its thermostat with a window switch."""
    done: list[tuple[str, Any]] = []

    async def took(call: ServiceCall) -> None:
        done.append((call.service, call.data.get("temperature")))
        if call.data["entity_id"] == SWITCH:
            hass.states.async_set(SWITCH, call.service.removeprefix("turn_"))

    hass.services.async_register("climate", "set_temperature", took)
    hass.services.async_register("switch", "turn_on", took)
    hass.services.async_register("switch", "turn_off", took)
    hass.states.async_set(SWITCH, "off")
    heater(hass, 21)
    house = house_dict()
    house["floors"][0]["radiators"][0]["window_entity_id"] = SWITCH
    await entry.runtime_data.async_save(house)
    await set_room(hass, entry, "kitchen", "target", 21)
    freezer.tick(GRACE)
    done.clear()
    return done


async def window(hass: HomeAssistant, state: str) -> None:
    hass.states.async_set(WINDOW, state)
    await hass.async_block_till_done()


async def test_a_thermostats_window_switch_follows_the_room(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
    caplog: pytest.LogCaptureFixture,
) -> None:
    done = await told(hass, setup_entry, freezer)
    await window(hass, "on")
    assert done == [("set_temperature", FROST), ("turn_on", None)]
    heater(hass, 8)
    await hass.async_block_till_done()
    assert set_point(hass, setup_entry, "kitchen").attributes["reason"] == "window_open"

    done.clear()
    freezer.tick(GRACE)
    await window(hass, "off")
    assert done[:2] == [("turn_off", None), ("set_temperature", 21)]

    async def refuse(call: ServiceCall) -> None:
        raise HomeAssistantError("offline")

    hass.services.async_register("switch", "turn_on", refuse)
    heater(hass, 21)
    freezer.tick(GRACE)
    await window(hass, "on")
    assert f"Could not turn on {SWITCH}: offline" in caplog.text


async def test_a_window_switch_nobody_names_any_more_is_turned_off(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    done = await told(hass, setup_entry, freezer)
    await window(hass, "on")
    # It cannot be reached when the choice is taken back: told again later.
    hass.states.async_set(SWITCH, "unavailable")

    async def lost(call: ServiceCall) -> None:
        raise HomeAssistantError("offline")

    hass.services.async_register("switch", "turn_off", lost)
    await setup_entry.runtime_data.async_save(house_dict())
    await hass.async_block_till_done()
    hass.states.async_set(SWITCH, "on")

    async def off(call: ServiceCall) -> None:
        done.append((call.service, None))
        hass.states.async_set(SWITCH, "off")

    hass.services.async_register("switch", "turn_off", off)
    done.clear()
    freezer.tick(GRACE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert ("turn_off", None) in done
    control = setup_entry.runtime_data.controls["kitchen"]
    freezer.tick(GRACE)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    control = setup_entry.runtime_data.controls["kitchen"]
    assert not control.flags


async def test_a_window_switch_goes_off_when_the_room_is_steered_no_longer(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    done = await told(hass, setup_entry, freezer)
    await window(hass, "on")
    done.clear()
    await setup_entry.runtime_data.async_set_room("kitchen", steering=False)
    await hass.async_block_till_done()
    assert done == [("turn_off", None)]


@pytest.mark.parametrize("how", ["disable", "remove", "reload"])
async def test_a_window_switch_goes_off_with_the_integration_but_not_on_a_reload(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
    how: str,
) -> None:
    done = await told(hass, setup_entry, freezer)
    await window(hass, "on")
    heater(hass, 8)
    await hass.async_block_till_done()
    done.clear()
    entries = hass.config_entries
    if how == "disable":
        await entries.async_set_disabled_by(
            setup_entry.entry_id, ConfigEntryDisabler.USER
        )
    elif how == "remove":
        await entries.async_remove(setup_entry.entry_id)
    else:
        await entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert done == ([] if how == "reload" else [("turn_off", None)])


async def test_a_window_shut_while_the_thermostat_is_being_set_leaves_the_switch_off(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    done = await told(hass, setup_entry, freezer)
    slow = asyncio.Event()

    async def sleepy(call: ServiceCall) -> None:
        done.append((call.service, call.data["temperature"]))
        await slow.wait()

    hass.services.async_register("climate", "set_temperature", sleepy)
    hass.states.async_set(WINDOW, "on")
    await asyncio.sleep(0)
    hass.states.async_set(WINDOW, "off")
    await asyncio.sleep(0)
    slow.set()
    await hass.async_block_till_done()
    assert ("turn_on", None) not in done
    assert done[-1] == ("set_temperature", 21)
    assert hass.states.get(SWITCH).state == "off"  # type: ignore[union-attr]


NUMBER = "number.kitchen_radiator_input"
WALL = "climate.kitchen_wall"


def wall(hass: HomeAssistant, measures: float | None) -> None:
    hass.states.async_set(
        WALL,
        "heat" if measures is not None else "unavailable",
        {"current_temperature": measures, "temperature": 21},
    )


async def takes_temperature(
    hass: HomeAssistant, entry: MockConfigEntry, sensor: str = WALL
) -> list[float]:
    """Give the kitchen's thermostat an input for what the sensor measures."""
    source = MockConfigEntry(domain="mqtt")
    source.add_to_hass(hass)
    registry = er.async_get(hass)
    for name, mine in (("radiator", HEATER), ("wall", WALL)):
        device = dr.async_get(hass).async_get_or_create(
            config_entry_id=source.entry_id, identifiers={("mqtt", name)}
        )
        ids = [("climate", f"{name}_climate_zigbee2mqtt", mine)]
        if mine == HEATER:
            ids.append(("number", "0x1_remote_temperature_zigbee2mqtt", NUMBER))
            ids.append(("sensor", "0x1_local_temperature", "sensor.radiator_own"))
        for domain, unique_id, entity_id in ids:
            hass.states.async_remove(entity_id)
            registry.async_get_or_create(
                domain,
                "mqtt",
                unique_id,
                suggested_object_id=entity_id.split(".")[1],
                device_id=device.id,
            )
    sent: list[float] = []

    async def took(call: ServiceCall) -> None:
        assert call.data["entity_id"] == NUMBER
        sent.append(call.data["value"])

    hass.services.async_register("number", "set_value", took)
    heater(hass, 21, current_temperature=24.8)
    hass.states.async_set("sensor.radiator_own", "24.8")
    wall(hass, 22.9)
    hass.states.async_set(NUMBER, "unknown", {"min": 0, "max": 35, "step": 0.2})
    house = house_dict()
    room = next(r for r in house["floors"][0]["rooms"] if r["area_id"] == "kitchen")
    room["temperature_entity_id"] = sensor
    await entry.runtime_data.async_save(house)
    await hass.async_block_till_done()
    return sent


async def test_a_radiators_thermostat_is_told_what_the_room_measures(
    hass: HomeAssistant, setup_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    sent = await takes_temperature(hass, setup_entry)
    assert sent == [22.9]
    heater(hass, 21, current_temperature=22.8)
    await hass.async_block_till_done()
    assert len(sent) == 1

    # With every change, and again before the thermostat gives it up.
    wall(hass, 23.4)
    await hass.async_block_till_done()
    assert sent[-1] == 23.4
    heater(hass, 21, current_temperature=23.4)
    await hass.async_block_till_done()
    freezer.tick(REPEAT)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert len(sent) == 3

    # The room's thermostat drops out: its radiator is not told its own reading.
    wall(hass, None)
    freezer.tick(REPEAT)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert len(sent) == 3
    wall(hass, 23.4)
    await hass.async_block_till_done()
    assert len(sent) == 4

    # Out of reach nothing is sent; back again it is told at once.
    hass.states.async_set(NUMBER, "unavailable")
    wall(hass, 20)
    await hass.async_block_till_done()
    assert len(sent) == 4
    hass.states.async_set(NUMBER, "23.4", {"min": 0, "max": 35, "step": 0.2})
    await hass.async_block_till_done()
    assert sent[4:] == [20]


async def test_a_thermostat_that_does_not_take_the_temperature_is_marked(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
    caplog: pytest.LogCaptureFixture,
) -> None:
    sent = await takes_temperature(hass, setup_entry)

    def marked() -> set[str]:
        return {
            p.object_id
            for p in setup_entry.runtime_data.data.problems
            if p.kind == "room_temperature_refused"
        }

    for _ in range(5):
        freezer.tick(AGAIN)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
    assert len(sent) == 6
    assert not marked()

    async def lost(call: ServiceCall) -> None:
        raise HomeAssistantError("offline")

    hass.services.async_register("number", "set_value", lost)
    freezer.tick(AGAIN)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert marked() == {"h_kitchen"}
    assert f"Could not set {NUMBER} to 22.9 °C: offline" in caplog.text
    heater(hass, 21, current_temperature=22.9)
    await hass.async_block_till_done()
    assert not marked()
    # A change that is lost counts as not taken, however small.
    wall(hass, 23.2)
    for _ in range(7):
        await hass.async_block_till_done()
        freezer.tick(AGAIN)
        async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert marked() == {"h_kitchen"}


async def test_a_thermostat_is_not_told_its_own_reading(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    assert await takes_temperature(hass, setup_entry, "sensor.radiator_own") == []
