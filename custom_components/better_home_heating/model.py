"""The house as the user drew it: rooms, the doors between them, the openings.

A house has one or more floors, each with its own plan. The rule does not
care which floor a room is on: areas are unique across the house, so the
floors only sort the drawing.

One structure carries both the topology the calculation needs and the
geometry the panel draws, so the two cannot disagree: a door is a segment on
the plan *and* the connection between two areas.

The panel sends the whole structure back on save; it is validated here, on the
way in, and again when it is loaded, so a hand-edited or older store cannot
smuggle in a shape the calculation does not expect.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Final

import probatio

from .const import MAX_DELAY_SECONDS, MAX_LOCKS, MAX_WALL_METRES

type Point = tuple[float, float]

_POINT = probatio.All([probatio.Coerce(float)], probatio.Length(min=2, max=2))
_SEGMENT = probatio.Any(None, probatio.All([_POINT], probatio.Length(min=2, max=2)))
_ID = probatio.All(str, probatio.Length(min=1, max=64))

ROOM_SCHEMA = probatio.Schema(
    {
        probatio.Required("area_id"): _ID,
        # A drawn room is a polygon; an imported plan points at its own shape.
        probatio.Optional("shape", default=None): probatio.Any(
            None, probatio.All([_POINT], probatio.Length(min=3))
        ),
        probatio.Optional("svg_id", default=None): probatio.Any(None, _ID),
        # What the room measures and heats with. Unset, the panel takes what
        # Home Assistant assigns to the area.
        probatio.Optional("temperature_entity_id", default=None): probatio.Any(
            None, _ID
        ),
        probatio.Optional("heating_entity_ids", default=[]): [_ID],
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


DOOR_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        probatio.Required("areas"): probatio.All([_ID], probatio.Length(min=2, max=2)),
        # A door without a contact is drawn, but counts as closed.
        probatio.Optional("entity_id", default=None): probatio.Any(None, _ID),
        probatio.Optional("line", default=None): _SEGMENT,
        # The hinge is at the first point of the line; the leaf swings to the
        # side the line's normal points to, or to the other one when flipped.
        probatio.Optional("swing_flipped", default=False): bool,
        **_WALL_OBJECT_LOCKS,
    }
)

OPENING_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        probatio.Required("area_id"): _ID,
        # A window without a contact is drawn, but never lets cold in.
        probatio.Optional("entity_id", default=None): probatio.Any(None, _ID),
        probatio.Optional("delay", default=0): probatio.All(
            probatio.Coerce(int), probatio.Range(min=0, max=MAX_DELAY_SECONDS)
        ),
        probatio.Optional("line", default=None): _SEGMENT,
        **_WALL_OBJECT_LOCKS,
    }
)

RADIATOR_SCHEMA = probatio.Schema(
    {
        probatio.Required("id"): _ID,
        probatio.Required("area_id"): _ID,
        # The thermostat on it; a radiator without one is only drawn.
        probatio.Optional("entity_id", default=None): probatio.Any(None, _ID),
        probatio.Optional("line", default=None): _SEGMENT,
        **_WALL_OBJECT_LOCKS,
    }
)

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
        # it the panel shows no real sizes.
        probatio.Optional("scale", default=None): probatio.Any(
            None, probatio.All(probatio.Coerce(float), probatio.Range(min=0.001))
        ),
        # Wall thickness in metres: sizes are shown from wall face to wall
        # face, while the outlines run along the middle of the walls. Inner
        # walls part two rooms, outer walls do not.
        probatio.Optional("inner_wall", default=0.0): probatio.All(
            probatio.Coerce(float), probatio.Range(min=0, max=MAX_WALL_METRES)
        ),
        probatio.Optional("outer_wall", default=0.0): probatio.All(
            probatio.Coerce(float), probatio.Range(min=0, max=MAX_WALL_METRES)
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
        probatio.Optional("plan", default={}): PLAN_SCHEMA,
        probatio.Optional("rooms", default=[]): [ROOM_SCHEMA],
        probatio.Optional("doors", default=[]): [DOOR_SCHEMA],
        probatio.Optional("openings", default=[]): [OPENING_SCHEMA],
        probatio.Optional("radiators", default=[]): [RADIATOR_SCHEMA],
    }
)

HOUSE_SCHEMA = probatio.Schema(
    {
        probatio.Optional("enabled", default=True): bool,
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


@dataclass(frozen=True, slots=True)
class Room:
    """An area of Home Assistant, placed on the plan."""

    area_id: str
    shape: tuple[Point, ...] | None = None
    svg_id: str | None = None
    temperature_entity_id: str | None = None
    heating_entity_ids: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Door:
    """A connection between two rooms, with or without a contact."""

    id: str
    areas: tuple[str, str]
    entity_id: str | None = None
    line: tuple[Point, Point] | None = None
    swing_flipped: bool = False
    locked: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Opening:
    """A window or exterior door: where cold comes in."""

    id: str
    area_id: str
    entity_id: str | None = None
    delay: int = 0
    line: tuple[Point, Point] | None = None
    locked: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Radiator:
    """A radiator on a wall, with the thermostat that drives it."""

    id: str
    area_id: str
    entity_id: str | None = None
    line: tuple[Point, Point] | None = None
    locked: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Plan:
    """The drawing surface, and an imported SVG when there is one."""

    width: float = 1000
    height: float = 700
    svg: str | None = None
    scale: float | None = None
    inner_wall: float = 0.0
    outer_wall: float = 0.0


@dataclass(frozen=True, slots=True)
class Floor:
    """One plan of the house, optionally bound to a Home Assistant floor."""

    id: str
    floor_id: str | None = None
    plan: Plan = field(default_factory=Plan)
    rooms: tuple[Room, ...] = ()
    doors: tuple[Door, ...] = ()
    openings: tuple[Opening, ...] = ()
    radiators: tuple[Radiator, ...] = ()


@dataclass(frozen=True, slots=True)
class House:
    """Everything the user configured."""

    enabled: bool = True
    floors: tuple[Floor, ...] = (Floor(FIRST_FLOOR_ID),)

    @property
    def rooms(self) -> tuple[Room, ...]:
        """Every room, on whichever floor it is drawn."""
        return tuple(room for floor in self.floors for room in floor.rooms)

    @property
    def doors(self) -> tuple[Door, ...]:
        """Every door of the house."""
        return tuple(door for floor in self.floors for door in floor.doors)

    @property
    def openings(self) -> tuple[Opening, ...]:
        """Every window and exterior door of the house."""
        return tuple(o for floor in self.floors for o in floor.openings)

    @property
    def radiators(self) -> tuple[Radiator, ...]:
        """Every radiator of the house."""
        return tuple(h for floor in self.floors for h in floor.radiators)

    @property
    def area_ids(self) -> list[str]:
        """Every area that is on the plan, in the order it was added."""
        return [room.area_id for room in self.rooms]

    @property
    def watched_entities(self) -> set[str]:
        """Every contact whose state changes the result."""
        doors = {door.entity_id for door in self.doors if door.entity_id}
        return doors | {o.entity_id for o in self.openings if o.entity_id}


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


def house_from_dict(raw: dict[str, Any]) -> House:
    """Validate a stored or submitted house and build it.

    Raises probatio.Invalid for anything that does not fit the schema.
    """
    data = HOUSE_SCHEMA(raw)
    floors = tuple(_floor_from_dict(floor) for floor in data["floors"])
    floor_ids = [floor.id for floor in floors]
    if len(set(floor_ids)) != len(floor_ids):
        raise probatio.Invalid("a floor id is used twice", path=["floors"])
    house = House(enabled=data["enabled"], floors=floors)
    if len(set(house.area_ids)) != len(house.area_ids):
        raise probatio.Invalid("an area is placed twice", path=["floors"])
    return house


def _floor_from_dict(data: dict[str, Any]) -> Floor:
    rooms = tuple(
        Room(
            area_id=room["area_id"],
            shape=tuple(_point(p) for p in room["shape"]) if room["shape"] else None,
            svg_id=room["svg_id"],
            temperature_entity_id=room["temperature_entity_id"],
            heating_entity_ids=tuple(room["heating_entity_ids"]),
        )
        for room in data["rooms"]
    )
    doors = tuple(
        Door(
            id=door["id"],
            areas=(door["areas"][0], door["areas"][1]),
            entity_id=door["entity_id"],
            line=_segment(door["line"]),
            swing_flipped=door["swing_flipped"],
            locked=_locks(door),
        )
        for door in data["doors"]
    )
    openings = tuple(
        Opening(
            id=opening["id"],
            area_id=opening["area_id"],
            entity_id=opening["entity_id"],
            delay=opening["delay"],
            line=_segment(opening["line"]),
            locked=_locks(opening),
        )
        for opening in data["openings"]
    )
    radiators = tuple(
        Radiator(
            id=radiator["id"],
            area_id=radiator["area_id"],
            entity_id=radiator["entity_id"],
            line=_segment(radiator["line"]),
            locked=_locks(radiator),
        )
        for radiator in data["radiators"]
    )
    plan = data["plan"]
    return Floor(
        id=data["id"],
        floor_id=data["floor_id"],
        plan=Plan(
            width=plan["width"],
            height=plan["height"],
            svg=plan["svg"],
            scale=plan["scale"],
            inner_wall=plan["inner_wall"],
            outer_wall=plan["outer_wall"],
        ),
        rooms=rooms,
        doors=doors,
        openings=openings,
        radiators=radiators,
    )


def house_to_dict(house: House) -> dict[str, Any]:
    """Turn a house back into the JSON the store and the panel use."""
    return {
        "enabled": house.enabled,
        "floors": [_floor_to_dict(floor) for floor in house.floors],
    }


def _floor_to_dict(floor: Floor) -> dict[str, Any]:
    def points(seq: tuple[Point, ...] | None) -> list[list[float]] | None:
        return None if seq is None else [list(p) for p in seq]

    return {
        "id": floor.id,
        "floor_id": floor.floor_id,
        "plan": {
            "width": floor.plan.width,
            "height": floor.plan.height,
            "svg": floor.plan.svg,
            "scale": floor.plan.scale,
            "inner_wall": floor.plan.inner_wall,
            "outer_wall": floor.plan.outer_wall,
        },
        "rooms": [
            {
                "area_id": r.area_id,
                "shape": points(r.shape),
                "svg_id": r.svg_id,
                "temperature_entity_id": r.temperature_entity_id,
                "heating_entity_ids": list(r.heating_entity_ids),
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
                "locked": list(d.locked),
            }
            for d in floor.doors
        ],
        "openings": [
            {
                "id": o.id,
                "area_id": o.area_id,
                "entity_id": o.entity_id,
                "delay": o.delay,
                "line": points(o.line),
                "locked": list(o.locked),
            }
            for o in floor.openings
        ],
        "radiators": [
            {
                "id": h.id,
                "area_id": h.area_id,
                "entity_id": h.entity_id,
                "line": points(h.line),
                "locked": list(h.locked),
            }
            for h in floor.radiators
        ],
    }
