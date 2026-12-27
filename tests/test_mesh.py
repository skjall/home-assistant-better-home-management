"""The radio mesh: Thread from the Matter server, Zigbee from Zigbee2MQTT."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import WebSocketGenerator
from zeroconf import DNSPointer

from custom_components.better_home_management import mesh
from custom_components.better_home_management.announced import (
    BorderRouter,
    border_routers,
)
from custom_components.better_home_management.const import DOMAIN
from custom_components.better_home_management.mesh import (
    Network,
    SourceError,
    Strength,
    thread_from,
    zigbee_from,
    zigbee_strength,
)
from custom_components.better_home_management.model import (
    house_from_dict,
    house_to_dict,
)

from .conftest import house_dict

FABRIC = 0xABC


def _registry(hass: HomeAssistant, domain: str) -> MockConfigEntry:
    """An entry to hang devices on; the domain counts as set up."""
    entry = MockConfigEntry(domain=f"{domain}_test")
    entry.add_to_hass(hass)
    LOADED.add(domain)
    return entry


LOADED: set[str] = set()


@pytest.fixture(autouse=True)
def loaded() -> Iterator[None]:
    """Which integrations count as set up, without setting them up."""
    LOADED.clear()
    with patch.object(mesh, "_loaded", lambda hass, domain: domain in LOADED):
        yield


def _device(
    hass: HomeAssistant, entry: MockConfigEntry, ident: tuple[str, str], name: str
) -> str:
    return (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={ident}, name=name
        )
        .id
    )


def _matter_ident(node_id: int) -> tuple[str, str]:
    return ("matter", f"deviceid_{FABRIC:016X}-{node_id:016X}-MatterNodeDevice")


TOPOLOGY: dict[str, Any] = {
    "collected_at": 1_700_000_000_000,
    "nodes": [
        {"id": "5", "node_id": 5, "role": "router"},
        {"id": "7", "node_id": 7, "role": "sleepy_end_device"},
        {
            "id": "br_aa",
            "kind": "border_router",
            "role": "router",
            "host_name": "ot0a",
            "model_name": "Dongle",
            "ext_address": "0A",
        },
    ],
    "connections": [
        {
            "source": "7",
            "target": "5",
            "strength": "strong",
            "source_to_target": {"lqi": 3, "rssi": -60},
            "target_to_source": {"lqi": 2, "rssi": -70},
        },
        {"source": "5", "target": "br_aa", "strength": "odd"},
        {"source": "5", "target": "gone", "strength": "weak"},
        {"source": "5", "target": "5", "strength": "weak"},
    ],
}

NETWORK_MAP: dict[str, Any] = {
    "nodes": [
        {"ieeeAddr": "0x01", "type": "Coordinator", "friendlyName": "Coordinator"},
        {"ieeeAddr": "0x02", "type": "Router", "friendlyName": "Plug"},
        {"ieeeAddr": "0x03", "type": "EndDevice", "friendlyName": "Thermostat"},
    ],
    "links": [
        {"source": {"ieeeAddr": "0x02"}, "target": {"ieeeAddr": "0x01"}, "lqi": 90},
        {"source": {"ieeeAddr": "0x01"}, "target": {"ieeeAddr": "0x02"}, "lqi": 200},
        {"source": {"ieeeAddr": "0x03"}, "target": {"ieeeAddr": "0x02"}, "lqi": 40},
        {"source": {"ieeeAddr": "0x03"}, "target": {"ieeeAddr": "0x09"}, "lqi": 40},
    ],
}


def test_a_thread_topology_becomes_nodes_and_links() -> None:
    devices = {
        _matter_ident(5): SimpleNamespace(id="d5", name_by_user=None, name="Plug")
    }
    nodes, links = thread_from(TOPOLOGY, FABRIC, devices.get)  # type: ignore[arg-type]
    assert [(n.key, n.name, n.role) for n in nodes] == [
        ("device:d5", "Plug", "router"),
        ("thread:7", None, "sleepy_end_device"),
        ("thread:br_aa", "Dongle", "border_router"),
    ]
    assert [(link.a, link.b, link.strength, link.lqi, link.rssi) for link in links] == [
        ("thread:7", "device:d5", Strength.STRONG, 3, -60),
        ("device:d5", "thread:br_aa", Strength.UNKNOWN, None, None),
    ]


def test_a_zigbee_map_keeps_each_link_once_at_its_better_quality() -> None:
    bridge = SimpleNamespace(id="c", name_by_user="Stick", name="Bridge")
    devices = {("mqtt", "zigbee2mqtt_bridge_0x01"): bridge}
    nodes, links = zigbee_from(NETWORK_MAP, devices.get)  # type: ignore[arg-type]
    assert [(n.key, n.name, n.role) for n in nodes] == [
        ("device:c", "Stick", "coordinator"),
        ("zigbee:0x02", "Plug", "router"),
        ("zigbee:0x03", "Thermostat", "enddevice"),
    ]
    assert sorted((link.a, link.b, link.lqi, link.strength) for link in links) == [
        ("device:c", "zigbee:0x02", 200, Strength.STRONG),
        ("zigbee:0x02", "zigbee:0x03", 40, Strength.WEAK),
    ]


def test_zigbee_link_quality_reads_as_a_strength() -> None:
    assert [zigbee_strength(q) for q in (None, 0, 10, 80, 150)] == [
        Strength.UNKNOWN,
        Strength.NONE,
        Strength.WEAK,
        Strength.MEDIUM,
        Strength.STRONG,
    ]


async def test_without_matter_or_mqtt_there_is_no_network(hass: HomeAssistant) -> None:
    assert await mesh.MeshReader(hass).read() == mesh.Mesh()


def _client(schema: int = 13, fail: bool = False) -> Any:
    async def topology(refresh: bool) -> dict[str, Any]:
        if fail:
            raise RuntimeError("gone")
        return {**TOPOLOGY, "refresh": refresh}

    return SimpleNamespace(get_network_topology=topology), FABRIC, schema


async def test_thread_is_read_from_the_matter_server(hass: HomeAssistant) -> None:
    entry = _registry(hass, "matter")
    device = _device(hass, entry, _matter_ident(5), "Plug")
    with patch.object(mesh, "_matter_client", return_value=_client()):
        found = await mesh.MeshReader(hass).read()
    assert found.sources[0].network is Network.THREAD
    assert found.sources[0].collected is not None
    assert f"device:{device}" in {n.key for n in found.nodes}
    sensor = er.async_get(hass).async_get_or_create(
        "binary_sensor", "matter_test", "plug_contact", device_id=device
    )
    with patch.object(mesh, "_matter_client", return_value=_client()):
        again = await mesh.MeshReader(hass).read()
    assert again.entities == {sensor.entity_id: f"device:{device}"}
    assert len(found.links) == 2
    shown = mesh.mesh_to_dict(found, set())
    assert shown["sources"][0]["error"] is None
    assert {n["address"] for n in shown["nodes"]} == {None, "0A"}
    assert {link["lqi_max"] for link in shown["links"]} == {3}


async def test_a_matter_server_too_old_or_failing_says_so(hass: HomeAssistant) -> None:
    _registry(hass, "matter")
    with patch.object(mesh, "_matter_client", return_value=_client(schema=12)):
        old = await mesh.MeshReader(hass).read()
    with patch.object(mesh, "_matter_client", return_value=_client(fail=True)):
        failing = await mesh.MeshReader(hass).read()
    assert old.sources[0].error is SourceError.NOT_SUPPORTED
    assert failing.sources[0].error is SourceError.FAILED


class FakeMqtt:
    """Zigbee2MQTT answering a network map request, or not."""

    def __init__(self, reply: dict[str, Any] | None) -> None:
        self.reply = reply
        self.callbacks: dict[str, Any] = {}
        self.sent: list[str] = []

    async def async_subscribe(self, hass: HomeAssistant, topic: str, cb: Any) -> Any:
        self.callbacks[topic] = cb
        return lambda: self.callbacks.pop(topic)

    async def async_publish(
        self, hass: HomeAssistant, topic: str, payload: str
    ) -> None:
        self.sent.append(topic)
        # A real scan takes a while; meanwhile another request may come.
        await asyncio.sleep(0.01)
        if self.reply is None:
            return
        transaction = json.loads(payload)["transaction"]
        base = topic.removesuffix("/bridge/request/networkmap")
        answer = self.callbacks[f"{base}/bridge/response/networkmap"]
        answer(SimpleNamespace(payload="not json"))
        answer(
            SimpleNamespace(
                payload=json.dumps({**self.reply, "transaction": transaction})
            )
        )


def _bridge(hass: HomeAssistant) -> MockConfigEntry:
    entry = _registry(hass, "mqtt")
    er.async_get(hass).async_get_or_create(
        "binary_sensor",
        "mqtt",
        "bridge_0x01_connection_state_zigbee2mqtt",
        config_entry=entry,
    )
    return entry


async def test_zigbee_is_scanned_only_on_request_and_then_kept(
    hass: HomeAssistant,
) -> None:
    _bridge(hass)
    fake = FakeMqtt({"status": "ok", "data": {"value": NETWORK_MAP}})
    reader = mesh.MeshReader(hass)
    with patch.object(mesh, "mqtt_client", return_value=fake):
        before = await reader.read()
        scanned = await reader.read(refresh=True)
        kept = await reader.read()
        restarted = await mesh.MeshReader(hass).read()
    refused = FakeMqtt({"status": "error", "error": "busy"})
    with patch.object(mesh, "mqtt_client", return_value=refused):
        failed = await reader.read(refresh=True)
    assert (failed.nodes, failed.links) == (kept.nodes, kept.links)
    assert failed.sources[0].error is SourceError.FAILED
    assert failed.sources[0].collected == kept.sources[0].collected
    assert before.sources == (mesh.Source(Network.ZIGBEE, unread=True),)
    assert restarted == kept
    assert fake.sent == ["zigbee2mqtt/bridge/request/networkmap"]
    assert scanned.sources[0].collected is not None
    assert kept.links == scanned.links
    assert len(kept.links) == 2


async def test_a_zigbee_scan_that_fails_or_never_answers_says_so(
    hass: HomeAssistant,
) -> None:
    _bridge(hass)
    refused = FakeMqtt({"status": "error", "error": "busy"})
    with patch.object(mesh, "mqtt_client", return_value=refused):
        failed = await mesh.MeshReader(hass).read(refresh=True)
    silent = FakeMqtt(None)
    with (
        patch.object(mesh, "mqtt_client", return_value=silent),
        patch.object(mesh, "ZIGBEE_SCAN_SECONDS", 0.01),
    ):
        timed_out = await mesh.MeshReader(hass).read(refresh=True)
    assert failed.sources[0].error is SourceError.FAILED
    assert timed_out.sources[0].error is SourceError.TIMEOUT


async def test_two_refreshes_at_once_share_one_scan(hass: HomeAssistant) -> None:
    _bridge(hass)
    fake = FakeMqtt({"status": "ok", "data": {"value": NETWORK_MAP}})
    reader = mesh.MeshReader(hass)
    with patch.object(mesh, "mqtt_client", return_value=fake):
        await asyncio.gather(reader.read(refresh=True), reader.read(refresh=True))
    assert fake.sent == ["zigbee2mqtt/bridge/request/networkmap"]


async def test_the_panel_reads_the_mesh_and_only_an_admin_refreshes_it(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/mesh", "refresh": True})
    msg = await client.receive_json()
    assert msg["success"]
    assert msg["result"] == {
        "nodes": [],
        "links": [],
        "entities": {},
        "sources": [],
        "measures": {"thread": "rssi", "zigbee": "lqi"},
        "lqi_steps": [150, 80],
        "lqi_top": 255,
        "better": {},
        "days": {"thread": [], "zigbee": []},
    }
    reader = await hass_ws_client(hass, hass_read_only_access_token)
    await reader.send_json_auto_id({"type": f"{DOMAIN}/mesh", "refresh": True})
    assert not (await reader.receive_json())["success"]


def test_a_radio_on_the_plan_keeps_its_node_through_the_round_trip() -> None:
    raw = house_dict()
    raw["floors"][0]["radios"] = [
        {"id": "r1", "node": "thread:br_aa", "point": [10, 20]}
    ]
    house = house_from_dict(raw)
    assert house.floors[0].radios[0].node == "thread:br_aa"

    assert house_from_dict(house_to_dict(house)) == house


def _zha_proxy(hass: HomeAssistant, scan: Any = None) -> Any:
    """ZHA's gateway proxy with a coordinator, a plug and a thermostat."""
    entry = _registry(hass, "zha")
    plug = _device(hass, entry, ("zha", "0x02"), "Plug")

    def device(ieee: str, name: str, kind: str, device_id: str | None) -> Any:
        proxy = SimpleNamespace(device=SimpleNamespace(name=name, device_type=kind))
        if device_id:
            proxy._ha_device_id = device_id
        return proxy

    async def scanned() -> None:
        if scan is not None:
            await scan()

    neighbours = {
        "0x01": [SimpleNamespace(ieee="0x02", nwk=2, relationship=2, lqi=120)],
        "0x02": [
            SimpleNamespace(ieee="0x01", nwk=0, relationship=2, lqi=200),
            SimpleNamespace(ieee="0x03", nwk=3, relationship=1, lqi=0),
        ],
    }
    routes = {"0x02": [SimpleNamespace(DstNWK=0, RouteStatus=0, NextHop=0)]}
    return SimpleNamespace(
        plug=plug,
        device_proxies={
            "0x01": device("0x01", "Coordinator", "Coordinator", None),
            "0x02": device("0x02", "Plug", "Router", plug),
            "0x03": device("0x03", "Thermostat", "EndDevice", None),
        },
        gateway=SimpleNamespace(
            application_controller=SimpleNamespace(
                topology=SimpleNamespace(
                    neighbors=neighbours, routes=routes, scan=scanned
                )
            )
        ),
    )


