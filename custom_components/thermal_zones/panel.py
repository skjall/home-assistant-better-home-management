"""The sidebar panel: the plan, live, and the editor for it."""

from __future__ import annotations

import json
from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant

from .const import (
    MAX_DELAY_SECONDS,
    PANEL_ELEMENT,
    PANEL_ICON,
    PANEL_URL,
    STATIC_URL,
)

FRONTEND = Path(__file__).parent / "frontend"
MANIFEST = Path(__file__).parent / "manifest.json"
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


async def async_register(hass: HomeAssistant) -> None:
    """Put the panel in the sidebar."""
    manifest = json.loads(await hass.async_add_executor_job(_read_text, MANIFEST))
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
        # The version busts the service worker's cache after an update.
        module_url=f"{STATIC_URL}/panel.js?v={manifest['version']}",
        embed_iframe=False,
        require_admin=False,
        config={
            "static": STATIC_URL,
            "version": manifest["version"],
            # Limits the panel's inputs enforce, from where the backend holds them.
            "max_delay": MAX_DELAY_SECONDS,
        },
    )


def async_unregister(hass: HomeAssistant) -> None:
    """Take the panel out of the sidebar again."""
    frontend.async_remove_panel(hass, PANEL_URL)
