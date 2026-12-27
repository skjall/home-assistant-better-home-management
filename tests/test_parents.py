"""Which battery device would do better at another parent."""

from __future__ import annotations

import itertools
import math
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from custom_components.better_home_management import parents, radio_map
from custom_components.better_home_management.const import DEFAULT_SCALE
from custom_components.better_home_management.mesh import (
    Link,
    Mesh,
    Network,
    Node,
    zigbee_strength,
)
from custom_components.better_home_management.model import (
    Door,
    Floor,
    House,
    Opening,
    Plan,
    Radiator,
    Radio,
    RoofPlace,
    Room,
    Wall,
)
from custom_components.better_home_management.parents import (
    Parents,
    find_parents,
    spots_of,
)
from custom_components.better_home_management.radio_map import (
    RadioMap,
    Spot,
    _walls_between,
)

# Metres; a wall runs down the middle, at x = 5.
LAMPS = {
    f"lamp{i}": (float(x), float(y))
    for i, (x, y) in enumerate(itertools.product((1, 3, 7, 9), (1, 3, 5)))
}
WALL = ((5.0, -1.0), (5.0, 7.0))


def _truth(a: tuple[float, float], b: tuple[float, float], wall: float) -> int:
    walls = (a[0] < 5) != (b[0] < 5)
    return round(210 - 90 * math.log10(max(math.dist(a, b), 0.5)) - wall * walls)


def _links(wall: float) -> list[tuple[str, str, int]]:
    return [
        (a, b, max(1, _truth(LAMPS[a], LAMPS[b], wall)))
        for a, b in itertools.combinations(LAMPS, 2)
    ]


def test_a_link_never_measured_is_foretold_through_the_wall() -> None:
    spots = {k: Spot(0, p) for k, p in LAMPS.items()} | {"new": Spot(0, (4.0, 2.0))}
    for wall in (10, 45):
        links = _links(wall)
        hidden = [link for link in links if link[:2] != ("lamp0", "lamp7")]
        told = RadioMap(spots, {0: [WALL]}, hidden)
        real = _truth(LAMPS["lamp0"], LAMPS["lamp7"], wall)
        assert told.expect("lamp0", "lamp7") == pytest.approx(real, abs=8)
        near, behind = told.expect("lamp3", "new"), told.expect("lamp6", "new")
        assert near is not None and behind is not None and near > behind


def test_a_place_that_differs_counts_for_what_stands_there() -> None:
    spots = {k: Spot(0, p) for k, p in LAMPS.items()} | {"new": Spot(0, (9.0, 1.2))}
    # Something swallows what lamp0 hears from that corner, nothing else.
    spoilt = [
        (a, b, q - 60 if (a, b) == ("lamp0", "lamp9") else q) for a, b, q in _links(10)
    ]
    plain = RadioMap(spots, {0: [WALL]}, _links(10)).expect("lamp0", "new")
    after = RadioMap(spots, {0: [WALL]}, spoilt).expect("lamp0", "new")
    assert plain is not None and after is not None and after < plain - 15


def test_walls_are_counted_once_and_not_the_one_a_device_is_in() -> None:
    joint = [((5.0, -5.0), (5.0, 0.0)), ((5.0, 0.0), (5.0, 5.0))]
    assert _walls_between((0.0, 0.0), (10.0, 0.0), joint) == 1
    assert _walls_between((0.0, 1.0), (10.0, 1.0), joint) == 1
    assert _walls_between((5.0, 1.0), (10.0, 1.0), joint) == 0
    assert _walls_between((5.0, -4.0), (5.0, 4.0), joint) == 0
    assert _walls_between((0.0, 6.0), (10.0, 6.0), joint) == 0


def test_the_panel_draws_by_the_same_scale() -> None:
    panel = Path(radio_map.__file__).parent / "frontend" / "panel.js"
    assert f"const DEFAULT_SCALE = {DEFAULT_SCALE:g};" in panel.read_text("utf-8")


def test_nothing_measured_goes_by_what_is_usual() -> None:
    spots = {
        "a": Spot(0, (0.0, 0.0), True),
        "b": Spot(0, (3.0, 0.0), True),
        "up": Spot(1, (0.0, 0.0), True),
        "loose": Spot(1, (0.0, 0.0)),
        "about": Spot(0, (0.0, 0.0), rough=True),
    }
    told = RadioMap(spots, {}, [], ["b"])
    assert told.expect("a", "b") == pytest.approx(227 - 97 * math.log10(3) - 30)
    assert told.expect("a", "up") == pytest.approx(227 - 97 * math.log10(3) - 35)
    assert told.expect("a", "about") == pytest.approx(227 - 97 * math.log10(2))
    # Where one floor lies over the other is not known; nor where that one is.
    assert told.expect("a", "loose") is None
    assert told.expect("a", "nowhere") is None


def _mesh(
    parent: str = "lamp11", now: int = 70, hub: int = 220, **more: Any
) -> tuple[Mesh, House]:
    """The lamps all on their way through lamp5, a sensor beside lamp0."""
    zigbee = Network.ZIGBEE
    nodes = [
        Node("hub", zigbee, "Hub", role="coordinator"),
        *(
            Node(
                k, zigbee, k, role="router", partner="hub" if k == "lamp5" else "lamp5"
            )
            for k in LAMPS
        ),
        Node("sensor", zigbee, "Sensor", role="enddevice", partner=parent),
    ]
    found = [*_links(10), ("hub", "lamp5", hub), ("sensor", parent, now)]
    links = [Link(a, b, zigbee, zigbee_strength(q), q) for a, b, q in found]
    scaled = {k: (x * 10, y * 10) for k, (x, y) in LAMPS.items()}
    floor = Floor(
        "f",
        plan=Plan(scale=10),
        walls=(Wall("w", ((50.0, -10.0), (50.0, 70.0)), 0.1),),
        radios=tuple(Radio(k, k, p) for k, p in scaled.items()),
        **{
            "openings": (
                Opening("o", "r", "binary_sensor.s", line=((8.0, 18.0), (12.0, 18.0))),
            ),
            **more,
        },
    )
    entities = {"binary_sensor.s": "sensor"}
    return Mesh(tuple(nodes), tuple(links), (), entities), House(floors=(floor,))


