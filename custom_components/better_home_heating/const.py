"""Constants of the integration."""

from typing import Final

DOMAIN: Final = "better_home_heating"

STORAGE_KEY: Final = DOMAIN
# 2: the house has floors, each with its own plan (1: one plan per house).
STORAGE_VERSION: Final = 2

PANEL_URL: Final = "better-home-heating"
PANEL_ELEMENT: Final = "better-home-heating-panel"
PANEL_ICON: Final = "mdi:home-thermometer-outline"
STATIC_URL: Final = "/better_home_heating_static"

# The largest floor plan the panel may store. A drawn plan is a few kilobytes;
# an exported architect's SVG can be large, but beyond this it almost always
# carries embedded raster data that the panel would render slowly anyway.
MAX_SVG_BYTES: Final = 2_000_000

# How long an opening must stay open before it counts, when the user asks for
# a delay. A front door that someone walks through cools nothing down.
MAX_DELAY_SECONDS: Final = 3600
# Thickest wall the plan takes, in metres.
MAX_WALL_METRES: Final = 2.0
# Of left gap, width and right gap of a wall object, how many can be locked:
# the third always follows from the wall.
MAX_LOCKS: Final = 2
