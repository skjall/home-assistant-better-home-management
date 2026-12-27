"""What each thermostat of a room is set to, and changes made by hand.

Pure: no Home Assistant objects, only the room's settings, the cold coming
in, the thermostats as read and the clock.

Which temperature a room should have is decided outside: by the user, a
schedule, an automation. They set the room's target, and Better Home
Management carries it out - with one rule of its own: while cold comes in,
through the room's own window or through open doors, the room goes down to
its frost protection, once the cold has lasted the room's reaction time.

A room is steered while its steering is on and it has a target. Every
thermostat that heats it, and the one on its wall, gets the same value, kept
inside what the thermostat takes.

A change made by hand at one of the thermostats is the room's until the next
target comes: every thermostat of the room follows it. Cold coming in after it
comes first, and once it has stopped the hand's value is back.

Turned up while the room is down, a thermostat is right too, where that is
allowed: a contact stuck at open must not leave somebody in the cold. The room
is heated then, to the hand's value or a target coming after it, until what
let the cold in is reported shut. A contact that only drops out has not shut.
Turned back down to the frost protection, it goes down again; such a value
changes nothing else: some thermostats set one themselves in cold air.

A thermostat takes a moment to report what it was sent, a sleeping battery
device many minutes. What it shows changes for one of three reasons: the value
sent has arrived; one sent before it, overtaken since, has arrived late; or
somebody turned it - then the new value is a hand, at once. Values arrive in
the order they were sent: once the last has, none is on its way. Only a hand
at exactly a value still on its way cannot be told from that value.

Some thermostats have a switch that tells them a window is open; they show it
and stop heating. Where one is named, it is on while the room is down. Turned
on, such a thermostat takes a set point of its own, lower than the room's:
that is no hand, and it is left alone with it. Turned off, it keeps that set
point, so it is sent the room's again.

What is not there after GRACE - out of reach, asleep - is sent again. After a
late report it is sent again at once: an integration may have dropped it, as
Matter does with a value the thermostat still showed when it was sent.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Final

# Set points closer than this are the same: thermostats round to their step.
TOLERANCE = 0.25
GRACE = timedelta(minutes=5)
# How long a value sent and overtaken since may still come in.
LATE = timedelta(minutes=15)
# The same for a thermostat that has not reported since: it may be asleep.
ASLEEP = timedelta(hours=1)
# How long after its window switch a thermostat may set itself down.
SETTLES = timedelta(seconds=30)
# The highest set point one takes itself then, where the room's is lower still.
SETS_ITSELF = 12.0
# How many such values are kept for one that never answers.
MOST_OVERTAKEN = 50
# What a room goes down to while cold comes in, until the user says otherwise.
FROST: Final = 7.0
# Why the room has what it has.
TARGET = "target"
WINDOW_OPEN = "window_open"
COLD_THROUGH_DOORS = "cold_through_doors"
BY_HAND = "by_hand"


@dataclass(frozen=True, slots=True)
class Heater:
    """A thermostat of the room as read; no set point while it cannot be reached."""

    entity_id: str
    set_point: float | None
    minimum: float
    maximum: float
    # The steps it can be set in, if it says.
    step: float | None = None
    # Its switch for an open window, and since when it is so; None without one
    # and while it cannot be reached.
    window: bool | None = None
    window_since: datetime | None = None
    switch: str | None = None

    def down_for(self, usual: float) -> bool:
        """Tell whether it is set as one told of an open window sets itself."""
        point = self.set_point
        return point is not None and point < max(usual - TOLERANCE, SETS_ITSELF)


@dataclass(frozen=True, slots=True)
class Flag:
    """What a window switch was last set to, when, and whose it is."""

    on: bool
    at: datetime
    thermostat: str


@dataclass(frozen=True, slots=True)
class Sent:
    """What a thermostat was last sent, when, and whether it reported it since."""

    value: float
    at: datetime
    arrived: bool = True
    # Values sent before it that were overtaken and may still be reported.
    before: tuple[float, ...] = ()
    # What it showed at the last look: only a change is a report.
    shown: float | None = None


@dataclass(frozen=True, slots=True)
class RoomControl:
    """A room's settings, and what is kept for it across changes and restarts."""

    # What the room should have, set from outside; None until it is set.
    target: float | None = None
    frost: float = FROST
    # Seconds the cold must last before the room goes down.
    reaction: int = 0
    steering: bool = True
    by_hand: float | None = None
    # Since when cold has been coming in, while it does.
    cold_since: datetime | None = None
    # Turned up by hand during this cold: it no longer turns the room down.
    despite_cold: bool = False
    # What the cold last came through: ids of openings and doors.
    ways: tuple[str, ...] = ()
    sent: Mapping[str, Sent] = field(default_factory=dict)
    # The window switches set, by switch: one no longer named is still on.
    flags: Mapping[str, Flag] = field(default_factory=dict)

    @property
    def steered(self) -> bool:
        """Tell whether the room's thermostats are set at all."""
        return self.steering and self.target is not None


