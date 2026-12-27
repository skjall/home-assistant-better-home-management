"""When a radiator's thermostat is told what its room measures.

Pure, like control.py. A thermostat on a radiator measures next to the heat
and takes the room for warmer than it is. Some can be told what a sensor in the
room measures, and then regulate on that; they want to hear it again and
again, and go back to their own sensor when it stops.

That a value was sent does not say it was taken: the thermostat shows it as
its own current temperature once it was.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Final

# Thermostats go back to their own sensor after half an hour without a value.
REPEAT: Final = timedelta(minutes=10)
# One not taken is sent again sooner.
AGAIN: Final = timedelta(minutes=5)
# Not taken for as long as this, somebody should look at it.
REFUSED: Final = timedelta(minutes=30)
# As close to it, the thermostat shows what it was told, rounded its own way.
TAKEN: Final = 0.25


@dataclass(frozen=True, slots=True)
class Told:
    """What a thermostat was last told, when, and since when it shows another."""

    value: float
    at: datetime
    unheard_since: datetime | None = None


@dataclass(frozen=True, slots=True)
class Tell:
    """One look at a thermostat: what is kept, whether to send it, when next."""

    told: Told
    send: bool
    due: datetime
    refused: bool


def tell(
    last: Told | None,
    room: float,
    shown: float | None,
    now: datetime,
    *,
    minimum: float,
    maximum: float,
) -> Tell:
    """Work out what a thermostat is told of the temperature of its room.

    `shown` is what it gives as its own current temperature.
    """
    # As measured. The step a number gives is for setting it by hand; the
    # thermostat takes what lies between.
    value = min(max(round(room, 1), minimum), maximum)
    taken = _shows(shown, value)
    # Just told another value, it still shows the one before.
    before = last is not None and _shows(shown, last.value)
    since = None if taken or before else (last and last.unheard_since) or now
    wait = REPEAT if taken else AGAIN
    send = last is None or last.value != value or now - last.at >= wait
    at = now if send or last is None else last.at
    return Tell(
        Told(value, at, since),
        send,
        at + wait,
        since is not None and now - since >= REFUSED,
    )


def _shows(shown: float | None, value: float) -> bool:
    return shown is not None and abs(shown - value) <= TAKEN
