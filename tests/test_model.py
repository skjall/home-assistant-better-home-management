"""The stored house: what is accepted, and that it survives a round trip."""

from __future__ import annotations

import probatio
import pytest

from custom_components.better_home_management.model import (
    Slope,
    house_from_dict,
    house_to_dict,
    migrate_v1,
    migrate_v2,
    migrate_v3,
)

from .conftest import flat_dict, house_dict, house_v2_dict


def test_a_house_survives_the_round_trip() -> None:
    house = house_from_dict(house_dict())
    assert house_from_dict(house_to_dict(house)) == house


def test_an_empty_store_is_an_empty_house() -> None:
    house = house_from_dict({})
    assert house.rooms == ()
    assert house.enabled is True
    assert house.watched_entities == set()


def test_an_area_may_lie_on_the_plan_in_several_parts() -> None:
    raw = house_dict()
    raw["floors"][0]["rooms"].append({"area_id": "hall", "point": [1, 1]})
    raw["floors"].append(
        {**raw["floors"][0], "id": "up", "rooms": [{"area_id": "hall"}]}
        | {"doors": [], "openings": [], "radiators": [], "walls": []}
    )
    raw["floors"][1]["rooms"][0] |= {"cold": True, "stair": "s1"}
    house = house_from_dict(raw)
    # One room, set as its first part is, and every part of it is kept.
    assert (house.floors[1].rooms[0].cold, house.floors[1].rooms[0].stair) == (
        False,
        "s1",
    )
    assert house.area_ids.count("hall") == 1
    parts = [r for f in house_to_dict(house)["floors"] for r in f["rooms"]]
    assert [r["area_id"] for r in parts].count("hall") == 3


def test_a_door_needs_two_areas() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["areas"] = ["hall"]
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_delay_beyond_an_hour_is_refused() -> None:
    raw = house_dict()
    raw["floors"][0]["openings"][0]["open_delay"] = 4000
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_rooms_carry_their_sensor_and_radiators_round_trip() -> None:
    raw = house_dict()
    raw["floors"][0]["rooms"][1]["temperature_entity_id"] = "sensor.kitchen_temperature"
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
    assert house.radiators[1].entity_id is None
    assert house_from_dict(house_to_dict(house)) == house


def test_a_stored_house_without_the_new_fields_still_loads() -> None:
    raw = house_dict()
    del raw["floors"][0]["radiators"]
    for room in raw["floors"][0]["rooms"]:
        room.pop("temperature_entity_id", None)
        room.pop("cold", None)
    house = house_from_dict(raw)
    assert house.radiators == ()
    assert all(r.temperature_entity_id is None and not r.cold for r in house.rooms)


def test_a_cold_room_stays_cold_through_the_round_trip() -> None:
    raw = house_dict()
    raw["floors"][0]["rooms"][0]["cold"] = True
    house = house_from_dict(raw)
    assert house.rooms[0].cold
    assert not house.rooms[1].cold
    assert house_from_dict(house_to_dict(house)) == house


def test_a_sloping_ceiling_keeps_its_sizes_through_the_round_trip() -> None:
    raw = house_dict()
    raw["floors"][0]["walls"] = [
        {"id": "eaves", "line": [[0, 0], [100, 0]], "thickness": 0.3},
        {"id": "gable", "line": [[0, 0], [0, 100]], "thickness": 0.3},
    ]
    raw["floors"][0]["walls"][0]["slope"] = {"knee": 0.8, "angle": 38, "side": 1}
    raw["floors"][0]["walls"].append(
        {"id": "low", "line": [[0, 9], [9, 9]], "thickness": 0.1, "knee_of": "eaves"}
    )
    raw["floors"][0]["walls"][2]["moves_with"] = "t"
    house = house_from_dict(raw)
    (eaves, gable, low) = house.floors[0].walls
    assert eaves.slope == Slope(0.8, 38, 1)
    assert gable.slope is None
    assert (gable.knee_of, low.knee_of) == (None, "eaves")
    assert (gable.moves_with, low.moves_with) == (None, "t")
    assert house_from_dict(house_to_dict(house)) == house


@pytest.mark.parametrize("slope", [{"angle": 90}, {"angle": 0}, {"knee": -1}])
def test_a_slope_that_is_none_is_refused(slope: dict[str, float]) -> None:
    raw = house_dict()
    raw["floors"][0]["walls"] = [
        {
            "id": "eaves",
            "line": [[0, 0], [100, 0]],
            "thickness": 0.3,
            "slope": {"knee": 1, "angle": 45, "side": 1} | slope,
        }
    ]
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_passage_keeps_being_one_through_the_round_trip() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0].update(passage=True, angle=40)
    house = house_from_dict(raw)
    assert house.doors[0].passage
    # A way through has nothing to report it and no leaf.
    assert (house.doors[0].entity_id, house.doors[0].angle) == (None, None)
    assert not house.doors[1].passage
    assert house_from_dict(house_to_dict(house)) == house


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


