"""The sidebar panel: the plan, live, and the editor for it."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant

from .const import (
    AXIS_TOLERANCE,
    DEFAULT_CLOSE_DELAY,
    DEFAULT_OPEN_DELAY,
    DOMAIN,
    MAX_DELAY_SECONDS,
    MAX_DOOR_ANGLE,
    MAX_KNEE_METRES,
    MAX_LOCKS,
    MAX_SKYLIGHT_METRES,
    MAX_SLOPE_ANGLE,
    MAX_STAIR_METRES,
    MAX_WALL_METRES,
    MEASURE_TOLERANCE,
    MIN_STAIR_METRES,
    PANEL_ELEMENT,
    PANEL_ICON,
    PANEL_URL,
    STATIC_URL,
)
from .model import OUTSIDE

FRONTEND = Path(__file__).parent / "frontend"
# The panel's own words; Home Assistant offers custom panels no localize().
I18N = FRONTEND / "i18n"


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


async def async_serve_files(hass: HomeAssistant) -> None:
    """Serve the panel's files.

    Once per Home Assistant run: a route cannot be registered twice, and the
    entry may be reloaded many times.
    """
    await hass.http.async_register_static_paths(
        [StaticPathConfig(STATIC_URL, str(FRONTEND), cache_headers=False)]
    )


def _frontend_hash() -> str:
    """Fingerprint the panel's files, so any change reaches the browser.

    The manifest version only moves on a release; a changed file under the
    same version would stay in the app's cache.
    """
    digest = hashlib.sha256()
    for path in sorted(FRONTEND.rglob("*")):
        if path.is_file():
            digest.update(path.name.encode())
            digest.update(path.read_bytes())
    return digest.hexdigest()[:12]


async def async_register(hass: HomeAssistant) -> None:
    """Put the panel in the sidebar, unless it stayed there over a reload."""
    if PANEL_URL in hass.data.get(frontend.DATA_PANELS, {}):
        return
    fingerprint = await hass.async_add_executor_job(_frontend_hash)
    language = hass.config.language.split("-")[0]
    file = I18N / f"{language}.json"
    if not await hass.async_add_executor_job(file.exists):
        file = I18N / "en.json"
    strings = json.loads(await hass.async_add_executor_job(_read_text, file))

    await panel_custom.async_register_panel(
        hass,
        webcomponent_name=PANEL_ELEMENT,
        frontend_url_path=PANEL_URL,
        # The sidebar title is fixed when the panel is registered; it follows
        # the language the instance is set to.
        sidebar_title=strings["title"],
        sidebar_icon=PANEL_ICON,
        # The fingerprint busts the service worker's cache after any change.
        module_url=f"{STATIC_URL}/panel.js?v={fingerprint}",
        embed_iframe=False,
        require_admin=False,
        config={
            "domain": DOMAIN,
            "static": STATIC_URL,
            "version": fingerprint,
            # Limits the panel's inputs enforce, from where the backend holds them.
            "max_delay": MAX_DELAY_SECONDS,
            "max_skylight": MAX_SKYLIGHT_METRES,
            "open_delay": DEFAULT_OPEN_DELAY,
            "close_delay": DEFAULT_CLOSE_DELAY,
            "max_wall": MAX_WALL_METRES,
            "min_stair": MIN_STAIR_METRES,
            "outside": OUTSIDE,
            "max_stair": MAX_STAIR_METRES,
            "max_locks": MAX_LOCKS,
            "max_door_angle": MAX_DOOR_ANGLE,
            "max_knee": MAX_KNEE_METRES,
            "max_slope_angle": MAX_SLOPE_ANGLE,
            # When a measured size still holds, and which walls take part.
            "measure_tolerance": MEASURE_TOLERANCE,
            "axis_tolerance": AXIS_TOLERANCE,
        },
    )


def async_unregister(hass: HomeAssistant) -> None:
    """Take the panel out of the sidebar again."""
    frontend.async_remove_panel(hass, PANEL_URL)
