"""How well a battery device would be served, at each place of a floor.

Between the devices nothing is measured. What a place gets is foretold by the
radio map from how the routers hear each other, through the walls, from the
router that serves it best. In a Zigbee network the way on from there counts as
well: a lamp beside it helps little that hardly reaches the coordinator. Thread
tells no such way, and may have several ways out; there the first link counts.
"""

from __future__ import annotations

import math
from collections.abc import Collection, Mapping
from dataclasses import dataclass, replace
from typing import Final

from .mesh import MEASURE, Link, Mesh, Network, Strength
from .mesh_log import Past
from .model import House, Point
from .parents import SENDS, metres_of, spots_of, walls_of, ways_of
from .radio_map import POWER, QUALITY, RadioMap, Spot

# Those that pass on what others send: a router only able to be one does not.
_PASS_ON: Final = {
    Network.ZIGBEE: SENDS,
    Network.THREAD: frozenset({"router", "leader", "border_router"}),
}
_SCALES: Final = {Network.ZIGBEE: QUALITY, Network.THREAD: POWER}
# How far apart the places are, in metres, and how many there are at most.
APART: Final = 0.5
PLACES: Final = 900


@dataclass(frozen=True, slots=True)
class Coverage:
    """What is expected in each square of a floor, row by row from the top left."""

    # The corner it begins at and the side of a square, in units of the plan.
    at: Point
    side: float
    columns: int
    values: tuple[int, ...]


def measured_as(mesh: Mesh, network: Network, then: Past) -> Mesh:
    """Give the mesh as a network of it was measured then.

    A device not heard then was not there: it served nobody.
    """
    power = MEASURE[network] == "rssi"
    links = tuple(
        Link(
            a,
            b,
            network,
            Strength.UNKNOWN,
            lqi=None if power else value,
            rssi=value if power else None,
        )
        for (a, b), value in then.links.items()
    )
    heard = {key for pair in then.links for key in pair}
    nodes = tuple(
        replace(n, partner=then.partners.get(n.key, n.partner))
        for n in mesh.nodes
        if n.key in heard
    )
    return replace(mesh, nodes=nodes, links=links)


def cover(
    house: House,
    floor_id: str,
    mesh: Mesh,
    gone: Collection[str],
    areas: Mapping[str, str | None],
    network: Network,
) -> Coverage | None:
    """Foretell how well each place of a floor is served; None where unknown."""
    level = next((i for i, f in enumerate(house.floors) if f.id == floor_id), None)
    if level is None or (metres := metres_of(house.floors[level])) is None:
        return None
    nodes = {n.key: n for n in mesh.nodes if n.network is network and n.key not in gone}
    found = {
        (link.a, link.b): value
        for link in mesh.links
        if link.network is network
        and link.a in nodes
        and link.b in nodes
        and (value := getattr(link, MEASURE[network])) is not None
    }
    routers = {k for k, n in nodes.items() if n.role in _PASS_ON[network]}
    spots, scale = spots_of(house, mesh, areas), _SCALES[network]
    limits: dict[str, float] = dict.fromkeys(routers, scale.most)
    if network is Network.ZIGBEE:
        both = found | {(b, a): value for (a, b), value in found.items()}
        limits |= ways_of(nodes, both)
    radio = RadioMap(
        spots,
        walls_of(house),
        [(a, b, value) for (a, b), value in found.items()],
        nodes.keys() - routers,
        scale,
    )
    floor, (unit, origin) = house.floors[level], metres
    ends = [p for wall in floor.walls for p in wall.line] or [
        (0.0, 0.0),
        (floor.plan.width, floor.plan.height),
    ]
    x0, y0 = min(p[0] for p in ends), min(p[1] for p in ends)
    width, height = max(p[0] for p in ends) - x0, max(p[1] for p in ends) - y0
    side = max(APART * unit, math.sqrt(width * height / PLACES))
    columns, rows = math.ceil(width / side) or 1, math.ceil(height / side) or 1
    values: list[int] = []
    for i in range(rows * columns):
        x, y = x0 + (i % columns + 0.5) * side, y0 + (i // columns + 0.5) * side
        at = (x - origin[0]) / unit, (y - origin[1]) / unit
        best = radio.best_at(Spot(level, at, floor.anchor is not None), limits)
        if best is None:
            return None
        values.append(round(best))
    return Coverage((x0, y0), side, columns, tuple(values))