def test_each_wall_keeps_its_own_thickness() -> None:
    raw = house_dict()
    raw["floors"][0]["walls"] = [
        {"id": "w1", "line": [[0, 0], [500, 0]], "thickness": 0.365},
        {"id": "w2", "line": [[500, 0], [500, 300]], "thickness": 0.115},
    ]
    house = house_from_dict(raw)
    assert [w.thickness for w in house.floors[0].walls] == [0.365, 0.115]
    assert house_from_dict(house_to_dict(house)) == house


@pytest.mark.parametrize("thickness", [-0.1, 2.5])
def test_a_wall_thickness_out_of_range_is_refused(thickness: float) -> None:
    raw = house_dict()
    raw["floors"][0]["walls"][0]["thickness"] = thickness
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_wall_id_used_twice_is_refused() -> None:
    raw = house_dict()
    raw["floors"][0]["walls"][1]["id"] = raw["floors"][0]["walls"][0]["id"]
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_room_outlines_become_walls_each_drawn_once() -> None:
    raw = house_v2_dict()
    raw["floors"][0]["plan"].update(inner_wall=0.115, outer_wall=0.365)
    floor = migrate_v2(raw)["floors"][0]
    lines = {tuple(map(tuple, w["line"])): w["thickness"] for w in floor["walls"]}
    # The wall between hall and kitchen is one wall, at the inner thickness;
    # the hall's west wall is an outer one.
    assert lines[((200.0, 0.0), (200.0, 300.0))] == 0.115
    assert lines[((0.0, 0.0), (0.0, 700.0))] == 0.365
    # The hall's east side is cut where kitchen and living room meet it.
    assert ((200.0, 300.0), (200.0, 700.0)) in lines
    assert len(lines) == len(floor["walls"])
    assert "inner_wall" not in floor["plan"]


def test_a_migrated_room_keeps_a_point_inside_its_outline() -> None:
    floor = migrate_v2(house_v2_dict())["floors"][0]
    points = {r["area_id"]: r["point"] for r in floor["rooms"]}
    assert points["hall"] == [100.0, 350.0]
    assert 200 < points["kitchen"][0] < 600 and 0 < points["kitchen"][1] < 300
    assert all("shape" not in r for r in floor["rooms"])


def test_an_l_shaped_room_gets_its_point_inside_the_l() -> None:
    raw = house_v2_dict()
    raw["floors"][0]["rooms"] = [
        {
            "area_id": "hall",
            "shape": [[0, 0], [100, 0], [100, 20], [20, 20], [20, 100], [0, 100]],
        }
    ]
    raw["floors"][0]["doors"] = raw["floors"][0]["openings"] = []
    x, y = migrate_v2(raw)["floors"][0]["rooms"][0]["point"]
    assert (x <= 20 or y <= 20) and 0 < x < 100 and 0 < y < 100


def test_a_room_of_an_imported_plan_stays_without_a_point() -> None:
    raw = house_v2_dict()
    raw["floors"][0]["rooms"].append({"area_id": "attic", "svg_id": "tz-shape-1"})
    rooms = migrate_v2(raw)["floors"][0]["rooms"]
    assert "point" not in rooms[-1]
    assert (
        house_from_dict(migrate_v3(migrate_v2(raw))).floors[0].rooms[-1].point is None
    )


def test_a_door_keeps_its_swing() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["swing_flipped"] = True
    house = house_from_dict(raw)
    assert house.doors[0].swing_flipped
    assert house_from_dict(house_to_dict(house)) == house
    assert not house_from_dict(house_dict()).doors[0].swing_flipped


def test_a_door_keeps_its_angle_and_takes_none_past_a_half_turn() -> None:
    raw = house_dict()
    raw["floors"][0]["doors"][0]["angle"] = 45
    house = house_from_dict(raw)
    assert house.doors[0].angle == 45
    assert house_from_dict(house_to_dict(house)) == house
    assert house_from_dict(house_dict()).doors[0].angle is None
    raw["floors"][0]["doors"][0]["angle"] = 181
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_version_1_house_becomes_the_first_floor_unchanged() -> None:
    migrated = house_from_dict(migrate_v3(migrate_v2(migrate_v1(flat_dict()))))
    assert migrated == house_from_dict(migrate_v3(migrate_v2(house_v2_dict())))
    assert [f.id for f in migrated.floors] == ["floor_1"]


def test_an_empty_house_has_one_empty_floor() -> None:
    house = house_from_dict({})
    assert len(house.floors) == 1
    assert house.floors[0].rooms == ()


