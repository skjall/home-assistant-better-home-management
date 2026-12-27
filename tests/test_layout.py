"""Measured sizes hold; what is not measured gives way."""

from __future__ import annotations

from dataclasses import replace

import pytest

from custom_components.better_home_management.layout import (
    THINNEST,
    Placement,
    ThicknessState,
    _normal,
    flush,
    join,
    sides,
    solve,
    tidy_house,
    weld,
)
from custom_components.better_home_management.model import (
    Dimension,
    Door,
    Face,
    Floor,
    House,
    Plan,
    Slope,
    Wall,
)

# Plan units per metre.
SCALE = 50.0


def _wall(
    wid: str,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    t: float,
    measured: bool = False,
) -> Wall:
    """A wall between two points given in metres."""
    return Wall(
        wid,
        ((x0 * SCALE, y0 * SCALE), (x1 * SCALE, y1 * SCALE)),
        t,
        measured,
    )


def _drawn(
    outer: float = 0.3,
    inner: float = 0.115,
    outer_measured: bool = False,
    inner_measured: bool = False,
    dims: tuple[Dimension, ...] = (),
) -> Floor:
    """A house 5 x 5 m outside, its outer faces at 0 and 5 m, split in two.

    Walls are drawn along their middles, as a plan from before outer walls
    ran along their faces: the west wall at outer / 2, the east wall at
    5 - outer / 2, the wall between the rooms at 2.5.
    """
    h = outer / 2
    return Floor(
        id="floor",
        walls=(
            _wall("west", h, h, h, 5 - h, outer, outer_measured),
            _wall("east", 5 - h, h, 5 - h, 5 - h, outer, outer_measured),
            _wall("north", h, h, 5 - h, h, outer, outer_measured),
            _wall("south", h, 5 - h, 5 - h, 5 - h, outer, outer_measured),
            _wall("middle", 2.5, h, 2.5, 5 - h, inner, inner_measured),
        ),
        dimensions=dims,
    )


def _house(
    outer: float = 0.3,
    inner: float = 0.115,
    outer_measured: bool = False,
    inner_measured: bool = False,
    dims: tuple[Dimension, ...] = (),
) -> Floor:
    """The same house with its outer walls along their outer faces."""
    return flush(_drawn(outer, inner, outer_measured, inner_measured, dims), SCALE)


def _dim(did: str, a: str, sa: int, b: str, sb: int, metres: float) -> Dimension:
    return Dimension(did, (Face(a, sa), Face(b, sb)), metres)


ROOM_A = _dim("room_a", "west", 1, "middle", -1, 2.20)
ROOM_B = _dim("room_b", "middle", 1, "east", -1, 2.20)
FACADE = _dim("facade", "west", -1, "east", 1, 5.00)


def _face(floor: Floor, placed: Placement, wid: str, side: int) -> float:
    """Where a face of a settled wall is across it, in metres.

    `side` is along the axis: 1 the face further along it.
    """
    (a, b), t = placed.walls[wid]
    axis = 0 if a[0] == b[0] else 1
    lo, hi = sides(placed.refs[wid], t)
    toward = _normal((a, b))[axis] > 0
    off = (hi if toward else -lo) if side > 0 else (-lo if toward else hi)
    return a[axis] / SCALE + side * off


def test_the_wall_between_measured_rooms_takes_the_rest() -> None:
    floor = _house(outer=0.24, outer_measured=True, dims=(ROOM_A, ROOM_B, FACADE))
    placed = solve(floor, SCALE)
    # 5.00 - 0.24 - 2.20 - 2.20 - 0.24
    assert placed.walls["middle"][1] == pytest.approx(0.12, abs=1e-3)
    assert placed.states["middle"] is ThicknessState.COMPUTED
    assert placed.states["west"] is ThicknessState.MEASURED
    assert not placed.conflicts
    assert _face(floor, placed, "west", 1) == pytest.approx(0.24, abs=1e-3)
    assert _face(floor, placed, "east", -1) == pytest.approx(4.76, abs=1e-3)


def test_unmeasured_walls_share_the_rest_by_their_thickness() -> None:
    placed = solve(_house(dims=(ROOM_A, ROOM_B, FACADE)), SCALE)
    # 0.60 m left for walls assumed at 0.3, 0.115 and 0.3: in that proportion.
    share = 0.60 / 0.715
    assert placed.walls["west"][1] == pytest.approx(0.3 * share, abs=2e-3)
    assert placed.walls["middle"][1] == pytest.approx(0.115 * share, abs=2e-3)
    assert placed.walls["east"][1] == pytest.approx(0.3 * share, abs=2e-3)
    assert {placed.states[w] for w in ("west", "middle", "east")} == {
        ThicknessState.COMPUTED
    }