def _find(found: tuple[Mesh, House], **areas: str) -> Parents:
    return find_parents(found[1], found[0], set(), areas)


def test_a_sensor_far_from_its_parent_is_better_off_near_by() -> None:
    parents = _find(_mesh())
    better = parents.better["sensor"]
    assert better.key in ("lamp0", "lamp1")
    assert better.lqi > 150
    assert "lamp11" in parents.likely["sensor"][3:]


def test_a_link_that_is_good_enough_is_left_alone() -> None:
    with patch.object(parents, "GOOD", 71):
        assert _find(_mesh(now=70)).better
        found = _find(_mesh(now=71))
        assert not found.better
        # Being led to a better one, it is not left halfway.
        assert found.aims["sensor"].key in ("lamp0", "lamp1")
    assert not _find(_mesh("lamp0", 150)).aims


def test_what_would_not_help_is_not_named() -> None:
    # Already well where it is.
    assert not _find(_mesh("lamp0", 200)).better
    # The way on from there is worse than the link it has.
    assert not _find(_mesh(now=100, hub=90)).better
    assert _find(_mesh(now=100, hub=110)).better
    # Or weak, however bad the one it has.
    assert not _find(_mesh(now=20, hub=60)).better


def test_a_device_not_on_the_plan_counts_as_in_its_room() -> None:
    room = {"openings": (), "rooms": (Room("r", point=(10.0, 20.0)),)}
    near = _find(_mesh(**room), sensor="r").better["sensor"].key
    assert math.dist(LAMPS[near], (1.0, 2.0)) < 3
    assert _find(_mesh(**room)) == Parents({}, {"sensor": []})


def test_roof_windows_and_doors_tell_the_place_too() -> None:
    roof = Opening("o", "r", "binary_sensor.s", roof=RoofPlace((10.0, 20.0), 1, 1))
    assert "sensor" in _find(_mesh(openings=(roof,))).better
    door = Door("d", ("r", "q"), "binary_sensor.s", line=((8.0, 18.0), (12.0, 18.0)))
    assert "sensor" in _find(_mesh(openings=(), doors=(door,))).better


def test_an_imported_plan_without_a_scale_tells_no_distance() -> None:
    mesh, house = _mesh()
    floor = house.floors[0]
    plain = Floor(floor.id, plan=Plan(svg="<svg/>"), radios=floor.radios)
    assert not find_parents(House(floors=(plain,)), mesh, set(), {}).better


def test_routers_whose_way_is_not_told_go_by_their_best_link() -> None:
    mesh, house = _mesh()
    nodes = tuple(
        Node(n.key, n.network, n.name, role=n.role, partner=None)
        if n.role == "router"
        else n
        for n in mesh.nodes
    )
    untold = Mesh(nodes, mesh.links, (), mesh.entities)
    assert "sensor" in find_parents(house, untold, set(), {}).better


def test_a_link_of_no_quality_is_the_worst_not_none() -> None:
    assert "sensor" in _find(_mesh(now=0)).better


def test_a_router_of_another_mesh_is_no_parent() -> None:
    mesh, house = _mesh()
    best = _find((mesh, house)).better["sensor"].key
    # The one beside it now belongs to a mesh with a hub of its own.
    other = Node("hub2", Network.ZIGBEE, "Hub 2", role="coordinator")
    links = tuple(k for k in mesh.links if best not in (k.a, k.b))
    links += (Link("hub2", best, Network.ZIGBEE, zigbee_strength(250), 250),)
    apart = Mesh((*mesh.nodes, other), links, (), mesh.entities)
    parents = _find((apart, house))
    assert parents.better["sensor"].key != best
    assert best not in parents.likely["sensor"]


def test_a_room_in_several_parts_tells_no_place() -> None:
    parts = (Room("r", point=(10.0, 20.0)), Room("r", point=(90.0, 20.0)))
    assert not _find(_mesh(openings=(), rooms=parts), sensor="r").better


def test_a_radiator_stands_on_the_side_of_its_room() -> None:
    line = ((50.0, 10.0), (50.0, 20.0))
    for x, side in ((20.0, 4.7), (80.0, 5.3)):
        mesh, house = _mesh(
            openings=(),
            radiators=(Radiator("h", "r", "binary_sensor.s", line),),
            rooms=(Room("r", point=(x, 15.0)),),
        )
        assert spots_of(house, mesh, {})["sensor"].at == pytest.approx((side, 1.5))
    mesh, house = _mesh(
        openings=(), radiators=(Radiator("h", "r", "binary_sensor.s", line),)
    )
    assert spots_of(house, mesh, {})["sensor"].at == (5.0, 1.5)


def test_the_coordinator_is_not_named_for_it_cannot_be_opened_alone() -> None:
    mesh, house = _mesh()
    best = _find((mesh, house)).better["sensor"].key
    nodes = tuple(
        Node(n.key, n.network, n.name, role="coordinator") if n.key == best else n
        for n in mesh.nodes
    )
    parents = _find((Mesh(nodes, mesh.links, (), mesh.entities), house))
    assert parents.better["sensor"].key != best
    assert best in parents.likely["sensor"]
