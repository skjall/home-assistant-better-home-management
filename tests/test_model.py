"""The stored house: what is accepted, and that it survives a round trip."""

from __future__ import annotations

import probatio
import pytest

from custom_components.better_home_heating.model import (
    house_from_dict,
    house_to_dict,
    migrate_v1,
)

from .conftest import flat_dict, house_dict


def test_a_house_survives_the_round_trip() -> None:
    house = house_from_dict(house_dict())
    assert house_from_dict(house_to_dict(house)) == house


def test_an_empty_store_is_an_empty_house() -> None:
    house = house_from_dict({})
    assert house.rooms == ()
    assert house.enabled is True
    assert house.watched_entities == set()


def test_an_area_placed_twice_is_refused() -> None:
    raw = house_dict()
    raw["floors"][0]["rooms"].append(
        {"area_id": "hall", "shape": [[0, 0], [1, 0], [1, 1]]}
    )
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_door_needs_two_areas() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["areas"] = ["hall"]
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_delay_beyond_an_hour_is_refused() -> None:
    raw = house_dict()
    raw["floors"][0]["openings"][0]["delay"] = 4000
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_rooms_carry_their_sensor_and_heating_and_radiators_round_trip() -> None:
    raw = house_dict()
    raw["floors"][0]["rooms"][1]["temperature_entity_id"] = "sensor.kitchen_temperature"
    raw["floors"][0]["rooms"][1]["heating_entity_ids"] = ["climate.kitchen"]
    raw["floors"][0]["radiators"] = [
        {
            "id": "h1",
            "area_id": "kitchen",
            "entity_id": "climate.kitchen",
            "line": [[300, 0], [360, 0]],
        },
        {"id": "h2", "area_id": "living", "line": None},
    ]
    house = house_from_dict(raw)
    assert house.rooms[1].heating_entity_ids == ("climate.kitchen",)
    assert house.radiators[1].entity_id is None
    assert house_from_dict(house_to_dict(house)) == house


def test_a_stored_house_without_the_new_fields_still_loads() -> None:
    raw = house_dict()
    del raw["floors"][0]["radiators"]
    for room in raw["floors"][0]["rooms"]:
        room.pop("temperature_entity_id", None)
        room.pop("heating_entity_ids", None)
    house = house_from_dict(raw)
    assert house.radiators == ()
    assert all(
        r.temperature_entity_id is None and r.heating_entity_ids == ()
        for r in house.rooms
    )


def test_the_plan_keeps_its_scale() -> None:
    raw = house_dict()
    raw["floors"][0]["plan"]["scale"] = 52.5
    house = house_from_dict(raw)
    assert house.floors[0].plan.scale == 52.5
    assert house_from_dict(house_to_dict(house)) == house
    assert house_from_dict(house_dict()).floors[0].plan.scale is None


def test_typed_sizes_stay_locked() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["locked"] = ["right", "width"]
    house = house_from_dict(raw)
    assert house.doors[0].locked == ("right", "width")
    assert house_from_dict(house_to_dict(house)) == house
    assert house_from_dict(house_dict()).doors[0].locked == ()


def test_an_old_locked_width_is_read_as_one() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["width_locked"] = True
    assert house_from_dict(raw).doors[0].locked == ("width",)
    raw["floors"][0]["doors"][0]["locked"] = ["left", "right"]
    assert house_from_dict(raw).doors[0].locked == ("right", "width")


@pytest.mark.parametrize(
    "locked", [["left", "width", "right"], ["left", "left"], ["top"]]
)
def test_no_more_than_two_sizes_hold(locked: list[str]) -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["locked"] = locked
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_the_plan_keeps_its_wall_thickness() -> None:
    raw = house_dict()
    raw["floors"][0]["plan"].update(inner_wall=0.12, outer_wall=0.36)
    house = house_from_dict(raw)
    assert (house.floors[0].plan.inner_wall, house.floors[0].plan.outer_wall) == (
        0.12,
        0.36,
    )
    assert house_from_dict(house_to_dict(house)) == house
    assert house_from_dict(house_dict()).floors[0].plan.inner_wall == 0.0


def test_a_door_keeps_its_swing() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["swing_flipped"] = True
    house = house_from_dict(raw)
    assert house.doors[0].swing_flipped
    assert house_from_dict(house_to_dict(house)) == house
    assert not house_from_dict(house_dict()).doors[0].swing_flipped


def test_a_version_1_house_becomes_the_first_floor_unchanged() -> None:
    migrated = house_from_dict(migrate_v1(flat_dict()))
    assert migrated == house_from_dict(house_dict())
    assert [f.id for f in migrated.floors] == ["floor_1"]


def test_an_empty_house_has_one_empty_floor() -> None:
    house = house_from_dict({})
    assert len(house.floors) == 1
    assert house.floors[0].rooms == ()


def test_floors_keep_their_binding_and_an_area_stays_on_one_floor() -> None:
    raw = house_dict()
    raw["floors"].append({"id": "floor_2", "floor_id": "upstairs"})
    house = house_from_dict(raw)
    assert house.floors[1].floor_id == "upstairs"
    assert house_from_dict(house_to_dict(house)) == house
    raw["floors"][1]["rooms"] = [{"area_id": "hall"}]
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_floor_id_used_twice_is_refused() -> None:
    raw = house_dict()
    raw["floors"].append({"id": "floor_1"})
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)
