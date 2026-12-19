"""Which temperature each room gets, and why.

Pure: no Home Assistant objects, only people, rooms and the clock. That keeps
the decision testable without a running instance, and makes the entities and
the panel show the same result.

People have a day: they get up and go to bed (later before a free day), and
may be away on a plan - school, an office - on working days. Someone with a
tracker is home when the tracker says so; for someone without one the plan
decides. In bed is what a bed sensor says, and the plan when it says nothing.

Rooms are living rooms (warm whenever someone is home and awake) or private
rooms (warm around getting up and going to bed, for the people who sleep
there). Some people, like a child, use private rooms all day: for them a
private room is warm whenever they are home and awake.

The order, first match wins: everyone far away, an open window or cold through
open doors, boost, comfort override, nobody home, someone sick, then what the
room is used for. On top, the dew point protection keeps a room above its dew
point plus a margin, except while its own window is open.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, tzinfo
from enum import StrEnum

# How long the morning stays warm after getting up at the latest, when a bed
# sensor says the person is still in bed.
MORNING_AT_MOST = timedelta(hours=2)
# The evening starts this much before going to bed, on top of the lead time.
EVENING_EXTRA = timedelta(minutes=30)
# How far a room cools while nobody uses it, in degrees. Warming it back takes
# this times the minutes per degree: the lead time. It is fixed on purpose. A
# lead taken from the room's own temperature shrinks as the room warms, moves
# the start of the window past the present, and drops the room back to eco
# until it has cooled again.
TYPICAL_RISE = 3.0


class RoomKind(StrEnum):
    """What a room is used for."""

    LIVING = "living"
    PRIVATE = "private"


class Reason(StrEnum):
    """Why a room gets its temperature; the first that applies decides."""

    EVERYONE_FAR_AWAY = "everyone_far_away"
    WINDOW_OPEN = "window_open"
    COLD_THROUGH_DOORS = "cold_through_doors"
    BOOST = "boost"
    COMFORT_OVERRIDE = "comfort_override"
    NOBODY_HOME = "nobody_home"
    SICK = "sick"
    EVERYONE_ASLEEP = "everyone_asleep"
    SOMEONE_ACTIVE = "someone_active"
    LIVING_EMPTY = "living_empty"
    OCCUPANT_ASLEEP = "occupant_asleep"
    OCCUPANT_ACTIVE = "occupant_active"
    PRIVATE_EMPTY = "private_empty"


@dataclass(frozen=True, slots=True)
class Away:
    """A planned absence on one weekday: school, an office day."""

    start: time
    end: time


@dataclass(frozen=True, slots=True)
class Person:
    """One person and what is known about them right now."""

    person_id: str
    wake_workday: time
    wake_free: time
    # Going to bed before a working day, and before a free day.
    sleep_workday: time
    sleep_free: time
    # Weekday (0 = Monday) -> planned absence; only on working days.
    away: Mapping[int, Away]
    # None: no tracker, the plan decides whether the person is home.
    home: bool | None
    # None: no bed sensor, or it says nothing; the plan decides.
    in_bed: bool | None
    has_bed_sensor: bool
    sick: bool
    far_away: bool
    # Uses private rooms whenever home and awake, not only mornings and evenings.
    private_rooms_all_day: bool = False


@dataclass(frozen=True, slots=True)
class Temperatures:
    """A room's set points; the optional ones fall back as noted."""

    comfort: float
    eco: float
    frost: float
    sleep: float | None = None  # eco
    sick: float | None = None  # comfort
    boost: float | None = None


@dataclass(frozen=True, slots=True)
class Room:
    """A room, what it is for, and what it measures and is set to now."""

    kind: RoomKind
    occupants: Sequence[str]
    temperatures: Temperatures
    temperature: float | None
    humidity: float | None
    dew_margin: float
    # Already past the delay: a window opened a moment ago counts as shut.
    window_open: bool
    cold_through_doors: bool
    boost: bool
    comfort_override: bool


@dataclass(frozen=True, slots=True)
class Household:
    """What holds for the whole house."""

    people: Sequence[Person]
    everyone_far_away: bool
    babysitter: bool
    minutes_per_degree: float
    today_free: bool
    tomorrow_free: bool


@dataclass(frozen=True, slots=True)
class Decision:
    """The temperature a room gets, why, and the dew point behind it."""

    target: float
    reason: Reason
    dew_point: float | None
    dew_point_minimum: float | None
    dew_point_raised: bool


def dew_point(temperature: float, humidity: float) -> float | None:
    """Dew point by the Magnus formula, rounded to a tenth."""
    if humidity <= 0:
        return None
    alpha = (17.27 * temperature) / (237.7 + temperature) + math.log(humidity / 100)
    return round((237.7 * alpha) / (17.27 - alpha), 1)


def lead_time(household: Household) -> timedelta:
    """How long a room takes to warm back from eco to comfort."""
    return timedelta(minutes=int(TYPICAL_RISE * household.minutes_per_degree))