def test_floors_keep_their_binding() -> None:
    raw = house_dict()
    raw["floors"].append({"id": "floor_2", "floor_id": "upstairs"})
    house = house_from_dict(raw)
    assert house.floors[1].floor_id == "upstairs"
    assert house_from_dict(house_to_dict(house)) == house


def test_a_floor_id_used_twice_is_refused() -> None:
    raw = house_dict()
    raw["floors"].append({"id": "floor_1"})
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_room_thermostats_round_trip_and_default_to_none() -> None:
    raw = house_dict()
    assert house_to_dict(house_from_dict(raw))["floors"][0]["room_thermostats"] == []
    raw["floors"][0]["room_thermostats"] = [
        {
            "id": "t1",
            "area_id": "living",
            "entity_id": "climate.rt",
            "line": [[1, 2], [3, 2]],
            "locked": ["left"],
        },
    ]
    house = house_from_dict(raw)
    (thermostat,) = house.room_thermostats
    assert (thermostat.area_id, thermostat.entity_id, thermostat.line) == (
        "living",
        "climate.rt",
        ((1, 2), (3, 2)),
    )
    assert house_to_dict(house)["floors"][0]["room_thermostats"][0]["locked"] == [
        "left"
    ]


def test_stairs_keep_their_flight_and_width_through_the_round_trip() -> None:
    raw = house_dict()
    raw["floors"][0]["stairs"] = [
        {"id": "stair_1", "line": [[10, 20], [10, 320]], "width": 1.1}
    ]
    house = house_from_dict(raw)
    stair = house.floors[0].stairs[0]
    assert (stair.line, stair.width) == (((10, 20), (10, 320)), 1.1)
    assert house_from_dict(house_to_dict(house)) == house


def test_a_stair_with_a_landing_keeps_its_corner_through_the_round_trip() -> None:
    raw = house_dict()
    raw["floors"][0]["stairs"] = [
        {"id": "stair_1", "line": [[10, 20], [10, 320], [210, 320]], "width": 1}
    ]
    house = house_from_dict(raw)
    assert house.floors[0].stairs[0].line == ((10, 20), (10, 320), (210, 320))
    assert house_from_dict(house_to_dict(house)) == house


def test_a_stair_changes_floor_halfway_until_told_where() -> None:
    raw = house_dict()
    raw["floors"][0]["stairs"] = [
        {"id": "stair_1", "line": [[10, 20], [10, 320]], "width": 1}
    ]
    assert house_from_dict(raw).floors[0].stairs[0].cut == 0.5
    raw["floors"][0]["stairs"][0]["cut"] = 0.3
    house = house_from_dict(raw)
    assert house.floors[0].stairs[0].cut == 0.3
    assert house_from_dict(house_to_dict(house)) == house


def test_the_runs_of_a_stair_have_widths_of_their_own() -> None:
    raw = house_dict()
    stair = {"id": "stair_1", "line": [[10, 20], [10, 320], [200, 320]], "width": 1}
    raw["floors"][0]["stairs"] = [stair]
    plain = house_from_dict(raw).floors[0].stairs[0]
    assert (plain.run_widths, plain.winding) == (None, False)
    stair |= {"run_widths": [0.8], "winding": True}
    house = house_from_dict(raw)
    assert house.floors[0].stairs[0].run_widths == (0.8,)
    assert house.floors[0].stairs[0].winding
    assert house_from_dict(house_to_dict(house)) == house


def test_a_stair_names_the_room_beneath_it() -> None:
    raw = house_dict()
    raw["floors"][0]["stairs"] = [
        {"id": "stair_1", "line": [[10, 20], [10, 320]], "width": 1}
    ]
    stair = raw["floors"][0]["stairs"][0]
    assert house_from_dict(raw).floors[0].stairs[0].room_below is None
    # Once a switch, which named no room.
    for switch in (True, False):
        stair["room_below"] = switch
        assert house_from_dict(raw).floors[0].stairs[0].room_below is None
    stair["room_below"] = "pantry"
    raw["floors"][0]["rooms"].append({"area_id": "pantry"})
    house = house_from_dict(raw)
    assert house.floors[0].stairs[0].room_below == "pantry"
    assert house_from_dict(house_to_dict(house)) == house


def test_a_floor_keeps_its_anchor_and_has_none_until_one_is_set() -> None:
    raw = house_dict()
    assert house_from_dict(raw).floors[0].anchor is None
    raw["floors"][0]["anchor"] = [40, 60]
    house = house_from_dict(raw)
    assert house.floors[0].anchor == (40, 60)
    assert house_from_dict(house_to_dict(house)) == house


def test_the_floor_to_open_with_is_kept_and_there_is_none_at_first() -> None:
    assert house_from_dict({}).favorite_floor is None
    house = house_from_dict(
        {"floors": [{"id": "a"}, {"id": "b"}], "favorite_floor": "b"}
    )
    assert house.favorite_floor == "b"
    assert house_from_dict(house_to_dict(house)) == house