@dataclass(frozen=True, slots=True)
class Step:
    """One look at a room: what it gets, why, and what to send now."""

    control: RoomControl
    set_point: float
    reason: str
    send: Mapping[str, float]
    # Window switches to set now, by switch.
    windows: Mapping[str, bool]
    # The cold the room is heated in spite of, or None.
    despite: str | None
    # When to look at the room again: the reaction time ends, or a value not
    # reported until then is sent again.
    due: datetime | None


def step(
    control: RoomControl,
    cold: str | None,
    heaters: Sequence[Heater],
    now: datetime,
    *,
    hand_in_cold: bool = True,
    ways: tuple[str, ...] = (),
    still_open: bool = False,
) -> Step:
    """Work out what each thermostat of the room should be set to now.

    `cold` is why cold comes in (WINDOW_OPEN or COLD_THROUGH_DOORS), or None.
    `hand_in_cold` allows turning the room up in spite of it. `ways` is what the
    cold comes through; `still_open` says, while none comes, that what it came
    through is not reported shut. The room must be steered.
    """
    if control.target is None:
        raise ValueError("a room without a target is not steered")
    since = (control.cold_since or now) if cold else None
    due = since + timedelta(seconds=control.reaction) if since else None
    down = due is not None and now >= due
    sent = dict(control.sent)
    flags = dict(control.flags)
    usual = control.target if control.by_hand is None else control.by_hand
    hands: list[float] = []
    late: set[str] = set()
    for heater in heaters:
        if heater.set_point is not None and (last := sent.get(heater.entity_id)):
            took, hand = _reported(last, heater.set_point, now)
            sent[heater.entity_id] = took
            if hand and _set_itself(heater, flags, usual, now):
                # Where it should not stay down, it is set back at once.
                late.add(heater.entity_id)
            elif hand:
                hands.append(heater.set_point)
            elif len(took.before) < len(last.before) and now - last.at < _kept_for(
                last
            ):
                late.add(heater.entity_id)
    by_hand = control.by_hand
    despite_cold = (
        control.despite_cold and hand_in_cold and (cold is not None or still_open)
    )
    up = [h for h in hands if h > control.frost + TOLERANCE]
    if hands and not down and not despite_cold:
        by_hand = hands[0]
    elif up and hand_in_cold:
        by_hand, despite_cold = up[0], True
    elif hands and despite_cold:
        # Turned back down: what the hand set before is over.
        by_hand, despite_cold = None, False
    lowered = down and cold is not None and not despite_cold
    if lowered and cold:
        wanted, reason = control.frost, cold
    elif by_hand is not None:
        wanted, reason = by_hand, BY_HAND
    else:
        wanted, reason = control.target, TARGET
    send: dict[str, float] = {}
    again = [due] if due is not None and not down else []
    windows: dict[str, bool] = {}
    freed: set[str] = set()
    for heater in heaters:
        if heater.window is None or heater.switch is None:
            continue
        flag = flags.get(heater.switch)
        turned = flag is not None and flag.on != lowered
        if turned or heater.window != lowered:
            if flag is None or turned or now - flag.at >= GRACE:
                windows[heater.switch] = lowered
                flag = Flag(lowered, now, heater.entity_id)
                flags[heater.switch] = flag
                if not lowered:
                    freed.add(heater.entity_id)
            again.append(flag.at + GRACE)
    for heater in heaters:
        if heater.set_point is None:
            continue
        if heater.window and lowered and heater.down_for(usual):
            continue  # It set itself down, and does not heat.
        value = _within(wanted, heater)
        last = sent.get(heater.entity_id)
        there = _same(heater.set_point, value)
        new = last is None or not _same(last.value, value)
        # The one before may still be on its way, whatever is shown now: the
        # new value has to follow it.
        overtaken = new and last is not None and (not last.arrived or last.before)
        arriving = (
            not new
            and last is not None
            and now - last.at < GRACE
            and heater.entity_id not in late
            and not _freed_since(heater, last)
        )
        if overtaken or heater.entity_id in freed or not (there or arriving):
            send[heater.entity_id] = value
        if new or heater.entity_id in send:
            before = last.before if last else ()
            # Sent again, it can come in twice.
            if last and (overtaken or not new):
                before = (*before, last.value)[-MOST_OVERTAKEN:]
            sent[heater.entity_id] = Sent(
                value,
                now,
                there and heater.entity_id not in send,
                before,
                heater.set_point,
            )
        if not there or heater.entity_id in send:
            again.append(sent[heater.entity_id].at + GRACE)
    kept = RoomControl(
        control.target,
        control.frost,
        control.reaction,
        control.steering,
        by_hand,
        since,
        despite_cold,
        ways if cold else control.ways,
        sent,
        flags,
    )
    return Step(
        control=kept,
        set_point=wanted,
        reason=reason,
        send=send,
        windows=windows,
        despite=cold if despite_cold and wanted > control.frost else None,
        due=min(again, default=None),
    )


