"""How well two devices would hear each other that were never measured.

A Zigbee battery device measures only the parent it has. The routers all
measure each other, though, through the walls and the furniture of this very
house. From that, and from where they stand, this learns

- what a metre, a wall and a ceiling cost here,
- which device sends or hears better than others,
- where the house differs from that, by the links that end near by,

and tells what a link that does not exist would be like. Research calls it a
radio map: a path loss model with walls, fitted to measurements, and corrected
by what is left over around each place.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Final

type Point = tuple[float, float]
type Segment = tuple[Point, Point]


@dataclass(frozen=True, slots=True)
class Scale:
    """What a network measures its links in, and what is known of it beforehand."""

    # What a link is worth before anything was measured: at one metre, for ten
    # times the distance, for a wall, for a ceiling.
    before: tuple[float, float, float, float]
    # How far a house may move each: the spread they are taken to have.
    spread: tuple[float, float, float, float]
    # How far a measurement lies off for no reason to be found, and a device.
    noise: float
    device_spread: float
    # How much less a battery device is heard than a lamp at the same place.
    battery: float
    least: float
    most: float


# Link quality. The first three as found among fifty lamps in a flat, the
# ceiling a guess.
QUALITY: Final = Scale(
    (227.0, -97.0, -8.0, -35.0), (40.0, 40.0, 10.0, 25.0), 25.0, 18.0, -30.0, 0.0, 255.0
)
# The power received, in dBm: guesses, but for a flat with 25 Thread routers they
# told links hidden from them to within 5.5 dB.
POWER: Final = Scale(
    (-45.0, -30.0, -5.0, -15.0), (10.0, 10.0, 4.0, 8.0), 6.0, 4.3, -5.0, -120.0, -20.0
)
# What is left over at a link counts this far around its ends, in metres, and
# as if this much of it were chance.
NEAR: Final = 2.0
CHANCE: Final = 0.5
# Closer than this, devices are no nearer; and how far two floors are apart.
CLOSEST: Final = 0.5
# The same where only the room of one is known.
ROUGHLY: Final = 2.0
STOREY: Final = 3.0
# Closer than this, in metres, two things on the plan touch.
TOUCH: Final = 0.02
ROUNDS: Final = 12


@dataclass(frozen=True, slots=True)
class Spot:
    """Where a device stands: its floor, and in metres on it."""

    floor: int
    at: Point
    # Whether the floor lies over the others at a known place.
    anchored: bool = False
    # Whether it is only known to be about there.
    rough: bool = False


def _walls_between(p: Point, q: Point, walls: Iterable[Segment]) -> int:
    """Count the walls on the straight way between two places.

    Where walls meet, the way crosses them once; the wall a device is set in
    is not between it and anything.
    """
    along = q[0] - p[0], q[1] - p[1]
    length = math.hypot(*along)
    met: list[float] = []
    for a, b in walls:
        wall = b[0] - a[0], b[1] - a[1]
        size = math.hypot(*wall)
        turn = along[0] * wall[1] - along[1] * wall[0]
        if abs(turn) <= 1e-9 * length * size:
            continue
        off = a[0] - p[0], a[1] - p[1]
        at = (off[0] * wall[1] - off[1] * wall[0]) / turn * length
        on = (off[0] * along[1] - off[1] * along[0]) / turn * size
        if TOUCH < at < length - TOUCH and -TOUCH <= on <= size + TOUCH:
            met.append(at)
    met.sort()
    return sum(1 for i, at in enumerate(met) if not i or at - met[i - 1] > TOUCH)


def _solve(matrix: list[list[float]], values: list[float]) -> list[float]:
    """Solve a small system of equations that has one solution."""
    rows = [[*row, value] for row, value in zip(matrix, values, strict=True)]
    size = len(rows)
    for i in range(size):
        best = max(range(i, size), key=lambda k: abs(rows[k][i]))
        rows[i], rows[best] = rows[best], rows[i]
        for k in range(i + 1, size):
            share = rows[k][i] / rows[i][i]
            rows[k] = [x - share * y for x, y in zip(rows[k], rows[i], strict=True)]
    found = [0.0] * size
    for i in reversed(range(size)):
        known = sum(rows[i][k] * found[k] for k in range(i + 1, size))
        found[i] = (rows[i][size] - known) / rows[i][i]
    return found


class RadioMap:
    """What was measured in a house, and what it says of the rest."""

    def __init__(
        self,
        spots: Mapping[str, Spot],
        walls: Mapping[int, Sequence[Segment]],
        links: Iterable[tuple[str, str, int]],
        battery: Collection[str] = (),
        scale: Scale = QUALITY,
    ) -> None:
        """Learn from the links between devices whose place is known."""
        self._spots = spots
        self._walls = walls
        self._way: dict[tuple[str, str], tuple[float, ...] | None] = {}
        self._scale = scale
        self._weights = list(scale.before)
        self._usual = dict.fromkeys(battery, scale.battery)
        self._device = dict(self._usual)
        # By device, what is left over of each link it has: to whom, how much.
        self._left: dict[str, list[tuple[str, float]]] = defaultdict(list)
        self._learn(
            [
                (a, b, way, q)
                for a, b, q in links
                if (way := self._features(a, b))
                and not (spots[a].rough or spots[b].rough)
            ]
        )

    def metres(self, a: str, b: str) -> float | None:
        """Give how far apart two devices stand, where that is known."""
        one, other = self._spots.get(a), self._spots.get(b)
        return None if one is None or other is None else self._apart(one, other)

    @staticmethod
    def _apart(one: Spot, other: Spot) -> float | None:
        if one.floor == other.floor:
            return math.dist(one.at, other.at)
        if not (one.anchored and other.anchored):
            return None
        height = (one.floor - other.floor) * STOREY
        return math.hypot(math.dist(one.at, other.at), height)

    def _features(self, a: str, b: str) -> tuple[float, ...] | None:
        pair = (a, b) if a < b else (b, a)
        if pair not in self._way:
            one, other = self._spots.get(a), self._spots.get(b)
            self._way[pair] = (
                None if one is None or other is None else self._measure(one, other)
            )
        return self._way[pair]

    def _measure(
        self, one: Spot, other: Spot, through_walls: bool = True
    ) -> tuple[float, ...] | None:
        if (metres := self._apart(one, other)) is None:
            return None
        # On two floors, which walls are in the way is not known.
        walls = (
            _walls_between(one.at, other.at, self._walls.get(one.floor, ()))
            if through_walls and one.floor == other.floor
            else 0
        )
        ceilings = abs(one.floor - other.floor)
        least = ROUGHLY if one.rough or other.rough else CLOSEST
        return 1.0, math.log10(max(metres, least)), float(walls), float(ceilings)

    def _own(self, key: str) -> float:
        """Give how much more or less than others a device sends and hears."""
        return self._device.get(key, 0.0)

    def _plain(self, way: tuple[float, ...]) -> float:
        return sum(w * x for w, x in zip(self._weights, way, strict=True))

    def _learn(self, rows: list[tuple[str, str, tuple[float, ...], int]]) -> None:
        """Fit the weights and the devices in turn, each given the other."""
        of: dict[str, list[int]] = defaultdict(list)
        for i, (a, b, _, _) in enumerate(rows):
            of[a].append(i)
            of[b].append(i)
        scale, size = self._scale, len(self._scale.before)
        sure = [(scale.noise / s) ** 2 for s in scale.spread]
        for _ in range(ROUNDS if rows else 0):
            matrix = [[0.0] * size for _ in range(size)]
            values = [s * w for s, w in zip(sure, scale.before, strict=True)]
            for i in range(size):
                matrix[i][i] = sure[i]
            for a, b, way, q in rows:
                rest = q - self._own(a) - self._own(b)
                for i in range(size):
                    values[i] += way[i] * rest
                    for k in range(size):
                        matrix[i][k] += way[i] * way[k]
            self._weights = _solve(matrix, values)
            plain = [self._plain(way) for _, _, way, _ in rows]
            for key, found in of.items():
                held = (scale.noise / scale.device_spread) ** 2
                rest = held * self._usual.get(key, 0.0)
                for i in found:
                    a, b, _, q = rows[i]
                    rest += q - plain[i] - self._own(b if a == key else a)
                self._device[key] = rest / (len(found) + held)
        for a, b, way, q in rows:
            left = q - self._plain(way) - self._own(a) - self._own(b)
            self._left[a].append((b, left))
            self._left[b].append((a, left))

    def expect(self, router: str, device: str) -> float | None:
        """Give how well a device would be heard at a router."""
        if (way := self._features(router, device)) is None:
            return None
        return self._value(router, way, self._spots[device], self._own(device), device)

    def _value(
        self,
        router: str,
        way: tuple[float, ...],
        spot: Spot,
        own: float,
        device: str | None = None,
    ) -> float:
        weight, near = CHANCE, 0.0
        for other, left in self._left.get(router, ()):
            metres = self._apart(self._spots[other], spot) if other != device else None
            if metres is not None:
                share = math.exp(-metres / NEAR)
                weight += share
                near += share * left
        value = self._plain(way) + self._own(router) + own + near / weight
        return min(max(value, self._scale.least), self._scale.most)

    def best_at(self, spot: Spot, limits: Mapping[str, float]) -> float | None:
        """Give how well a battery device would be served at a place.

        That is by the router that serves it best; each router serves no
        better than its limit, as the way on from there may be the weaker part.
        """
        own, upto = self._scale.battery, []
        # Not to be expected, but a house may teach that walls do no harm.
        gains = self._weights[2] > 0
        for router, limit in limits.items():
            if (at := self._spots.get(router)) is None:
                continue
            if (free := self._measure(at, spot, through_walls=gains)) is None:
                continue
            # As if there were no walls, and with the best that was ever left
            # over: more it cannot be.
            most = max((left for _, left in self._left.get(router, ())), default=0.0)
            top = self._plain(free) + self._own(router) + own + max(most, 0.0)
            upto.append((min(top, limit), router, at))
        best: float | None = None
        for top, router, at in sorted(upto, key=lambda u: -u[0]):
            if best is not None and top <= best:
                break
            way = self._measure(at, spot)
            assert way is not None
            value = min(limits[router], self._value(router, way, spot, own))
            best = value if best is None else max(best, value)
        return best
