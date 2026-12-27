"""What the panel talks to: read the house, save it, follow the result."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

import probatio
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from .const import DOMAIN, SIGNAL_RESULT
from .contents import async_follow_room
from .coordinator import BetterHomeManagementCoordinator
from .coverage import cover, measured_as
from .layout import solve
from .mesh import DEVICE_KEY, Mesh, Network, entities_of, mesh_to_dict, silent
from .mesh_log import STEPS
from .model import FACE_SCHEMA, Face, floor_from_dict, house_to_dict
from .parents import Parents, find_parents
from .rejoin import Choice
from .svg import clean_or_raise
from .zones import Result


@callback
def async_register(hass: HomeAssistant) -> None:
    """Register the commands; Home Assistant keeps them for its lifetime."""
    websocket_api.async_register_command(hass, ws_get)
    websocket_api.async_register_command(hass, ws_save)
    websocket_api.async_register_command(hass, ws_subscribe)
    websocket_api.async_register_command(hass, ws_subscribe_room)
    websocket_api.async_register_command(hass, ws_clean_svg)
    websocket_api.async_register_command(hass, ws_set_enabled)
    websocket_api.async_register_command(hass, ws_settle)
    websocket_api.async_register_command(hass, ws_mesh)
    websocket_api.async_register_command(hass, ws_mesh_signals)
    websocket_api.async_register_command(hass, ws_mesh_coverage)
    websocket_api.async_register_command(hass, ws_mesh_measure)
    websocket_api.async_register_command(hass, ws_mesh_rejoin)
    websocket_api.async_register_command(hass, ws_mesh_rejoin_stop)
    websocket_api.async_register_command(hass, ws_mesh_rejoin_go_on)


def _coordinator(hass: HomeAssistant) -> BetterHomeManagementCoordinator | None:
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    return entries[0].runtime_data if entries else None


def result_to_dict(result: Result) -> dict[str, Any]:
    """Turn the result into the JSON the panel reads."""
    return {
        "enabled": result.enabled,
        "affected": {
            area: {
                "source": cause.source,
                "kind": cause.kind.value,
                "doors": list(cause.doors),
                "areas": list(cause.areas),
            }
            for area, cause in result.affected.items()
        },
        "pending": {key: when.isoformat() for key, when in result.pending.items()},
        "closing": {key: when.isoformat() for key, when in result.closing.items()},
        "problems": [
            {"kind": str(p.kind), "object_id": p.object_id} for p in result.problems
        ],
        "looks": {key: str(look) for key, look in result.looks.items()},
        "temperatures": {
            area: {
                "value": t.value,
                "estimated": t.estimated,
                "heaters": list(t.heaters),
                "source": t.source,
            }
            for area, t in result.temperatures.items()
        },
        "thermostats": {
            entity_id: {"target": t.target, "heating": t.heating, "off": t.off}
            for entity_id, t in result.thermostats.items()
        },
        "radiators": dict(result.radiators),
        "covers": {entity_id: asdict(c) for entity_id, c in result.covers.items()},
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
    """Send the result now and after every change, until unsubscribed.

    Not bound to the coordinator: a room more or less reloads the entry, and
    the page goes on listening.
    """
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return

    def radio() -> dict[str, Any]:
        """Tell who joins anew, and by its version whether the mesh is another."""
        if (now := _coordinator(hass)) is None:
            return {}
        return {"rejoins": now.rejoins.to_dict(), "mesh": now.mesh.version}

    @callback
    def forward(result: Result) -> None:
        connection.send_message(
            websocket_api.event_message(msg["id"], result_to_dict(result) | radio())
        )

    connection.subscriptions[msg["id"]] = async_dispatcher_connect(
        hass, SIGNAL_RESULT, forward
    )
    connection.send_result(msg["id"])
    forward(coordinator.data)


@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/subscribe_room",
        probatio.Required("area_id"): str,
    }
)
@callback
def ws_subscribe_room(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Send what is in a room now and after every change, until unsubscribed."""
    if _coordinator(hass) is None:
        _not_loaded(connection, msg["id"])
        return
    connection.send_result(msg["id"])
    connection.subscriptions[msg["id"]] = async_follow_room(
        hass,
        lambda: _coordinator(hass),
        msg["area_id"],
        lambda contents: connection.send_message(
            websocket_api.event_message(msg["id"], contents)
        ),
    )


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


