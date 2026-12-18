"""The rule the heating depends on, without Home Assistant."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from custom_components.better_home_heating.model import house_from_dict
from custom_components.better_home_heating.zones import (
    Contact,
    ContactState,
    ProblemKind,
    Reading,
    Temperature,
    calculate,
)

from .conftest import FRONT_DOOR, KITCHEN_DOOR, WINDOW, house_dict

NOW = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)
AREAS = {"hall", "kitchen", "living", "bedroom"}


def contacts(**states: ContactState) -> dict[str, Contact]:
    base = {
        e: Contact(ContactState.CLOSED, NOW - timedelta(hours=1))
        for e in (WINDOW, FRONT_DOOR, KITCHEN_DOOR)
    }
    for key, state in states.items():
        base[
            {"window": WINDOW, "front": FRONT_DOOR, "kitchen_door": KITCHEN_DOOR}[key]
        ] = Contact(state, NOW - timedelta(hours=1))
    return base


def run_with(states: dict[str, Contact], readings: dict[str, Reading]):
    return calculate(house_from_dict(house_dict()), states.get, AREAS, NOW, readings)


def run(states: dict[str, Contact], raw: dict | None = None, now: datetime = NOW):
    return calculate(house_from_dict(raw or house_dict()), states.get, AREAS, now)


def test_nothing_open_affects_nothing() -> None:
    result = run(contacts())
    assert result.affected == {}
    assert not any(p.object_id == "o_plain" for p in result.problems)


def test_an_open_window_behind_a_closed_door_stays_in_its_room() -> None:
    result = run(contacts(window=ContactState.OPEN))
    assert set(result.affected) == {"kitchen"}
    assert result.affected["kitchen"].source == "o_window"


def test_cold_spreads_through_open_doors_and_passages() -> None:
    result = run(contacts(window=ContactState.OPEN, kitchen_door=ContactState.OPEN))
    assert set(result.affected) == {"kitchen", "hall", "living", "bedroom"}
    bedroom = result.affected["bedroom"]
    assert bedroom.areas == ("kitchen", "hall", "living", "bedroom")
    assert bedroom.doors == ("d_kitchen", "d_living", "d_bedroom")


def test_a_delayed_opening_waits_and_says_when_it_counts() -> None:
    since = NOW - timedelta(seconds=20)
    states = contacts()
    states[FRONT_DOOR] = Contact(ContactState.OPEN, since)
    result = run(states)
    assert result.affected == {}
    assert result.next_check == since + timedelta(seconds=60)


def test_a_delayed_opening_counts_once_its_delay_is_over() -> None:
    states = contacts()
    states[FRONT_DOOR] = Contact(ContactState.OPEN, NOW - timedelta(seconds=61))
    result = run(states)
    assert set(result.affected) == {"hall", "living", "bedroom"}
    assert result.next_check is None


def test_switched_off_nothing_counts_but_problems_still_show() -> None:
    raw = house_dict()
    raw["enabled"] = False
    states = contacts(window=ContactState.OPEN)
    del states[KITCHEN_DOOR]
    result = run(states, raw)
    assert result.affected == {}
    assert result.enabled is False
    assert result.problems[0].kind is ProblemKind.MISSING_ENTITY


def test_every_door_and_opening_has_a_look() -> None:
    result = run(contacts(window=ContactState.OPEN))
    assert result.looks["o_window"] == "open"
    assert result.looks["d_living"] == "passage"
    assert result.looks["d_kitchen"] == "closed"


def test_an_unavailable_door_counts_as_closed_and_is_reported() -> None:
    result = run(
        contacts(window=ContactState.OPEN, kitchen_door=ContactState.UNAVAILABLE)
    )
    assert set(result.affected) == {"kitchen"}
    assert result.problems[0].kind is ProblemKind.UNAVAILABLE
    assert result.problems[0].object_id == "d_kitchen"


def test_unknown_and_unplaced_areas_are_reported() -> None:
    raw = house_dict()
    raw["doors"].append({"id": "d_x", "areas": ["hall", "attic"]})
    raw["openings"].append({"id": "o_x", "area_id": "attic", "entity_id": WINDOW})
    result = calculate(house_from_dict(raw), contacts().get, AREAS - {"bedroom"}, NOW)
    kinds = {(p.kind, p.object_id) for p in result.problems}
    assert (ProblemKind.UNKNOWN_AREA, "bedroom") in kinds
    assert (ProblemKind.AREA_NOT_ON_PLAN, "d_x") in kinds
    assert (ProblemKind.AREA_NOT_ON_PLAN, "o_x") in kinds


def test_two_openings_in_one_room_keep_the_first_cause() -> None:
    raw = house_dict()
    raw["openings"].append(
        {"id": "o_second", "area_id": "kitchen", "entity_id": FRONT_DOOR}
    )
    states = contacts(window=ContactState.OPEN, front=ContactState.OPEN)
    result = run(states, raw)
    assert result.affected["kitchen"].source == "o_window"


def test_a_window_without_a_sensor_is_drawn_but_lets_no_cold_in() -> None:
    house = house_from_dict(
        {
            **house_dict(),
            "openings": [
                {"id": "o_plain", "area_id": "kitchen", "line": [[300, 0], [400, 0]]}
            ],
        }
    )
    result = calculate(house, lambda _: None, set(house.area_ids), NOW)
    assert result.affected == {}
    assert result.looks["o_plain"] == "no_sensor"
    assert not any(p.object_id == "o_plain" for p in result.problems)


def test_missing_room_entities_reported_by_the_readings_become_problems() -> None:
    readings = {"kitchen": Reading(missing=("kitchen", "h_kitchen"))}
    result = calculate(
        house_from_dict(house_dict()), contacts().get, AREAS, NOW, readings
    )
    ids = {p.object_id for p in result.problems if p.kind is ProblemKind.MISSING_ENTITY}
    assert ids == {"kitchen", "h_kitchen"}


def test_a_room_without_reading_takes_the_mean_of_its_open_neighbours() -> None:
    readings = {"living": Reading(20.0), "kitchen": Reading(23.0, ("climate.k",))}
    result = run_with(contacts(kitchen_door=ContactState.OPEN), readings)
    hall = result.temperatures["hall"]
    assert hall.estimated
    assert hall.value == pytest.approx(21.5)
    assert result.temperatures["kitchen"] == Temperature(23.0, False, ("climate.k",))


def test_an_estimate_passes_on_to_a_room_behind_it_but_not_through_closed_doors() -> (
    None
):
    readings = {"living": Reading(20.0)}
    closed = run_with(contacts(), readings)
    assert closed.temperatures["kitchen"].value is None
    opened = run_with(contacts(kitchen_door=ContactState.OPEN), readings)
    assert opened.temperatures["kitchen"].estimated
    assert opened.temperatures["kitchen"].value == pytest.approx(20.0)
