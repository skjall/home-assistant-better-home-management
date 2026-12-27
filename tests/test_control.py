"""What each thermostat of a steered room gets, without Home Assistant."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest

from custom_components.better_home_management.control import (
    BY_HAND,
    COLD_THROUGH_DOORS,
    FROST,
    GRACE,
    MOST_OVERTAKEN,
    TARGET,
    WINDOW_OPEN,
    Flag,
    Heater,
    RoomControl,
    Sent,
    Step,
    step,
)

NOW = datetime(2026, 12, 22, 12, tzinfo=UTC)
LATER = NOW + GRACE


def heater(
    entity_id: str, set_point: float | None, low: float = 5, high: float = 30
) -> Heater:
    return Heater(entity_id, set_point, low, high)


def test_every_thermostat_gets_the_target_within_what_it_takes() -> None:
    result = step(
        RoomControl(21),
        None,
        [heater("a", 18), heater("b", 21), heater("c", 15, high=20), heater("d", None)],
        NOW,
    )
    assert result.send == {"a": 21, "c": 20}
    assert (result.set_point, result.reason) == (21, TARGET)
    assert set(result.control.sent) == {"a", "b", "c"}


def test_cold_sends_the_room_to_its_frost_protection_within_what_it_takes() -> None:
    result = step(
        RoomControl(21, frost=6),
        WINDOW_OPEN,
        [heater("a", 21, low=5), heater("b", 21, low=7)],
        NOW,
    )
    assert result.send == {"a": 6, "b": 7}
    assert (result.set_point, result.reason) == (6, WINDOW_OPEN)
    assert RoomControl().frost == FROST


def test_a_frost_protection_at_the_target_leaves_the_cold_to_who_sets_both() -> None:
    sent = {"a": Sent(21, NOW)}
    result = step(
        RoomControl(21, frost=21, sent=sent), WINDOW_OPEN, [heater("a", 21)], LATER
    )
    assert (result.set_point, result.send) == (21, {})


def test_cold_waits_for_the_reaction_time_then_turns_the_room_down() -> None:
    control = RoomControl(21, reaction=60)
    waiting = step(control, COLD_THROUGH_DOORS, [heater("a", 21)], NOW)
    assert (waiting.reason, waiting.send) == (TARGET, {})
    assert waiting.due == NOW + timedelta(seconds=60)
    down = step(waiting.control, COLD_THROUGH_DOORS, [heater("a", 21)], waiting.due)
    assert (down.reason, down.send) == (COLD_THROUGH_DOORS, {"a": FROST})
    # Looked at again when it should have arrived, and not once it has.
    assert waiting.due is not None
    assert down.due == waiting.due + GRACE
    there = step(down.control, COLD_THROUGH_DOORS, [heater("a", FROST)], waiting.due)
    assert there.due is None
    # Once the cold stops, the next cold waits again from its start.
    gone = step(down.control, None, [heater("a", FROST)], LATER)
    assert gone.control.cold_since is None


def test_what_was_sent_is_not_sent_again_while_it_arrives() -> None:
    first = step(RoomControl(21), None, [heater("a", 18)], NOW)
    again = step(first.control, None, [heater("a", 18)], NOW + timedelta(minutes=1))
    assert first.send == {"a": 21}
    assert again.send == {}


def test_a_change_by_hand_holds_for_every_thermostat_until_the_next_target() -> None:
    sent = {"a": Sent(21, NOW), "b": Sent(21, NOW)}
    result = step(
        RoomControl(21, sent=sent), None, [heater("a", 23), heater("b", 21)], LATER
    )
    assert (result.set_point, result.reason) == (23, BY_HAND)
    assert result.send == {"b": 23}
    assert result.control.by_hand == 23


def test_cold_comes_before_a_hand_and_the_hand_is_back_after() -> None:
    control = RoomControl(21, by_hand=23, sent={"a": Sent(23, NOW)})
    cold = step(control, WINDOW_OPEN, [heater("a", 23)], LATER)
    assert cold.reason == WINDOW_OPEN
    back = step(cold.control, None, [heater("a", FROST)], LATER + GRACE)
    assert (back.set_point, back.reason) == (23, BY_HAND)


def test_a_hand_counts_while_a_value_is_still_on_its_way() -> None:
    first = step(RoomControl(21), None, [heater("a", 18), heater("b", 21)], NOW)
    soon = NOW + timedelta(minutes=1)
    still = step(first.control, None, [heater("a", 18), heater("b", 21)], soon)
    assert (still.reason, still.send) == (TARGET, {})
    turned = step(still.control, None, [heater("a", 23), heater("b", 21)], soon)
    # The 21 may yet arrive at a: 23 follows it there too.
    assert (turned.reason, turned.send) == (BY_HAND, {"a": 23, "b": 23})
    late = step(turned.control, None, [heater("a", 21), heater("b", 23)], soon)
    assert (late.set_point, late.send) == (23, {"a": 23})


def test_a_device_asleep_for_longer_than_the_grace_turns_nothing_down() -> None:
    control = RoomControl(20, sent={"rt": Sent(20, NOW - GRACE)})
    for seconds, cold, shown in (
        (10, WINDOW_OPEN, 20),
        (60, None, 20),
        (90, None, 20),
        (400, None, FROST),
        (410, None, 20),
    ):
        at = NOW + timedelta(seconds=seconds)
        look = step(control, cold, [heater("rt", shown)], at)
        assert look.reason == (cold or TARGET)
        control = look.control
    assert control.by_hand is None


def test_a_value_that_never_arrived_is_sent_again_and_is_no_hand() -> None:
    first = step(RoomControl(21), None, [heater("wall", 18), heater("b", 18)], NOW)
    late = step(first.control, None, [heater("wall", 18), heater("b", 21)], LATER)
    assert (late.set_point, late.reason, late.send) == (21, TARGET, {"wall": 21})
    # Once it has reported it, another value is a hand again.
    there = step(
        late.control, None, [heater("wall", 21), heater("b", 21)], LATER + GRACE
    )
    assert there.send == {}
    turned = step(
        there.control, None, [heater("wall", 23), heater("b", 21)], LATER + GRACE
    )
    # The wall was sent 21 twice: 23 follows the second one.
    assert (turned.reason, turned.send) == (BY_HAND, {"wall": 23, "b": 23})


def test_a_thermostat_gets_a_value_it_can_be_set_to() -> None:
    whole = Heater("a", 18, 5, 30, step=1)
    first = step(RoomControl(21.6), None, [whole, heater("b", 21.6)], NOW)
    assert first.send == {"a": 22}
    later = step(
        first.control, None, [Heater("a", 22, 5, 30, step=1), heater("b", 21.6)], LATER
    )
    assert (later.reason, later.send) == (TARGET, {})


def test_a_hand_counts_at_once_and_each_turn_of_it() -> None:
    def look(control: RoomControl, a: float, b: float, seconds: int) -> Step:
        return step(
            control,
            None,
            [heater("a", a), heater("b", b)],
            NOW + timedelta(seconds=seconds),
        )

    sent = look(RoomControl(21), 18, 18, 0)
    there = look(sent.control, 21, 21, 5)
    first = look(there.control, 22, 21, 10)
    assert (first.reason, first.send) == (BY_HAND, {"b": 22})
    # Turned on before the other one has followed: the last turn holds.
    second = look(first.control, 23, 21, 12)
    assert (second.set_point, second.send) == (23, {"b": 23})
    late = look(second.control, 23, 22, 14)
    assert (late.set_point, late.send) == (23, {"b": 23})
    done = look(late.control, 23, 23, 16)
    assert (done.set_point, done.send) == (23, {})
    # The other one can be turned at once as well.
    other = look(done.control, 23, 20, 18)
    assert (other.set_point, other.send) == (20, {"a": 20, "b": 20})


def test_a_late_report_of_an_overtaken_value_is_no_hand() -> None:
    def look(
        control: RoomControl, cold: str | None, hk: float, rt: float, seconds: float
    ) -> Step:
        return step(
            control,
            cold,
            [heater("hk", hk), heater("rt", rt)],
            NOW + timedelta(seconds=seconds),
        )

    # A window opened and shut before the battery device has answered.
    start = {"hk": Sent(20, NOW - GRACE), "rt": Sent(20, NOW - GRACE)}
    seen = look(RoomControl(19, by_hand=20, sent=start), WINDOW_OPEN, 20, 20, 0)
    assert seen.send == {"hk": 7, "rt": 7}
    seen = look(seen.control, WINDOW_OPEN, 7, 20, 2)
    seen = look(seen.control, None, 7, 20, 9)
    # It still shows 20, but 7 is on its way to it: 20 has to follow.
    assert seen.send == {"hk": 20, "rt": 20}
    seen = look(seen.control, None, 20, 20, 12)
    for rt, seconds, send in ((7, 13, {"rt": 20}), (7, 15, {}), (20, 20, {})):
        seen = look(seen.control, None, 20, rt, seconds)
        assert (seen.set_point, seen.reason, seen.send) == (20, BY_HAND, send)
    # Everything has arrived: a real hand counts at once, whatever its value.
    seen = look(seen.control, None, 20, 7, 25)
    assert (seen.set_point, seen.send) == (7, {"hk": 7, "rt": 7})


def test_a_late_report_has_the_value_sent_again_at_once() -> None:
    def look(control: RoomControl, cold: str | None, shown: float, at: float) -> Step:
        when = NOW + timedelta(seconds=at)
        return step(control, cold, [heater("hk", shown)], when)

    control = RoomControl(20, sent={"hk": Sent(20, NOW - GRACE)})
    down = look(control, WINDOW_OPEN, 20, 0)
    back = look(down.control, None, 20, 3)
    assert back.send == {"hk": 20}
    # Dropped on the way, as it still showed 20: only the 7 has come in.
    late = look(back.control, None, 7, 6)
    assert (late.reason, late.send) == (TARGET, {"hk": 20})
    # Once: until it reports, it is not sent over and over.
    assert look(late.control, None, 7, 8).send == {}


def test_a_hand_turning_in_small_steps_counts() -> None:
    control = RoomControl(21, sent={"a": Sent(21, NOW - GRACE, shown=21)})
    for i, shown in enumerate((21.2, 21.4, 21.6, 21.8, 22.0)):
        at = NOW + timedelta(seconds=i)
        look = step(control, None, [heater("a", shown), heater("b", 21)], at)
        control = look.control
    assert look.reason == BY_HAND
    assert look.set_point == pytest.approx(21.8, abs=0.21)


def test_a_device_asleep_for_long_turns_nothing_down() -> None:
    control = RoomControl(20, sent={"rt": Sent(20, NOW - GRACE)})
    looks = ((0, WINDOW_OPEN, 20), (1, None, 20), (16, None, 20), (17, None, FROST))
    for minutes, cold, shown in looks:
        at = NOW + timedelta(minutes=minutes)
        look = step(control, cold, [heater("rt", shown)], at)
        control = look.control
    assert (look.reason, look.send) == (TARGET, {"rt": 20})


def test_a_device_that_never_answers_piles_nothing_up() -> None:
    control = RoomControl(21)
    for i in range(100):
        control = step(control, None, [heater("a", 18)], NOW + GRACE * i).control
    assert len(control.sent["a"].before) <= MOST_OVERTAKEN


def test_a_window_opened_twice_while_a_device_sleeps() -> None:
    control = RoomControl(20, sent={"rt": Sent(20, NOW - GRACE)})
    for i, cold in enumerate((WINDOW_OPEN, None, WINDOW_OPEN, None)):
        look = step(control, cold, [heater("rt", 20)], NOW + timedelta(seconds=i))
        assert look.send == {"rt": FROST if cold else 20}
        control = look.control
    for i, shown in enumerate((20, 7, 20, 7, 20)):
        at = NOW + timedelta(seconds=10 + i)
        look = step(control, None, [heater("rt", shown)], at)
        assert (look.set_point, look.reason) == (20, TARGET)
        assert look.send == ({"rt": 20} if shown == FROST else {})
        control = look.control


def test_a_hand_back_to_the_value_before_counts_once_the_new_one_arrived() -> None:
    first = step(RoomControl(19), None, [heater("a", 19)], NOW)
    up = step(replace(first.control, target=21), None, [heater("a", 19)], NOW)
    there = step(up.control, None, [heater("a", 21)], NOW + timedelta(seconds=5))
    back = step(there.control, None, [heater("a", 19)], NOW + timedelta(seconds=9))
    assert (back.set_point, back.reason) == (19, BY_HAND)


def test_a_room_without_a_target_is_not_steered() -> None:
    assert not RoomControl().steered
    assert not RoomControl(21, steering=False).steered
    with pytest.raises(ValueError, match="not steered"):
        step(RoomControl(), None, [], NOW)


def test_turned_up_while_down_the_room_is_heated_until_the_cold_has_stopped() -> None:
    down = step(RoomControl(21), WINDOW_OPEN, [heater("a", 21), heater("b", 21)], NOW)
    there = [heater("a", FROST), heater("b", FROST)]
    settled = step(down.control, WINDOW_OPEN, there, LATER)
    assert settled.despite is None
    turned = [heater("a", 23), heater("b", FROST)]
    up = step(settled.control, WINDOW_OPEN, turned, LATER)
    assert (up.set_point, up.reason, up.despite) == (23, BY_HAND, WINDOW_OPEN)
    assert up.send == {"b": 23}
    # A target coming after it holds as well: nobody is left in the cold.
    both = [heater("a", 23), heater("b", 23)]
    night = step(
        replace(up.control, target=18, by_hand=None), WINDOW_OPEN, both, LATER + GRACE
    )
    assert (night.set_point, night.despite) == (18, WINDOW_OPEN)
    # Shut once, the next opening turns the room down again.
    shut = step(up.control, None, both, LATER + GRACE)
    assert (shut.set_point, shut.despite) == (23, None)
    again = step(shut.control, WINDOW_OPEN, both, LATER + 2 * GRACE)
    assert (again.set_point, again.reason) == (FROST, WINDOW_OPEN)


def test_where_it_is_blocked_a_room_turned_up_in_the_cold_is_set_back() -> None:
    control = RoomControl(21, sent={"a": Sent(FROST, NOW)}, cold_since=NOW)
    turned = [heater("a", 23)]
    back = step(control, WINDOW_OPEN, turned, LATER, hand_in_cold=False)
    assert (back.set_point, back.despite, back.send) == (FROST, None, {"a": FROST})
    assert back.control.by_hand is None
    # Blocked while the room is heated: it goes down at once.
    heated = step(control, WINDOW_OPEN, turned, LATER)
    assert heated.despite == WINDOW_OPEN
    now = step(heated.control, WINDOW_OPEN, turned, LATER, hand_in_cold=False)
    assert now.send == {"a": FROST}


def test_a_thermostat_turning_itself_down_in_the_cold_heats_nothing() -> None:
    control = RoomControl(21, sent={"a": Sent(FROST, NOW)}, cold_since=NOW)
    result = step(control, WINDOW_OPEN, [heater("a", 5)], LATER)
    assert (result.set_point, result.despite) == (FROST, None)
    assert result.control.by_hand is None


def test_turned_back_down_in_the_cold_the_room_goes_down() -> None:
    heated = RoomControl(
        21, by_hand=23, cold_since=NOW, despite_cold=True, sent={"a": Sent(23, NOW)}
    )
    down = step(heated, WINDOW_OPEN, [heater("a", FROST)], LATER)
    assert (down.set_point, down.despite) == (FROST, None)
    assert down.control.by_hand is None


def test_only_a_window_reported_shut_ends_heating_in_the_cold() -> None:
    heated = RoomControl(
        21, by_hand=23, cold_since=NOW, despite_cold=True, sent={"a": Sent(23, NOW)}
    )
    there = [heater("a", 23)]
    # The contact drops out and comes back open.
    out = step(heated, None, there, LATER, still_open=True)
    back = step(out.control, WINDOW_OPEN, there, LATER)
    assert (out.set_point, back.set_point, back.despite) == (23, 23, WINDOW_OPEN)
    # Nor does a longer reaction time end it.
    slow = replace(back.control, reaction=1800)
    assert step(slow, WINDOW_OPEN, there, LATER).control.despite_cold
    shut = step(back.control, None, there, LATER)
    assert not shut.control.despite_cold


def flagged(set_point: float, window: bool, since: datetime = NOW) -> Heater:
    return Heater("a", set_point, 5, 30, window=window, window_since=since, switch="s")


def test_a_window_switch_is_on_while_the_room_is_down() -> None:
    start = RoomControl(19, sent={"a": Sent(19, NOW)})
    down = step(start, WINDOW_OPEN, [flagged(19, False)], LATER)
    assert (down.send, down.windows) == ({"a": FROST}, {"s": True})
    assert down.due == LATER + GRACE
    # The set point it takes itself is no hand, whichever is reported first.
    soon = LATER + timedelta(seconds=1)
    first = step(down.control, WINDOW_OPEN, [flagged(8, False)], soon)
    on = step(first.control, WINDOW_OPEN, [flagged(8, True, soon)], soon)
    assert (on.reason, on.despite, on.send, on.windows) == (WINDOW_OPEN, None, {}, {})
    # It is left alone with it.
    much = LATER + timedelta(hours=2)
    rest = step(on.control, WINDOW_OPEN, [flagged(8, True, soon)], much)
    assert (rest.send, rest.windows, rest.due) == ({}, {}, None)
    # Shut: the switch goes off, and the room's value is sent again.
    shut = step(rest.control, None, [flagged(8, True, soon)], much)
    assert (shut.send, shut.windows) == ({"a": 19}, {"s": False})
    # Still down once the switch is off: sent at once, not after the grace.
    off = much + timedelta(seconds=1)
    again = step(shut.control, None, [flagged(8, False, off)], off)
    assert again.send == {"a": 19}
    done = step(again.control, None, [flagged(19, False, off)], off)
    assert (done.send, done.windows, done.reason) == ({}, {}, TARGET)


def test_turned_up_the_window_switch_goes_off_and_the_thermostat_heats() -> None:
    lowered = RoomControl(
        19,
        cold_since=NOW,
        sent={"a": Sent(FROST, NOW, shown=8)},
        flags={"s": Flag(True, NOW, "a")},
    )
    up = step(lowered, WINDOW_OPEN, [flagged(21, True)], LATER)
    # Sent although it shows it: it does not heat before it is told again.
    assert (up.send, up.windows, up.despite) == ({"a": 21}, {"s": False}, WINDOW_OPEN)
    # Blocked, it is set back and stays told.
    back = step(lowered, WINDOW_OPEN, [flagged(21, True)], LATER, hand_in_cold=False)
    assert (back.send, back.windows) == ({"a": FROST}, {})


def test_a_window_opened_and_shut_at_once_leaves_no_thermostat_down() -> None:
    start = RoomControl(19, sent={"a": Sent(19, NOW)})
    down = step(start, WINDOW_OPEN, [flagged(19, False)], LATER)
    shut = step(down.control, None, [flagged(19, False)], LATER)
    # The switch it was sent may still arrive: it is turned off again.
    assert (shut.windows, shut.send) == ({"s": False}, {"a": 19})
    soon = LATER + timedelta(seconds=2)
    late = step(shut.control, None, [flagged(8, False)], soon)
    assert (late.reason, late.send) == (TARGET, {"a": 19})


def test_a_window_switch_not_answering_is_set_again() -> None:
    start = RoomControl(19, sent={"a": Sent(19, NOW)})
    down = step(start, WINDOW_OPEN, [flagged(19, False)], LATER)
    soon = step(down.control, WINDOW_OPEN, [flagged(FROST, False)], LATER)
    assert soon.windows == {}
    later = step(soon.control, WINDOW_OPEN, [flagged(FROST, False)], LATER + GRACE)
    assert later.windows == {"s": True}


def test_the_set_point_of_the_window_switch_is_no_hand_in_a_room_kept_cold() -> None:
    start = RoomControl(FROST, sent={"a": Sent(FROST, NOW)})
    down = step(start, WINDOW_OPEN, [flagged(FROST, False)], LATER)
    on = step(down.control, WINDOW_OPEN, [flagged(8, True, LATER)], LATER)
    assert (on.reason, on.control.by_hand, on.send) == (WINDOW_OPEN, None, {})


def test_a_window_switch_out_of_reach_does_not_hide_a_hand() -> None:
    control = RoomControl(
        19, sent={"a": Sent(19, NOW)}, flags={"s": Flag(True, NOW, "a")}
    )
    lost = Heater("a", 17, 5, 30, switch="s")
    assert step(control, None, [lost], LATER).control.by_hand == 17


def test_a_hand_back_to_the_value_from_before_the_window_opened_counts() -> None:
    # 21 was sent while it showed 21 already, so nothing ever reported it.
    control = RoomControl(
        19,
        by_hand=21,
        sent={"a": Sent(21, NOW, arrived=False, shown=21), "b": Sent(21, NOW)},
    )

    def look(control: RoomControl, a: float, b: float, seconds: int) -> Step:
        when = NOW + timedelta(seconds=seconds)
        return step(control, WINDOW_OPEN, [heater("a", a), heater("b", b)], when)

    down = look(control, 21, 21, 65)
    assert down.send == {"a": FROST, "b": FROST}
    there = look(down.control, FROST, FROST, 68)
    turned = look(there.control, 21, FROST, 110)
    assert (turned.reason, turned.set_point) == (BY_HAND, 21)
    assert turned.send == {"b": 21}
