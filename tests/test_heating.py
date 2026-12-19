"""The heating decision, without Home Assistant."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, time

import pytest

from custom_components.better_home_heating.heating import (
    Away,
    Household,
    Person,
    Reason,
    Room,
    RoomKind,
    Temperatures,
    decide,
    dew_point,
)

TEMPS = Temperatures(comfort=21, eco=18, frost=10, sleep=17, sick=22, boost=25)
# A Wednesday.
WEDNESDAY = datetime(2026, 1, 14, tzinfo=UTC)


def at(hour: int, minute: int = 0, day: datetime = WEDNESDAY) -> datetime:
    return day.replace(hour=hour, minute=minute)


def adult(person_id: str, **changes: object) -> Person:
    base = Person(
        person_id=person_id,
        wake_workday=time(7),
        wake_free=time(9),
        sleep_workday=time(23),
        sleep_free=time(0),
        away={},
        home=True,
        in_bed=False,
        has_bed_sensor=True,
        sick=False,
        far_away=False,
    )
    return replace(base, **changes)  # type: ignore[arg-type]


def child(**changes: object) -> Person:
    """No tracker, no bed sensor: school on working days decides."""
    base = Person(
        person_id="child",
        wake_workday=time(6),
        wake_free=time(8),
        sleep_workday=time(20, 30),
        sleep_free=time(21, 30),
        away={d: Away(time(7, 30), time(13, 15)) for d in range(5)},
        home=None,
        in_bed=None,
        has_bed_sensor=False,
        sick=False,
        far_away=False,
        private_rooms_all_day=True,
    )
    return replace(base, **changes)  # type: ignore[arg-type]


def household(*people: Person, **changes: object) -> Household:
    base = Household(
        people=people or (adult("a"), adult("b"), child()),
        everyone_far_away=False,
        babysitter=False,
        minutes_per_degree=10,
        today_free=False,
        tomorrow_free=False,
    )
    return replace(base, **changes)  # type: ignore[arg-type]


def room(kind: RoomKind = RoomKind.LIVING, **changes: object) -> Room:
    base = Room(
        kind=kind,
        occupants=(),
        temperatures=TEMPS,
        temperature=21.0,
        humidity=None,
        dew_margin=3,
        window_open=False,
        cold_through_doors=False,
        boost=False,
        comfort_override=False,
    )
    return replace(base, **changes)  # type: ignore[arg-type]


def bedroom(*occupants: str, **changes: object) -> Room:
    return room(RoomKind.PRIVATE, occupants=occupants or ("a", "b"), **changes)


# --- order ---------------------------------------------------------------


def test_everyone_far_away_comes_first() -> None:
    d = decide(room(boost=True), household(everyone_far_away=True), at(12))
    assert (d.target, d.reason) == (10, Reason.EVERYONE_FAR_AWAY)


def test_an_open_window_beats_boost_and_override() -> None:
    d = decide(
        room(window_open=True, boost=True, comfort_override=True), household(), at(12)
    )
    assert (d.target, d.reason) == (10, Reason.WINDOW_OPEN)


def test_cold_through_doors_lowers_like_a_window() -> None:
    d = decide(room(cold_through_doors=True), household(), at(12))
    assert (d.target, d.reason) == (10, Reason.COLD_THROUGH_DOORS)


def test_boost_then_override() -> None:
    assert decide(room(boost=True), household(), at(12)).target == 25
    d = decide(room(comfort_override=True), household(), at(3))
    assert (d.target, d.reason) == (21, Reason.COMFORT_OVERRIDE)


def test_boost_without_a_boost_temperature_does_nothing() -> None:
    temps = replace(TEMPS, boost=None)
    d = decide(room(boost=True, temperatures=temps), household(), at(12))
    assert d.reason is Reason.SOMEONE_ACTIVE


def test_nobody_home_is_frost() -> None:
    people = (adult("a", home=False), adult("b", home=False), child())
    d = decide(room(), household(*people), at(10))
    assert (d.target, d.reason) == (10, Reason.NOBODY_HOME)


def test_the_babysitter_counts_as_home() -> None:
    people = (adult("a", home=False), adult("b", home=False))
    d = decide(room(), household(*people, babysitter=True), at(10))
    assert d.reason is not Reason.NOBODY_HOME


def test_a_sick_occupant_warms_only_their_room() -> None:
    people = (adult("a", sick=True), adult("b"), child())
    assert decide(bedroom("a"), household(*people), at(12)).reason is Reason.SICK
    assert decide(bedroom("b"), household(*people), at(12)).reason is not Reason.SICK


def test_without_occupants_anyone_sick_counts() -> None:
    people = (adult("a", sick=True), adult("b"), child())
    d = decide(room(), household(*people), at(12))
    assert (d.target, d.reason) == (22, Reason.SICK)


# --- living rooms --------------------------------------------------------


def test_living_room_is_warm_while_someone_is_awake_at_home() -> None:
    d = decide(room(), household(), at(19))
    assert (d.target, d.reason) == (21, Reason.SOMEONE_ACTIVE)


def test_living_room_sleeps_when_everyone_is_in_bed() -> None:
    people = (adult("a", in_bed=True), adult("b", in_bed=True), child())
    d = decide(room(), household(*people), at(23, 30))
    assert (d.target, d.reason) == (17, Reason.EVERYONE_ASLEEP)


def test_someone_far_away_does_not_keep_the_house_awake() -> None:
    people = (adult("a", in_bed=True), adult("b", home=False, far_away=True), child())
    d = decide(room(), household(*people), at(23, 30))
    assert d.reason is Reason.EVERYONE_ASLEEP


def test_a_child_at_school_alone_at_home_is_nobody() -> None:
    people = (adult("a", home=False), adult("b", home=False), child())
    assert decide(room(), household(*people), at(10)).reason is Reason.NOBODY_HOME


def test_the_child_counts_as_home_the_lead_time_before_coming_back() -> None:
    # 21 - 18 = 3 degrees at 10 minutes each: back from 12:45 on.
    people = (adult("a", home=False), adult("b", home=False), child())
    cold = room(temperature=18.0)
    assert decide(cold, household(*people), at(12, 40)).reason is Reason.NOBODY_HOME
    assert decide(cold, household(*people), at(12, 46)).reason is Reason.SOMEONE_ACTIVE


# --- private rooms -------------------------------------------------------


def test_bedroom_is_eco_during_the_day() -> None:
    d = decide(bedroom(), household(), at(12))
    assert (d.target, d.reason) == (18, Reason.PRIVATE_EMPTY)


def test_in_their_own_bedroom_sleep_comes_before_the_morning() -> None:
    cold = bedroom(temperature=18.0)
    asleep = household(adult("a", in_bed=True), adult("b", in_bed=True))
    assert decide(cold, asleep, at(6, 40)).reason is Reason.OCCUPANT_ASLEEP
    up = household(adult("a", in_bed=False), adult("b", in_bed=False))
    assert decide(cold, up, at(7, 10)).reason is Reason.PRIVATE_EMPTY


def test_a_shared_private_room_warms_from_the_lead_before_getting_up() -> None:
    bath = room(RoomKind.PRIVATE, temperature=18.0)  # no occupants, lead 30
    asleep = household(adult("a", in_bed=True), adult("b", in_bed=True), child())
    assert decide(bath, asleep, at(5, 20)).reason is Reason.PRIVATE_EMPTY
    assert decide(bath, asleep, at(6, 40)).reason is Reason.OCCUPANT_ACTIVE


def test_the_morning_ends_on_getting_up_or_two_hours_after_waking() -> None:
    bath = room(RoomKind.PRIVATE, temperature=18.0)
    people = (
        adult("a", in_bed=True),
        adult("b", in_bed=False),
        child(sleep_workday=time(23)),
    )
    late = household(*people)
    assert decide(bath, late, at(8, 59)).reason is Reason.OCCUPANT_ACTIVE
    assert decide(bath, late, at(9, 0)).reason is Reason.PRIVATE_EMPTY


def test_someone_asleep_keeps_the_room_at_sleep_for_the_other() -> None:
    people = household(adult("a", in_bed=True), adult("b", in_bed=False))
    d = decide(bedroom(), people, at(22, 45))
    assert (d.target, d.reason) == (17, Reason.OCCUPANT_ASLEEP)


def test_evening_starts_lead_and_half_an_hour_before_bedtime() -> None:
    cold = bedroom(temperature=18.0)  # 30 + 30 minutes before 23:00
    assert decide(cold, household(), at(21, 55)).reason is Reason.PRIVATE_EMPTY
    assert decide(cold, household(), at(22, 0)).reason is Reason.OCCUPANT_ACTIVE


def test_a_bedtime_at_midnight_belongs_to_the_evening() -> None:
    cold = bedroom(temperature=18.0)
    free = household(tomorrow_free=True)  # bedtime 00:00 before a free day
    assert decide(cold, free, at(22, 59)).reason is Reason.PRIVATE_EMPTY
    assert decide(cold, free, at(23, 30)).reason is Reason.OCCUPANT_ACTIVE


def test_without_bed_sensor_values_the_plan_says_who_is_in_bed() -> None:
    people = household(adult("a", in_bed=None), adult("b", in_bed=None))
    assert decide(bedroom(), people, at(2)).reason is Reason.OCCUPANT_ASLEEP
    assert decide(bedroom(), people, at(12)).reason is Reason.PRIVATE_EMPTY


def test_the_room_warms_before_a_tracked_person_comes_back_from_the_plan() -> None:
    office = {2: Away(time(8), time(17))}
    people = household(adult("a"), adult("b", home=False, away=office))
    cold = bedroom("b", temperature=18.0)
    assert decide(cold, people, at(16, 20)).reason is Reason.PRIVATE_EMPTY
    assert decide(cold, people, at(16, 30)).reason is Reason.OCCUPANT_ACTIVE


# --- someone who uses private rooms all day ------------------------------


def kids_room(**changes: object) -> Room:
    return room(RoomKind.PRIVATE, occupants=("child",), **changes)


def test_childs_room_warms_until_school_starts() -> None:
    cold = kids_room(temperature=18.0)  # lead 30: from 05:30
    assert decide(cold, household(), at(5, 20)).reason is Reason.OCCUPANT_ASLEEP
    assert decide(cold, household(), at(6, 30)).reason is Reason.OCCUPANT_ACTIVE
    assert decide(cold, household(), at(10)).reason is Reason.PRIVATE_EMPTY


def test_childs_room_warms_before_school_ends_and_until_bedtime() -> None:
    cold = kids_room(temperature=18.0)
    assert decide(cold, household(), at(12, 46)).reason is Reason.OCCUPANT_ACTIVE
    assert decide(cold, household(), at(20)).reason is Reason.OCCUPANT_ACTIVE
    assert decide(cold, household(), at(20, 30)).reason is Reason.OCCUPANT_ASLEEP


def test_on_a_free_day_the_childs_room_is_warm_all_day() -> None:
    free = household(today_free=True)
    assert decide(kids_room(), free, at(10)).reason is Reason.OCCUPANT_ACTIVE


# --- dew point -----------------------------------------------------------


def test_dew_point_by_magnus() -> None:
    assert dew_point(20.0, 50.0) == pytest.approx(9.3, abs=0.1)


def test_dew_point_keeps_a_cold_room_above_it() -> None:
    d = decide(
        room(cold_through_doors=True, humidity=50.0, temperature=21.0),
        household(),
        at(12),
    )
    assert d.reason is Reason.COLD_THROUGH_DOORS
    assert d.dew_point_raised
    assert d.target == d.dew_point_minimum


def test_dew_point_does_not_hold_while_the_rooms_own_window_is_open() -> None:
    d = decide(room(window_open=True, humidity=60.0), household(), at(12))
    assert (d.target, d.dew_point_raised) == (10, False)


# --- calibration ---------------------------------------------------------

from custom_components.better_home_heating.calibration import offset  # noqa: E402


def test_offset_makes_the_thermostat_read_the_room() -> None:
    # Shows 23.0 with offset 0: room 21.0 -> offset -2.0.
    result = offset(
        21.0,
        23.0,
        0.0,
        limit=5,
        entity_min=None,
        entity_max=None,
        step=0.5,
        heat_source_active=False,
    )
    assert result.value == -2.0


def test_offset_stays_within_what_the_entity_takes() -> None:
    result = offset(
        18.0,
        23.0,
        0.0,
        limit=5,
        entity_min=-2.5,
        entity_max=2.5,
        step=0.5,
        heat_source_active=False,
    )
    assert result.value == -2.5


def test_small_changes_are_left_alone() -> None:
    result = offset(
        21.0,
        21.3,
        0.0,
        limit=5,
        entity_min=None,
        entity_max=None,
        step=0.5,
        heat_source_active=False,
    )
    assert result.value is None


def test_a_heat_source_pauses_calibration() -> None:
    result = offset(
        21.0,
        24.0,
        0.0,
        limit=5,
        entity_min=None,
        entity_max=None,
        step=0.5,
        heat_source_active=True,
    )
    assert (result.value, result.paused_by_heat_source) == (None, True)


def test_a_shared_private_room_is_warm_while_the_child_is_home_and_awake() -> None:
    bath = room(RoomKind.PRIVATE)
    assert decide(bath, household(), at(15)).reason is Reason.OCCUPANT_ACTIVE
    assert decide(bath, household(), at(10)).reason is Reason.PRIVATE_EMPTY


def test_a_warm_room_keeps_its_evening() -> None:
    """The lead does not shrink as the room warms, or the window would flicker."""
    warm = bedroom(temperature=21.9)
    assert decide(warm, household(), at(22, 10)).reason is Reason.OCCUPANT_ACTIVE
