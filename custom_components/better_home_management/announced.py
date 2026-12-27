"""What border routers say of themselves on the local network.

A Thread border router names its model to the mesh, and all of one maker have
the same. On the network it announces its radio address with the name its owner
gave it; one that plays, such as a HomePod, also the address Home Assistant
knows it by.
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass
from typing import Final

from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr

BORDER_ROUTERS: Final = "_meshcop._udp.local."
PLAYERS: Final = "_airplay._tcp.local."
# How long one that is announced is waited for.
WAIT_MS: Final = 2000
# What some append to keep two of a kind apart, from their radio address.
_TAIL = re.compile(r"\s*#[0-9A-Fa-f]{4}$")


@dataclass(frozen=True, slots=True)
class BorderRouter:
    """A border router by its radio address, in upper case."""

    address: str
    name: str
    # The network address of the device it is part of, where that is known.
    mac: str | None = None


async def border_routers(hass: HomeAssistant) -> dict[str, BorderRouter]:
    """Give the border routers announced now, by their radio address."""
    from homeassistant.components import zeroconf as ha_zeroconf
    from zeroconf.asyncio import AsyncServiceInfo
    from zeroconf.const import _CLASS_IN, _TYPE_PTR

    zc = (await ha_zeroconf.async_get_async_instance(hass)).zeroconf

    async def announced(kind: str) -> list[AsyncServiceInfo]:
        infos = [
            AsyncServiceInfo(kind, alias)
            for record in zc.cache.async_all_by_details(kind, _TYPE_PTR, _CLASS_IN)
            if (alias := getattr(record, "alias", None))
        ]
        there = await asyncio.gather(*(i.async_request(zc, WAIT_MS) for i in infos))
        return [info for info, found in zip(infos, there, strict=True) if found]

    routers, players = await asyncio.gather(
        announced(BORDER_ROUTERS), announced(PLAYERS)
    )
    macs = {
        p.server: raw.decode(errors="replace")
        for p in players
        if (raw := p.properties.get(b"deviceid"))
    }
    return {
        address.hex().upper(): BorderRouter(
            address.hex().upper(),
            _TAIL.sub("", r.name.removesuffix(f".{BORDER_ROUTERS}")),
            macs.get(r.server),
        )
        for r in routers
        if (address := r.properties.get(b"xa"))
    }


def device_of(hass: HomeAssistant, router: BorderRouter) -> dr.DeviceEntry | None:
    """Give the device a border router is part of, before others one in a room."""
    if router.mac is None:
        return None
    registry = dr.async_get(hass)
    known = {(dr.CONNECTION_NETWORK_MAC, dr.format_mac(router.mac))}
    # Before 2026.10 there is one entry for a device, and only this lookup.
    if not hasattr(registry, "async_get_devices"):  # pragma: no cover
        return registry.async_get_device(connections=known)
    return max(
        registry.async_get_devices(connections=known),
        key=lambda d: d.area_id is not None,
        default=None,
    )
