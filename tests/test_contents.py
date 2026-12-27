"""What a room's card is told: its devices by kind, humidity, the heating."""

from __future__ import annotations

from typing import Any

import pytest
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_mock_service,
)
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.better_home_management.const import DOMAIN
from custom_components.better_home_management.contents import RoomReader
from custom_components.better_home_management.devices import one_device

from .conftest import KITCHEN_DOOR, LIVING_DOOR, WINDOW


class Home:
    """Puts devices into the rooms of the invented flat."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self.entry = MockConfigEntry(domain="test")
        self.entry.add_to_hass(hass)

    def device(self, name: str, area: str | None = "kitchen") -> str:
        registry = dr.async_get(self.hass)
        device = registry.async_get_or_create(
            config_entry_id=self.entry.entry_id, identifiers={("test", name)}, name=name
        )
        registry.async_update_device(device.id, area_id=area)
        return device.id

    def entity(
        self,
        entity_id: str,
        state: str | None,
        device: str | None = None,
        device_class: str | None = None,
        attrs: dict[str, Any] | None = None,
        **registry: Any,
    ) -> None:
        domain, name = entity_id.split(".")
        # A state without an entry would push the entry to another id.
        self.hass.states.async_remove(entity_id)
        er.async_get(self.hass).async_get_or_create(
            domain,
            "test",
            name,
            suggested_object_id=name,
            device_id=device,
            original_device_class=device_class,
            **registry,
        )
        if state is not None:
            shown = {"device_class": device_class} if device_class else {}
            self.hass.states.async_set(entity_id, state, {**shown, **(attrs or {})})


@pytest.fixture
def home(hass: HomeAssistant, setup_entry: MockConfigEntry) -> Home:
    return Home(hass)


async def follow(
    client: Any, area: str = "kitchen"
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    await client.send_json_auto_id(
        {"type": f"{DOMAIN}/subscribe_room", "area_id": area}
    )
    assert (await client.receive_json())["success"]
    return by_name(await client.receive_json())


def by_name(msg: dict[str, Any]) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    return msg["event"], {d["name"]: d for d in msg["event"]["devices"]}


async def test_a_device_is_one_thing_of_its_kind(
    hass: HomeAssistant, home: Home, hass_ws_client: WebSocketGenerator
) -> None:
    plug = home.device("Plug")
    home.entity("switch.plug", "on", plug)
    home.entity(
        "sensor.plug_power", "0.0642", plug, "power", {"unit_of_measurement": "kW"}
    )
    home.entity("sensor.plug_voltage", "230", plug, "voltage")
    home.entity("switch.plug_led", "on", plug, entity_category=EntityCategory.CONFIG)
    trv = home.device("Thermostat")
    home.entity("climate.trv", "heat", trv)
    home.entity("switch.trv_boost", "off", trv)
    lamp = home.device("Lamp")
    home.entity("light.lamp", "off", lamp)
    twin = home.device("Twin")
    home.entity("switch.twin_a", "on", twin, "outlet", {"friendly_name": "Twin A"})
    home.entity("switch.twin_b", "off", twin, "outlet", {"friendly_name": "Twin B"})
    home.entity("sensor.twin_power", "5", twin, "power", {"unit_of_measurement": "W"})
    relay = home.device("Relay")
    home.entity("switch.relay", "on", relay)
    gone = home.device("Gone")
    home.entity("switch.gone", "unavailable", gone, "outlet")
    home.entity("light.elsewhere", "on", home.device("Elsewhere", "living"))
    home.entity("sensor.odd", "1", home.device("Odd"))
    home.entity("media_player.box", "playing", home.device("Box"), "speaker")
    home.entity("media_player.cast", "idle", home.device("Cast"))
    home.entity("sensor.template", "1")
    er.async_get(hass).async_update_entity("sensor.template", area_id="kitchen")

    _, devices = await follow(await hass_ws_client(hass))

    assert {n: d["kind"] for n, d in devices.items()} == {
        "Plug": "plug",
        "Thermostat": "heating",
        "Lamp": "light",
        "Twin A": "plug",
        "Twin B": "plug",
        "Relay": "switch",
        "Gone": "plug",
        "Odd": "other",
        "Box": "speaker",
        "Cast": "media",
        "kitchen window": "window",
    }
    assert devices["Plug"]["power"] == 64
    assert (devices["Plug"]["state"], devices["Plug"]["switched"]) == ("on", True)
    assert (devices["Lamp"]["state"], devices["Lamp"]["switched"]) == (None, False)
    # Not there: that is said, and it is not switched.
    assert (devices["Gone"]["state"], devices["Gone"]["switched"]) == ("offline", None)
    assert devices["Twin A"]["power"] is None
    assert devices["Relay"]["switched"] is None


async def test_the_plan_says_what_is_a_window(
    hass: HomeAssistant, home: Home, hass_ws_client: WebSocketGenerator
) -> None:
    window, door, loose, leak = map(home.device, ("Window", "Door", "Loose", "Leak"))
    home.entity(WINDOW, "on", window, "door")
    home.entity(KITCHEN_DOOR, "on", door, "door")
    home.entity("binary_sensor.loose", "on", loose, "window")
    home.entity("binary_sensor.leak", "on", leak, "moisture")

    _, devices = await follow(await hass_ws_client(hass))

    assert {n: (d["kind"], d["state"]) for n, d in devices.items()} == {
        "Window": ("window", None),
        "Loose": ("window", "open"),
        "Leak": ("water", "alarm"),
    }


async def test_humidity_and_changes_arrive(
    hass: HomeAssistant, home: Home, hass_ws_client: WebSocketGenerator
) -> None:
    meter = home.device("Meter", None)
    home.entity("sensor.humidity", "48.4", meter, "humidity")
    areas = ar.async_get(hass)
    areas.async_update("kitchen", humidity_entity_id="sensor.humidity")
    client = await hass_ws_client(hass)
    first, devices = await follow(client)
    assert first["humidity"] == 48.4
    assert (first["heating"], list(devices)) == (None, ["kitchen window"])

    hass.states.async_set("sensor.humidity", "unknown", {"device_class": "humidity"})
    assert by_name(await client.receive_json())[0]["humidity"] is None
    hass.states.async_set("sensor.humidity", "wet", {"device_class": "humidity"})
    home.entity("light.lamp", "off", home.device("Lamp"))
    await hass.async_block_till_done()
    # First the device, then what it reports.
    while devices.get("Lamp", {}).get("switched") is None:
        devices = by_name(await client.receive_json())[1]
    assert devices["Lamp"]["switched"] is False
    hass.states.async_set("light.lamp", "on")
    assert by_name(await client.receive_json())[1]["Lamp"]["state"] == "on"


async def test_unsubscribed_nothing_is_sent(
    hass: HomeAssistant, home: Home, hass_ws_client: WebSocketGenerator
) -> None:
    home.entity("light.lamp", "off", home.device("Lamp"))
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {"type": f"{DOMAIN}/subscribe_room", "area_id": "kitchen"}
    )
    asked = (await client.receive_json())["id"]
    await client.receive_json()
    await client.send_json_auto_id(
        {"type": "unsubscribe_events", "subscription": asked}
    )
    assert (await client.receive_json())["success"]
    hass.states.async_set("light.lamp", "on")
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "ping"})
    assert (await client.receive_json())["type"] == "pong"


async def test_the_heating_says_what_it_is_set_to_and_why(
    hass: HomeAssistant,
    home: Home,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    async_mock_service(hass, "climate", "set_temperature")
    trv = "climate.kitchen_radiator"
    home.entity(trv, "heat", home.device("Radiator"), attrs={"hvac_modes": ["heat"]})
    client = await hass_ws_client(hass)
    first, devices = await follow(client)
    assert (first["heating"], devices["Radiator"]["kind"]) == (None, "heating")

    async def shown() -> Any:
        await hass.async_block_till_done()
        return (await follow(client))[0]["heating"]

    # Not steered: what it is set to itself.
    hass.states.async_set(trv, "heat", {"temperature": 19})
    setup_entry.runtime_data._async_recalculate()
    # Every follower gets every change, so each look asks with a new client.
    client = await hass_ws_client(hass)
    assert await shown() == {"state": "target", "temperature": 19}
    hass.states.async_set(trv, "heat", {"temperature": 19, "hvac_action": "heating"})
    client = await hass_ws_client(hass)
    assert await shown() == {"state": "heating", "temperature": 19}

    # Steered, and nothing reported by the thermostat: still what is wanted.
    await setup_entry.runtime_data.async_set_room("kitchen", target=21.0)
    hass.states.async_set(trv, "unavailable")
    client = await hass_ws_client(hass)
    assert await shown() == {"state": "target", "temperature": 21}

    hass.states.async_set(WINDOW, "on")
    client = await hass_ws_client(hass)
    assert await shown() == {"state": "lowered", "temperature": 7}

    hass.states.async_set(WINDOW, "off")
    hass.states.async_set(trv, "off", {"temperature": 19})
    client = await hass_ws_client(hass)
    assert await shown() == {"state": "off", "temperature": None}


async def test_the_plan_places_whole_devices(
    hass: HomeAssistant, home: Home, hass_ws_client: WebSocketGenerator
) -> None:
    # Drawn in the kitchen, but the living room's in Home Assistant, and hidden.
    trv = home.device("Radiator", "living")
    home.entity(
        "climate.kitchen_radiator",
        "heat",
        trv,
        hidden_by=er.RegistryEntryHider.USER,
    )
    home.entity("switch.kitchen_radiator_boost", "off", trv)
    contact = home.device("Contact", "living")
    home.entity(LIVING_DOOR, "off", contact, "door")
    home.entity("sensor.contact_count", "3", contact)
    alarm = home.device("Alarm", "living")
    home.entity("binary_sensor.alarm", "on", alarm, "smoke")
    home.entity("switch.alarm_siren", "off", alarm)

    client = await hass_ws_client(hass)
    kitchen = (await follow(client))[1]
    # The window's contact is in no registry; the plan has it all the same.
    assert sorted(d["kind"] for d in kitchen.values()) == ["heating", "window"]
    client = await hass_ws_client(hass)
    living = (await follow(client, "living"))[1]
    assert {n: (d["kind"], d["state"]) for n, d in living.items()} == {
        "Alarm": ("smoke", "alarm")
    }


async def test_a_reload_is_followed(
    hass: HomeAssistant,
    home: Home,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    home.entity("light.lamp", "off", home.device("Lamp"))
    client = await hass_ws_client(hass)
    await follow(client)
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    hass.states.async_set("light.lamp", "on")
    await hass.async_block_till_done()
    assert await hass.config_entries.async_setup(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert by_name(await client.receive_json())[1]["Lamp"]["state"] == "on"


async def test_a_device_that_is_not_there_says_so(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    home = Home(hass)
    home.entity("switch.kettle", "unavailable", home.device("Kettle"), "outlet")
    home.entity("light.lamp", "unknown", home.device("Lamp"))
    er.async_get(hass).async_get_or_create(
        "binary_sensor", "test", "win", suggested_object_id=WINDOW.split(".")[1]
    )
    hass.states.async_set(WINDOW, "unavailable")
    reader = RoomReader(hass, setup_entry.runtime_data, "kitchen")
    said = {d.entity_id: (d.state, d.switched) for d in reader.contents().devices}
    assert said["switch.kettle"] == ("offline", None)
    assert said["light.lamp"] == (None, None)
    assert said[WINDOW][0] == "offline"


async def test_a_device_of_two_integrations_is_one(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
) -> None:
    home = Home(hass)
    other = MockConfigEntry(domain="other")
    other.add_to_hass(hass)
    registry = dr.async_get(hass)

    def also(*names: str) -> str:
        device = registry.async_get_or_create(
            config_entry_id=other.entry_id,
            identifiers={("test", name) for name in names},
            name=" and ".join(names),
        )
        registry.async_update_device(device.id, area_id="kitchen")
        return device.id

    # A wall button: its battery from one, its presses from the other.
    button, twin = home.device("Button"), also("Button")
    assert button != twin
    home.entity("sensor.button_level", "80", button)
    home.entity("sensor.button_press", "single", twin)
    assert one_device(hass, button) == one_device(hass, twin) == {button, twin}
    # One helper for two devices makes them not one.
    awning, lamp = home.device("Awning"), home.device("Lamp")
    helper = also("Awning", "Lamp")
    home.entity("cover.awning", "open", awning)
    home.entity("light.lamp", "off", lamp)
    assert one_device(hass, awning) == {awning}
    assert one_device(hass, helper) == {helper}

    # The same plug from both: the one that measures stands for it.
    plug, again = home.device("Plug"), also("Plug")
    home.entity("switch.plug_b", "on", again, "outlet")
    home.entity("switch.plug_a", "on", plug, "outlet")
    home.entity("sensor.plug_power", "7", plug, "power", {"unit_of_measurement": "W"})

    reader = RoomReader(hass, setup_entry.runtime_data, "kitchen")
    names = [d.name for d in reader.contents().devices]
    assert names.count("Button") == 1
    (found,) = [d for d in reader.contents().devices if d.kind == "plug"]
    assert (found.name, found.entity_id, found.power) == ("Plug", "switch.plug_a", 7)
    assert {"Awning", "Lamp"} <= set(names)
