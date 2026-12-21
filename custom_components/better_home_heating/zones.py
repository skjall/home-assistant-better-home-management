"""Which rooms the cold reaches.

Pure: no Home Assistant objects, only the house, what the contacts say and
what each room measures.
That keeps the one rule the heating depends on testable without a running
instance, and makes the panel and the entities read the same result.

The rule: every opening that is open (and has been for its delay) cools its
room. From there the cold spreads through every door that is open into the
next room, and on, until no open door leads anywhere new.

Only a contact that reports open counts as open. A door or opening whose
state is not known - no contact, a contact that does not exist, or one that
is unknown or unavailable - counts as closed: the cold never passes it.

Temperatures: a room shows what it measures. A room that measures nothing
takes the mean of the rooms it opens into through open doors, round by round,
and is marked as an estimate.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import StrEnum

from .model import House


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
    """Why something on the plan could not be evaluated as configured."""

    # The entity does not exist (renamed, removed). It counts as closed.
    MISSING_ENTITY = "missing_entity"
    # The contact is offline. It counts as closed until it reports again.
    UNAVAILABLE = "unavailable"
    # The room, door or opening refers to an area Home Assistant does not have.
    UNKNOWN_AREA = "unknown_area"
    # A door or opening names an area that is not placed on the plan.
    AREA_NOT_ON_PLAN = "area_not_on_plan"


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
    room or its radiators whose configured entity does not exist.
    """

    value: float | None = None
    heaters: tuple[str, ...] = ()
    missing: tuple[str, ...] = ()
    # The temperature sensor read, if any.
    sources: tuple[str, ...] = ()
    # Each heater of the room by entity id, as it is set.
    thermostats: Mapping[str, Thermostat] = field(default_factory=dict)
    # Each radiator in the room by id, with the thermostat that drives it:
    # its own, else the room's when the room has exactly one.
    radiators: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Temperature:
    """A room's temperature as shown, measured or estimated."""

    value: float | None
    estimated: bool
    heaters: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Cause:
    """How the cold got into a room.

    `source` is the opening; `doors` the doors it passed, in order; `areas` the
    rooms along the way, ending with the affected room itself.
    """

    source: str
    doors: tuple[str, ...]
    areas: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Result:
    """Everything the entities and the panel show."""

    enabled: bool
    affected: dict[str, Cause] = field(default_factory=dict)
    # Openings that are open but still inside their delay, with the moment they
    # will start to count. The coordinator re-evaluates at the earliest one.
    pending: dict[str, datetime] = field(default_factory=dict)
    problems: tuple[Problem, ...] = ()
    # Every door and opening by id, as the rule saw it.
    looks: dict[str, Look] = field(default_factory=dict)
    temperatures: dict[str, Temperature] = field(default_factory=dict)
    # Every heater on the plan by entity id: its setting and whether it heats.
    thermostats: dict[str, Thermostat] = field(default_factory=dict)
    # Every radiator by id, with the thermostat that drives it.
    radiators: dict[str, str] = field(default_factory=dict)

    @property
    def next_check(self) -> datetime | None:
        """When the result changes without any contact changing."""
        return min(self.pending.values(), default=None)


def calculate(
    house: House,
    contact: Callable[[str], Contact | None],
    known_areas: set[str],
    now: datetime,
    readings: Mapping[str, Reading] | None = None,
) -> Result:
    """Work out which rooms the cold reaches right now."""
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
        if any(area not in on_plan for area in door.areas):
            problems.append(Problem(ProblemKind.AREA_NOT_ON_PLAN, door.id))
            continue
        if door.entity_id is None:
            looks[door.id] = Look.NO_SENSOR
            continue
        if is_open(door.id, door.entity_id) is None:
            continue
        first, second = door.areas
        neighbours.setdefault(first, []).append((second, door.id))
        neighbours.setdefault(second, []).append((first, door.id))

    # Openings: where the cold starts.
    affected: dict[str, Cause] = {}
    pending: dict[str, datetime] = {}
    queue: deque[str] = deque()
    for opening in house.openings:
        if opening.area_id not in on_plan:
            problems.append(Problem(ProblemKind.AREA_NOT_ON_PLAN, opening.id))
            continue
        if opening.entity_id is None:
            looks[opening.id] = Look.NO_SENSOR
            continue
        found = is_open(opening.id, opening.entity_id)
        if found is None:
            continue
        counts_from = found.since + timedelta(seconds=opening.delay)
        if counts_from > now:
            pending[opening.id] = counts_from
            continue
        if opening.area_id not in affected:
            affected[opening.area_id] = Cause(opening.id, (), (opening.area_id,))
            queue.append(opening.area_id)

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
                )
                queue.append(neighbour)

    return Result(
        enabled=house.enabled,
        temperatures=_temperatures(house, readings, neighbours),
        affected=affected if house.enabled else {},
        pending=pending if house.enabled else {},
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
            readings.get(room.area_id, Reading()).value,
            False,
            readings.get(room.area_id, Reading()).heaters,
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
                out[area] = Temperature(sum(near) / len(near), True, temp.heaters)
                changed = True
    return out
