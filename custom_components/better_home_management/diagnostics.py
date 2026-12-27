"""Diagnostics: the house and the current result.

Area ids, entity ids and the plan describe someone's home. A diagnostics file
ends up in public issue trackers, so ids are replaced by stable placeholders
and the plan itself is left out; the shape of the configuration stays
readable.
"""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant

from . import BetterHomeManagementConfigEntry
from .model import house_to_dict
from .websocket import result_to_dict


class _Pseudonyms:
    """Replace each distinct id with a placeholder, the same one every time."""

    def __init__(self) -> None:
        self._seen: dict[str, str] = {}

    def __call__(self, value: str | None) -> str | None:
        if value is None:
            return None
        return self._seen.setdefault(value, f"id_{len(self._seen) + 1}")


def _anonymise(value: Any, alias: _Pseudonyms) -> Any:
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for key, item in value.items():
            if key in ("svg", "point", "line"):
                out[key] = None if item is None else "**REDACTED**"
            elif key in (
                "area_id",
                "entity_id",
                "temperature_entity_id",
                "window_entity_id",
                "outer_cover",
                "inner_cover",
                "source",
                "object_id",
                "stair",
                "id",
                "floor_id",
                "favorite_floor",
            ):
                out[key] = alias(item)
            elif key in ("areas", "doors", "heaters") and all(
                isinstance(i, str) for i in item
            ):
                out[key] = [alias(i) for i in item]
            elif key == "between":
                out[key] = [[alias(i) for i in pair] for pair in item]
            elif key == "radiators" and isinstance(item, dict):
                # Radiator id -> thermostat entity id: both are names from the house.
                out[key] = {alias(k): alias(v) for k, v in item.items()}
            elif key in (
                "affected",
                "pending",
                "looks",
                "temperatures",
                "thermostats",
                "covers",
            ):
                out[key] = {alias(k): _anonymise(v, alias) for k, v in item.items()}
            else:
                out[key] = _anonymise(item, alias)
        return out
    if isinstance(value, list):
        return [_anonymise(item, alias) for item in value]
    return value


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: BetterHomeManagementConfigEntry
) -> dict[str, Any]:
    """Return diagnostics for the entry."""
    coordinator = entry.runtime_data
    alias = _Pseudonyms()
    return {
        "house": _anonymise(house_to_dict(coordinator.house), alias),
        "result": _anonymise(result_to_dict(coordinator.data), alias),
    }
