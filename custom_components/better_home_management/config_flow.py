"""Config flow: there is nothing to ask, only to confirm."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import DOMAIN


class BetterHomeManagementConfigFlow(ConfigFlow, domain=DOMAIN):
    """Add the integration once; the house is drawn in the panel."""

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Confirm, then create the single entry."""
        # single_config_entry in the manifest already stops a second flow;
        # this covers a flow that was opened before the first one finished.
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        if user_input is not None:
            return self.async_create_entry(title="Better Home Management", data={})
        return self.async_show_form(step_id="user")
