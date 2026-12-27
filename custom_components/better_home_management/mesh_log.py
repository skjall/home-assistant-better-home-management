"""A record of how good the links of the radio mesh were, for troubleshooting.

Every quarter of an hour the mesh is read from what the Matter server keeps
anyway, which costs no traffic, and each link is written down with its
strength, link quality and received power. Zigbee is only known from a scan,
which slows its network, so that is done once a night, and a scan is written
down once.

It is one file a day in Home Assistant's configuration folder, one line of JSON
each time: a line is added, never a file rewritten, and the days beyond KEPT are
deleted.
"""

from __future__ import annotations

import json
import logging
import os
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from statistics import median
from typing import Any, Final

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers.event import (
    async_track_time_change,
    async_track_time_interval,
)
from homeassistant.helpers.start import async_at_started
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .mesh import MEASURE, Mesh, MeshReader, Network, silent

_LOGGER = logging.getLogger(__name__)

# How long a day is kept.
KEPT: Final = timedelta(days=30)
# How often the mesh is written down.
EVERY: Final = timedelta(minutes=15)
# The days each network can be looked back, and the steps it is given in. Zigbee
# is scanned once a night, so its last day is what is known now anyway.
STEPS: Final = {
    Network.THREAD: {
        1: timedelta(minutes=15),
        7: timedelta(hours=1),
        30: timedelta(hours=6),
    },
    Network.ZIGBEE: {7: timedelta(days=1), 30: timedelta(days=1)},
}
# When Zigbee is scanned, local time.
SCAN_AT: Final = (3, 40)

# The files of the days.
_DAYS: Final = "????-??-??.jsonl"


@dataclass(frozen=True, slots=True)
class Past:
    """What was written down of a network over a time."""

    # The median of each link.
    links: dict[tuple[str, str], int]
    # Whom each device sent through last.
    partners: dict[str, str]


