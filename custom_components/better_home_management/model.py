"""The house as the user drew it: walls, rooms, the doors between them, the openings.

A house has one or more floors, each with its own plan. The rule does not
care which floor a room is on: an area is one room however many parts of it
are drawn, so the floors only sort the drawing.

Walls come first, as in any floor plan program: each is a line along its
middle with a thickness of its own. A room is not drawn; it is the space the
walls enclose around its point, and the panel works that space out.

One structure carries both the topology the calculation needs and the
geometry the panel draws, so the two cannot disagree: a door is a segment on
the plan *and* the connection between two areas.

The panel sends the whole structure back on save; it is validated here, on the
way in, and again when it is loaded, so a hand-edited or older store cannot
smuggle in a shape the calculation does not expect.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import asdict, dataclass, field, replace
from enum import StrEnum
from itertools import pairwise
from typing import Any, Final

import probatio

from .const import (
    DEFAULT_CLOSE_DELAY,
    DEFAULT_OPEN_DELAY,
    MAX_DELAY_SECONDS,
    MAX_DOOR_ANGLE,
    MAX_KNEE_METRES,
    MAX_LOCKS,
    MAX_SKYLIGHT_METRES,
    MAX_SLOPE_ANGLE,
    MAX_STAIR_METRES,
    MAX_WALL_METRES,
    MIN_STAIR_METRES,
)

type Point = tuple[float, float]

_POINT = probatio.All([probatio.Coerce(float)], probatio.Length(min=2, max=2))
_SEGMENT = probatio.Any(None, probatio.All([_POINT], probatio.Length(min=2, max=2)))
_ID = probatio.All(str, probatio.Length(min=1, max=64))

# The side of a door where no room is: outside. Never an area id - those are
# slugs, without "@".
OUTSIDE: Final = "@outside"


class HandInCold(StrEnum):
    """What turning a thermostat up does while cold comes in."""

    # It holds: the room is heated until the cold has stopped once.
    ALLOWED = "allowed"
    # It is set back to the frost protection.
    BLOCKED = "blocked"


_HAND_IN_COLD = probatio.Optional("hand_in_cold", default=HandInCold.ALLOWED.value)
_HAND_IN_COLD_VALUES = probatio.In([str(mode) for mode in HandInCold])

ROOM_SCHEMA = probatio.Schema(
    {
        probatio.Required("area_id"): _ID,
        # A drawn room is the space its walls enclose around this point; a
        # room of an imported plan points at its own shape instead, and one
        # beneath a stair has neither: it lies where the stair is.
        probatio.Optional("point", default=None): probatio.Any(None, _POINT),
        probatio.Optional("svg_id", default=None): probatio.Any(None, _ID),
        # The stair such a room lies beneath; without it, the one that names
        # its area.
        probatio.Optional("stair", default=None): probatio.Any(None, _ID),
        # What the room measures with. Unset, the panel takes what Home
        # Assistant assigns to the area.
        probatio.Optional("temperature_entity_id", default=None): probatio.Any(
            None, _ID
        ),
        # Once the room's own list of heaters; what heats a room now follows
        # from its radiators. Still read, so an older house loads, and dropped.
        probatio.Optional("heating_entity_ids"): [_ID],
        # A cold room, such as an unheated hall, lets cold in all the time,
        # like an open window.
        probatio.Optional("cold", default=False): bool,
        _HAND_IN_COLD: _HAND_IN_COLD_VALUES,
    }
)

# Sizes of a wall object that can be locked; at most MAX_LOCKS at once.
LOCKABLE: Final = ("left", "width", "right")


def _once_each(value: list[str]) -> list[str]:
    if len(set(value)) != len(value):
        raise probatio.Invalid(f"locked twice: {value}")
    return value


_LOCKS = probatio.All(
    [probatio.In(LOCKABLE)], probatio.Length(max=MAX_LOCKS), _once_each
)

_WALL_OBJECT_LOCKS: Final = {
    # Sizes typed in by hand, oldest first: they hold until unlocked.
    probatio.Optional("locked", default=list): _LOCKS,
    # Stored before "locked" existed; read as a locked width.
    probatio.Optional("width_locked"): bool,
}


# A sloping ceiling, as under a roof: it starts at the wall's face at the
# height `knee` (0: the roof meets the floor) and rises away from it. `side`
# is the side of the wall's line it rises to, 1 the one its left normal points
# to, as `ref`.
SLOPE_SCHEMA = probatio.Schema(
    {
        probatio.Required("knee"): probatio.All(
            probatio.Coerce(float), probatio.Range(min=0, max=MAX_KNEE_METRES)
        ),
        probatio.Required("angle"): probatio.All(
            probatio.Coerce(float), probatio.Range(min=1, max=MAX_SLOPE_ANGLE)
        ),
        probatio.Required("side"): probatio.In([-1, 1]),
    }
)

WALL_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        # The wall's reference line: its middle, or for an outer wall its
        # outer face (see `ref`).
        probatio.Required("line"): probatio.All(
            [_POINT], probatio.Length(min=2, max=2)
        ),
        probatio.Required("thickness"): probatio.All(
            probatio.Coerce(float), probatio.Range(min=0, max=MAX_WALL_METRES)
        ),
        # The thickness was measured: it holds, and other sizes give way to it.
        probatio.Optional("measured", default=False): bool,
        # Which face the line runs along: 0 the middle, 1 or -1 the face on
        # that side of the line (1: the side its left normal points to).
        probatio.Optional("ref", default=0): probatio.In([-1, 0, 1]),
        probatio.Optional("slope", default=None): probatio.Any(None, SLOPE_SCHEMA),
        # Split off by hand: it stays a wall of its own beside one in line
        # with it, where walls alike otherwise become one.
        probatio.Optional("apart", default=False): bool,
        # A knee wall: it stands under the slope of the wall with this id, a
        # crawl space between them. Where it stands says how high it is.
        probatio.Optional("knee_of", default=None): probatio.Any(None, _ID),
        # Walls with the same id here move together: one moved across itself
        # takes the others along.
        probatio.Optional("moves_with", default=None): probatio.Any(None, _ID),
        # A wall that parts rooms but shuts nothing off, such as beams with
        # nothing between them: cold always passes it.
        probatio.Optional("permeable", default=False): bool,
        # The rooms, or outside, that such a wall lies between, as the plan
        # says: one pair for each stretch, a long wall may have several.
        probatio.Optional("between", default=list): [
            probatio.All([_ID], probatio.Length(min=2, max=2))
        ],
    }
)

# A size the user measured between two wall faces, such as a room's inner
# width or the outside of the house: it holds, and what is not measured
# gives way to it. A face is the side of a wall towards the smaller (-1) or
# the larger (1) coordinate across it.
FACE_SCHEMA = probatio.Schema(
    {
        probatio.Required("wall"): _ID,
        probatio.Required("side"): probatio.In([-1, 1]),
    }
)
DIMENSION_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        probatio.Required("faces"): probatio.All(
            [FACE_SCHEMA], probatio.Length(min=2, max=2)
        ),
        probatio.Required("metres"): probatio.All(
            probatio.Coerce(float), probatio.Range(min=0, min_included=False)
        ),
    }
)

_STAIR_WIDTH = probatio.All(
    probatio.Coerce(float),
    probatio.Range(min=MIN_STAIR_METRES, max=MAX_STAIR_METRES),
)

# A flight of stairs, drawn on the plan only: the heating takes no notice of
# it. On the plan of the floor above it shows too.
STAIR_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        # Along the middle of the flight, from its foot to its head; each
        # corner on the way is a landing, or steps that wind round it.
        probatio.Required("line"): probatio.All([_POINT], probatio.Length(min=2)),
        probatio.Required("width"): _STAIR_WIDTH,
        # The widths of the runs after the first, where they differ from it.
        probatio.Optional("run_widths", default=None): probatio.Any(
            None, [_STAIR_WIDTH]
        ),
        probatio.Optional("winding", default=False): bool,
        # Where along the flight, as a share of it from the foot, it stops
        # being this floor's and becomes the one above's.
        probatio.Optional("cut", default=0.5): probatio.All(
            probatio.Coerce(float), probatio.Range(min=0, max=1)
        ),
        # The area of the room beneath the flight beyond its cut, where it
        # runs over head height: walls may go there. Without, the whole
        # flight keeps walls out. Once a switch; that named no room.
        probatio.Optional("room_below", default=None): probatio.Any(None, bool, _ID),
    }
)


def _has_area(value: list[list[float]]) -> list[list[float]]:
    (x0, y0), (x1, y1) = value
    if x0 == x1 or y0 == y1:
        raise probatio.Invalid("a solid area needs a width and a depth")
    return value


# A device of the radio mesh put on the plan where it stands - a plug that
# routes, a border router - so its links have an end there. `node` is its
# key in the mesh: its Home Assistant device, or its own id where it has none.
RADIO_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        probatio.Required("node"): probatio.All(str, probatio.Length(min=1, max=128)),
        probatio.Required("point"): _POINT,
    }
)


# A solid area on the plan, such as an offset wall, the base of a chimney or
# a service shaft: drawn filled like a wall, but neither a wall nor a room.
# The heating takes no notice of it.
BLOCK_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        # Two opposite corners; its sides run along the plan's axes.
        probatio.Required("corners"): probatio.All(
            [_POINT], probatio.Length(min=2, max=2), _has_area
        ),
    }
)

DOOR_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        probatio.Required("areas"): probatio.All([_ID], probatio.Length(min=2, max=2)),
        # A door without a contact counts as closed, unless it is set to
        # stand open: see `angle`.
        probatio.Optional("entity_id", default=None): probatio.Any(None, _ID),
        probatio.Optional("line", default=None): _SEGMENT,
        # The hinge is at the first point of the line; the leaf swings to the
        # side the line's normal points to, or to the other one when flipped.
        probatio.Optional("swing_flipped", default=False): bool,
        # How far the leaf opens, in degrees. A door with a contact is drawn
        # this far open while it is open; one without stands this way for
        # good - shut at 0, open above it. Unset, a door without a contact
        # is not known and counts as closed.
        probatio.Optional("angle", default=None): probatio.Any(
            None,
            probatio.All(
                probatio.Coerce(int), probatio.Range(min=0, max=MAX_DOOR_ANGLE)
            ),
        ),
        # A passage: a way through with no door in it, open for good.
        probatio.Optional("passage", default=False): bool,
        **_WALL_OBJECT_LOCKS,
    }
)

_DELAY = probatio.All(
    probatio.Coerce(int), probatio.Range(min=0, max=MAX_DELAY_SECONDS)
)

_SKYLIGHT_SIDE = probatio.All(
    probatio.Coerce(float),
    probatio.Range(min=0, max=MAX_SKYLIGHT_METRES, min_included=False),
)

OPENING_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        probatio.Required("area_id"): _ID,
        # A window without a contact is drawn, but never lets cold in.
        probatio.Optional("entity_id", default=None): probatio.Any(None, _ID),
        # Seconds until it counts once open, and until it stops once shut.
        probatio.Optional("open_delay", default=DEFAULT_OPEN_DELAY): _DELAY,
        probatio.Optional("close_delay", default=DEFAULT_CLOSE_DELAY): _DELAY,
        probatio.Optional("line", default=None): _SEGMENT,
        # A roof window lies in no wall but in the ceiling: where its middle
        # is, and its own size in metres. How long it looks from above
        # follows from the slope over it.
        probatio.Optional("roof", default=None): probatio.Any(
            None,
            {
                probatio.Required("point"): _POINT,
                probatio.Required("width"): _SKYLIGHT_SIDE,
                probatio.Required("height"): _SKYLIGHT_SIDE,
            },
        ),
        # A window that cannot be opened: it has no contact.
        probatio.Optional("fixed", default=False): bool,
        # What shades it: the covers in front of it and behind it.
        probatio.Optional("outer_cover", default=None): probatio.Any(None, _ID),
        probatio.Optional("inner_cover", default=None): probatio.Any(None, _ID),
        **_WALL_OBJECT_LOCKS,
    }
)

# A device on a wall of a room: a radiator with its thermostat, a room
# thermostat. Without an entity it is only drawn.
_DEVICE_ON_WALL: Final[dict[Any, Any]] = {
    probatio.Required("id"): _ID,
    probatio.Required("area_id"): _ID,
    probatio.Optional("entity_id", default=None): probatio.Any(None, _ID),
    # The thermostat's switch that tells it a window is open, if it has one.
    probatio.Optional("window_entity_id", default=None): probatio.Any(None, _ID),
    probatio.Optional("line", default=None): _SEGMENT,
    **_WALL_OBJECT_LOCKS,
}

RADIATOR_SCHEMA = probatio.Schema(_DEVICE_ON_WALL)
ROOM_THERMOSTAT_SCHEMA = probatio.Schema(_DEVICE_ON_WALL)

PLAN_SCHEMA = probatio.Schema(
    {
        probatio.Optional("width", default=1000): probatio.All(
            probatio.Coerce(float), probatio.Range(min=1)
        ),
        probatio.Optional("height", default=700): probatio.All(
            probatio.Coerce(float), probatio.Range(min=1)
        ),
        probatio.Optional("svg", default=None): probatio.Any(None, str),
        # Plan units per metre, once the user has measured one wall. Without
        # it a drawn plan takes the panel's default, an imported one shows
        # no real sizes.
        probatio.Optional("scale", default=None): probatio.Any(
            None, probatio.All(probatio.Coerce(float), probatio.Range(min=0.001))
        ),
    }
)

# The floor every house starts with, and the one a single-plan store becomes.
FIRST_FLOOR_ID: Final = "floor_1"

FLOOR_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        # The Home Assistant floor this plan shows, if any: the panel then
        # offers that floor's areas for its rooms, and shows its name.
        probatio.Optional("floor_id", default=None): probatio.Any(None, _ID),
        # A point the user marked on this plan and on the others, such as a
        # corner of the house: the plans lie on top of each other there.
        probatio.Optional("anchor", default=None): probatio.Any(None, _POINT),
        probatio.Optional("plan", default={}): PLAN_SCHEMA,
        probatio.Optional("walls", default=[]): [WALL_SCHEMA],
        probatio.Optional("rooms", default=[]): [ROOM_SCHEMA],
        probatio.Optional("doors", default=[]): [DOOR_SCHEMA],
        probatio.Optional("openings", default=[]): [OPENING_SCHEMA],
        probatio.Optional("radiators", default=[]): [RADIATOR_SCHEMA],
        probatio.Optional("room_thermostats", default=[]): [ROOM_THERMOSTAT_SCHEMA],
        probatio.Optional("stairs", default=[]): [STAIR_SCHEMA],
        probatio.Optional("blocks", default=[]): [BLOCK_SCHEMA],
        probatio.Optional("radios", default=[]): [RADIO_SCHEMA],
        probatio.Optional("dimensions", default=[]): [DIMENSION_SCHEMA],
    }
)

# A Home Assistant label whose areas form one unit, such as a flat or the
# hall: drawn as one on the plan, and cold as a whole when marked so.
UNIT_SCHEMA = probatio.Schema(
    {
        probatio.Required("label_id"): _ID,
        probatio.Optional("cold", default=False): bool,
        _HAND_IN_COLD: _HAND_IN_COLD_VALUES,
    }
)

HOUSE_SCHEMA = probatio.Schema(
    {
        probatio.Optional("enabled", default=True): bool,
        probatio.Optional("units", default=[]): [UNIT_SCHEMA],
        # The plan the panel opens with; without it, the lowest one drawn. It
        # may name one that is gone, which counts as none.
        probatio.Optional("favorite_floor", default=None): probatio.Any(None, _ID),
        probatio.Optional("floors", default=[{"id": FIRST_FLOOR_ID}]): probatio.All(
            [FLOOR_SCHEMA], probatio.Length(min=1)
        ),
    }
)

# What a floor carries besides its id and binding: in a version 1 store
# these sat directly on the house.
_FLOOR_CONTENT: Final = ("plan", "rooms", "doors", "openings", "radiators")


def migrate_v1(data: dict[str, Any]) -> dict[str, Any]:
    """Turn a version 1 store (one plan per house) into one with floors.

    The plan and everything on it become the first floor; nothing is dropped.
    """
    floor = {"id": FIRST_FLOOR_ID} | {k: data[k] for k in _FLOOR_CONTENT if k in data}
    rest = {k: v for k, v in data.items() if k not in _FLOOR_CONTENT}
    return {**rest, "floors": [floor]}


def migrate_v3(data: dict[str, Any]) -> dict[str, Any]:
    """Give every window a delay for opening and one for closing.

    Before there was one, for opening, and 0 was what a window got that nobody
    had set: such a window takes the default now.
    """

    def window(old: dict[str, Any]) -> dict[str, Any]:
        new = {k: v for k, v in old.items() if k != "delay"}
        return {**new, "open_delay": old.get("delay") or DEFAULT_OPEN_DELAY}

    return {
        **data,
        "floors": [
            {**floor, "openings": [window(o) for o in floor.get("openings", [])]}
            for floor in data.get("floors", [])
        ],
    }


def migrate_v2(data: dict[str, Any]) -> dict[str, Any]:
    """Turn drawn room outlines (version 2) into walls (version 3).

    Every outline ran along the middle of its walls. Each stretch of outline
    becomes a wall once, however many rooms share it: shared by two at the
    plan's inner wall thickness, else at its outer one. A room keeps a point
    inside its outline, and the walls around that point make it again.
    """
    return {**data, "floors": [_walls_of_floor(f) for f in data.get("floors", [])]}


def _walls_of_floor(floor: dict[str, Any]) -> dict[str, Any]:
    plan = dict(floor.get("plan") or {})
    inner = float(plan.pop("inner_wall", 0.0) or 0.0)
    outer = float(plan.pop("outer_wall", 0.0) or 0.0)
    rooms = floor.get("rooms") or []
    outlines = {
        r["area_id"]: [(float(p[0]), float(p[1])) for p in r["shape"]]
        for r in rooms
        if r.get("shape")
    }
    corners = [p for outline in outlines.values() for p in outline]
    count: dict[tuple[Point, Point], int] = {}
    for outline in outlines.values():
        for a, b in zip(outline, outline[1:] + outline[:1], strict=True):
            for piece in _split_at(a, b, corners):
                key = (min(piece), max(piece))
                count[key] = count.get(key, 0) + 1
    walls = [
        {
            "id": f"wall_{i + 1}",
            "line": [list(a), list(b)],
            "thickness": inner if n > 1 else outer,
        }
        for i, ((a, b), n) in enumerate(count.items())
    ]
    new_rooms = []
    for room in rooms:
        kept = {k: v for k, v in room.items() if k != "shape"}
        if room["area_id"] in outlines:
            kept["point"] = list(_point_inside(outlines[room["area_id"]]))
        new_rooms.append(kept)
    return {**floor, "plan": plan, "walls": walls, "rooms": new_rooms}


def _split_at(a: Point, b: Point, corners: list[Point]) -> list[tuple[Point, Point]]:
    """Cut a-b wherever a corner of another outline lies on it."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    length2 = dx * dx + dy * dy
    if not length2:
        return []
    cuts = {0.0, 1.0}
    for c in corners:
        t = ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / length2
        off = abs((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / length2**0.5
        if 0 < t < 1 and off < 0.01:
            cuts.add(t)
    ts = sorted(cuts)

    def point(t: float) -> Point:
        return (round(a[0] + dx * t, 6), round(a[1] + dy * t, 6))

    return [(point(t0), point(t1)) for t0, t1 in pairwise(ts)]


def _point_inside(shape: list[Point]) -> Point:
    """Return a point well inside a polygon: the middle of its widest span."""
    ys = sorted({p[1] for p in shape})
    best: tuple[float, Point] = (-1.0, shape[0])
    for y0, y1 in pairwise(ys):
        y = (y0 + y1) / 2
        xs = sorted(
            a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
            for a, b in zip(shape, shape[1:] + shape[:1], strict=True)
            if (a[1] > y) != (b[1] > y)
        )
        for x0, x1 in zip(xs[::2], xs[1::2], strict=False):
            if x1 - x0 > best[0]:
                best = (x1 - x0, ((x0 + x1) / 2, y))
    return best[1]


@dataclass(frozen=True, slots=True)
class Stair:
    """A flight from its foot to its head; widths in metres.

    Each corner is a landing, or steps winding round it. `width` is the first
    run's, `run_widths` those of the runs after it where they differ.
    """

    id: str
    line: tuple[Point, ...]
    width: float
    cut: float = 0.5
    room_below: str | None = None
    run_widths: tuple[float, ...] | None = None
    winding: bool = False


@dataclass(frozen=True, slots=True)
class Radio:
    """A device of the radio mesh, placed where it stands."""

    id: str
    node: str
    point: Point


@dataclass(frozen=True, slots=True)
class Block:
    """A solid area between two opposite corners, along the plan's axes."""

    id: str
    corners: tuple[Point, Point]


@dataclass(frozen=True, slots=True)
class Slope:
    """A ceiling that rises from a wall: drawn only, the heating ignores it."""

    knee: float
    angle: float
    side: int


@dataclass(frozen=True, slots=True)
class Wall:
    """A wall along its reference line, with its thickness in metres.

    The line is the wall's middle (`ref` 0), or the face on one side of it
    (`ref` 1 or -1): outer walls run along their outer face, so that walls
    of different thickness keep the facade flush.
    """

    id: str
    line: tuple[Point, Point]
    thickness: float
    measured: bool = False
    ref: int = 0
    slope: Slope | None = None
    apart: bool = False
    knee_of: str | None = None
    moves_with: str | None = None
    permeable: bool = False
    between: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True, slots=True)
class Face:
    """One side of a wall: towards the smaller (-1) or larger (1) coordinate."""

    wall: str
    side: int


@dataclass(frozen=True, slots=True)
class Dimension:
    """A measured size between two wall faces, in metres."""

    id: str
    faces: tuple[Face, Face]
    metres: float


@dataclass(frozen=True, slots=True)
class Room:
    """An area of Home Assistant, placed on the plan: all of it, or a part.

    An area may lie there in several parts, such as a hall over two floors.
    """

    area_id: str
    point: Point | None = None
    svg_id: str | None = None
    stair: str | None = None
    temperature_entity_id: str | None = None
    cold: bool = False
    # Its own only while it is in no unit: a unit decides for its rooms.
    hand_in_cold: HandInCold = HandInCold.ALLOWED


@dataclass(frozen=True, slots=True)
class Door:
    """A connection between two rooms, with or without a contact.

    One side may be `OUTSIDE`: a door to where no room is.
    """

    id: str
    areas: tuple[str, str]
    entity_id: str | None = None
    line: tuple[Point, Point] | None = None
    swing_flipped: bool = False
    angle: int | None = None
    passage: bool = False
    locked: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class RoofPlace:
    """Where a roof window lies, and its size in metres."""

    point: Point
    width: float
    height: float


@dataclass(frozen=True, slots=True)
class Opening:
    """A window, in a wall or in the roof: where cold comes in."""

    id: str
    area_id: str
    entity_id: str | None = None
    open_delay: int = DEFAULT_OPEN_DELAY
    close_delay: int = DEFAULT_CLOSE_DELAY
    line: tuple[Point, Point] | None = None
    roof: RoofPlace | None = None
    fixed: bool = False
    outer_cover: str | None = None
    inner_cover: str | None = None
    locked: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class DeviceOnWall:
    """A device drawn on a wall of a room, with its entity if it has one."""

    id: str
    area_id: str
    entity_id: str | None = None
    line: tuple[Point, Point] | None = None
    locked: tuple[str, ...] = ()
    window_entity_id: str | None = None


@dataclass(frozen=True, slots=True)
class Radiator(DeviceOnWall):
    """A radiator on a wall, with the thermostat that drives it."""


@dataclass(frozen=True, slots=True)
class RoomThermostat(DeviceOnWall):
    """A thermostat on the wall of a room: it measures the room, it never heats."""


@dataclass(frozen=True, slots=True)
class Plan:
    """The drawing surface, and an imported SVG when there is one."""

    width: float = 1000
    height: float = 700
    svg: str | None = None
    scale: float | None = None


@dataclass(frozen=True, slots=True)
class Floor:
    """One plan of the house, optionally bound to a Home Assistant floor."""

    id: str
    floor_id: str | None = None
    anchor: Point | None = None
    plan: Plan = field(default_factory=Plan)
    walls: tuple[Wall, ...] = ()
    rooms: tuple[Room, ...] = ()
    doors: tuple[Door, ...] = ()
    openings: tuple[Opening, ...] = ()
    radiators: tuple[Radiator, ...] = ()
    room_thermostats: tuple[RoomThermostat, ...] = ()
    stairs: tuple[Stair, ...] = ()
    blocks: tuple[Block, ...] = ()
    radios: tuple[Radio, ...] = ()
    dimensions: tuple[Dimension, ...] = ()


@dataclass(frozen=True, slots=True)
class Unit:
    """The areas carrying a Home Assistant label, taken as one: a flat, a hall."""

    label_id: str
    cold: bool = False
    hand_in_cold: HandInCold = HandInCold.ALLOWED


@dataclass(frozen=True, slots=True)
class House:
    """Everything the user configured."""

    enabled: bool = True
    floors: tuple[Floor, ...] = (Floor(FIRST_FLOOR_ID),)
    units: tuple[Unit, ...] = ()
    favorite_floor: str | None = None

    def hand_in_cold(self, room: Room, labels: Iterable[str]) -> HandInCold:
        """Return what holds for a room: its unit's, or its own without one.

        In several units, the strictest of them holds.
        """
        carried = set(labels)
        units = [u.hand_in_cold for u in self.units if u.label_id in carried]
        if not units:
            return room.hand_in_cold
        blocked = HandInCold.BLOCKED
        return blocked if blocked in units else HandInCold.ALLOWED

    @property
    def rooms(self) -> tuple[Room, ...]:
        """Every room, once however many parts of it are drawn on the floors.

        What is set for it is the same in all its parts; the first one tells.
        """
        rooms: dict[str, Room] = {}
        for floor in self.floors:
            for room in floor.rooms:
                rooms.setdefault(room.area_id, room)
        return tuple(rooms.values())

    @property
    def doors(self) -> tuple[Door, ...]:
        """Every door of the house."""
        return tuple(door for floor in self.floors for door in floor.doors)

    @property
    def permeable_walls(self) -> tuple[Wall, ...]:
        """Every wall that shuts nothing off."""
        return tuple(w for floor in self.floors for w in floor.walls if w.permeable)

    @property
    def openings(self) -> tuple[Opening, ...]:
        """Every window of the house."""
        return tuple(o for floor in self.floors for o in floor.openings)

    @property
    def radiators(self) -> tuple[Radiator, ...]:
        """Every radiator of the house."""
        return tuple(h for floor in self.floors for h in floor.radiators)

    @property
    def room_thermostats(self) -> tuple[RoomThermostat, ...]:
        """Every room thermostat of the house."""
        return tuple(t for floor in self.floors for t in floor.room_thermostats)

    @property
    def area_ids(self) -> list[str]:
        """Every area that is on the plan, in the order it was added."""
        return [room.area_id for room in self.rooms]

    @property
    def watched_entities(self) -> set[str]:
        """Every contact whose state changes the result."""
        doors = {door.entity_id for door in self.doors if door.entity_id}
        return doors | {o.entity_id for o in self.openings if o.entity_id}

    @property
    def covers(self) -> set[str]:
        """Every cover that belongs to a window."""
        named = {e for o in self.openings for e in (o.outer_cover, o.inner_cover)}
        return {e for e in named if e}


def _point(raw: list[float]) -> Point:
    return (raw[0], raw[1])


def _locks(item: dict[str, Any]) -> tuple[str, ...]:
    """Return what a wall object holds; an old locked width counts as one."""
    locked = list(item["locked"])
    if item.get("width_locked") and "width" not in locked:
        # Locked last, so the oldest lock gives way, as when typed.
        locked = [*locked, "width"][-MAX_LOCKS:]
    return tuple(locked)


def _segment(raw: list[list[float]] | None) -> tuple[Point, Point] | None:
    return None if raw is None else (_point(raw[0]), _point(raw[1]))


def floor_from_dict(raw: dict[str, Any]) -> Floor:
    """Validate one floor and build it. Raises probatio.Invalid."""
    return _floor_from_dict(FLOOR_SCHEMA(raw))


def house_from_dict(raw: dict[str, Any]) -> House:
    """Validate a stored or submitted house and build it.

    Raises probatio.Invalid for anything that does not fit the schema.
    """
    data = HOUSE_SCHEMA(raw)
    floors = _one_setting(tuple(_floor_from_dict(floor) for floor in data["floors"]))
    floor_ids = [floor.id for floor in floors]
    if len(set(floor_ids)) != len(floor_ids):
        raise probatio.Invalid("a floor id is used twice", path=["floors"])
    return House(
        enabled=data["enabled"],
        floors=floors,
        units=tuple(
            Unit(u["label_id"], u["cold"], HandInCold(u["hand_in_cold"]))
            for u in data["units"]
        ),
        favorite_floor=data["favorite_floor"],
    )


def _one_setting(floors: tuple[Floor, ...]) -> tuple[Floor, ...]:
    """Give every part of a room what is set for its first one."""
    first: dict[str, Room] = {}
    for floor in floors:
        for room in floor.rooms:
            first.setdefault(room.area_id, room)
    return tuple(
        replace(
            floor,
            rooms=tuple(
                replace(first[r.area_id], point=r.point, svg_id=r.svg_id, stair=r.stair)
                for r in floor.rooms
            ),
        )
        for floor in floors
    )


def _floor_from_dict(data: dict[str, Any]) -> Floor:
    walls = tuple(
        Wall(
            id=wall["id"],
            line=(_point(wall["line"][0]), _point(wall["line"][1])),
            thickness=wall["thickness"],
            measured=wall["measured"],
            ref=wall["ref"],
            slope=Slope(**wall["slope"]) if wall["slope"] else None,
            apart=wall["apart"],
            knee_of=wall["knee_of"],
            moves_with=wall["moves_with"],
            permeable=wall["permeable"],
            between=tuple((a, b) for a, b in wall["between"]),
        )
        for wall in data["walls"]
    )
    wall_ids = [wall.id for wall in walls]
    if len(set(wall_ids)) != len(wall_ids):
        raise probatio.Invalid("a wall id is used twice", path=["walls"])
    rooms = tuple(
        Room(
            area_id=room["area_id"],
            point=_point(room["point"]) if room["point"] else None,
            svg_id=room["svg_id"],
            stair=room["stair"],
            temperature_entity_id=room["temperature_entity_id"],
            cold=room["cold"],
            hand_in_cold=HandInCold(room["hand_in_cold"]),
        )
        for room in data["rooms"]
    )
    doors = tuple(
        Door(
            id=door["id"],
            areas=(door["areas"][0], door["areas"][1]),
            # A way through has no door: nothing reports it, no leaf swings.
            entity_id=None if door["passage"] else door["entity_id"],
            line=_segment(door["line"]),
            swing_flipped=door["swing_flipped"],
            angle=None if door["passage"] else door["angle"],
            passage=door["passage"],
            locked=_locks(door),
        )
        for door in data["doors"]
    )
    openings = tuple(
        Opening(
            id=opening["id"],
            area_id=opening["area_id"],
            # One that cannot be opened has nothing to report.
            entity_id=None if opening["fixed"] else opening["entity_id"],
            open_delay=opening["open_delay"],
            close_delay=opening["close_delay"],
            line=_segment(opening["line"]),
            roof=RoofPlace(
                _point(opening["roof"]["point"]),
                opening["roof"]["width"],
                opening["roof"]["height"],
            )
            if opening["roof"]
            else None,
            fixed=opening["fixed"],
            outer_cover=opening["outer_cover"],
            inner_cover=opening["inner_cover"],
            locked=_locks(opening),
        )
        for opening in data["openings"]
    )
    plan = data["plan"]
    return Floor(
        id=data["id"],
        floor_id=data["floor_id"],
        anchor=None if data["anchor"] is None else _point(data["anchor"]),
        plan=Plan(
            width=plan["width"],
            height=plan["height"],
            svg=plan["svg"],
            scale=plan["scale"],
        ),
        walls=walls,
        rooms=rooms,
        doors=doors,
        openings=openings,
        radiators=tuple(_device(Radiator, raw) for raw in data["radiators"]),
        room_thermostats=tuple(
            _device(RoomThermostat, raw) for raw in data["room_thermostats"]
        ),
        stairs=tuple(
            Stair(
                id=raw["id"],
                line=tuple(_point(q) for q in raw["line"]),
                width=raw["width"],
                cut=raw["cut"],
                room_below=(
                    raw["room_below"] if isinstance(raw["room_below"], str) else None
                ),
                run_widths=tuple(raw["run_widths"]) if raw["run_widths"] else None,
                winding=raw["winding"],
            )
            for raw in data["stairs"]
        ),
        blocks=tuple(_block(raw) for raw in data["blocks"]),
        radios=tuple(
            Radio(id=raw["id"], node=raw["node"], point=_point(raw["point"]))
            for raw in data["radios"]
        ),
        dimensions=_dimensions(data["dimensions"], set(wall_ids)),
    )


def _dimensions(raw: list[dict[str, Any]], walls: set[str]) -> tuple[Dimension, ...]:
    """Read the measured sizes; each one runs between walls of its floor."""
    dimensions = tuple(
        Dimension(
            id=d["id"],
            faces=(
                Face(d["faces"][0]["wall"], d["faces"][0]["side"]),
                Face(d["faces"][1]["wall"], d["faces"][1]["side"]),
            ),
            metres=d["metres"],
        )
        for d in raw
    )
    if any(f.wall not in walls for d in dimensions for f in d.faces):
        raise probatio.Invalid(
            "a size is measured to a missing wall", path=["dimensions"]
        )
    return dimensions


def _block(raw: dict[str, Any]) -> Block:
    """Read a solid area, its corners put in order: top left first."""
    (x0, y0), (x1, y1) = raw["corners"]
    return Block(
        id=raw["id"],
        corners=((min(x0, x1), min(y0, y1)), (max(x0, x1), max(y0, y1))),
    )


def _device[D: DeviceOnWall](kind: type[D], raw: dict[str, Any]) -> D:
    return kind(
        id=raw["id"],
        area_id=raw["area_id"],
        entity_id=raw["entity_id"],
        line=_segment(raw["line"]),
        locked=_locks(raw),
        window_entity_id=raw["window_entity_id"],
    )


def house_to_dict(house: House) -> dict[str, Any]:
    """Turn a house back into the JSON the store and the panel use."""
    return {
        "enabled": house.enabled,
        "units": [
            {
                "label_id": u.label_id,
                "cold": u.cold,
                "hand_in_cold": u.hand_in_cold.value,
            }
            for u in house.units
        ],
        "favorite_floor": house.favorite_floor,
        "floors": [_floor_to_dict(floor) for floor in house.floors],
    }


def _floor_to_dict(floor: Floor) -> dict[str, Any]:
    def points(seq: tuple[Point, ...] | None) -> list[list[float]] | None:
        return None if seq is None else [list(p) for p in seq]

    def device(d: DeviceOnWall) -> dict[str, Any]:
        return {
            "id": d.id,
            "area_id": d.area_id,
            "entity_id": d.entity_id,
            "window_entity_id": d.window_entity_id,
            "line": points(d.line),
            "locked": list(d.locked),
        }

    return {
        "id": floor.id,
        "floor_id": floor.floor_id,
        "anchor": None if floor.anchor is None else list(floor.anchor),
        "plan": {
            "width": floor.plan.width,
            "height": floor.plan.height,
            "svg": floor.plan.svg,
            "scale": floor.plan.scale,
        },
        "walls": [
            {
                "id": w.id,
                "line": points(w.line),
                "thickness": w.thickness,
                "measured": w.measured,
                "ref": w.ref,
                "slope": asdict(w.slope) if w.slope else None,
                "apart": w.apart,
                "knee_of": w.knee_of,
                "moves_with": w.moves_with,
                "permeable": w.permeable,
                "between": [list(pair) for pair in w.between],
            }
            for w in floor.walls
        ],
        "rooms": [
            {
                "area_id": r.area_id,
                "point": None if r.point is None else list(r.point),
                "svg_id": r.svg_id,
                "stair": r.stair,
                "temperature_entity_id": r.temperature_entity_id,
                "cold": r.cold,
                "hand_in_cold": r.hand_in_cold.value,
            }
            for r in floor.rooms
        ],
        "doors": [
            {
                "id": d.id,
                "areas": list(d.areas),
                "entity_id": d.entity_id,
                "line": points(d.line),
                "swing_flipped": d.swing_flipped,
                "angle": d.angle,
                "passage": d.passage,
                "locked": list(d.locked),
            }
            for d in floor.doors
        ],
        "openings": [
            {
                "id": o.id,
                "area_id": o.area_id,
                "entity_id": o.entity_id,
                "open_delay": o.open_delay,
                "close_delay": o.close_delay,
                "line": points(o.line),
                "roof": {**asdict(o.roof), "point": list(o.roof.point)}
                if o.roof
                else None,
                "fixed": o.fixed,
                "outer_cover": o.outer_cover,
                "inner_cover": o.inner_cover,
                "locked": list(o.locked),
            }
            for o in floor.openings
        ],
        "radiators": [device(h) for h in floor.radiators],
        "room_thermostats": [device(t) for t in floor.room_thermostats],
        "stairs": [
            {
                "id": t.id,
                "line": points(t.line),
                "width": t.width,
                "cut": t.cut,
                "room_below": t.room_below,
                "run_widths": list(t.run_widths) if t.run_widths else None,
                "winding": t.winding,
            }
            for t in floor.stairs
        ],
        "blocks": [{"id": b.id, "corners": points(b.corners)} for b in floor.blocks],
        "radios": [
            {"id": r.id, "node": r.node, "point": list(r.point)} for r in floor.radios
        ],
        "dimensions": [
            {
                "id": d.id,
                "faces": [{"wall": f.wall, "side": f.side} for f in d.faces],
                "metres": d.metres,
            }
            for d in floor.dimensions
        ],
    }
