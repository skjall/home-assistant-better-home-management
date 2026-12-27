"""Where the walls of a floor stand once the measured sizes are respected.

A wall is drawn along a reference line with a thickness. The user measures
rooms from the inside, the house from the outside, and a wall's thickness at
its reveals - if at all. The rule: what is measured holds, what is not gives
way.

Outer walls run along their outer face, inner walls along their middle (as
CAD programs place walls on a location line): walls joined in line share
their line, so a facade stays flush where its walls differ in thickness and
the difference goes inwards. `flush` turns every wall to the line it belongs
on, keeping where it stands.

Each axis of the plan is settled on its own, since every wall here runs along
one of them. A wall across an axis has a position (its line) and a
thickness, and its faces lie at fixed shares of the thickness beside it. Everything the
plan says becomes a wish on those numbers, with a weight, and a weighted
least squares fit finds the positions and thicknesses that serve the wishes
best (a constraint hierarchy in the manner of Cassowary, and the adjustment a
surveyor makes for a closing error):

1. measured sizes and measured thicknesses, by far the strongest - not
   absolute, so that contradicting measurements still give a plan, with the
   contradiction spread over them and reported;
2. the outer face of an outer wall stays: the facade is the frame the floors
   share, so a thicker outer wall grows inwards;
3. a thickness not measured keeps its value, weighted by the inverse of that
   value: a remainder is shared in proportion to the walls' thicknesses, as
   a closing error is shared in proportion to the lengths;
4. a wall stays where it is, the weakest of all: a measured room pushes the
   next wall on before any thickness changes. The wall being edited holds
   its place more loosely still - a wall whose thickness was typed in, or
   the far wall of a size that was (the near one, left or top, stays) - so
   it is that wall that moves, not the rooms around it.

A thickness is *computed* when the measurements pin it down - changing what
it was assumed to be would not change it - and *assumed* otherwise.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, replace
from enum import StrEnum
from math import hypot
from typing import Any, Final

from .const import AXIS_TOLERANCE, MEASURE_TOLERANCE
from .model import Face, Floor, House, Point, Wall

# The weights of the wishes, strongest first (see the module docstring).
MEASURED: Final = 1e7
TOGETHER: Final = 1e6
FACADE: Final = 1e5
THICKNESS: Final = 1e3
POSITION: Final = 1.0
# The wall being edited holds its place this much more loosely than the
# others: it is the one that moves, not a room the edit does not touch.
EDITED: Final = 1e-3

# A thickness the measurements leave below this (metres) is not a wall but a
# gross error in what was measured: reported, and drawn at this.
THINNEST: Final = 0.02
# How far a wall's thickness is nudged to see whether the measurements pin it.
_NUDGE: Final = 0.1
# A move or a change of thickness smaller than this (metres) is the fit's
# rounding, not a change: the wall keeps what it had.
_STILL: Final = 0.0005


class ThicknessState(StrEnum):
    """Where a wall's thickness comes from."""

    MEASURED = "measured"
    COMPUTED = "computed"
    ASSUMED = "assumed"


@dataclass(frozen=True, slots=True)
class Placement:
    """The settled floor: every wall's line and thickness, and what conflicts."""

    walls: dict[str, tuple[tuple[Point, Point], float]]
    # Which face each wall's line runs along (`Wall.ref`).
    refs: dict[str, int]
    states: dict[str, ThicknessState]
    # Ids of the measured sizes and walls whose measures contradict each other.
    conflicts: frozenset[str]


@dataclass(slots=True)
class _Wish:
    coefficients: dict[int, float]
    target: float
    weight: float
    tag: str | None = None