def test_a_thicker_outer_wall_grows_inwards() -> None:
    floor = _house()
    thicker = Floor(
        id="floor",
        walls=tuple(
            replace(w, thickness=0.5, measured=True) if w.id == "west" else w
            for w in floor.walls
        ),
    )
    placed = solve(thicker, SCALE, floor)
    assert placed.walls["west"][1] == 0.5
    assert _face(thicker, placed, "west", -1) == pytest.approx(0.0, abs=1e-3)
    assert _face(thicker, placed, "west", 1) == pytest.approx(0.5, abs=1e-3)


def test_a_wall_beside_a_measured_room_grows_into_the_other() -> None:
    # Room A as drawn: from 0.3 to 2.5 - 0.0575.
    floor = _house(dims=(_dim("room_a", "west", 1, "middle", -1, 2.1425),))
    before = _face(floor, solve(floor, SCALE), "middle", -1)
    thicker = Floor(
        id="floor",
        walls=tuple(
            replace(w, thickness=0.3, measured=True) if w.id == "middle" else w
            for w in floor.walls
        ),
        dimensions=floor.dimensions,
    )
    placed = solve(thicker, SCALE, floor)
    assert _face(thicker, placed, "middle", -1) == pytest.approx(before, abs=1e-3)
    assert _face(thicker, placed, "middle", 1) == pytest.approx(before + 0.3, abs=1e-3)


def test_a_wall_between_unmeasured_rooms_grows_to_both_sides() -> None:
    floor = _house()
    thicker = Floor(
        id="floor",
        walls=tuple(
            replace(w, thickness=0.315, measured=True) if w.id == "middle" else w
            for w in floor.walls
        ),
    )
    placed = solve(thicker, SCALE, floor)
    assert _face(thicker, placed, "middle", -1) == pytest.approx(2.3425, abs=1e-3)
    assert _face(thicker, placed, "middle", 1) == pytest.approx(2.6575, abs=1e-3)


def test_a_measured_room_pushes_the_next_wall_before_any_thickness() -> None:
    placed = solve(_house(dims=(_dim("room_a", "west", 1, "middle", -1, 2.50),)), SCALE)
    assert placed.walls["middle"][1] == pytest.approx(0.115, abs=1e-4)
    assert placed.walls["west"][1] == pytest.approx(0.3, abs=1e-4)
    assert placed.walls["middle"][0][0][0] / SCALE == pytest.approx(
        0.3 + 2.5 + 0.0575, abs=1e-3
    )
    assert placed.states["middle"] is ThicknessState.ASSUMED


def test_the_walls_joined_to_a_moved_wall_follow_it() -> None:
    placed = solve(_house(dims=(_dim("room_a", "west", 1, "middle", -1, 2.50),)), SCALE)
    # The north and south walls end on the west and east walls, which stay.
    (a, b) = placed.walls["north"][0]
    assert a == pytest.approx((0.0, 0.0))
    assert b == pytest.approx((250.0, 0.0))
    # The middle wall moved, and stays joined to them.
    assert placed.walls["middle"][0][0][0] != 125.0
    assert placed.walls["middle"][0][0][1] == pytest.approx(0.0)


def test_measures_that_contradict_each_other_are_reported() -> None:
    floor = _house(
        outer=0.3,
        outer_measured=True,
        inner_measured=True,
        dims=(ROOM_A, ROOM_B, FACADE),
    )
    # 0.3 + 2.2 + 0.115 + 2.2 + 0.3 = 5.115, measured as 5.00 outside.
    placed = solve(floor, SCALE)
    assert {"room_a", "room_b", "facade"} <= placed.conflicts


def test_rooms_measured_larger_than_the_house_are_a_gross_error() -> None:
    floor = _house(
        outer=0.24,
        outer_measured=True,
        dims=(
            _dim("room_a", "west", 1, "middle", -1, 2.40),
            _dim("room_b", "middle", 1, "east", -1, 2.40),
            FACADE,
        ),
    )
    placed = solve(floor, SCALE)
    assert "middle" in placed.conflicts
    assert placed.walls["middle"][1] == THINNEST


def test_a_floor_without_measures_stays_as_drawn() -> None:
    floor = _house()
    placed = solve(floor, SCALE)
    assert placed.walls == {w.id: (w.line, w.thickness) for w in floor.walls}
    assert set(placed.states.values()) == {ThicknessState.ASSUMED}
    assert not placed.conflicts