def test_units_keep_their_label_and_coldness_and_there_are_none_at_first() -> None:
    raw = house_dict()
    assert house_from_dict(raw).units == ()
    raw["units"] = [{"label_id": "hall"}, {"label_id": "flat_a", "cold": False}]
    raw["units"][0]["cold"] = True
    house = house_from_dict(raw)
    assert [(u.label_id, u.cold) for u in house.units] == [
        ("hall", True),
        ("flat_a", False),
    ]
    assert house_from_dict(house_to_dict(house)) == house


def test_a_stair_too_wide_is_refused() -> None:
    raw = house_dict()
    raw["floors"][0]["stairs"] = [
        {"id": "stair_1", "line": [[10, 20], [10, 320]], "width": 9}
    ]
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_solid_area_keeps_its_corners_through_the_round_trip() -> None:
    raw = house_dict()
    raw["floors"][0]["blocks"] = [{"id": "block_1", "corners": [[10, 20], [60, 45]]}]
    house = house_from_dict(raw)
    assert house.floors[0].blocks[0].corners == ((10, 20), (60, 45))
    assert house_from_dict(house_to_dict(house)) == house


def test_a_solid_area_without_depth_is_refused() -> None:
    raw = house_dict()
    raw["floors"][0]["blocks"] = [{"id": "block_1", "corners": [[10, 20], [60, 20]]}]
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_solid_area_is_stored_top_left_first() -> None:
    raw = house_dict()
    raw["floors"][0]["blocks"] = [{"id": "block_1", "corners": [[60, 45], [10, 20]]}]
    assert house_from_dict(raw).floors[0].blocks[0].corners == ((10, 20), (60, 45))


def test_measured_thickness_and_sizes_keep_through_the_round_trip() -> None:
    raw = house_dict()
    walls = raw["floors"][0]["walls"]
    walls[0]["measured"] = True
    raw["floors"][0]["dimensions"] = [
        {
            "id": "dim_1",
            "faces": [
                {"wall": walls[0]["id"], "side": 1},
                {"wall": walls[1]["id"], "side": -1},
            ],
            "metres": 2.2,
        }
    ]
    house = house_from_dict(raw)
    assert house.floors[0].walls[0].measured
    assert house.floors[0].dimensions[0].metres == 2.2
    assert house_from_dict(house_to_dict(house)) == house


def test_a_size_measured_to_a_missing_wall_is_refused() -> None:
    raw = house_dict()
    raw["floors"][0]["dimensions"] = [
        {
            "id": "dim_1",
            "faces": [{"wall": "nowhere", "side": 1}, {"wall": "nowhere", "side": -1}],
            "metres": 2.2,
        }
    ]
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_rooms_old_list_of_heaters_is_read_and_dropped() -> None:
    raw = house_dict()
    raw["floors"][0]["rooms"][1]["heating_entity_ids"] = ["climate.kitchen"]
    house = house_from_dict(raw)
    assert "heating_entity_ids" not in house_to_dict(house)["floors"][0]["rooms"][1]


def test_a_window_nobody_set_a_delay_for_takes_the_default() -> None:
    old = migrate_v2(house_v2_dict())
    window, front = house_from_dict(migrate_v3(old)).openings
    assert (window.open_delay, window.close_delay) == (10, 0)
    assert (front.open_delay, front.close_delay) == (60, 0)


def test_a_fixed_window_has_no_contact_and_keeps_its_shutters() -> None:
    raw = house_dict()
    window = raw["floors"][0]["openings"][0]
    window |= {"fixed": True, "outer_cover": "cover.out", "inner_cover": "cover.in"}
    house = house_from_dict(raw)
    opening = house.openings[0]
    assert opening.fixed and opening.entity_id is None
    assert house.covers == {"cover.out", "cover.in"}
    assert house_from_dict(house_to_dict(house)) == house


def test_a_roof_window_round_trips_and_counts_as_a_window() -> None:
    raw = house_dict()
    roof = {"point": [10.0, 20.0], "width": 0.78, "height": 1.18}
    raw["floors"][0]["openings"].append(
        {"id": "sky", "area_id": "hall", "entity_id": "binary_sensor.sky", "roof": roof}
    )
    house = house_from_dict(raw)
    assert "binary_sensor.sky" in house.watched_entities
    stored = house_to_dict(house)
    assert stored["floors"][0]["openings"][-1]["roof"] == roof
    assert stored["floors"][0]["openings"][0]["roof"] is None
    assert house_from_dict(stored) == house


@pytest.mark.parametrize("side", [0, 11])
def test_a_roof_window_without_a_real_size_is_refused(side: float) -> None:
    raw = house_dict()
    raw["floors"][0]["openings"][0]["roof"] = {
        "point": [0, 0],
        "width": side,
        "height": 1,
    }
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)