class MeshLog:
    """Writes down how good the links of the mesh are."""

    def __init__(self, hass: HomeAssistant, reader: MeshReader) -> None:
        """Start with nothing written."""
        self.hass = hass
        self.reader = reader
        self.folder = Path(hass.config.path(DOMAIN, "mesh"))
        # When something was last written, so that a Zigbee scan is only once.
        self._last: datetime | None = None
        # The networks something is written down of.
        self._networks: set[Network] = set()
        # Lines that cannot be read are told of once.
        self._told: set[tuple[str, int]] = set()
        # By network and days, what was found when last looked back.
        self._past: dict[tuple[Network, int], Past] = {}
        self._running = False
        self._unsub: list[CALLBACK_TYPE] = []

    @callback
    def async_start(self) -> None:
        """Begin once Home Assistant has started."""

        async def started(_: HomeAssistant) -> None:
            self._last, self._networks = await self.hass.async_add_executor_job(
                self._look_up
            )
            await self._write_down()

        self._running = True
        self._unsub = [
            async_at_started(self.hass, started),
            async_track_time_interval(self.hass, self._write_down, EVERY),
            async_track_time_change(
                self.hass, self._scan, hour=SCAN_AT[0], minute=SCAN_AT[1], second=0
            ),
        ]

    @callback
    def async_stop(self) -> None:
        """Write nothing down any more."""
        self._running = False
        for unsub in self._unsub:
            unsub()
        self._unsub = []

    async def _scan(self, _: datetime) -> None:
        await self.reader.scan_zigbee()

    async def _write_down(self, _: datetime | None = None) -> None:
        # Before it is read: a scan that ends meanwhile is for the next time.
        now = dt_util.now()
        mesh = await self.reader.read()
        links = self._links(mesh)
        if not links or not self._running:
            return
        names = {n.key: n.name for n in mesh.nodes if n.name}
        line = {
            "at": now.isoformat(),
            # When each network was measured: Zigbee was before.
            "measured": {
                s.network: s.collected.isoformat(timespec="seconds")
                for s in mesh.sources
                if s.collected
            },
            "names": names,
            # Whom each device sends through, where its network says so.
            "partners": {n.key: n.partner for n in mesh.nodes if n.partner},
            "links": links,
        }
        try:
            await self.hass.async_add_executor_job(self._append, now.date(), line)
        except OSError as err:
            _LOGGER.warning("The radio mesh could not be written down: %s", err)
        else:
            self._last = now
            self._networks |= _measured(links)

    def _links(self, mesh: Mesh) -> list[dict[str, Any]]:
        """Give the links measured since the last time."""
        scanned = any(
            source.network is Network.ZIGBEE
            and source.collected is not None
            and (self._last is None or source.collected > self._last)
            for source in mesh.sources
        )
        gone = silent(self.hass, mesh)
        return [
            {
                "a": link.a,
                "b": link.b,
                "network": link.network,
                "strength": link.strength,
                "lqi": link.lqi,
                "rssi": link.rssi,
            }
            for link in mesh.links
            if (scanned or link.network is not Network.ZIGBEE)
            and link.a not in gone
            and link.b not in gone
        ]

    @property
    def days(self) -> dict[Network, list[int]]:
        """The days that can be looked back; none before anything is written."""
        return {
            net: list(days) if net in self._networks else []
            for net, days in STEPS.items()
        }

    async def read(self, start: datetime, end: datetime) -> list[dict[str, Any]]:
        """Give what was written down from `start` to before `end`."""
        return await self.hass.async_add_executor_job(
            lambda: [line for _, line in self._lines(start, end)]
        )

    async def signals(self, network: Network, days: int) -> dict[str, Any]:
        """Give how well each device of a network received, in steps."""
        return await self.hass.async_add_executor_job(
            self._signals, network, days, dt_util.now()
        )

    def _signals(self, network: Network, days: int, now: datetime) -> dict[str, Any]:
        """Take the median, for each device and step, of the link it was on."""
        step = int(STEPS[network][days].total_seconds())
        # Steps begin with the local day, by the clock as it is set today.
        shift = int((now.utcoffset() or timedelta()).total_seconds())
        count = days * 86400 // step
        first = (int(now.timestamp()) + shift) // step - count + 1
        start = first * step - shift
        # Not beyond the last step: a line may be added meanwhile.
        end = min(now.timestamp() + 1, start + count * step)
        heard: dict[str, list[list[int]]] = {}
        links: dict[tuple[str, str], list[int]] = defaultdict(list)
        sent: dict[str, str] = {}
        for at, line in self._lines(
            dt_util.utc_from_timestamp(start), dt_util.utc_from_timestamp(end)
        ):
            used: dict[str, int] = {}
            partners = line.get("partners", {})
            sent |= partners
            for pair, value in _values(line, network):
                links[pair].append(value)
                for key, other in (pair, pair[::-1]):
                    # One that names no partner is on its best link.
                    if partners.get(key, other) == other:
                        used[key] = max(value, used.get(key, value))
            place = int(at.timestamp() - start) // step
            for key, value in used.items():
                steps = heard.setdefault(key, [[] for _ in range(count)])
                steps[place].append(value)
        self._past[network, days] = _past(links, sent)
        return {
            "start": start,
            "step": step,
            "signals": {
                key: {
                    "median": round(median(v for values in steps for v in values)),
                    "steps": [
                        round(median(values)) if values else None for values in steps
                    ],
                }
                for key, steps in heard.items()
            },
        }

    async def past(
        self, network: Network, days: int, start: float | None = None
    ) -> Past:
        """Give what was found over the days, or in the step at `start`."""
        return await self.hass.async_add_executor_job(
            self._look_back, network, days, start
        )

    def _look_back(self, network: Network, days: int, start: float | None) -> Past:
        if start is None:
            if (network, days) not in self._past:
                self._signals(network, days, dt_util.now())
            return self._past[network, days]
        begin = dt_util.utc_from_timestamp(start)
        links: dict[tuple[str, str], list[int]] = defaultdict(list)
        sent: dict[str, str] = {}
        for _, line in self._lines(begin, begin + STEPS[network][days]):
            for pair, value in _values(line, network):
                links[pair].append(value)
            sent |= line.get("partners", {})
        return _past(links, sent)

    def _lines(
        self, start: datetime, end: datetime
    ) -> Iterator[tuple[datetime, dict[str, Any]]]:
        first = dt_util.as_local(start).date().isoformat()
        last = dt_util.as_local(end).date().isoformat()
        for path in sorted(self.folder.glob(_DAYS)):
            if not first <= path.stem <= last:
                continue
            for number, text in enumerate(path.read_bytes().splitlines(), 1):
                try:
                    line, at = _entry(text)
                except (KeyError, TypeError, ValueError) as err:
                    # Cut short, as by a power failure: the others still count.
                    if (path.name, number) not in self._told:
                        self._told.add((path.name, number))
                        _LOGGER.warning("%s, line %s, left out: %r", path, number, err)
                    continue
                if start <= at < end:
                    yield at, line

    def _look_up(self) -> tuple[datetime | None, set[Network]]:
        """Give when the last line was written, and the networks in the record."""
        last: datetime | None = None
        seen: set[Network] = set()
        for path in sorted(self.folder.glob(_DAYS), reverse=True):
            for text in reversed(path.read_bytes().splitlines()):
                try:
                    line, at = _entry(text)
                    seen |= _measured(line["links"])
                except KeyError, TypeError, ValueError:
                    continue
                last = last or at
                if len(seen) == len(STEPS):
                    return last, seen
        return last, seen

    def _append(self, day: date, line: dict[str, Any]) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        path = self.folder / f"{day.isoformat()}.jsonl"
        begun = path.exists()
        text = json.dumps(line, separators=(",", ":"), ensure_ascii=False) + "\n"
        with path.open("ab+") as file:
            if file.tell():
                # A line cut short must not spoil this one.
                file.seek(-1, os.SEEK_END)
                if file.read(1) != b"\n":
                    text = "\n" + text
            file.write(text.encode())
        if begun:
            return
        oldest = (day - KEPT).isoformat()
        for old in self.folder.glob(_DAYS):
            if old.stem < oldest:
                old.unlink()


def _values(
    line: dict[str, Any], network: Network
) -> Iterator[tuple[tuple[str, str], int]]:
    """Give the links of a network measured in a line."""
    for link in line.get("links", []):
        value = link[MEASURE[network]] if link["network"] == network else None
        if value is not None:
            yield (link["a"], link["b"]), value


def _past(links: dict[tuple[str, str], list[int]], partners: dict[str, str]) -> Past:
    return Past({pair: round(median(v)) for pair, v in links.items()}, partners)


def _entry(text: bytes) -> tuple[dict[str, Any], datetime]:
    """Read a line, and when it was written."""
    line: dict[str, Any] = json.loads(text.decode())
    return line, datetime.fromisoformat(line["at"])


def _measured(links: list[dict[str, Any]]) -> set[Network]:
    """Give the networks one of these links was measured in."""
    return {
        net
        for net, measure in MEASURE.items()
        if any(x["network"] == net and x[measure] is not None for x in links)
    }