async def test_zigbee_is_read_from_the_tables_zha_keeps(hass: HomeAssistant) -> None:
    proxy = _zha_proxy(hass)
    with patch.object(mesh, "_zha_gateway", return_value=proxy):
        found = await mesh.MeshReader(hass).read()
    plug = f"device:{proxy.plug}"
    assert [(n.key, n.role) for n in found.nodes] == [
        ("zigbee:0x01", "coordinator"),
        (plug, "router"),
        ("zigbee:0x03", "enddevice"),
    ]
    assert [n.partner for n in found.nodes] == [None, "zigbee:0x01", plug]
    assert {
        (frozenset((link.a, link.b)), link.lqi, link.strength) for link in found.links
    } == {
        (frozenset((plug, "zigbee:0x03")), 0, Strength.NONE),
        (frozenset(("zigbee:0x01", plug)), 200, Strength.STRONG),
    }
    assert found.sources == (mesh.Source(Network.ZIGBEE),)


async def test_a_zha_scan_runs_on_request_and_says_when_or_why_not(
    hass: HomeAssistant,
) -> None:
    async def slow() -> None:
        await asyncio.sleep(1)

    async def broken() -> None:
        raise RuntimeError("radio gone")

    found = {}
    for name, scan in (("ok", None), ("slow", slow), ("broken", broken)):
        proxy = _zha_proxy(hass, scan)
        with (
            patch.object(mesh, "_zha_gateway", return_value=proxy),
            patch.object(mesh, "ZIGBEE_SCAN_SECONDS", 0.01),
        ):
            found[name] = (await mesh.MeshReader(hass).read(refresh=True)).sources[0]
    assert found["ok"].collected is not None
    assert found["slow"].error is SourceError.TIMEOUT
    assert found["broken"].error is SourceError.FAILED