def _check_held(held: list[dict[str, Any]], walls: set[str]) -> None:
    """Refuse a held face on a wall the floor does not have."""
    if any(f["wall"] not in walls for f in held):
        raise probatio.Invalid("a held face is on a missing wall", path=["held"])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/settle",
        probatio.Required("floor"): dict,
        probatio.Optional("before"): dict,
        probatio.Optional("held", default=[]): [FACE_SCHEMA],
        probatio.Required("scale"): probatio.All(
            probatio.Coerce(float), probatio.Range(min=0, min_included=False)
        ),
    }
)
@callback
def ws_settle(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Settle a floor being edited: measured sizes hold, the rest gives way.

    The panel asks after each edit and draws what comes back; the rule lives
    here, in one place, not in the panel.
    """
    try:
        floor = floor_from_dict(msg["floor"])
        before = floor_from_dict(msg["before"]) if "before" in msg else None
        _check_held(msg["held"], {w.id for w in floor.walls})
    except probatio.Invalid as err:
        _send_refusal(
            connection,
            msg["id"],
            HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="invalid_floor",
                translation_placeholders={"detail": str(err)},
            ),
        )
        return
    held = tuple(Face(f["wall"], f["side"]) for f in msg["held"])  # checked above
    placed = solve(floor, msg["scale"], before, held)
    connection.send_result(
        msg["id"],
        {
            "walls": [
                {
                    "id": wid,
                    "line": [list(p) for p in line],
                    "thickness": thickness,
                    "state": str(placed.states[wid]),
                    "ref": placed.refs[wid],
                }
                for wid, (line, thickness) in placed.walls.items()
            ],
            "conflicts": sorted(placed.conflicts),
        },
    )


@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/mesh",
        probatio.Optional("refresh", default=False): bool,
    }
)
@websocket_api.async_response
async def ws_mesh(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Give the radio mesh; a refresh, which costs radio traffic, is for admins."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return
    if msg["refresh"] and not connection.user.is_admin:
        raise Unauthorized
    mesh = await coordinator.mesh.read(msg["refresh"])
    connection.send_result(msg["id"], await _shown(hass, coordinator, mesh))


def _not_kept(connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    connection.send_error(
        msg["id"],
        websocket_api.ERR_INVALID_FORMAT,
        f"{msg['network']} cannot be looked back {msg['days']} days",
    )


def _areas(hass: HomeAssistant, mesh: Mesh) -> dict[str, str | None]:
    registry = dr.async_get(hass)
    return {
        n.key: device.area_id
        for n in mesh.nodes
        if n.device_id and (device := registry.async_get(n.device_id))
    }


async def _parents(
    hass: HomeAssistant, coordinator: BetterHomeManagementCoordinator, mesh: Mesh
) -> Parents:
    areas = _areas(hass, mesh)
    # Learning from some hundred links takes a moment.
    return await hass.async_add_executor_job(
        find_parents, coordinator.house, mesh, silent(hass, mesh), areas
    )


async def _shown(
    hass: HomeAssistant, coordinator: BetterHomeManagementCoordinator, mesh: Mesh
) -> dict[str, Any]:
    parents = await _parents(hass, coordinator, mesh)
    better = {key: asdict(found) for key, found in parents.better.items()}
    return mesh_to_dict(mesh, silent(hass, mesh)) | {
        "days": coordinator.mesh_log.days,
        "better": better,
    }


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/mesh_measure",
        probatio.Required("key"): str,
    }
)
@websocket_api.async_response
async def ws_mesh_measure(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Measure one device of the mesh anew, and give the mesh with it."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return
    try:
        parents = await _parents(hass, coordinator, await coordinator.mesh.read())
        likely = parents.likely.get(msg["key"], [])
        await coordinator.mesh.measure(msg["key"], likely)
    except HomeAssistantError as err:
        _send_refusal(connection, msg["id"], err)
        return
    mesh = await coordinator.mesh.read()
    connection.send_result(msg["id"], await _shown(hass, coordinator, mesh))


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/mesh_rejoin",
        probatio.Required("key"): str,
    }
)
@websocket_api.async_response
async def ws_mesh_rejoin(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Get a battery device to a better parent.

    How it goes comes with the result everyone subscribed to.
    """
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return

    async def choose(key: str) -> Choice:
        parents = await _parents(hass, coordinator, await coordinator.mesh.read())
        aim = parents.aims.get(key)
        return Choice(
            aim.key if aim else None,
            parents.likely.get(key, []),
            aim.lqi if aim else None,
        )

    try:
        await coordinator.rejoins.start(msg["key"], choose)
    except HomeAssistantError as err:
        _send_refusal(connection, msg["id"], err)
        return
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/mesh_rejoin_go_on",
        probatio.Required("key"): str,
        probatio.Optional("skip", default=False): bool,
    }
)
@callback
def ws_mesh_rejoin_go_on(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Go on with a device that has its power again, or without having tried it."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return
    coordinator.rejoins.go_on(msg["key"], msg["skip"])
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/mesh_rejoin_stop",
        probatio.Required("key"): str,
    }
)
@websocket_api.async_response
async def ws_mesh_rejoin_stop(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Close joining again, and follow the device no longer."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return
    await coordinator.rejoins.stop(msg["key"])
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/mesh_signals",
        probatio.Required("network"): probatio.In([str(net) for net in STEPS]),
        probatio.Required("days"): int,
    }
)
@websocket_api.async_response
async def ws_mesh_signals(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Give how well the devices of a network received over the last days."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return
    network, days = Network(msg["network"]), msg["days"]
    if days not in STEPS[network]:
        _not_kept(connection, msg)
        return
    found = await coordinator.mesh_log.signals(network, days)
    # Which entities they are: also while the network itself cannot be read.
    devices = {
        key: key.removeprefix(DEVICE_KEY)
        for key in found["signals"]
        if key.startswith(DEVICE_KEY)
    }
    connection.send_result(msg["id"], found | {"entities": entities_of(hass, devices)})


@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/mesh_coverage",
        probatio.Required("network"): probatio.In([str(net) for net in STEPS]),
        probatio.Required("floor"): str,
        probatio.Optional("days", default=0): int,
        # Only the step of these days that begins then.
        probatio.Optional("start"): probatio.Any(int, float),
    }
)
@websocket_api.async_response
async def ws_mesh_coverage(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Give how well a battery device would be served anywhere on a floor."""
    if (coordinator := _coordinator(hass)) is None:
        _not_loaded(connection, msg["id"])
        return
    network, days = Network(msg["network"]), msg["days"]
    if days and days not in STEPS[network]:
        _not_kept(connection, msg)
        return
    mesh = await coordinator.mesh.read()
    gone = silent(hass, mesh)
    if days:
        then = await coordinator.mesh_log.past(network, days, msg.get("start"))
        # One that is silent now was not then.
        mesh, gone = measured_as(mesh, network, then), set()
    found = await hass.async_add_executor_job(
        cover,
        coordinator.house,
        msg["floor"],
        mesh,
        gone,
        _areas(hass, mesh),
        network,
    )
    connection.send_result(msg["id"], asdict(found) if found else None)
