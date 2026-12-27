"""Which rooms the cold reaches.

Pure: no Home Assistant objects, only the house, what the contacts say and
what each room measures.
That keeps the one rule the heating depends on testable without a running
instance, and makes the panel and the entities read the same result.

The rule: every opening that is open (and has been for its opening delay) cools
its room, and goes on doing so for its closing delay once it is shut. A window
opened again in that time never stopped. A room marked cold, such as an
unheated hall, is cold all the time. From there the cold spreads through every
door that is open into the next room, and on, until no open door leads
anywhere new. A wall marked as letting it through counts as such a door.

Only a contact that reports open counts as open. A door or opening whose
state is not known - no contact, a contact that does not exist, or one that
is unknown or unavailable - counts as closed: the cold never passes it.

Temperatures: a room shows what it measures. A room that measures nothing
takes the mean of the rooms it opens into through open doors, round by round,
and is marked as an estimate.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from enum import StrEnum

from .model import OUTSIDE, House


class ContactState(StrEnum):
    """What a contact can say, reduced to what the rule needs."""

    OPEN = "open"
    CLOSED = "closed"
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True, slots=True)
class Contact:
    """One contact's state, and since when it has been in it."""

    state: ContactState
    since: datetime


class Look(StrEnum):
    """How a door or opening is shown, decided here so panel and rule agree."""

    OPEN = "open"
    CLOSED = "closed"
    UNAVAILABLE = "unavailable"
    MISSING = "missing"
    NO_SENSOR = "no_sensor"


class ProblemKind(StrEnum):
    """What about an object on the plan the user should look at."""

    # The entity does not exist (renamed, removed). It counts as closed.
    MISSING_ENTITY = "missing_entity"
    # The contact is offline. It counts as closed until it reports again.
    UNAVAILABLE = "unavailable"
    # The room, door or opening refers to an area Home Assistant does not have.
    UNKNOWN_AREA = "unknown_area"
    # A door or opening names an area that is not placed on the plan.
    AREA_NOT_ON_PLAN = "area_not_on_plan"
    # Turned up by hand, a room is heated while cold comes in: somebody heats
    # with a window open, or its contact is stuck at open.
    HEATED_WINDOW_OPEN = "heated_window_open"
    HEATED_COLD_THROUGH_DOORS = "heated_cold_through_doors"
    # A radiator's thermostat does not take the temperature of its room.
    ROOM_TEMPERATURE_REFUSED = "room_temperature_refused"


@dataclass(frozen=True, slots=True)
class Problem:
    """Something the user should look at, tied to the object it is about."""

    kind: ProblemKind
    object_id: str


@dataclass(frozen=True, slots=True)
class Thermostat:
    """How a heating thermostat is set and whether it heats right now."""

    target: float | None
    heating: bool
    off: bool


@dataclass(frozen=True, slots=True)
class Reading:
    """What a room measures, as the coordinator read it from Home Assistant.

    `heaters` are the thermostats that heat the room; `missing` the ids of the
    room or the devices on its walls whose configured entity does not exist.
    """

    value: float | None = None
    heaters: tuple[str, ...] = ()
    # The room's thermostats on its walls: set like the heaters, never heating.
    on_wall: tuple[str, ...] = ()
    missing: tuple[str, ...] = ()
    # The temperature sensor read, if any.
    sources: tuple[str, ...] = ()
    # What that sensor measures; unlike `value` never read from the heaters.
    sensed: float | None = None
    # Each heater of the room by entity id, as it is set.
    thermostats: Mapping[str, Thermostat] = field(default_factory=dict)
    # Each radiator in the room by id, with the thermostat that drives it:
    # its own, else the room's when the room has exactly one.
    radiators: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Cover:
    """A window's cover as it reports itself."""

    # open, closed, opening, closing, or unknown when it cannot tell where it
    # stands; None while it cannot be reached.
    state: str | None
    # How far open, in percent; None where it does not say.
    position: int | None
    # Whether it can be sent to a position, and stopped on its way.
    settable: bool
    stops: bool


@dataclass(frozen=True, slots=True)
class Temperature:
    """A room's temperature as shown, measured or estimated."""

    value: float | None
    estimated: bool
    heaters: tuple[str, ...]
    # The sensor the room is read from, if it has one.
    source: str | None = None


class SourceKind(StrEnum):
    """Where cold comes from."""

    # An open window: `source` is its id.
    OPENING = "opening"
    # A room marked cold: `source` is its area id.
    COLD_ROOM = "cold_room"
    # Outside, through an open door to it: `source` is `OUTSIDE`, the door
    # the first of `doors`, and `areas` starts with `OUTSIDE`.
    OUTSIDE = "outside"