def solve(
    floor: Floor,
    scale: float,
    before: Floor | None = None,
    held: tuple[Face, ...] = (),
) -> Placement:
    """Settle the floor; `scale` is plan units per metre.

    `before` is the floor as it was before the edit being settled, such as a
    thickness typed in: what stays, stays where it was then. Without it the
    floor stays where it is. `held` are faces that stay where they were as
    firmly as a facade, such as the side of a wall at a stair.
    """
    floor = flush(floor, scale)
    before = flush(before, scale) if before else floor
    lines = {w.id: w.line for w in floor.walls}
    thickness = {w.id: w.thickness for w in floor.walls}
    states = {
        w.id: ThicknessState.MEASURED if w.measured else ThicknessState.ASSUMED
        for w in floor.walls
    }
    conflicts: set[str] = set()
    tol = _tolerance(floor)
    walls = {w.id: w for w in floor.walls}
    for dim in floor.dimensions:
        pair = [walls[f.wall] for f in dim.faces]
        # Two different walls facing each other across one axis, or nothing
        # can be measured between them: a contradiction, as it stands.
        if pair[0].id == pair[1].id or not any(
            _across(pair[0], a, tol) and _across(pair[1], a, tol) for a in (0, 1)
        ):
            conflicts |= {dim.id, pair[0].id, pair[1].id}
    for axis in (0, 1):
        _Axis(floor, axis, scale, before, held).settle(
            lines, thickness, states, conflicts
        )
    return Placement(
        walls={wid: (lines[wid], thickness[wid]) for wid in lines},
        refs={w.id: w.ref for w in floor.walls},
        states=states,
        conflicts=frozenset(conflicts),
    )


def sides(ref: int, thickness: float) -> tuple[float, float]:
    """Give where a wall's two faces lie off its line, along its left normal."""
    return (-(1 + ref) * thickness / 2, (1 - ref) * thickness / 2)


def _normal(line: tuple[Point, Point]) -> Point:
    """Give the left normal of a line, as the panel takes it."""
    (a, b) = line
    length = hypot(b[0] - a[0], b[1] - a[1]) or 1.0
    return (-(b[1] - a[1]) / length, (b[0] - a[0]) / length)


def _cross(u: Point, v: Point) -> float:
    return u[0] * v[1] - u[1] * v[0]


def _sub(p: Point, q: Point) -> Point:
    return (p[0] - q[0], p[1] - q[1])


def _off(p: Point, line: tuple[Point, Point]) -> float:
    """Give how far a point lies off the endless line through `line`."""
    (a, b) = line
    e = _sub(b, a)
    return abs(_cross(e, _sub(p, a))) / (hypot(*e) or 1.0)


def _on(p: Point, line: tuple[Point, Point], tol: float) -> bool:
    """Tell whether a point lies on the segment, ends included."""
    (a, b) = line
    e = _sub(b, a)
    length = hypot(*e) or 1.0
    along = (e[0] * (p[0] - a[0]) + e[1] * (p[1] - a[1])) / length
    return _off(p, line) <= tol and -tol <= along <= length + tol


def _meet(l1: tuple[Point, Point], l2: tuple[Point, Point]) -> Point | None:
    """Give where two endless lines cross, or None for parallel ones."""
    d1, d2 = _sub(l1[1], l1[0]), _sub(l2[1], l2[0])
    denom = _cross(d1, d2)
    if abs(denom) < 1e-9 * (hypot(*d1) * hypot(*d2) or 1.0):
        return None
    s = _cross(_sub(l2[0], l1[0]), d2) / denom
    return (l1[0][0] + d1[0] * s, l1[0][1] + d1[1] * s)


def _free_side(wall: Wall, walls: tuple[Wall, ...], tol: float) -> int:
    """Give the side of a wall that looks out of the house, or 0.

    A side looks out where nothing of the floor's walls lies straight ahead
    of the wall's middle; a wall free on both sides stands alone.
    """
    (a, b) = wall.line
    m = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
    n = _normal(wall.line)
    free = []
    for side in (-1, 1):
        d = (n[0] * side, n[1] * side)
        hit = False
        for other in walls:
            if other.id == wall.id:
                continue
            e = _sub(other.line[1], other.line[0])
            denom = _cross(d, e)
            if abs(denom) < 1e-12:
                continue
            ahead = _cross(_sub(other.line[0], m), e) / denom
            at = _cross(_sub(other.line[0], m), d) / denom
            slack = tol / (hypot(*e) or 1.0)
            if ahead > tol and -slack <= at <= 1 + slack:
                hit = True
                break
        if not hit:
            free.append(side)
    return free[0] if len(free) == 1 else 0