def test_a_held_face_stays_when_the_wall_grows() -> None:
    floor = _house()
    thicker = Floor(
        id="floor",
        walls=tuple(
            replace(w, thickness=0.315, measured=True) if w.id == "middle" else w
            for w in floor.walls
        ),
    )
    placed = solve(thicker, SCALE, floor, (Face("middle", 1),))
    assert _face(thicker, placed, "middle", 1) == pytest.approx(2.5575, abs=1e-3)
    assert _face(thicker, placed, "middle", -1) == pytest.approx(2.2425, abs=1e-3)


def test_a_size_between_walls_not_facing_each_other_is_reported() -> None:
    placed = solve(_house(dims=(_dim("odd", "west", 1, "north", 1, 2.0),)), SCALE)
    assert {"odd", "west", "north"} <= placed.conflicts


def test_the_wall_beside_a_measured_room_moves_not_the_room() -> None:
    # Room A as drawn, measured: thickening the middle wall leaves it in place.
    floor = _house(dims=(_dim("room_a", "west", 1, "middle", -1, 2.1425),))
    thicker = Floor(
        id="floor",
        walls=tuple(
            replace(w, thickness=0.215, measured=True) if w.id == "middle" else w
            for w in floor.walls
        ),
        dimensions=floor.dimensions,
    )
    placed = solve(thicker, SCALE, floor)
    assert _face(thicker, placed, "west", 1) == pytest.approx(0.3, abs=5e-4)
    assert _face(thicker, placed, "middle", 1) == pytest.approx(2.6575, abs=5e-4)


def test_a_typed_room_size_moves_its_far_wall() -> None:
    floor = _house()
    measured = Floor(
        id="floor",
        walls=floor.walls,
        dimensions=(_dim("room_a", "west", 1, "middle", -1, 2.30),),
    )
    placed = solve(measured, SCALE, floor)
    assert placed.walls["west"][0] == floor.walls[0].line
    assert _face(measured, placed, "middle", -1) == pytest.approx(2.6, abs=5e-4)


def test_outer_walls_turn_to_their_outer_face_where_they_stand() -> None:
    house = _house()
    walls = {w.id: w for w in house.walls}
    # The facade lines, the outer face of each wall as it was drawn.
    assert walls["west"].line == ((0.0, 0.0), (0.0, 250.0))
    assert walls["north"].line == ((0.0, 0.0), (250.0, 0.0))
    assert walls["east"].line == ((250.0, 0.0), (250.0, 250.0))
    assert walls["middle"].ref == 0
    # Its ends follow onto the facade lines it ends on.
    assert walls["middle"].line == ((125.0, 0.0), (125.0, 250.0))
    # Every outer wall's line is the face that looks out.
    for wid, out in (("west", (-1, 0)), ("east", (1, 0)), ("north", (0, -1))):
        n = _normal(walls[wid].line)
        assert walls[wid].ref == (1 if n[0] * out[0] + n[1] * out[1] > 0 else -1)


def test_turning_to_the_outer_face_is_done_once() -> None:
    house = _house()
    assert flush(house, SCALE) is house


def test_a_thinner_piece_of_an_outer_wall_lines_up_with_the_facade() -> None:
    drawn = _drawn()
    # The west wall in two pieces along one middle line: 3 m at 0.3, 2 m at 0.24.
    pieces = (
        _wall("west", 0.15, 0.15, 0.15, 3.0, 0.3),
        _wall("west_b", 0.15, 3.0, 0.15, 4.85, 0.24),
    )
    floor = Floor(
        id="floor",
        walls=(*pieces, *(w for w in drawn.walls if w.id != "west")),
    )
    walls = {w.id: w for w in flush(floor, SCALE).walls}
    # One facade: the longer piece keeps its outer face, the other joins it.
    assert walls["west"].line[0][0] == walls["west_b"].line[0][0] == 0.0
    placed = solve(flush(floor, SCALE), SCALE)
    assert _face(floor, placed, "west_b", 1) == pytest.approx(0.24, abs=1e-4)


def test_a_thicker_piece_of_an_outer_wall_keeps_the_facade() -> None:
    drawn = _drawn()
    pieces = (
        _wall("west", 0.15, 0.15, 0.15, 3.0, 0.3),
        _wall("west_b", 0.15, 3.0, 0.15, 4.85, 0.3),
    )
    floor = flush(
        Floor(
            id="floor",
            walls=(*pieces, *(w for w in drawn.walls if w.id != "west")),
        ),
        SCALE,
    )
    thicker = replace(
        floor,
        walls=tuple(
            replace(w, thickness=0.5, measured=True) if w.id == "west_b" else w
            for w in floor.walls
        ),
    )
    placed = solve(thicker, SCALE, floor)
    for wid in ("west", "west_b"):
        assert _face(thicker, placed, wid, -1) == pytest.approx(0.0, abs=1e-4)
    assert _face(thicker, placed, "west", 1) == pytest.approx(0.3, abs=1e-4)
    assert _face(thicker, placed, "west_b", 1) == pytest.approx(0.5, abs=1e-4)


