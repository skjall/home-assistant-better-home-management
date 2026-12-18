"""What the panel talks to: read the house, save it, follow the result."""

from __future__ import annotations

from typing import Any

import probatio
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError

from .const import DOMAIN
from .coordinator import BetterHomeHeatingCoordinator
from .model import house_to_dict
from .svg import clean_or_raise
from .zones import Result


@callback
def async_register(hass: HomeAssistant) -> None:
    """Register the commands; Home Assistant keeps them for its lifetime."""
    websocket_api.async_register_command(hass, ws_get)
    websocket_api.async_register_command(hass, ws_save)
    websocket_api.async_register_command(hass, ws_subscribe)
    websocket_api.async_register_command(hass, ws_clean_svg)
    websocket_api.async_register_command(hass, ws_set_enabled)


def _coordinator(hass: HomeAssistant) -> BetterHomeHeatingCoordinator | None:
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    return entries[0].runtime_data if entries else None


def result_to_dict(result: Result) -> dict[str, Any]:
    """Turn the result into the JSON the panel reads."""
    return {
        "enabled": result.enabled,
        "affected": {
            area: {
                "source": cause.source,
                "doors": list(cause.doors),
                "areas": list(cause.areas),
            }
            for area, cause in result.affected.items()
        },
        "pending": {key: when.isoformat() for key, when in result.pending.items()},
        "problems": [
            {"kind": str(p.kind), "object_id": p.object_id} for p in result.problems
        ],
        "looks": {key: str(look) for key, look in result.looks.items()},
        "temperatures": {
            area: {
                "value": t.value,
                "estimated": t.estimated,
                "heaters": list(t.heaters),
            }
            for area, t in result.temperatures.items()
        },
        "thermostats": {
            entity_id: {"target": t.target, "heating": t.heating, "off": t.off}
            for entity_id, t in result.thermostats.items()
        },
        "radiators": dict(result.radiators),
    }


def _not_loaded(connection: websocket_api.ActiveConnection, msg_id: int) -> None:
    connection.send_error(msg_id, "not_loaded", "The integration is not set up.")


def _send_refusal(
    connection: websocket_api.ActiveConnection, msg_id: int, err: HomeAssistantError
) -> None:
    """Report a refused command with its translated message and its key."""
    connection.send_error(
        msg_id,
        err.translation_key or "invalid_house",
        str(err),
        translation_key=err.translation_key,
        translation_domain=DOMAIN,
        translation_placeholders=err.translation_placeholders,
    )


@websocket_api.websocket_command({probatio.Required("type"): f"{DOMAIN}/get"})
@callback
def ws_get(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Return the house as stored."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return
    connection.send_result(msg["id"], house_to_dict(coordinator.house))


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/save",
        probatio.Required("house"): dict,
    }
)
@websocket_api.async_response
async def ws_save(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Store the house the panel sends; only an administrator may."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return
    try:
        house = await coordinator.async_save(msg["house"])
    except HomeAssistantError as err:
        _send_refusal(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], house_to_dict(house))


@websocket_api.websocket_command({probatio.Required("type"): f"{DOMAIN}/subscribe"})
@callback
def ws_subscribe(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Send the result now and after every change, until unsubscribed."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return

    @callback
    def forward() -> None:
        connection.send_message(
            websocket_api.event_message(msg["id"], result_to_dict(coordinator.data))
        )

    connection.subscriptions[msg["id"]] = coordinator.async_add_listener(forward)
    connection.send_result(msg["id"])
    forward()


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/clean_svg",
        probatio.Required("svg"): str,
    }
)
@callback
def ws_clean_svg(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Clean an uploaded plan before the panel shows it.

    The panel must not insert a file it has not had cleaned: the same rule as
    for storing, from the same function, so preview and stored plan agree.
    """
    try:
        cleaned = clean_or_raise(msg["svg"])
    except HomeAssistantError as err:
        _send_refusal(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], {"svg": cleaned})


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/set_enabled",
        probatio.Required("enabled"): bool,
    }
)
@websocket_api.async_response
async def ws_set_enabled(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Do what the switch entity does, for the panel."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return
    await coordinator.async_set_enabled(msg["enabled"])
    connection.send_result(msg["id"])