def _set_itself(
    heater: Heater, flags: Mapping[str, Flag], usual: float, now: datetime
) -> bool:
    """Tell whether a thermostat went down for its window switch, not by hand."""
    if not heater.down_for(usual):
        return False
    if heater.window and heater.window_since:
        return now - heater.window_since < SETTLES
    flag = flags.get(heater.switch or "")
    if flag is None:
        return False
    # Its set point may be reported before the switch is, however late.
    return now - flag.at < SETTLES or (flag.on and heater.window is False)


def _freed_since(heater: Heater, last: Sent) -> bool:
    """Tell whether its window switch went off after it was last sent a value."""
    return (
        heater.window is False
        and heater.window_since is not None
        and heater.window_since > last.at
    )


def _kept_for(last: Sent) -> timedelta:
    return LATE if last.arrived else ASLEEP


def _reported(last: Sent, shown: float, now: datetime) -> tuple[Sent, bool]:
    """Take in what a thermostat shows, and tell whether it was set by hand."""
    before = last.before if now - last.at < _kept_for(last) else ()
    there = _same(shown, last.value)
    changed = last.shown is None or not _same(shown, last.shown)
    # Turned in small steps it adds up: they count from where it last changed.
    last = replace(last, before=before, shown=shown if changed else last.shown)
    if not changed:
        # Still what it showed all along: that proves nothing while an older
        # value may yet come in.
        settled = there and now - last.at >= ASLEEP
        return replace(last, arrived=last.arrived or settled), False
    for i, value in enumerate(before):
        if _same(shown, value):
            # Each report ticks off one value sent; the last is still to come.
            return replace(last, arrived=False, before=before[i + 1 :]), False
    if there:
        # Values come in in the order they were sent: what was overtaken would
        # have come before it, so one of those shown from now on is a hand.
        return replace(last, arrived=True, before=()), False
    return last, True


def _within(wanted: float, heater: Heater) -> float:
    if heater.step:
        wanted = round(round(wanted / heater.step) * heater.step, 2)
    return min(max(wanted, heater.minimum), heater.maximum)


def _same(a: float, b: float) -> bool:
    return abs(a - b) < TOLERANCE
