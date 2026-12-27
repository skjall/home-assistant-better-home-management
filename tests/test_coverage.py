"""What a battery device would get anywhere on a floor."""

from __future__ import annotations

from dataclasses import replace
from typing import Any

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.better_home_management.coverage import (
    Coverage,
    cover,
    measured_as,
)
from custom_components.better_home_management.mesh import (
    Link,
    Mesh,
    Network,
    Node,
    Strength,
)
from custom_components.better_home_management.mesh_log import Past
from custom_components.better_home_management.model import (
    Floor,
    House,
    Plan,
    Radio,
    Wall,
)

ZIGBEE, THREAD = Network.ZIGBEE, Network.THREAD


def _house(*devices: tuple[str, float, float], **more: Any) -> House:
    """Ten metres by four, a wall across the middle, ten units a metre."""
    ends = [(0.0, 0.0), (100.0, 0.0), (100.0, 40.0), (0.0, 40.0)]
    walls = [(a, b) for a, b in zip(ends, ends[1:] + ends[:1], strict=True)]
    walls.append(((50.0, 0.0), (50.0, 40.0)))
    floor = Floor(
        "f",
        plan=Plan(scale=10),
        walls=tuple(Wall(str(i), line, 0.1) for i, line in enumerate(walls)),
        radios=tuple(Radio(k, k, (x, y)) for k, x, y in devices),
    )
    return House(floors=(replace(floor, **more),))


def _mesh(network: Network, *links: tuple[str, str, int], **roles: str) -> Mesh:
    nodes = [
        Node(k, network, k, role=role, partner="hub" if k != "hub" else None)
        for k, role in roles.items()
    ]
    power = network is THREAD
    return Mesh(
        tuple(nodes),
        tuple(
            Link(
                a,
                b,
                network,
                Strength.STRONG,
                None if power else q,
                q if power else None,
            )
            for a, b, q in links
        ),
    )


def _at(found: Coverage | None, x: float, y: float) -> int:
    assert found is not None
    column = int((x * 10 - found.at[0]) / found.side)
    row = int((y * 10 - found.at[1]) / found.side)
    return found.values[row * found.columns + column]


def _cover(house: House, mesh: Mesh, network: Network = ZIGBEE) -> Coverage | None:
    return cover(house, "f", mesh, set(), {}, network)


def test_it_falls_with_the_distance_and_behind_a_wall() -> None:
    house = _house(("hub", 10.0, 20.0))
    found = _cover(house, _mesh(ZIGBEE, hub="coordinator"))
    assert found is not None
    assert len(found.values) % found.columns == 0
    near, before, behind = (_at(found, x, 2) for x in (0.5, 4.7, 5.3))
    assert near > before > behind
    # The wall costs more than that half a metre alone.
    assert before - behind > _at(found, 4.1, 2) - before


def test_a_router_serves_no_better_than_its_own_way_on() -> None:
    house = _house(("hub", 10.0, 20.0), ("lamp", 90.0, 20.0))
    roles = {"hub": "coordinator", "lamp": "router"}
    good = _cover(house, _mesh(ZIGBEE, ("hub", "lamp", 180), **roles))
    bad = _cover(house, _mesh(ZIGBEE, ("hub", "lamp", 60), **roles))
    assert _at(good, 9, 2) > 150
    assert _at(bad, 9, 2) <= 60


def test_only_who_passes_on_serves_a_place() -> None:
    house = _house(("hub", 10.0, 20.0), ("sensor", 90.0, 20.0))
    plain = _cover(house, _mesh(THREAD, hub="border_router"), THREAD)
    for role in ("reed", "sleepy_end_device"):
        mesh = _mesh(THREAD, hub="border_router", sensor=role)
        assert _cover(house, mesh, THREAD) == plain
    better = _cover(house, _mesh(THREAD, hub="border_router", sensor="router"), THREAD)
    assert _at(better, 9, 2) > _at(plain, 9, 2)
    assert plain is not None
    assert all(-120 <= value <= -20 for value in plain.values)


def test_where_nothing_can_be_said_there_is_none() -> None:
    mesh = _mesh(ZIGBEE, hub="coordinator")
    # Its place is not known.
    assert _cover(_house(), mesh) is None
    house = _house(("hub", 10.0, 20.0))
    assert cover(house, "other", mesh, set(), {}, ZIGBEE) is None
    assert cover(house, "f", mesh, {"hub"}, {}, ZIGBEE) is None
    # An imported plan tells no metres before it has its scale.
    assert _cover(_house(("hub", 10.0, 20.0), plan=Plan(svg="<svg/>")), mesh) is None


def test_a_large_floor_has_larger_squares_and_one_without_walls_its_plan() -> None:
    mesh = _mesh(ZIGBEE, hub="coordinator")
    plan = Plan(width=1000, height=700, scale=10)
    found = _cover(_house(("hub", 10.0, 20.0), walls=(), plan=plan), mesh)
    assert found is not None
    assert (found.at, found.side > 5) == ((0.0, 0.0), True)
    assert 800 < len(found.values) < 1000


def test_looked_back_it_is_as_it_was_then() -> None:
    roles = {"hub": "border_router", "lamp": "router", "far": "router"}
    now = _mesh(THREAD, ("hub", "lamp", -50), ("hub", "far", -60), **roles)
    # The lamp was away, and the far one had another partner and a link to it.
    then = measured_as(
        now, THREAD, Past({("far", "hub"): -70, ("far", "old"): -80}, {"far": "old"})
    )
    assert [(li.a, li.b, li.lqi, li.rssi) for li in then.links] == [
        ("far", "hub", None, -70),
        ("far", "old", None, -80),
    ]
    assert {n.key: n.partner for n in then.nodes} == {"hub": None, "far": "old"}
    mesh = _mesh(ZIGBEE, ("hub", "lamp", 200), hub="coordinator", lamp="router")
    then = measured_as(mesh, ZIGBEE, Past({("hub", "lamp"): 120}, {}))
    assert [(li.lqi, li.rssi) for li in then.links] == [(120, None)]
    # Nothing written down says nothing of any place.
    house = _house(("hub", 10.0, 20.0))
    assert _cover(house, measured_as(mesh, ZIGBEE, Past({}, {}))) is None


@pytest.mark.parametrize("more", [{}, {"days": 7}, {"days": 7, "start": 1767225600}])
async def test_the_panel_asks_for_it(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: Any,
    more: dict[str, Any],
) -> None:
    client = await hass_ws_client(hass)
    ask = {
        "type": "better_home_management/mesh_coverage",
        "network": "zigbee",
        "floor": "nowhere",
        **more,
    }
    await client.send_json_auto_id(ask)
    answer = await client.receive_json()
    assert (answer["success"], answer["result"]) == (True, None)
    await client.send_json_auto_id(ask | {"days": 2})
    assert not (await client.receive_json())["success"]
    await hass.config_entries.async_unload(setup_entry.entry_id)
    await client.send_json_auto_id(ask)
    assert not (await client.receive_json())["success"]
