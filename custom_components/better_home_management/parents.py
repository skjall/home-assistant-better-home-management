"""Which Zigbee battery device would do much better at another parent.

It holds on to the one it has and measures no other. What the others would be
to it comes from the radio map, which learns it from the links the routers
measured among each other, across the plan of the house.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass, field
from typing import Final

from .const import DEFAULT_SCALE
from .mesh import ZIGBEE_MEDIUM, ZIGBEE_STRONG, Mesh, Network, Node
from .model import DeviceOnWall, Door, Floor, House, Opening, Point
from .radio_map import RadioMap, Segment, Spot

# From this much link quality more, another parent is worth the change: where
# measured links were hidden and foretold, it was better every time, and in 97
# of 100 by 20 or more.
WORTH: Final = 40
# A link this good works: nobody has to go to its device for a better one.
GOOD: Final = 180
# Two parents this close count as alike; then the better way on decides.
ALIKE: Final = 10
# How far in front of the line of its wall a device on it stands, in metres.
BEFORE_WALL: Final = 0.3
SENDS: Final = frozenset({"router", "coordinator"})


@dataclass(frozen=True, slots=True)
class Better:
    """The parent a device would do much better at, and the link expected."""

    key: str
    lqi: int


@dataclass(frozen=True, slots=True)
class Parents:
    """What the radio map says of the parents."""

    better: dict[str, Better] = field(default_factory=dict)
    # By battery device, the routers by the link expected, the best first.
    likely: dict[str, list[str]] = field(default_factory=dict)
    # By battery device, the one to end up at once it is being led to a better
    # one; none where it has the best already, or one as good. What is good
    # enough to be left alone is not good enough to stop halfway.
    aims: dict[str, Better] = field(default_factory=dict)


def metres_of(floor: Floor) -> tuple[float, Point] | None:
    """Give a plan's units for a metre, and the point it is measured from."""
    scale = floor.plan.scale or (None if floor.plan.svg else DEFAULT_SCALE)
    return (scale, floor.anchor or (0.0, 0.0)) if scale else None


def _middle(line: Segment) -> Point:
    return (line[0][0] + line[1][0]) / 2, (line[0][1] + line[1][1]) / 2


def _before_wall(
    item: DeviceOnWall, line: Segment, floor: Floor, scale: float
) -> Point:
    """Give the place of a device on a wall: in front of it, in its room."""
    at = _middle(line)
    rooms = [r.point for r in floor.rooms if r.area_id == item.area_id and r.point]
    length = math.dist(*line)
    if not rooms or not length:
        return at
    room = min(rooms, key=lambda p: math.dist(p, at))
    nx, ny = (line[0][1] - line[1][1]) / length, (line[1][0] - line[0][0]) / length
    inwards = (room[0] - at[0]) * nx + (room[1] - at[1]) * ny
    off = math.copysign(BEFORE_WALL * scale, inwards)
    return at[0] + nx * off, at[1] + ny * off


def spots_of(
    house: House, mesh: Mesh, areas: Mapping[str, str | None]
) -> dict[str, Spot]:
    """Give where each device of the mesh stands.

    Put there by hand counts first, then an object on the plan whose entity is
    the device's, then the middle of its room, which is a rough guess. In which
    part of a room that lies in several it stands is not known.
    """
    by_hand: dict[str, Spot] = {}
    drawn: dict[str, Spot] = {}
    rooms: dict[str, list[Spot]] = defaultdict(list)
    for level, floor in enumerate(house.floors):
        if (metres := metres_of(floor)) is None:
            continue
        scale, origin = metres
        anchored = floor.anchor is not None

        def spot(p: Point, rough: bool = False) -> Spot:
            at = (p[0] - origin[0]) / scale, (p[1] - origin[1]) / scale  # noqa: B023
            return Spot(level, at, anchored, rough)  # noqa: B023

        for radio in floor.radios:
            by_hand.setdefault(radio.node, spot(radio.point))
        items: list[Door | Opening | DeviceOnWall] = [
            *floor.doors,
            *floor.openings,
            *floor.radiators,
            *floor.room_thermostats,
        ]
        for item in items:
            key = mesh.entities.get(item.entity_id or "")
            roof = item.roof if isinstance(item, Opening) else None
            point = roof.point if roof else item.line and _middle(item.line)
            if isinstance(item, DeviceOnWall) and item.line:
                point = _before_wall(item, item.line, floor, scale)
            if key and point:
                drawn.setdefault(key, spot(point))
        for room in floor.rooms:
            if room.point:
                rooms[room.area_id].append(spot(room.point, rough=True))
    guessed = {
        n.key: parts[0]
        for n in mesh.nodes
        if len(parts := rooms.get(areas.get(n.key) or "", [])) == 1
    }
    return guessed | drawn | by_hand


