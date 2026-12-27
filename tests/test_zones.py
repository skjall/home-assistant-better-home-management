"""The rule the heating depends on, without Home Assistant."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from custom_components.better_home_management.model import (
    OUTSIDE,
    house_from_dict,
    house_to_dict,
)
from custom_components.better_home_management.zones import (
    Contact,
    ContactState,
    Look,
    ProblemKind,
    Reading,
    Result,
    SourceKind,
    Temperature,
    calculate,
)

from .conftest import FRONT_DOOR, KITCHEN_DOOR, LIVING_DOOR, WINDOW, house_dict

NOW = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)
AREAS = {"hall", "kitchen", "living", "bedroom"}


def contacts(**states: ContactState) -> dict[str, Contact]:
    base = {
        e: Contact(ContactState.CLOSED, NOW - timedelta(hours=1))
        for e in (WINDOW, FRONT_DOOR, KITCHEN_DOOR, LIVING_DOOR)
    }
    for key, state in states.items():
        base[
            {
                "window": WINDOW,
                "front": FRONT_DOOR,
                "kitchen_door": KITCHEN_DOOR,
                "living_door": LIVING_DOOR,
            }[key]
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


def test_cold_spreads_through_open_doors_but_not_through_a_door_without_contact() -> (
    None
):
    result = run(
        contacts(
            window=ContactState.OPEN,
            kitchen_door=ContactState.OPEN,
            living_door=ContactState.OPEN,
        )
    )
    assert set(result.affected) == {"kitchen", "hall", "living"}
    living = result.affected["living"]
    assert living.areas == ("kitchen", "hall", "living")
    assert living.doors == ("d_kitchen", "d_living")


def cold_hall() -> dict:
    raw = house_dict()
    next(r for r in raw["floors"][0]["rooms"] if r["area_id"] == "hall")["cold"] = True
    return raw


def test_a_cold_room_is_cold_all_the_time_without_any_contact() -> None:
    result = run(contacts(), cold_hall())
    assert set(result.affected) == {"hall"}
    hall = result.affected["hall"]
    assert (hall.kind, hall.source, hall.doors) == (SourceKind.COLD_ROOM, "hall", ())


def test_a_room_in_a_cold_unit_is_cold_as_if_marked_itself() -> None:
    raw = house_dict()
    raw["units"] = [{"label_id": "halls", "cold": True}]
    house = house_from_dict(raw)
    labels = {"hall": ["halls"], "kitchen": ["flat"]}
    result = calculate(house, contacts().get, AREAS, NOW, None, labels)
    assert set(result.affected) == {"hall"}
    assert result.affected["hall"].kind is SourceKind.COLD_ROOM


def test_a_unit_not_marked_cold_cools_nothing() -> None:
    raw = house_dict()
    raw["units"] = [{"label_id": "halls"}]
    result = calculate(
        house_from_dict(raw), contacts().get, AREAS, NOW, None, {"hall": ["halls"]}
    )
    assert result.affected == {}


def test_a_cold_room_cools_whatever_an_open_door_joins_it_to() -> None:
    result = run(contacts(kitchen_door=ContactState.OPEN), cold_hall())
    assert set(result.affected) == {"hall", "kitchen"}
    kitchen = result.affected["kitchen"]
    assert kitchen.kind is SourceKind.COLD_ROOM
    assert (kitchen.source, kitchen.doors, kitchen.areas) == (
        "hall",
        ("d_kitchen",),
        ("hall", "kitchen"),
    )


def test_a_cold_room_counts_for_nothing_while_the_rule_is_off() -> None:
    raw = cold_hall()
    raw["enabled"] = False
    assert run(contacts(), raw).affected == {}


def test_an_open_window_in_a_cold_room_stays_the_cause() -> None:
    raw = cold_hall()
    next(r for r in raw["floors"][0]["rooms"] if r["area_id"] == "kitchen")["cold"] = (
        True
    )
    result = run(contacts(window=ContactState.OPEN), raw)
    assert result.affected["kitchen"].kind is SourceKind.OPENING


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
    assert set(result.affected) == {"hall"}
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
    assert result.looks["d_bedroom"] == "no_sensor"
    assert result.looks["d_living"] == "closed"
    assert result.looks["d_kitchen"] == "closed"


def test_a_door_without_a_contact_is_drawn_counts_as_closed_and_is_no_problem() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["entity_id"] = None
    result = run(
        contacts(window=ContactState.OPEN, kitchen_door=ContactState.OPEN), raw
    )
    assert set(result.affected) == {"kitchen"}
    assert result.looks["d_kitchen"] == "no_sensor"
    assert not any(p.object_id == "d_kitchen" for p in result.problems)


def test_a_door_without_a_contact_set_open_lets_the_cold_through() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["entity_id"] = None
    raw["floors"][0]["doors"][0]["angle"] = 90
    result = run(contacts(window=ContactState.OPEN), raw)
    assert set(result.affected) == {"kitchen", "hall"}
    assert result.looks["d_kitchen"] == "open"


def test_a_door_without_a_contact_set_shut_is_closed() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["entity_id"] = None
    raw["floors"][0]["doors"][0]["angle"] = 0
    result = run(contacts(window=ContactState.OPEN), raw)
    assert set(result.affected) == {"kitchen"}
    assert result.looks["d_kitchen"] == "closed"


def test_the_angle_of_a_door_with_a_contact_changes_nothing() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["angle"] = 45
    result = run(contacts(window=ContactState.OPEN), raw)
    assert set(result.affected) == {"kitchen"}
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
    raw["floors"][0]["doors"].append({"id": "d_x", "areas": ["hall", "attic"]})
    raw["floors"][0]["openings"].append(
        {"id": "o_x", "area_id": "attic", "entity_id": WINDOW}
    )
    result = calculate(house_from_dict(raw), contacts().get, AREAS - {"bedroom"}, NOW)
    kinds = {(p.kind, p.object_id) for p in result.problems}
    assert (ProblemKind.UNKNOWN_AREA, "bedroom") in kinds
    assert (ProblemKind.AREA_NOT_ON_PLAN, "d_x") in kinds
    assert (ProblemKind.AREA_NOT_ON_PLAN, "o_x") in kinds


def test_two_openings_in_one_room_keep_the_first_cause() -> None:
    raw = house_dict()
    raw["floors"][0]["openings"].append(
        {"id": "o_second", "area_id": "kitchen", "entity_id": FRONT_DOOR}
    )
    states = contacts(window=ContactState.OPEN, front=ContactState.OPEN)
    result = run(states, raw)
    assert result.affected["kitchen"].source == "o_window"


def test_a_window_without_a_sensor_is_drawn_but_lets_no_cold_in() -> None:
    raw = house_dict()
    raw["floors"][0]["openings"] = [
        {"id": "o_plain", "area_id": "kitchen", "line": [[300, 0], [400, 0]]}
    ]
    house = house_from_dict(raw)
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
    result = run_with(
        contacts(kitchen_door=ContactState.OPEN, living_door=ContactState.OPEN),
        readings,
    )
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
    opened = run_with(
        contacts(kitchen_door=ContactState.OPEN, living_door=ContactState.OPEN),
        readings,
    )
    assert opened.temperatures["kitchen"].estimated
    assert opened.temperatures["kitchen"].value == pytest.approx(20.0)
    # The bedroom door has no contact: it counts as closed, nothing passes it.
    assert opened.temperatures["bedroom"].value is None


def test_cold_crosses_floors_only_through_an_open_door() -> None:
    raw = house_dict()
    raw["floors"].append(
        {
            "id": "floor_2",
            "rooms": [{"area_id": "attic", "point": [5, 5]}],
            "doors": [
                {"id": "d_stairs", "areas": ["hall", "attic"]},
            ],
        }
    )
    areas = AREAS | {"attic"}
    states = contacts(window=ContactState.OPEN, kitchen_door=ContactState.OPEN)
    result = calculate(house_from_dict(raw), states.get, areas, NOW)
    # A stair without a contact counts as closed, like every unknown door.
    assert set(result.affected) == {"kitchen", "hall"}
    assert result.looks["d_stairs"] == "no_sensor"


def test_an_open_stair_door_carries_cold_between_two_bound_floors() -> None:
    raw = house_dict()
    raw["floors"][0]["floor_id"] = "ground"
    raw["floors"].append(
        {
            "id": "floor_2",
            "floor_id": "upstairs",
            "rooms": [{"area_id": "attic", "point": [5, 5]}],
            "doors": [
                {
                    "id": "d_stairs",
                    "areas": ["hall", "attic"],
                    "entity_id": "binary_sensor.stairs",
                },
            ],
        }
    )
    states = contacts(window=ContactState.OPEN, kitchen_door=ContactState.OPEN)
    states["binary_sensor.stairs"] = Contact(ContactState.OPEN, NOW)
    result = calculate(house_from_dict(raw), states.get, AREAS | {"attic"}, NOW)
    assert result.affected["attic"].doors == ("d_kitchen", "d_stairs")


def door_out(entity_id: str | None = KITCHEN_DOOR, angle: int | None = None) -> dict:
    """The test house with the kitchen door leading outside instead of the hall."""
    raw = house_dict()
    door = raw["floors"][0]["doors"][0]
    door.update(areas=["kitchen", OUTSIDE], entity_id=entity_id, angle=angle)
    return raw


def test_an_open_door_to_outside_lets_the_cold_in() -> None:
    result = run(contacts(kitchen_door=ContactState.OPEN), door_out())
    kitchen = result.affected["kitchen"]
    assert set(result.affected) == {"kitchen"}
    assert kitchen.kind is SourceKind.OUTSIDE
    assert (kitchen.source, kitchen.doors, kitchen.areas) == (
        OUTSIDE,
        ("d_kitchen",),
        (OUTSIDE, "kitchen"),
    )
    assert not result.problems


def test_a_closed_door_to_outside_keeps_it_out() -> None:
    assert run(contacts(), door_out()).affected == {}


def test_a_door_to_outside_without_a_contact_set_open_lets_the_cold_in() -> None:
    result = run(contacts(), door_out(entity_id=None, angle=90))
    assert set(result.affected) == {"kitchen"}


def test_a_passage_to_outside_is_open_for_good() -> None:
    raw = door_out(entity_id=None)
    raw["floors"][0]["doors"][0]["passage"] = True
    result = run(contacts(), raw)
    assert set(result.affected) == {"kitchen"}
    assert result.looks["d_kitchen"] is Look.OPEN


def test_a_shut_window_goes_on_counting_for_its_closing_delay() -> None:
    raw = house_dict()
    raw["floors"][0]["openings"][0] |= {"open_delay": 10, "close_delay": 30}
    house = house_from_dict(raw)

    def look(
        state: ContactState, for_seconds: int, counting: dict[str, datetime | None]
    ) -> Result:
        states = contacts()
        states[WINDOW] = Contact(state, NOW - timedelta(seconds=for_seconds))
        return calculate(house, states.get, AREAS, NOW, counting=counting)

    # Shut before it ever counted: nothing goes on.
    assert look(ContactState.CLOSED, 5, {}).affected == {}
    still = look(ContactState.CLOSED, 5, {"o_window": None})
    assert set(still.affected) == {"kitchen"}
    assert still.next_check == still.closing["o_window"] == NOW + timedelta(seconds=25)
    assert still.counting == {"o_window": NOW - timedelta(seconds=5)}
    # Opened again meanwhile it never stopped, whatever its opening delay.
    again = look(ContactState.OPEN, 1, {"o_window": None})
    assert (set(again.affected), again.pending) == ({"kitchen"}, {})
    # A contact dropping out does not start the closing delay anew.
    shut = {"o_window": NOW - timedelta(seconds=25)}
    dropped = look(ContactState.UNAVAILABLE, 1, dict(shut))
    assert dropped.next_check == NOW + timedelta(seconds=5)
    over = look(ContactState.CLOSED, 30, {"o_window": None})
    assert (over.affected, over.counting) == ({}, {})


def test_an_open_window_is_the_cause_before_one_already_shut() -> None:
    raw = house_dict()
    first = raw["floors"][0]["openings"][0] | {"close_delay": 30}
    second = first | {"id": "o_second", "entity_id": "binary_sensor.second"}
    raw["floors"][0]["openings"] = [first, second]
    states = contacts()
    states[WINDOW] = Contact(ContactState.CLOSED, NOW)
    states["binary_sensor.second"] = Contact(ContactState.OPEN, NOW)
    result = calculate(
        house_from_dict(raw), states.get, AREAS, NOW, counting={"o_window": None}
    )
    assert set(result.closing) == {"o_window"}
    assert result.affected["kitchen"].source == "o_second"


def permeable(*between: list[str]) -> dict[str, Any]:
    """Return the flat with a wall that shuts nothing off."""
    raw = house_dict()
    raw["floors"][0]["walls"].append(
        {
            "id": "w_beams",
            "line": [[600, 0], [600, 300]],
            "thickness": 0.115,
            "permeable": True,
            "between": list(between),
        }
    )
    return raw


def test_cold_passes_a_permeable_wall() -> None:
    raw = permeable(["kitchen", "bedroom"], ["kitchen", "gone"])
    result = run(contacts(window=ContactState.OPEN), raw)
    assert set(result.affected) == {"kitchen", "bedroom"}
    cause = result.affected["bedroom"]
    assert (cause.doors, cause.areas) == (("w_beams",), ("kitchen", "bedroom"))


def test_a_permeable_wall_to_outside_is_cold_for_good() -> None:
    result = run(contacts(), permeable(["bedroom", OUTSIDE]))
    assert result.affected["bedroom"].kind is SourceKind.OUTSIDE


def test_a_permeable_wall_is_kept_as_it_was_stored() -> None:
    floor = house_to_dict(house_from_dict(permeable(["kitchen", "bedroom"])))["floors"]
    wall = next(w for w in floor[0]["walls"] if w["id"] == "w_beams")
    assert (wall["permeable"], wall["between"]) == (True, [["kitchen", "bedroom"]])


def test_cold_in_one_part_of_a_room_is_cold_in_all_of_it() -> None:
    raw = house_dict()
    # The kitchen goes on upstairs, where a window of its own stands open.
    window = raw["floors"][0]["openings"].pop(0) | {"area_id": "kitchen"}
    raw["floors"].append(
        {
            "id": "up",
            "plan": raw["floors"][0]["plan"],
            "rooms": [{"area_id": "kitchen", "point": [10, 10]}],
            "openings": [window],
        }
    )
    result = run(
        contacts(window=ContactState.OPEN, kitchen_door=ContactState.OPEN), raw
    )
    # From the kitchen upstairs through the door of the kitchen downstairs.
    assert set(result.affected) == {"kitchen", "hall"}
    assert result.affected["hall"].doors == ("d_kitchen",)