@dataclass(frozen=True, slots=True)
class Cause:
    """How the cold got into a room.

    `source` is the opening or the cold room, as `kind` says; `doors` the doors
    and permeable walls it passed, in order; `areas` the rooms along the way,
    starting with the one the cold came in through and ending with the
    affected room itself.
    """

    source: str
    doors: tuple[str, ...]
    areas: tuple[str, ...]
    kind: SourceKind = SourceKind.OPENING


@dataclass(frozen=True, slots=True)
class Result:
    """Everything the entities and the panel show."""

    enabled: bool
    affected: dict[str, Cause] = field(default_factory=dict)
    # Openings that are open but still inside their delay, with the moment they
    # will start to count. The coordinator re-evaluates at the earliest one.
    pending: dict[str, datetime] = field(default_factory=dict)
    # Openings that are shut but still count, with the moment they stop to.
    closing: dict[str, datetime] = field(default_factory=dict)
    # Every opening that counts, for the next look to go on from, with the
    # moment it was shut; None while it is open.
    counting: dict[str, datetime | None] = field(default_factory=dict)
    problems: tuple[Problem, ...] = ()
    # Every door and opening by id, as the rule saw it.
    looks: dict[str, Look] = field(default_factory=dict)
    temperatures: dict[str, Temperature] = field(default_factory=dict)
    # Every heater on the plan by entity id: its setting and whether it heats.
    thermostats: dict[str, Thermostat] = field(default_factory=dict)
    # Every radiator by id, with the thermostat that drives it.
    radiators: dict[str, str] = field(default_factory=dict)
    # Every cover of a window by entity id. It takes no part in the cold.
    covers: dict[str, Cover] = field(default_factory=dict)

    @property
    def next_check(self) -> datetime | None:
        """When the result changes without any contact changing."""
        return min((*self.pending.values(), *self.closing.values()), default=None)


