"""What can be fetched from outside, with a Home Assistant access token."""

from __future__ import annotations

from datetime import datetime, timedelta
from http import HTTPStatus

from aiohttp import web
from homeassistant.components.http import KEY_HASS, HomeAssistantView
from homeassistant.core import HomeAssistant, callback
from homeassistant.util import dt as dt_util

from .const import DOMAIN

# What is given when no start is asked for.
LATELY = timedelta(days=1)


@callback
def async_register(hass: HomeAssistant) -> None:
    """Register the views; they live as long as Home Assistant."""
    hass.http.register_view(MeshRecordView())


def _time(text: str) -> datetime | None:
    try:
        return dt_util.parse_datetime(text)
    except ValueError:
        # Written as one, but there is no such day.
        return None


class MeshRecordView(HomeAssistantView):
    """How good the links of the radio mesh were, from `start` to `end`."""

    url = f"/api/{DOMAIN}/mesh_record"
    name = f"api:{DOMAIN}:mesh_record"

    async def get(self, request: web.Request) -> web.Response:
        """Give the record; both times are ISO 8601, by default the last day."""
        entries = request.app[KEY_HASS].config_entries.async_loaded_entries(DOMAIN)
        if not entries:
            return self.json_message(
                "Better Home Management is not loaded", HTTPStatus.SERVICE_UNAVAILABLE
            )
        times = {}
        for name in ("start", "end"):
            if (text := request.query.get(name)) is None:
                continue
            if (time := _time(text)) is None:
                return self.json_message(
                    f"{name} is no ISO 8601 time: {text}", HTTPStatus.BAD_REQUEST
                )
            times[name] = dt_util.as_utc(time)
        end = times.get("end", dt_util.utcnow())
        start = times.get("start", end - LATELY)
        log = entries[0].runtime_data.mesh_log
        return self.json({"entries": await log.read(start, end)})