def walls_of(house: House) -> dict[int, list[Segment]]:
    """Give by floor the walls that hold radio back, in metres."""
    walls: dict[int, list[Segment]] = {}
    for level, floor in enumerate(house.floors):
        if (metres := metres_of(floor)) is None:
            continue
        scale, (x0, y0) = metres
        walls[level] = [
            (
                ((a[0] - x0) / scale, (a[1] - y0) / scale),
                ((b[0] - x0) / scale, (b[1] - y0) / scale),
            )
            for a, b in (wall.line for wall in floor.walls if not wall.permeable)
        ]
    return walls


def ways_of(nodes: dict[str, Node], lqi: dict[tuple[str, str], int]) -> dict[str, int]:
    """Give the weakest link on each router's way to the coordinator.

    One whose way is not told has its best link to another router for it; one
    that hears none has no way, and takes nobody.
    """
    best: dict[str, int] = defaultdict(int)
    for (a, b), quality in lqi.items():
        if a in nodes and b in nodes and nodes[b].role in SENDS:
            best[a] = max(best[a], quality)
    ways: dict[str, int] = {}
    for key, node in nodes.items():
        if node.role not in SENDS:
            continue
        way, at, seen = 255, node, {key}
        while at.role != "coordinator":
            following = nodes.get(at.partner or "")
            if following is None or following.key in seen:
                way = min(way, best[at.key])
                break
            way = min(way, lqi.get((at.key, following.key), best[at.key]))
            seen.add(following.key)
            at = following
        ways[key] = way
    return ways


def _meshes(
    nodes: Collection[str], pairs: Collection[tuple[str, str]]
) -> dict[str, str]:
    """Give by device one that stands for its mesh: a house may have several.

    No device hears one of another mesh, so what hangs together is one.
    """
    heard: dict[str, list[str]] = defaultdict(list)
    for a, b in pairs:
        heard[a].append(b)
    mesh_of: dict[str, str] = {}
    for start in nodes:
        waiting = [] if start in mesh_of else [start]
        while waiting:
            key = waiting.pop()
            if key not in mesh_of:
                mesh_of[key] = start
                waiting += heard[key]
    return mesh_of


def find_parents(
    house: House, mesh: Mesh, gone: Collection[str], areas: Mapping[str, str | None]
) -> Parents:
    """Find the battery devices much better off elsewhere, and where."""
    nodes = {
        n.key: n
        for n in mesh.nodes
        if n.network is Network.ZIGBEE and n.key not in gone
    }
    lqi = {
        pair: link.lqi
        for link in mesh.links
        if link.network is Network.ZIGBEE and link.lqi is not None
        for pair in ((link.a, link.b), (link.b, link.a))
        if link.a in nodes and link.b in nodes
    }
    battery = {k for k, n in nodes.items() if n.role not in SENDS}
    radio = RadioMap(
        spots_of(house, mesh, areas),
        walls_of(house),
        [(a, b, q) for (a, b), q in lqi.items() if a < b],
        battery,
    )
    ways = ways_of(nodes, lqi)
    mesh_of = _meshes(nodes, lqi)
    heard = {key for pair in lqi for key in pair}
    found = Parents()
    for key in battery:
        expected = {
            router: quality
            for router in ways
            # One that nobody hears could be of any.
            if (key not in heard or mesh_of[router] == mesh_of[key])
            and (quality := radio.expect(router, key)) is not None
        }
        found.likely[key] = sorted(expected, key=lambda k: -expected[k])
        parent = nodes[key].partner or ""
        now = lqi.get((key, parent))
        if now is None:
            continue
        # Routers look for their way anew all the time: it may not be worse than
        # the link the device has, but it does not outweigh a better one.
        others = [
            (quality, router)
            for router, quality in expected.items()
            if router != parent
            # It cannot be opened alone, so no device can be led there.
            and nodes[router].role != "coordinator"
            and quality - now > ALIKE
            and ways[router] >= max(ZIGBEE_MEDIUM, min(now, ZIGBEE_STRONG))
        ]
        if others:
            best = max(others)[0]
            alike = [other for other in others if best - other[0] <= ALIKE]
            quality, router = max(alike, key=lambda o: (ways[o[1]], o[0]))
            aim = Better(router, round(quality))
            if now < GOOD and quality - now >= WORTH:
                found.better[key] = found.aims[key] = aim
            elif best - expected.get(parent, 0) > ALIKE:
                found.aims[key] = aim
    return found