def calculate(
    house: House,
    contact: Callable[[str], Contact | None],
    known_areas: set[str],
    now: datetime,
    readings: Mapping[str, Reading] | None = None,
    area_labels: Mapping[str, Collection[str]] | None = None,
    counting: Mapping[str, datetime | None] | None = None,
) -> Result:
    """Work out which rooms the cold reaches right now.

    `area_labels` are the labels of each area: a room is cold all the time
    when it is marked so itself, or when a unit it belongs to is. `counting`
    are the openings that counted at the last look (`Result.counting`).
    """
    problems: list[Problem] = []
    looks: dict[str, Look] = {}
    on_plan = set(house.area_ids)

    for room in house.rooms:
        if room.area_id not in known_areas:
            problems.append(Problem(ProblemKind.UNKNOWN_AREA, room.area_id))
    readings = readings or {}
    for reading in readings.values():
        problems.extend(Problem(ProblemKind.MISSING_ENTITY, i) for i in reading.missing)

    def is_open(object_id: str, entity_id: str) -> Contact | None:
        found = contact(entity_id)
        if found is None:
            problems.append(Problem(ProblemKind.MISSING_ENTITY, object_id))
            looks[object_id] = Look.MISSING
        elif found.state is ContactState.UNAVAILABLE:
            problems.append(Problem(ProblemKind.UNAVAILABLE, object_id))
            looks[object_id] = Look.UNAVAILABLE
        else:
            looks[object_id] = Look(found.state.value)
        return found if found and found.state is ContactState.OPEN else None

    # Doors: which pairs of rooms the cold can pass between.
    neighbours: dict[str, list[tuple[str, str]]] = {}
    # Every open door, also while the rule is switched off: the temperature
    # estimate needs them either way.
    for door in house.doors:
        if any(area not in on_plan and area != OUTSIDE for area in door.areas):
            problems.append(Problem(ProblemKind.AREA_NOT_ON_PLAN, door.id))
            continue
        if door.passage:
            # A way through with no door in it: open for good.
            looks[door.id] = Look.OPEN
        elif door.entity_id is None:
            # Without a contact a door stands as it is set: open when its
            # leaf is set open, else closed; not set, it is not known.
            if door.angle is None:
                looks[door.id] = Look.NO_SENSOR
                continue
            looks[door.id] = Look.OPEN if door.angle > 0 else Look.CLOSED
            if door.angle == 0:
                continue
        elif is_open(door.id, door.entity_id) is None:
            continue
        first, second = door.areas
        neighbours.setdefault(first, []).append((second, door.id))
        neighbours.setdefault(second, []).append((first, door.id))

    # Walls that shut nothing off: like a door open for good along all of them.
    for wall in house.permeable_walls:
        for first, second in wall.between:
            if {first, second} <= on_plan | {OUTSIDE}:
                neighbours.setdefault(first, []).append((second, wall.id))
                neighbours.setdefault(second, []).append((first, wall.id))

    # Openings: where the cold starts.
    affected: dict[str, Cause] = {}
    pending: dict[str, datetime] = {}
    closing: dict[str, datetime] = {}
    counted = counting or {}
    counts: dict[str, datetime | None] = {}
    queue: deque[str] = deque()
    for opening in house.openings:
        if opening.area_id not in on_plan:
            problems.append(Problem(ProblemKind.AREA_NOT_ON_PLAN, opening.id))
            continue
        if opening.fixed:
            looks[opening.id] = Look.CLOSED
            continue
        if opening.entity_id is None:
            looks[opening.id] = Look.NO_SENSOR
            continue
        if found := is_open(opening.id, opening.entity_id):
            counts_from = found.since + timedelta(seconds=opening.open_delay)
            if counts_from > now and opening.id not in counted:
                pending[opening.id] = counts_from
                continue
            counts[opening.id] = None
        elif opening.id in counted:
            # Shut once, however often the contact drops out since.
            shut = counted[opening.id]
            if shut is None:
                now_shut = contact(opening.entity_id)
                shut = now_shut.since if now_shut else now
            counts_until = shut + timedelta(seconds=opening.close_delay)
            if counts_until <= now:
                continue
            counts[opening.id] = shut
            closing[opening.id] = counts_until
        else:
            continue
        known = affected.get(opening.area_id)
        if known is None:
            queue.append(opening.area_id)
        # An open one is named rather than one that is shut already.
        if known is None or (known.source in closing and opening.id not in closing):
            affected[opening.area_id] = Cause(opening.id, (), (opening.area_id,))
    # Cold rooms: cold all the time, without a contact or a delay - marked so
    # themselves, or in a unit marked cold.
    cold_labels = {unit.label_id for unit in house.units if unit.cold}
    labels = area_labels or {}
    for room in house.rooms:
        cold = room.cold or bool(cold_labels.intersection(labels.get(room.area_id, ())))
        if cold and room.area_id not in affected:
            affected[room.area_id] = Cause(
                room.area_id, (), (room.area_id,), SourceKind.COLD_ROOM
            )
            queue.append(room.area_id)

    # Outside - where no room is - is cold all the time: an open door to it
    # lets the cold in as one from a cold room does.
    if OUTSIDE in neighbours:
        affected[OUTSIDE] = Cause(OUTSIDE, (), (OUTSIDE,), SourceKind.OUTSIDE)
        queue.append(OUTSIDE)

    # Breadth first, so every room keeps the shortest way the cold took.
    while queue:
        current = queue.popleft()
        cause = affected[current]
        for neighbour, door_id in neighbours.get(current, []):
            if neighbour not in affected:
                affected[neighbour] = Cause(
                    cause.source,
                    (*cause.doors, door_id),
                    (*cause.areas, neighbour),
                    cause.kind,
                )
                queue.append(neighbour)
    affected.pop(OUTSIDE, None)

    return Result(
        enabled=house.enabled,
        temperatures=_temperatures(house, readings, neighbours),
        affected=affected if house.enabled else {},
        pending=pending if house.enabled else {},
        closing=closing if house.enabled else {},
        counting=counts,
        problems=tuple(problems),
        looks=looks,
        thermostats={
            entity_id: thermostat
            for reading in (readings or {}).values()
            for entity_id, thermostat in reading.thermostats.items()
        },
        radiators={
            radiator_id: entity_id
            for reading in (readings or {}).values()
            for radiator_id, entity_id in reading.radiators.items()
        },
    )


def _temperatures(
    house: House,
    readings: Mapping[str, Reading],
    neighbours: dict[str, list[tuple[str, str]]],
) -> dict[str, Temperature]:
    """Measured where measured; elsewhere the mean of the open neighbours."""
    out = {
        room.area_id: Temperature(
            (reading := readings.get(room.area_id, Reading())).value,
            False,
            reading.heaters,
            reading.sources[0] if reading.sources else None,
        )
        for room in house.rooms
    }
    changed = True
    while changed:
        changed = False
        known = {a: t.value for a, t in out.items() if t.value is not None}
        for area, temp in out.items():
            if temp.value is not None:
                continue
            near = [known[n] for n, _ in neighbours.get(area, []) if n in known]
            if near:
                out[area] = replace(temp, value=sum(near) / len(near), estimated=True)
                changed = True
    return out
