"""How far a thermostat's own reading is off, as an offset to write to it.

Pure, like heating.py. A thermostat measures next to the radiator; a room
sensor measures the room. The offset makes the thermostat read what the room
reads, so it regulates on the room.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Offset:
    """The offset to write, or None when it should stay as it is."""

    value: float | None
    # Why nothing is written although the reading is off.
    paused_by_heat_source: bool = False


def offset(
    room_temperature: float,
    shown: float,
    current: float,
    *,
    limit: float,
    entity_min: float | None,
    entity_max: float | None,
    step: float,
    heat_source_active: bool,
) -> Offset:
    """Work out the new offset for one thermostat.

    shown is what the thermostat shows, its own reading plus the current
    offset. The result stays within limit and within what the offset entity
    takes - a value outside it is refused, and the next thermostat would never
    be calibrated. Changes smaller than step are left alone.
    """
    raw = round(shown - current, 1)
    upper = min(limit, entity_max if entity_max is not None else limit)
    lower = max(-limit, entity_min if entity_min is not None else -limit)
    wanted = round(min(upper, max(lower, room_temperature - raw)), 1)
    if abs(wanted - current) < step:
        return Offset(None)
    if heat_source_active:
        return Offset(None, paused_by_heat_source=True)
    return Offset(wanted)