def test_a_window_on_an_outer_wall_goes_with_it() -> None:
    drawn = replace(
        _drawn(),
        doors=(Door("door", ("a", "b"), None, ((7.5, 100.0), (7.5, 150.0))),),
    )
    door = flush(drawn, SCALE).doors[0]
    # Onto the wall's new line, the facade, at the same place along it.
    assert door.line == ((0.0, 100.0), (0.0, 150.0))


def test_a_house_is_flushed_floor_by_floor_where_the_scale_is_known() -> None:
    scaled = replace(_drawn(), plan=Plan(scale=SCALE))
    unscaled = replace(_drawn(), id="other")
    house = tidy_house(House(floors=(scaled, unscaled)))
    assert house.floors[0].walls[0].ref != 0
    assert house.floors[1] is unscaled
    assert tidy_house(house) is house


def _line(*walls: Wall) -> Floor:
    return Floor("f", plan=Plan(width=1000, height=1000), walls=walls)


def test_walls_going_on_in_line_alike_become_one() -> None:
    floor = join(
        _line(
            Wall("a", ((0.0, 0.0), (100.0, 0.0)), 0.24),
            Wall("b", ((100.0, 0.0), (250.0, 0.0)), 0.24, measured=True),
            Wall("c", ((400.0, 0.0), (250.0, 0.0)), 0.24),
        )
    )
    assert [(w.id, w.line, w.measured) for w in floor.walls] == [
        ("b", ((0.0, 0.0), (400.0, 0.0)), True)
    ]


def test_walls_in_line_that_differ_stay_apart() -> None:
    walls = (
        Wall("a", ((0.0, 0.0), (100.0, 0.0)), 0.24),
        Wall("thicker", ((100.0, 0.0), (200.0, 0.0)), 0.3),
        Wall("other_side", ((200.0, 0.0), (300.0, 0.0)), 0.3, ref=1),
        Wall("gap", ((350.0, 0.0), (400.0, 0.0)), 0.3, ref=1),
        Wall("across", ((100.0, 0.0), (100.0, 100.0)), 0.24),
    )
    assert join(_line(*walls)).walls == walls


def test_only_permeable_walls_become_one_with_permeable_walls() -> None:
    line = [((0.0, 0.0), (100.0, 0.0)), ((100.0, 0.0), (200.0, 0.0))]
    one, two = (Wall(f"w{i}", at, 0.115, permeable=True) for i, at in enumerate(line))
    one = replace(one, between=(("a", "b"),))
    two = replace(two, between=(("a", "c"),))
    (wall,) = join(_line(one, two)).walls
    assert (wall.permeable, wall.between) == (True, (("a", "b"), ("a", "c")))
    assert len(join(_line(one, replace(two, permeable=False))).walls) == 2


def test_a_wall_drawn_the_other_way_joins_on_the_same_side() -> None:
    floor = join(
        _line(
            Wall("a", ((0.0, 0.0), (100.0, 0.0)), 0.4, ref=1),
            Wall("b", ((300.0, 0.0), (100.0, 0.0)), 0.4, ref=-1),
        )
    )
    assert [(w.id, w.line, w.ref) for w in floor.walls] == [
        ("b", ((300.0, 0.0), (0.0, 0.0)), -1)
    ]


def test_walls_join_only_under_the_same_slope() -> None:
    def joined(a: Slope | None, b: Slope | None) -> int:
        return len(
            join(
                _line(
                    Wall("a", ((0.0, 0.0), (100.0, 0.0)), 0.4, slope=a),
                    Wall("b", ((300.0, 0.0), (100.0, 0.0)), 0.4, slope=b),
                )
            ).walls
        )

    # Drawn the other way, the same side of the plan is the other of the line.
    assert joined(Slope(1.0, 45.0, 1), Slope(1.0, 45.0, -1)) == 1
    assert joined(Slope(1.0, 45.0, 1), Slope(1.0, 45.0, 1)) == 2
    assert joined(Slope(1.0, 45.0, 1), None) == 2


