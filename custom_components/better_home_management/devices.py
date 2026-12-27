"""One physical device, however many integrations registered it."""

from __future__ import annotations

from typing import cast

from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr


def _sharing(registry: dr.DeviceRegistry, device: dr.DeviceEntry) -> frozenset[str]:
    """Give the devices that share an identifier or a connection, itself included."""
    return frozenset(
        {
            device.id,
            *(
                d.id
                for d in registry.async_get_devices(
                    identifiers=device.identifiers, connections=device.connections
                )
            ),
        }
    )


def one_device(hass: HomeAssistant, device_id: str) -> frozenset[str]:
    """Give the ids under which a physical device is registered, this one included.

    Since 2026.10 Home Assistant keeps a device once per config entry, and only
    what identifies it says that these are one. A helper device may carry the
    identifiers of several; it joins none of them, or it would make them one.
    """
    registry = dr.async_get(hass)
    device = registry.async_get(device_id)
    # A child device has no identity to share, and before 2026.10 there is one
    # entry for all.
    if not isinstance(device, dr.DeviceEntry) or not hasattr(
        registry, "async_get_devices"
    ):
        return frozenset({device_id})
    sharing = _sharing(registry, device)
    return frozenset(
        i
        for i in sharing
        if i == device_id
        or _sharing(registry, cast("dr.DeviceEntry", registry.async_get(i))) == sharing
    )