def _tolerance(floor: Floor) -> float:
    """Give how far off a line a point may lie and still count as on it."""
    return max(floor.plan.width, floor.plan.height) / 100 * AXIS_TOLERANCE


def _in_line(a: Wall, b: Wall, tol: float) -> bool:
    """Tell whether both ends of `b` lie on the endless line through `a`."""
    return all(_off(p, a.line) <= tol for p in b.line)


def _agree(w: Wall, n: Point) -> int:
    """Give 1 when a wall's left normal points along `n`, else -1."""
    m = _normal(w.line)
    return 1 if m[0] * n[0] + m[1] * n[1] >= 0 else -1


def _length(w: Wall) -> float:
    return hypot(*_sub(w.line[1], w.line[0]))


def _groups(
    walls: tuple[Wall, ...], joined: Callable[[Wall, Wall], bool]
) -> list[list[Wall]]:
    """Give the walls in groups: those `joined` links, also by way of others."""
    parent = list(range(len(walls)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, a in enumerate(walls):
        for j in range(i):
            if joined(a, walls[j]):
                parent[find(i)] = find(j)
    groups: dict[int, list[Wall]] = {}
    for i, w in enumerate(walls):
        groups.setdefault(find(i), []).append(w)
    return list(groups.values())


def flush(floor: Floor, scale: float) -> Floor:
    """Put every wall on the line it belongs on, keeping where it stands.

    An outer wall runs along its outer face, an inner one along its middle.
    Walls joined in line share one line and one side: their longest wall
    keeps where it stands, and the others line up with its face - the facade
    flush, the step inwards. Corners and walls ending on a moved wall follow,
    and what sits on a wall - doors, windows, devices - goes with it.
    """
    walls = floor.walls
    if not walls or not scale:
        return floor
    tol = _tolerance(floor)
    groups = _groups(
        walls,
        lambda a, b: (
            _in_line(a, b, tol)
            and any(_same(p, q, tol) for p in a.line for q in b.line)
        ),
    )
    group_of = {w.id: k for k, members in enumerate(groups) for w in members}

    refs: dict[str, int] = {}
    shift: dict[str, Point] = {}
    for members in groups:
        longest = max(members, key=_length)
        n = _normal(longest.line)
        vote = sum(
            _free_side(w, walls, tol) * _agree(w, n) * _length(w) for w in members
        )
        ref = (vote > 0) - (vote < 0)
        # Where the longest wall's new line lies off its old one, keeping
        # its body where it is.
        by = (ref - longest.ref) * longest.thickness * scale / 2
        for w in members:
            refs[w.id] = ref * _agree(w, n)
            shift[w.id] = (n[0] * by, n[1] * by)
    if all(refs[w.id] == w.ref and shift[w.id] == (0.0, 0.0) for w in walls):
        return floor

    def shifted(w: Wall) -> tuple[Point, Point]:
        (sx, sy) = shift[w.id]
        (a, b) = w.line
        return ((a[0] + sx, a[1] + sy), (b[0] + sx, b[1] + sy))

    moved = {w.id: shifted(w) for w in walls}

    def end(w: Wall, k: int) -> Point:
        p = w.line[k]
        for o in walls:
            if group_of[o.id] == group_of[w.id] or not _on(p, o.line, tol):
                continue
            # A corner or an end on another wall: where both lines now meet.
            meet = _meet(moved[w.id], moved[o.id])
            if meet is not None:
                return (round(meet[0], 4), round(meet[1], 4))
        q = moved[w.id][k]
        return (round(q[0], 4), round(q[1], 4))

    # What sits on a wall lies on it within this, as the panel takes it.
    reach = max(floor.plan.width, floor.plan.height) / 100 * 0.8

    def follow(things: tuple[Any, ...]) -> tuple[Any, ...]:
        out = []
        for thing in things:
            line: tuple[Point, ...] | None = thing.line
            wall = (
                next(
                    (w for w in walls if all(_on(p, w.line, reach) for p in line)),
                    None,
                )
                if line
                else None
            )
            if line is None or wall is None or shift[wall.id] == (0.0, 0.0):
                out.append(thing)
                continue
            (sx, sy) = shift[wall.id]
            moved_line = tuple((round(p[0] + sx, 4), round(p[1] + sy, 4)) for p in line)
            out.append(replace(thing, line=moved_line))
        return tuple(out)

    return replace(
        floor,
        walls=tuple(
            replace(w, line=(end(w, 0), end(w, 1)), ref=refs[w.id]) for w in walls
        ),
        doors=follow(floor.doors),
        openings=follow(floor.openings),
        radiators=follow(floor.radiators),
        room_thermostats=follow(floor.room_thermostats),
    )


def join(floor: Floor) -> Floor:
    """Make one wall of walls that go on as one.

    Walls in line that meet or overlap, of the same thickness, on the same
    side of their line and under the same slope, are one wall: the longest
    keeps its id and reaches over all of them, measured if one of them was.
    Sizes measured to a wall that goes are measured to the one that stays.
    A wall split off by hand stays apart, a knee wall from one that is none,
    a wall that lets cold through from one that does not.
    What moved together with any of them moves together with the one.
    """
    walls = floor.walls
    if len(walls) < 2:
        return floor
    tol = _tolerance(floor)

    def joined(a: Wall, b: Wall) -> bool:
        if a.apart or b.apart or a.knee_of != b.knee_of:
            return False
        if a.permeable != b.permeable:
            return False
        if abs(a.thickness - b.thickness) > 1e-9 or not _in_line(a, b, tol):
            return False
        turn = _agree(a, _normal(b.line))
        if a.ref * turn != b.ref:
            return False
        if (a.slope and replace(a.slope, side=a.slope.side * turn)) != b.slope:
            return False
        (p, q) = a.line
        u = _sub(q, p)
        length = hypot(*u) or 1.0
        along = [_along(p, u, r) / length for r in b.line]
        return max(along) >= -tol and min(along) <= length + tol

    groups = [g for g in _groups(walls, joined) if len(g) > 1]
    if not groups:
        return floor
    kept: dict[str, Wall] = {}
    into: dict[str, str] = {}
    couples: dict[str, str] = {}
    for members in groups:
        base = max(members, key=_length)
        (p, q) = base.line
        u = _sub(q, p)

        def at(r: Point, p: Point = p, u: Point = u) -> float:
            return _along(p, u, r)

        ends = [r for w in members for r in w.line]
        kept[base.id] = replace(
            base,
            line=(min(ends, key=at), max(ends, key=at)),
            measured=any(w.measured for w in members),
            between=tuple(dict.fromkeys(pair for w in members for pair in w.between)),
        )
        # Couplings that met in one wall are one, whatever they were called.
        met = {w.moves_with for w in members if w.moves_with}
        met |= {couples[c] for c in met if c in couples}
        if met:
            one = min(met)
            couples = {c: one if to in met else to for c, to in couples.items()}
            couples |= dict.fromkeys(met, one)
            kept[base.id] = replace(kept[base.id], moves_with=one)
        for w in members:
            into[w.id] = base.id

    def moved(face: Face) -> Face:
        return replace(face, wall=into.get(face.wall, face.wall))

    done = replace(
        floor,
        walls=tuple(
            replace(
                w,
                knee_of=into.get(w.knee_of, w.knee_of) if w.knee_of else None,
                moves_with=couples.get(w.moves_with, w.moves_with)
                if w.moves_with
                else None,
            )
            for w in (kept.get(w.id, w) for w in walls if into.get(w.id, w.id) == w.id)
        ),
        dimensions=tuple(
            replace(d, faces=(moved(d.faces[0]), moved(d.faces[1])))
            for d in floor.dimensions
        ),
    )
    # Knee walls under what is one wall now may go on in each other.
    return join(done)


def _along(p: Point, u: Point, r: Point) -> float:
    """Give how far `r` lies from `p` along `u`, in units of `u`'s length."""
    return u[0] * (r[0] - p[0]) + u[1] * (r[1] - p[1])


def weld(floor: Floor) -> Floor:
    """Make wall corners that lie on one another one corner.

    Two ends a hair apart - 33.845 and 33.84499 - are the same corner to the
    eye, but not to anything that matches corners by their coordinates: a
    room would not close, a drag would pull one end and leave the other.
    """
    tol = _tolerance(floor)
    corners: list[Point] = []

    def at(p: Point) -> Point:
        for q in corners:
            if _same(p, q, tol):
                return q
        corners.append(p)
        return p

    walls = tuple(replace(w, line=(at(w.line[0]), at(w.line[1]))) for w in floor.walls)
    if all(a.line == b.line for a, b in zip(walls, floor.walls, strict=True)):
        return floor
    return replace(floor, walls=walls)


def tidy_house(house: House) -> House:
    """Tidy the walls of every floor.

    Corners welded (`weld`), on their lines (`flush`), then joined (`join`).
    """
    floors = tuple(join(flush(weld(f), f.plan.scale or 0.0)) for f in house.floors)
    if all(a is b for a, b in zip(floors, house.floors, strict=True)):
        return house
    return replace(house, floors=floors)


def _across(wall: Wall, axis: int, tol: float) -> bool:
    """Tell whether the wall runs across the axis, its position along it."""
    (a, b) = wall.line
    return abs(a[axis] - b[axis]) <= tol and abs(a[1 - axis] - b[1 - axis]) > tol


class _Axis:
    """The walls across one axis, and the wishes on their faces."""

    def __init__(
        self,
        floor: Floor,
        axis: int,
        scale: float,
        before: Floor,
        held: tuple[Face, ...] = (),
    ) -> None:
        self.floor = floor
        self.held = held
        # Where each wall stood before the edit: what stays, stays there.
        was = {w.id: w for w in before.walls}
        self.was = {w.id: was.get(w.id, w) for w in floor.walls}
        sizes = {d.id: d for d in before.dimensions}
        self.edited = {
            w.id
            for w in floor.walls
            if (w.thickness, w.measured)
            != (self.was[w.id].thickness, self.was[w.id].measured)
        } | {
            d.faces[1].wall
            for d in floor.dimensions
            if d.id not in sizes or sizes[d.id].metres != d.metres
        }
        self.axis = axis
        self.scale = scale
        self.tol = _tolerance(floor)
        self.walls = [w for w in floor.walls if _across(w, axis, self.tol)]
        self.group = self._groups()
        groups = sorted(set(self.group.values()))
        # Variables: one position per group of joined walls in line, then one
        # thickness per wall.
        self.position = {g: i for i, g in enumerate(groups)}
        self.width = {w.id: len(groups) + i for i, w in enumerate(self.walls)}

    def _groups(self) -> dict[str, int]:
        """Walls in one line that are joined end to end move as one."""
        parent = list(range(len(self.walls)))

        def find(i: int) -> int:
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        for i, a in enumerate(self.walls):
            for j in range(i):
                b = self.walls[j]
                if abs(a.line[0][self.axis] - b.line[0][self.axis]) <= self.tol and any(
                    _same(p, q, self.tol) for p in a.line for q in b.line
                ):
                    parent[find(i)] = find(j)
        return {w.id: find(i) for i, w in enumerate(self.walls)}

    def _share(self, wall: Wall, side: int) -> float:
        """Give how much of its thickness a face lies off the wall's line.

        `side` is along the axis: 1 the face further along it.
        """
        ref = wall.ref * (1 if _normal(wall.line)[self.axis] > 0 else -1)
        return (side - ref) / 2

    def _face(self, wall: Wall, side: int, k: float = 1.0) -> dict[int, float]:
        """Coefficients of a wall's face: its position, its share of the thickness."""
        return {
            self.position[self.group[wall.id]]: k,
            self.width[wall.id]: k * self._share(wall, side),
        }

    def _at(self, wall: Wall, side: int | None = None) -> float:
        """Give where the wall's line, or a face of it, lies on the axis (metres)."""
        here = wall.line[0][self.axis] / self.scale
        return here if side is None else here + self._share(wall, side) * wall.thickness

    def _outer_sides(self, wall: Wall) -> list[int]:
        """Give the sides of a wall with no wall of this floor further out."""
        here = wall.line[0][self.axis]
        lo, hi = sorted(p[1 - self.axis] for p in wall.line)
        middle = (lo + hi) / 2
        sides = []
        for side in (-1, 1):
            beyond = any(
                other is not wall
                and side * (other.line[0][self.axis] - here) > self.tol
                and min(p[1 - self.axis] for p in other.line) - self.tol
                <= middle
                <= max(p[1 - self.axis] for p in other.line) + self.tol
                for other in self.walls
            )
            if not beyond:
                sides.append(side)
        # A wall standing free on both sides is no facade.
        return sides if len(sides) == 1 else []

    def _wishes(self, nudge: float = 0.0) -> list[_Wish]:
        wishes: list[_Wish] = []
        by_id = {w.id: w for w in self.walls}
        seen: set[int] = set()
        for wall in self.walls:
            g = self.group[wall.id]
            was = self.was[wall.id]
            if g not in seen:
                seen.add(g)
                loose = any(
                    self.group[w.id] == g and w.id in self.edited for w in self.walls
                )
                wishes.append(
                    _Wish(
                        {self.position[g]: 1.0},
                        self._at(was),
                        POSITION * (EDITED if loose else 1.0),
                    )
                )
            t = self.width[wall.id]
            if wall.measured:
                wishes.append(_Wish({t: 1.0}, wall.thickness, MEASURED, wall.id))
            else:
                base = max(wall.thickness, THINNEST)
                wishes.append(
                    _Wish({t: 1.0}, wall.thickness + nudge * base, THICKNESS / base)
                )
            held = [f.side for f in self.held if f.wall == wall.id]
            for side in sorted({*self._outer_sides(wall), *held}):
                face = self._at(was, side)
                wishes.append(_Wish(self._face(wall, side), face, FACADE))
        # Walls that move together keep their distance.
        first: dict[str, Wall] = {}
        for wall in self.walls:
            if wall.moves_with is None:
                continue
            lead = first.setdefault(wall.moves_with, wall)
            ga, gb = self.group[lead.id], self.group[wall.id]
            if ga != gb:
                apart = self._at(self.was[wall.id]) - self._at(self.was[lead.id])
                pair = {self.position[gb]: 1.0, self.position[ga]: -1.0}
                wishes.append(_Wish(pair, apart, TOGETHER))
        for dim in self.floor.dimensions:
            (fa, fb) = dim.faces
            wa, wb = by_id.get(fa.wall), by_id.get(fb.wall)
            if wa is None or wb is None:
                continue
            now = self._at(wb, fb.side) - self._at(wa, fa.side)
            sign = 1.0 if now >= 0 else -1.0
            coefficients = self._face(wb, fb.side)
            for var, c in self._face(wa, fa.side, -1.0).items():
                coefficients[var] = coefficients.get(var, 0.0) + c
            wishes.append(_Wish(coefficients, sign * dim.metres, MEASURED, dim.id))
        return wishes

    def settle(
        self,
        lines: dict[str, tuple[Point, Point]],
        thickness: dict[str, float],
        states: dict[str, ThicknessState],
        conflicts: set[str],
    ) -> None:
        """Fit the walls across this axis and write them into the floor."""
        if not self.walls:
            return
        size = len(self.position) + len(self.walls)
        wishes = self._wishes()
        x = _fit(wishes, size)
        nudged = _fit(self._wishes(_NUDGE), size)
        for wish in wishes:
            if wish.tag and wish.weight >= MEASURED:
                got = sum(c * x[v] for v, c in wish.coefficients.items())
                if abs(got - wish.target) > MEASURE_TOLERANCE:
                    conflicts.add(wish.tag)
        moved: dict[int, float] = {}
        for wall in self.walls:
            t = x[self.width[wall.id]]
            if not wall.measured:
                # Pinned by the measurements: nudging the assumption moves it
                # by less than half the nudge.
                follows = abs(nudged[self.width[wall.id]] - t)
                if follows < 0.5 * _NUDGE * max(wall.thickness, THINNEST):
                    states[wall.id] = ThicknessState.COMPUTED
                    # The measurements leave no room for a wall: a gross error.
                    if t < THINNEST:
                        conflicts.add(wall.id)
                        t = THINNEST
            if abs(t - wall.thickness) >= _STILL:
                thickness[wall.id] = round(t, 4)
            g = self.group[wall.id]
            if abs(x[self.position[g]] - self._at(wall)) >= _STILL:
                moved[g] = x[self.position[g]] * self.scale
        self._move(lines, moved)

    def _move(
        self, lines: dict[str, tuple[Point, Point]], moved: dict[int, float]
    ) -> None:
        """Move the walls across the axis, and the ends of the walls joined to them."""

        def shifted(p: Point, wid: str) -> Point:
            if wid in self.group:
                target: float | None = moved.get(self.group[wid])
            else:
                # An end on a moved wall goes with it.
                target = next(
                    (
                        moved.get(self.group[wall.id])
                        for wall in self.walls
                        if abs(wall.line[0][self.axis] - p[self.axis]) <= self.tol
                        and min(q[1 - self.axis] for q in wall.line) - self.tol
                        <= p[1 - self.axis]
                        <= max(q[1 - self.axis] for q in wall.line) + self.tol
                    ),
                    None,
                )
            if target is None:
                return p
            out = list(p)
            out[self.axis] = round(target, 4)
            return (out[0], out[1])

        for wid, (a, b) in list(lines.items()):
            lines[wid] = (shifted(a, wid), shifted(b, wid))


def _same(p: Point, q: Point, tol: float) -> bool:
    return abs(p[0] - q[0]) <= tol and abs(p[1] - q[1]) <= tol


def _fit(wishes: list[_Wish], size: int) -> list[float]:
    """Weighted least squares: the normal equations, by Gaussian elimination."""
    m = [[0.0] * (size + 1) for _ in range(size)]
    for wish in wishes:
        items = list(wish.coefficients.items())
        for i, ci in items:
            m[i][size] += wish.weight * ci * wish.target
            for j, cj in items:
                m[i][j] += wish.weight * ci * cj
    for col in range(size):
        pivot = max(range(col, size), key=lambda r: abs(m[r][col]))
        m[col], m[pivot] = m[pivot], m[col]
        div = m[col][col]
        for row in range(col + 1, size):
            f = m[row][col] / div
            if f:
                for k in range(col, size + 1):
                    m[row][k] -= f * m[col][k]
    x = [0.0] * size
    for row in range(size - 1, -1, -1):
        x[row] = (
            m[row][size] - sum(m[row][k] * x[k] for k in range(row + 1, size))
        ) / m[row][row]
    return x