def test_a_knee_wall_follows_the_wall_its_slope_starts_at() -> None:
    low = Wall("low", ((0.0, 50.0), (300.0, 50.0)), 0.1, knee_of="b")
    floor = join(
        _line(
            Wall("a", ((0.0, 0.0), (200.0, 0.0)), 0.3),
            Wall("b", ((200.0, 0.0), (300.0, 0.0)), 0.3),
            low,
        )
    )
    assert [(w.id, w.knee_of) for w in floor.walls] == [("a", None), ("low", "a")]
    # Two that go on in each other become one with the walls they stand under.
    slope = Slope(0.0, 45.0, 1)
    halves = [
        Wall("a", ((0.0, 0.0), (200.0, 0.0)), 0.3, slope=slope),
        Wall("b", ((200.0, 0.0), (300.0, 0.0)), 0.3, slope=slope),
        Wall("low_a", ((0.0, 50.0), (200.0, 50.0)), 0.1, knee_of="a"),
        Wall("low_b", ((200.0, 50.0), (300.0, 50.0)), 0.1, knee_of="b"),
    ]
    assert [w.id for w in join(_line(*halves)).walls] == ["a", "low_a"]
    # A wall going on from it that is none stays one of its own.
    beside = Wall("c", ((300.0, 50.0), (400.0, 50.0)), 0.1)
    assert len(join(_line(low, beside)).walls) == 2


def test_a_wall_split_off_by_hand_stays_apart() -> None:
    floor = _line(
        Wall("a", ((0.0, 0.0), (100.0, 0.0)), 0.24),
        Wall("b", ((100.0, 0.0), (300.0, 0.0)), 0.24, apart=True),
    )
    assert join(floor) == floor


def test_a_size_measured_to_a_joined_wall_stays() -> None:
    floor = replace(
        _line(
            Wall("a", ((0.0, 0.0), (100.0, 0.0)), 0.24),
            Wall("b", ((100.0, 0.0), (300.0, 0.0)), 0.24),
            Wall("far", ((0.0, 200.0), (300.0, 200.0)), 0.24),
        ),
        dimensions=(Dimension("d", (Face("a", 1), Face("far", -1)), 3.0),),
    )
    assert join(floor).dimensions[0].faces == (Face("b", 1), Face("far", -1))


def test_corners_a_hair_apart_become_one() -> None:
    floor = Floor(
        id="f",
        plan=Plan(width=1000, height=500, scale=50),
        walls=(
            Wall("a", ((33.845, 10.0), (33.845, 200.0)), 0.3),
            Wall("b", ((33.84499, 200.0), (400.0, 200.0)), 0.3),
        ),
    )
    welded = weld(floor)
    assert welded.walls[1].line[0] == welded.walls[0].line[1] == (33.845, 200.0)
    assert weld(welded) is welded


def test_walls_that_move_together_keep_their_distance() -> None:
    """A size typed for one room moves its far wall, and the one coupled to it."""
    floor = _house(dims=(_dim("room", "west", 1, "middle", -1, 2.0),))
    beside = _wall("beside", 3.0, 1.0, 3.0, 2.0, 0.1)
    coupled = replace(
        floor,
        walls=(
            *(
                replace(w, moves_with="t") if w.id == "middle" else w
                for w in floor.walls
            ),
            replace(beside, moves_with="t"),
        ),
    )
    before = replace(coupled, dimensions=())
    placed = solve(coupled, SCALE, before)
    was = {w.id: w.line[0][0] for w in flush(before, SCALE).walls}
    went = placed.walls["middle"][0][0][0] - was["middle"]
    assert abs(went) > 1
    assert placed.walls["beside"][0][0][0] - was["beside"] == pytest.approx(
        went, abs=0.1
    )
    assert not placed.conflicts


def test_walls_joined_into_one_go_on_moving_with_the_others() -> None:
    a = Wall("a", ((0.0, 0.0), (200.0, 0.0)), 0.1)
    b = Wall("b", ((200.0, 0.0), (300.0, 0.0)), 0.1, moves_with="t")
    (one,) = join(_line(a, b)).walls
    assert (one.id, one.moves_with) == ("a", "t")
    # Two couplings that meet in one wall are one, their other walls included.
    others = [
        Wall(w, ((0.0, y), (50.0, y)), 0.1, moves_with=c)
        for w, y, c in (("c", 90.0, "s"), ("d", 180.0, "t"))
    ]
    floor = join(_line(replace(a, moves_with="s"), b, *others))
    assert [(w.id, w.moves_with) for w in floor.walls] == [
        ("a", "s"),
        ("c", "s"),
        ("d", "s"),
    ]