async def test_zha_that_cannot_be_read_says_so(hass: HomeAssistant) -> None:
    _registry(hass, "zha")
    with patch.object(mesh, "_zha_gateway", side_effect=ValueError("no gateway")):
        found = await mesh.MeshReader(hass).read()
    assert found.sources[0].error is SourceError.FAILED


async def test_a_zigbee2mqtt_bridge_mqtt_cannot_reach_fails_alone(
    hass: HomeAssistant,
) -> None:
    _bridge(hass)
    fake = FakeMqtt(None)

    async def refuse(*args: Any) -> None:
        raise RuntimeError("not connected")

    fake.async_publish = refuse  # type: ignore[method-assign]
    with (
        patch.object(mesh, "mqtt_client", return_value=fake),
        patch.object(mesh, "_matter_client", return_value=_client()),
    ):
        _registry(hass, "matter")
        found = await mesh.MeshReader(hass).read(refresh=True)
    assert [(s.network, s.error) for s in found.sources] == [
        (Network.THREAD, None),
        (Network.ZIGBEE, SourceError.FAILED),
    ]
    assert len(found.links) == 2


async def test_a_kept_map_that_cannot_be_read_is_left_out(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    hass_storage["better_home_management.mesh"] = {
        "version": 1,
        "minor_version": 1,
        "key": "better_home_management.mesh",
        "data": {"zigbee2mqtt": {"value": {}}},
    }
    assert await mesh.MeshReader(hass).read() == mesh.Mesh()
    assert "cannot be read" in caplog.text


def test_a_power_no_distance_allows_is_no_measurement() -> None:
    ends = [{"id": "a", "kind": "node"}, {"id": "b", "kind": "node"}]
    for there, back, want in ((-16, None, None), (-16, -70, -70), (-41, -50, -41)):
        link = {
            "source": "a",
            "target": "b",
            "strength": "strong",
            "source_to_target": {"rssi": there},
            "target_to_source": {"rssi": back},
        }
        _, links = thread_from(
            {"nodes": ends, "connections": [link]}, FABRIC, lambda _: None
        )
        assert links[0].rssi == want


async def test_a_device_paired_since_the_last_map_is_there_to_be_placed(
    hass: HomeAssistant,
) -> None:
    entry = _bridge(hass)
    plug = _device(hass, entry, ("mqtt", "zigbee2mqtt_0x02"), "Plug")
    new = _device(hass, entry, ("mqtt", "zigbee2mqtt_0x09"), "New plug")
    _device(hass, entry, ("mqtt", "zigbee2mqtt_1221051039810110150109113"), "Group")
    fake = FakeMqtt({"status": "ok", "data": {"value": NETWORK_MAP}})
    reader = mesh.MeshReader(hass)
    with patch.object(mesh, "mqtt_client", return_value=fake):
        before = await reader.read()
        scanned = await reader.read(refresh=True)
    assert [n.name for n in before.nodes] == ["Plug", "New plug"]
    keys = [n.key for n in scanned.nodes]
    assert keys.count(f"device:{plug}") == keys.count(f"device:{new}") == 1
    assert next(n for n in scanned.nodes if n.device_id == plug).role == "router"
    assert "Group" not in [n.name for n in scanned.nodes]


async def test_a_device_another_integration_has_too_is_one_node(
    hass: HomeAssistant,
) -> None:
    entry = _bridge(hass)
    other = MockConfigEntry(domain="buttons")
    other.add_to_hass(hass)
    ident = ("mqtt", "zigbee2mqtt_0x02")
    # Registered first, it is the one the map finds.
    twin = _device(hass, other, ident, "Button")
    own = _device(hass, entry, ident, "Button")
    registry = er.async_get(hass)
    ids = {
        registry.async_get_or_create(
            "sensor", platform, "b", device_id=device
        ).entity_id
        for platform, device in (("mqtt", own), ("buttons", twin))
    }
    fake = FakeMqtt({"status": "ok", "data": {"value": NETWORK_MAP}})
    with patch.object(mesh, "mqtt_client", return_value=fake):
        found = await mesh.MeshReader(hass).read(refresh=True)
    (node,) = [n for n in found.nodes if n.name == "Button"]
    assert node.role == "router"
    assert {found.entities[i] for i in ids} == {node.key}
    # Its battery from the network is gone; what the other keeps does not count.
    for i in ids:
        platform = registry.entities[i].platform
        hass.states.async_set(i, "unavailable" if platform == "mqtt" else "single")
    assert mesh.silent(hass, found) == {node.key}


def test_a_thread_end_device_is_on_its_parent_and_a_router_on_none() -> None:
    topology = {
        "nodes": [
            {"id": "r", "role": "router"},
            {"id": "old", "role": "router"},
            {"id": "s", "role": "sleepy_end_device"},
            {"id": "lone", "role": "end_device"},
            {"id": "lost", "role": "sleepy_end_device"},
        ],
        "connections": [
            # The router it had before still lists it.
            {"source": "old", "target": "s"},
            {"source": "s", "target": "r", "path_cost": 0},
            {"source": "r", "target": "old", "path_cost": 1},
            {"source": "r", "target": "lone"},
            {"source": "r", "target": "lost"},
            {"source": "old", "target": "lost"},
        ],
    }
    nodes, _ = thread_from(topology, FABRIC, lambda _: None)
    assert {n.key: n.partner for n in nodes} == {
        "thread:r": None,
        "thread:old": None,
        "thread:s": "thread:r",
        "thread:lone": "thread:r",
        "thread:lost": None,
    }


def test_a_zigbee_device_is_on_its_parent_or_on_its_route() -> None:
    def line(reporter: str, neighbour: str, relation: int, *routes: Any) -> Any:
        return {
            "source": {"ieeeAddr": neighbour},
            "target": {"ieeeAddr": reporter},
            "relationship": relation,
            "routes": [{"destinationAddress": d, "status": s} for d, s in routes],
        }

    kinds = {
        "c": "Coordinator",
        "r": "Router",
        "q": "Router",
        "e": "EndDevice",
        "moved": "EndDevice",
    }
    value = {
        "nodes": [{"ieeeAddr": i, "type": kind} for i, kind in kinds.items()],
        "links": [
            line("r", "c", 2, (0, "INACTIVE")),
            line("r", "q", 0, (0, "ACTIVE"), (7, "ACTIVE")),
            line("q", "c", 2, (7, "ACTIVE")),
            line("q", "e", 1),
            line("q", "r", 1),
            line("q", "moved", 1),
            line("r", "moved", 1),
        ],
    }
    nodes, _ = zigbee_from(value, lambda _: None)
    assert {n.address: n.partner for n in nodes} == {
        "c": None,
        "r": "zigbee:q",
        "q": None,
        "e": "zigbee:q",
        "moved": None,
    }


async def test_border_routers_of_one_model_are_named_after_their_devices(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    entry = MockConfigEntry(domain="apple_tv")
    entry.add_to_hass(hass)
    registry = dr.async_get(hass)
    speaker = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        connections={("mac", "ba:8d:93:00:00:01")},
        name="Office speaker",
    )

    def node(address: str) -> dict[str, Any]:
        return {
            "id": f"br_{address}",
            "kind": "border_router",
            "ext_address": address,
            "model_name": "BorderRouter",
        }

    client = SimpleNamespace(
        get_network_topology=AsyncMock(
            return_value={"nodes": [node(a) for a in ("0A", "0B", "0C")]}
        )
    )
    announced = {
        "0A": BorderRouter("0A", "Office", "BA:8D:93:00:00:01"),
        "0B": BorderRouter("0B", "Kitchen", "BA:8D:93:00:00:02"),
    }
    LOADED.add("matter")
    hass.config.components.add("zeroconf")
    reader = mesh.MeshReader(hass)
    with patch.object(mesh, "_matter_client", return_value=(client, FABRIC, 99)):
        with patch.object(mesh, "border_routers", return_value=announced):
            found = await reader.read()
        # Silent for a moment, they keep their names.
        with patch.object(mesh, "border_routers", side_effect=OSError("network")):
            again = await reader.read()
        # Nor does one lose its device that says only half of it.
        half = {"0A": BorderRouter("0A", "Office")}
        with patch.object(mesh, "border_routers", return_value=half):
            partly = await reader.read()
    assert "Could not read the names of border routers" in caplog.text
    for nodes in (found.nodes, again.nodes, partly.nodes):
        assert [(n.key, n.name, n.device_id) for n in nodes] == [
            ("thread:br_0A", "Office speaker", speaker.id),
            ("thread:br_0B", "Kitchen", None),
            ("thread:br_0C", "BorderRouter", None),
        ]


async def test_border_routers_are_read_from_what_they_announce(
    hass: HomeAssistant,
) -> None:
    said = {
        "Office._meshcop._udp.local.": ("office.local.", {b"xa": b"\x0a\xff"}),
        "Hub #66CA._meshcop._udp.local.": ("hub.local.", {b"xa": b"\x0b"}),
        "Gone._meshcop._udp.local.": None,
        "Office._airplay._tcp.local.": ("office.local.", {b"deviceid": b"BA:01"}),
    }

    class Info:
        def __init__(self, kind: str, name: str) -> None:
            self.name = name
            self.server, self.properties = said[name] or (None, {})

        async def async_request(self, zc: Any, _: int) -> bool:
            return said[self.name] is not None

    def pointers(kind: str, *_: int) -> list[DNSPointer]:
        return [DNSPointer(kind, 12, 1, 60, n) for n in said if n.endswith(kind)]

    zc = SimpleNamespace(cache=SimpleNamespace(async_all_by_details=pointers))
    with (
        patch(
            "homeassistant.components.zeroconf.async_get_async_instance",
            AsyncMock(return_value=SimpleNamespace(zeroconf=zc)),
        ),
        patch("zeroconf.asyncio.AsyncServiceInfo", Info),
    ):
        assert await border_routers(hass) == {
            "0AFF": BorderRouter("0AFF", "Office", "BA:01"),
            "0B": BorderRouter("0B", "Hub"),
        }


BATTERY, OLD, NEW, HUB = "0xba", "0x0d", "0x0e", "0x00"


def _line(router: str, ieee: str, lqi: int, relation: int) -> dict[str, Any]:
    return {
        "source": {"ieeeAddr": ieee, "networkAddress": int(ieee, 16)},
        "target": {"ieeeAddr": router, "networkAddress": int(router, 16)},
        "lqi": lqi,
        "relationship": relation,
        "routes": [],
    }


HOUSE_MAP: dict[str, Any] = {
    "nodes": [
        {"ieeeAddr": i, "networkAddress": int(i, 16), "friendlyName": n, "type": t}
        for i, n, t in (
            (HUB, "Hub", "Coordinator"),
            (OLD, "Old", "Router"),
            (NEW, "New", "Router"),
            (BATTERY, "Battery", "EndDevice"),
        )
    ],
    "links": [
        _line(OLD, BATTERY, 90, 1),
        _line(OLD, HUB, 200, 2),
        _line(NEW, HUB, 210, 2),
    ],
}


def _entry(ieee: str, lqi: int, relation: int, kind: int = 2) -> dict[str, Any]:
    return {
        "eui64": ieee,
        "nwkAddress": int(ieee, 16),
        "lqi": lqi,
        "relationship": relation,
        "deviceType": kind,
    }


class RouterMqtt(FakeMqtt):
    """Zigbee2MQTT handing out the tables of single routers, two lines a time."""

    def __init__(self, tables: dict[str, list[dict[str, Any]]]) -> None:
        super().__init__({"status": "ok", "data": {"value": HOUSE_MAP}})
        self.tables = tables
        self.asked: list[str] = []
        self.routes: list[dict[str, Any]] = []

    async def async_publish(
        self, hass: HomeAssistant, topic: str, payload: str
    ) -> None:
        if not topic.endswith("/action"):
            await super().async_publish(hass, topic, payload)
            return
        await asyncio.sleep(0)
        said = json.loads(payload)
        params = said["params"]
        router, start = params["ieee_address"], params["zdo_params"][0]
        assert params["network_address"] == int(router, 16)
        neighbours = params["cluster_key"] == 0x31
        if neighbours and start == 0:
            self.asked.append(router)
        table = self.tables.get(router) if neighbours else self.routes
        answer: dict[str, Any] = {"status": "error", "error": "no answer"}
        if table is not None:
            total = "neighborTableEntries" if neighbours else "routingTableEntries"
            lines = {"entryList": table[start : start + 2], total: len(table)}
            answer = {"status": "ok", "data": [0, lines]}
        answer["transaction"] = said["transaction"]
        reply = SimpleNamespace(payload=json.dumps(answer))
        self.callbacks[topic.replace("request", "response")](reply)


def _seen(found: mesh.Mesh, name: str) -> tuple[str | None, list[int | None]]:
    names = {n.key: n.name for n in found.nodes}
    node = next(n for n in found.nodes if n.name == name)
    lqis = [li.lqi for li in found.links if node.key in (li.a, li.b)]
    return names.get(node.partner or ""), lqis


async def test_one_device_is_found_at_its_new_parent(hass: HomeAssistant) -> None:
    _bridge(hass)
    # The one it left still tells of it; the new one has it on its second page.
    fake = RouterMqtt(
        {
            OLD: [_entry(BATTERY, 80, 1)],
            NEW: [
                _entry(HUB, 210, 2, 0),
                _entry("0x0c", 1, 4),
                {**_entry(BATTERY, 230, 1), "eui64": "0x0000000000000000"},
            ],
        }
    )
    reader = mesh.MeshReader(hass)
    with patch.object(mesh, "mqtt_client", return_value=fake):
        before = await reader.read(refresh=True)
        assert _seen(before, "Battery") == ("Old", [90])
        await reader.measure(f"zigbee:{BATTERY}", [f"zigbee:{NEW}"])
        after = await reader.read()
        assert fake.asked == [NEW]
        assert _seen(after, "Battery") == ("New", [230])
        assert _seen(await mesh.MeshReader(hass).read(), "Battery") == ("New", [230])
        # The map stays as of its scan.
        assert after.sources == before.sources
        # Not moved after all, and without a hint: its parent comes first.
        fake.asked.clear()
        fake.tables[NEW] = [_entry(BATTERY, 240, 1)]
        await reader.measure(f"zigbee:{BATTERY}")
        assert fake.asked == [NEW]
        assert _seen(await reader.read(), "Battery") == ("New", [240])


async def test_a_router_is_measured_with_its_way_on(hass: HomeAssistant) -> None:
    _bridge(hass)
    fake = RouterMqtt({OLD: [_entry(HUB, 120, 2, 0), _entry(NEW, 250, 2, 1)]})
    fake.routes = [
        {"destinationAddress": 0, "nextHopAddress": int(NEW, 16), "status": "ACTIVE"}
    ]
    reader = mesh.MeshReader(hass)
    with patch.object(mesh, "mqtt_client", return_value=fake):
        await reader.read(refresh=True)
        await reader.measure(f"zigbee:{OLD}")
        found = await reader.read()
    assert fake.asked == [OLD]
    assert _seen(found, "Old") == ("New", [250, 120]) or _seen(found, "Old") == (
        "New",
        [120, 250],
    )


async def test_a_device_paired_since_the_scan_is_found(hass: HomeAssistant) -> None:
    entry = _bridge(hass)
    _device(hass, entry, ("mqtt", "zigbee2mqtt_0xfe"), "Fresh")
    fake = RouterMqtt({NEW: [_entry("0xfe", 130, 1)]})
    reader = mesh.MeshReader(hass)
    with patch.object(mesh, "mqtt_client", return_value=fake):
        fresh = next(
            n for n in (await reader.read(refresh=True)).nodes if n.name == "Fresh"
        )
        assert fresh.role is None
        await reader.measure(fresh.key)
        assert _seen(await reader.read(), "Fresh") == ("New", [130])


async def test_the_likeliest_routers_are_asked_before_its_parent(
    hass: HomeAssistant,
) -> None:
    _bridge(hass)
    fake = RouterMqtt({})
    reader = mesh.MeshReader(hass)
    key, likely = f"zigbee:{BATTERY}", [f"zigbee:{OLD}", f"zigbee:{NEW}"]
    with patch.object(mesh, "mqtt_client", return_value=fake):
        before = await reader.read(refresh=True)
        with pytest.raises(HomeAssistantError) as err:
            await reader.measure(key, likely)
        # Nothing answered: what was known stays, and it is no word on the device.
        assert await reader.read() == before
        assert err.value.translation_key == "mesh_not_measured"
        assert fake.asked == [NEW, OLD, HUB]
        fake.tables = {OLD: [], NEW: [], HUB: []}
        with pytest.raises(HomeAssistantError) as gone:
            await reader.measure(key, likely)
        assert gone.value.translation_key == "mesh_not_heard"


async def test_measuring_that_fails_says_so(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    _bridge(hass)
    fake = RouterMqtt({})
    reader = mesh.MeshReader(hass)
    with patch.object(mesh, "mqtt_client", return_value=fake):
        await reader.read(refresh=True)
        with pytest.raises(HomeAssistantError) as gone:
            await reader.measure("zigbee:0x77")
        fake.async_subscribe = AsyncMock(side_effect=RuntimeError("broker"))  # type: ignore[method-assign]
        with pytest.raises(HomeAssistantError) as err:
            await reader.measure(f"zigbee:{BATTERY}")
    assert gone.value.translation_key == "mesh_not_heard"
    assert err.value.translation_key == "mesh_not_measured"
    assert "broker" in caplog.text


async def test_zha_reads_the_tables_of_single_routers(hass: HomeAssistant) -> None:
    _registry(hass, "zha")
    kinds = {OLD: "Router", NEW: "Router", BATTERY: "EndDevice"}
    devices = [
        {"ieee": i, "device_id": None, "name": i, "role": r} for i, r in kinds.items()
    ]
    child = {"ieee": BATTERY, "lqi": 90, "relationship": 1, "on_the_way": False}
    tables: dict[str, list[dict[str, Any]]] = {OLD: [child], NEW: []}
    scanned: list[str | None] = []

    async def scan(_: HomeAssistant, only: str | None = None) -> None:
        scanned.append(only)
        if only == NEW and tables[OLD]:
            tables[NEW] = [{**child, "lqi": 220}]

    reader = mesh.MeshReader(hass)
    with (
        patch.object(mesh, "_zha_tables", lambda _: (devices, tables)),
        patch.object(mesh, "_zha_scan", scan),
    ):
        await reader.measure(f"zigbee:{BATTERY}", [f"zigbee:{NEW}"])
        # The one it left still tells of it.
        assert _seen(await reader.read(), BATTERY) == (NEW, [220])
        await reader.measure(f"zigbee:{OLD}")
        # ZHA read it at its old one again by itself: that is where it is.
        tables[NEW] = []
        assert _seen(await reader.read(), BATTERY) == (OLD, [90])
        tables[OLD] = []
        with pytest.raises(HomeAssistantError):
            await reader.measure(f"zigbee:{BATTERY}")
    assert scanned[:2] == [NEW, OLD]
    assert sorted(scanned[2:], key=str) == [OLD, NEW]


async def test_zha_scans_only_the_device_asked_for(hass: HomeAssistant) -> None:
    topology = SimpleNamespace(scan=AsyncMock())
    app = SimpleNamespace(topology=topology, devices={OLD: "old", NEW: "new"})
    proxy = SimpleNamespace(gateway=SimpleNamespace(application_controller=app))
    with patch.object(mesh, "_zha_gateway", return_value=proxy):
        await mesh._zha_scan(hass, NEW)
        await mesh._zha_scan(hass)
    assert [c.args for c in topology.scan.await_args_list] == [(["new"],), ()]


async def test_a_thread_device_is_read_anew_by_the_matter_server(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, setup_entry: Any
) -> None:
    entry = _registry(hass, "matter")
    device = _device(hass, entry, _matter_ident(5), "Plug")
    client, fabric, schema = _client()
    client.interview_node = AsyncMock()
    ws = await hass_ws_client(hass)
    with patch.object(mesh, "_matter_client", return_value=(client, fabric, schema)):
        await ws.send_json_auto_id(
            {"type": f"{DOMAIN}/mesh_measure", "key": f"device:{device}"}
        )
        answer = await ws.receive_json()
        assert answer["success"]
        shown = {n["key"]: n["measurable"] for n in answer["result"]["nodes"]}
        assert shown.pop(f"device:{device}")
        other = next(iter(shown))
        await ws.send_json_auto_id({"type": f"{DOMAIN}/mesh_measure", "key": other})
        refused = await ws.receive_json()
    client.interview_node.assert_awaited_once_with(5)
    assert refused["error"]["translation_key"] == "mesh_not_heard"


async def test_a_scan_waits_for_a_device_being_measured(hass: HomeAssistant) -> None:
    _bridge(hass)
    fake = RouterMqtt({OLD: [_entry(BATTERY, 111, 1)]})
    reader = mesh.MeshReader(hass)
    with patch.object(mesh, "mqtt_client", return_value=fake):
        await reader.read(refresh=True)
        measuring = hass.async_create_task(reader.measure(f"zigbee:{BATTERY}"))
        await asyncio.sleep(0)
        scanned = await reader.read(refresh=True)
        await measuring
        # The scan came last, and what it found is not put back.
        assert _seen(scanned, "Battery") == ("Old", [90])
        assert _seen(await reader.read(), "Battery") == ("Old", [90])


async def test_a_bridge_beside_zha_is_asked_for_its_own_routers(
    hass: HomeAssistant,
) -> None:
    _bridge(hass)
    _registry(hass, "zha")
    fake = RouterMqtt({OLD: [_entry(BATTERY, 140, 1)]})
    scan = AsyncMock()
    reader = mesh.MeshReader(hass)
    with (
        patch.object(mesh, "mqtt_client", return_value=fake),
        patch.object(mesh, "_zha_tables", lambda _: ([], {})),
        patch.object(mesh, "_zha_scan", scan),
    ):
        await reader.read(refresh=True)
        scan.reset_mock()
        await reader.measure(f"zigbee:{BATTERY}")
        assert _seen(await reader.read(), "Battery") == ("Old", [140])
    scan.assert_not_awaited()


async def test_asked_for_twice_a_device_is_measured_once(hass: HomeAssistant) -> None:
    _bridge(hass)
    fake = RouterMqtt({NEW: [_entry(BATTERY, 200, 1)]})
    changes: list[int] = []
    reader = mesh.MeshReader(hass, lambda: changes.append(1))
    key = f"zigbee:{BATTERY}"
    with patch.object(mesh, "mqtt_client", return_value=fake):
        await reader.read(refresh=True)
        assert (reader.version, len(changes)) == (1, 1)
        await asyncio.gather(
            reader.measure(key, [f"zigbee:{NEW}"]),
            reader.measure(key, [f"zigbee:{NEW}"]),
        )
        assert fake.asked == [NEW]
        # Whoever shows the mesh learns that it is another.
        assert (reader.version, len(changes)) == (2, 2)
        # Waiting for another to be through has an end too.
        async with reader._measuring:
            with (
                patch.object(mesh, "MEASURE_SECONDS", 0.05),
                pytest.raises(HomeAssistantError) as err,
            ):
                await reader.measure(key)
        assert err.value.translation_key == "mesh_not_measured"


async def test_the_panel_has_a_device_join_anew(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    client = await hass_ws_client(hass)
    rejoins = setup_entry.runtime_data.rejoins
    with (
        patch.object(rejoins, "start", AsyncMock()) as start,
        patch.object(rejoins, "stop", AsyncMock()) as stop,
    ):
        await client.send_json_auto_id({"type": f"{DOMAIN}/mesh_rejoin", "key": "k"})
        assert (await client.receive_json())["success"]
        key, choose = start.await_args.args
        assert key == "k"
        assert (await choose("k")).router is None
        start.side_effect = HomeAssistantError(
            translation_domain=DOMAIN, translation_key="mesh_not_followed"
        )
        await client.send_json_auto_id({"type": f"{DOMAIN}/mesh_rejoin", "key": "k"})
        assert (await client.receive_json())["error"]["code"] == "mesh_not_followed"
        await client.send_json_auto_id(
            {"type": f"{DOMAIN}/mesh_rejoin_stop", "key": "k"}
        )
        assert (await client.receive_json())["success"]
        stop.assert_awaited_once_with("k")
        with patch.object(rejoins, "go_on") as go_on:
            await client.send_json_auto_id(
                {"type": f"{DOMAIN}/mesh_rejoin_go_on", "key": "k", "skip": True}
            )
            assert (await client.receive_json())["success"]
        go_on.assert_called_once_with("k", True)
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    await client.receive_json()
    event = (await client.receive_json())["event"]
    assert (event["rejoins"], event["mesh"]) == ({}, 0)
    await hass.config_entries.async_unload(setup_entry.entry_id)
    for command in ("mesh_rejoin", "mesh_rejoin_stop", "mesh_rejoin_go_on"):
        await client.send_json_auto_id({"type": f"{DOMAIN}/{command}", "key": "k"})
        assert (await client.receive_json())["error"]["code"] == "not_loaded"


async def test_a_silent_router_holds_up_none_of_the_others(hass: HomeAssistant) -> None:
    _bridge(hass)

    class Silent(RouterMqtt):
        async def async_publish(self, hass: Any, topic: str, payload: str) -> None:
            params = json.loads(payload).get("params", {})
            if params.get("ieee_address") == NEW and self.asked.count(NEW) < 1:
                self.asked.append(NEW)
                return
            await super().async_publish(hass, topic, payload)

    key = f"zigbee:{BATTERY}"
    likely = [f"zigbee:{NEW}", f"zigbee:{OLD}"]
    for table, asked in (
        ({OLD: [_entry(BATTERY, 80, 1)]}, [NEW, OLD]),
        # Heard by none of them, the silent one is asked once more.
        ({OLD: [], HUB: [], NEW: [_entry(BATTERY, 200, 1)]}, [NEW, OLD, HUB, NEW]),
    ):
        fake = Silent(table)
        reader = mesh.MeshReader(hass)
        with (
            patch.object(mesh, "mqtt_client", return_value=fake),
            patch.object(mesh, "QUICK_SECONDS", 0.05),
        ):
            await reader.read(refresh=True)
            await reader.measure(key, likely)
        assert fake.asked == asked