class _Day:
    """One person's day as moments on the clock, for one point in time."""

    def __init__(self, person: Person, household: Household, now: datetime) -> None:
        self.person = person
        self.now = now
        today = now.date()
        self.today_free = household.today_free
        zone = now.tzinfo
        wake = person.wake_free if household.today_free else person.wake_workday
        self.wake = _at(today, wake, zone)
        # Last night's bedtime was the one before today; tonight's before tomorrow.
        last = person.sleep_free if household.today_free else person.sleep_workday
        tonight = person.sleep_free if household.tomorrow_free else person.sleep_workday
        self.slept_at = _bedtime(today - timedelta(days=1), last, zone)
        self.bedtime = _bedtime(today, tonight, zone)
        plan = None if household.today_free else person.away.get(today.weekday())
        self.away = (
            None
            if plan is None
            else (_at(today, plan.start, zone), _at(today, plan.end, zone))
        )

    def in_bed(self) -> bool:
        if self.person.in_bed is not None:
            return self.person.in_bed
        return self.slept_at <= self.now < self.wake or self.now >= self.bedtime

    def home(self, lead: timedelta) -> bool:
        """Home by tracker; without one, not during the plan (back lead early)."""
        if self.person.home is not None:
            return self.person.home
        if self.away is None:
            return True
        start, end = self.away
        return not (start <= self.now < end - lead)

    def morning(self, lead: timedelta) -> bool:
        """From the lead before getting up until out of the room."""
        if self.now < self.wake - lead:
            return False
        if self.person.has_bed_sensor and self.person.in_bed is not None:
            return self.now < self.wake + MORNING_AT_MOST and self.person.in_bed
        if self.away is not None:
            return self.now < self.away[0]
        return self.now < self.wake

    def evening(self, lead: timedelta) -> bool:
        """From the lead (and a bit) before bedtime until in bed."""
        start = self.bedtime - lead - EVENING_EXTRA
        return start <= self.now <= self.bedtime and not self.in_bed()

    def coming_back(self, lead: timedelta) -> bool:
        """Tracked, away on the plan, and the lead before coming back has begun."""
        if self.person.home is not False or self.away is None:
            return False
        end = self.away[1]
        return end - lead <= self.now < end


def decide(room: Room, household: Household, now: datetime) -> Decision:
    """Decide the temperature for one room at one moment."""
    temps = room.temperatures
    lead = lead_time(household)
    days = {p.person_id: _Day(p, household, now) for p in household.people}
    occupants = [days[o] for o in room.occupants if o in days]
    affected = occupants or list(days.values())

    def awake_home(day: _Day) -> bool:
        return day.home(lead) and not day.in_bed()

    someone_home = household.babysitter or any(d.home(lead) for d in days.values())

    reason: Reason
    if household.everyone_far_away:
        reason, base = Reason.EVERYONE_FAR_AWAY, temps.frost
    elif room.window_open:
        reason, base = Reason.WINDOW_OPEN, temps.frost
    elif room.cold_through_doors:
        reason, base = Reason.COLD_THROUGH_DOORS, temps.frost
    elif room.boost and temps.boost is not None:
        reason, base = Reason.BOOST, temps.boost
    elif room.comfort_override:
        reason, base = Reason.COMFORT_OVERRIDE, temps.comfort
    elif not someone_home:
        reason, base = Reason.NOBODY_HOME, temps.frost
    elif any(d.person.sick for d in affected):
        reason = Reason.SICK
        base = temps.sick if temps.sick is not None else temps.comfort
    elif room.kind is RoomKind.LIVING:
        if all(d.person.far_away or d.in_bed() for d in days.values()):
            reason = Reason.EVERYONE_ASLEEP
            base = temps.sleep if temps.sleep is not None else temps.eco
        elif any(awake_home(d) for d in days.values()):
            reason, base = Reason.SOMEONE_ACTIVE, temps.comfort
        else:
            reason, base = Reason.LIVING_EMPTY, temps.eco
    elif any(d.in_bed() for d in occupants):
        reason = Reason.OCCUPANT_ASLEEP
        base = temps.sleep if temps.sleep is not None else temps.eco
    elif any(
        d.morning(lead)
        or d.coming_back(lead)
        or (awake_home(d) if d.person.private_rooms_all_day else d.evening(lead))
        for d in affected
    ):
        reason, base = Reason.OCCUPANT_ACTIVE, temps.comfort
    else:
        reason, base = Reason.PRIVATE_EMPTY, temps.eco

    point = minimum = None
    raised = False
    if room.humidity is not None and room.temperature is not None:
        point = dew_point(room.temperature, room.humidity)
        if point is not None:
            minimum = round(point + room.dew_margin, 1)
            if not room.window_open and minimum > base:
                base, raised = minimum, True
    return Decision(base, reason, point, minimum, raised)


def _at(day: date, moment: time, zone: tzinfo | None) -> datetime:
    return datetime.combine(day, moment, tzinfo=zone)


def _bedtime(evening: date, moment: time, zone: tzinfo | None) -> datetime:
    """Bedtime belonging to an evening; before noon it is past midnight."""
    at = _at(evening, moment, zone)
    return at + timedelta(days=1) if moment < time(12) else at
