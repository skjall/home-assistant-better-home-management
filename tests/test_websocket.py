"""What the panel talks to."""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.better_home_heating.const import DOMAIN, STORAGE_KEY

from .conftest import KITCHEN_DOOR, WINDOW, house_dict

SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
    '<script>x</script><rect width="1" height="1"/></svg>'
)


async def test_get_returns_the_house(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/get"})
    msg = await client.receive_json()
    assert msg["success"]
    assert [r["area_id"] for r in msg["result"]["floors"][0]["rooms"]] == [
        "hall",
        "kitchen",
        "living",
        "bedroom",
    ]


async def test_subscribe_sends_the_result_now_and_on_change(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    assert (await client.receive_json())["success"]
    first = await client.receive_json()
    assert first["event"]["affected"] == {}

    hass.states.async_set(WINDOW, "on")
    await hass.async_block_till_done()
    event = await client.receive_json()
    assert event["event"]["affected"]["kitchen"]["source"] == "o_window"


async def test_save_stores_cleans_and_reloads_for_a_new_room(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
) -> None:
    house = house_dict()
    house["floors"][0]["rooms"] = house["floors"][0]["rooms"][:3]
    house["floors"][0]["doors"] = house["floors"][0]["doors"][:2]
    house["floors"][0]["plan"]["svg"] = SVG
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/save", "house": house})
    msg = await client.receive_json()
    assert msg["success"]
    await hass.async_block_till_done()
    stored = hass_storage[STORAGE_KEY]["data"]
    assert "script" not in stored["floors"][0]["plan"]["svg"]
    assert len(stored["floors"][0]["rooms"]) == 3
    # The room's device and entity go with it.
    assert (
        er.async_get(hass).async_get_entity_id(
            "binary_sensor", DOMAIN, f"{setup_entry.entry_id}_bedroom_cold"
        )
        is None
    )


async def test_save_without_a_room_change_recalculates_in_place(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    house = house_dict()
    house["floors"][0]["doors"][0]["entity_id"] = (
        None  # the kitchen door loses its contact
    )
    hass.states.async_set(WINDOW, "on")
    hass.states.async_set(KITCHEN_DOOR, "on")
    await hass.async_block_till_done()
    assert set(setup_entry.runtime_data.data.affected) == {"kitchen", "hall"}
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/save", "house": house})
    assert (await client.receive_json())["success"]
    await hass.async_block_till_done()
    assert set(setup_entry.runtime_data.data.affected) == {"kitchen"}


async def test_save_refuses_an_invalid_house_with_a_key(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    house = house_dict()
    house["floors"][0]["openings"][0]["delay"] = -1
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/save", "house": house})
    msg = await client.receive_json()
    assert not msg["success"]
    assert msg["error"]["code"] == "invalid_house"


async def test_save_refuses_an_unsafe_plan_with_its_reason(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    house = house_dict()
    house["floors"][0]["plan"]["svg"] = "<svg"
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/save", "house": house})
    msg = await client.receive_json()
    assert msg["error"]["code"] == "svg_malformed"


async def test_clean_svg_previews_what_would_be_stored(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/clean_svg", "svg": SVG})
    msg = await client.receive_json()
    assert "script" not in msg["result"]["svg"]
    await client.send_json_auto_id({"type": f"{DOMAIN}/clean_svg", "svg": "<svg"})
    msg = await client.receive_json()
    assert msg["error"]["code"] == "svg_malformed"


async def test_commands_say_so_when_nothing_is_set_up(
    hass: HomeAssistant,
    mock_config_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    mock_config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    assert await hass.config_entries.async_unload(mock_config_entry.entry_id)
    client = await hass_ws_client(hass)
    for command in ("get", "subscribe"):
        await client.send_json_auto_id({"type": f"{DOMAIN}/{command}"})
        assert (await client.receive_json())["error"]["code"] == "not_loaded"
    await client.send_json_auto_id({"type": f"{DOMAIN}/save", "house": {}})
    assert (await client.receive_json())["error"]["code"] == "not_loaded"
    await client.send_json_auto_id({"type": f"{DOMAIN}/set_enabled", "enabled": True})
    assert (await client.receive_json())["error"]["code"] == "not_loaded"


async def test_set_enabled_switches_the_calculation(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/set_enabled", "enabled": False})
    assert (await client.receive_json())["success"]
    await hass.async_block_till_done()
    assert setup_entry.runtime_data.data.enabled is False


async def test_subscribe_carries_how_each_door_and_opening_looks(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    await client.receive_json()
    looks = (await client.receive_json())["event"]["looks"]
    assert looks["d_bedroom"] == "no_sensor"
    assert looks["d_kitchen"] == "closed"
    assert looks["o_window"] == "closed"
