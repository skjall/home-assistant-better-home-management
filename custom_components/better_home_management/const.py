"""Constants of the integration."""

from typing import Final

DOMAIN: Final = "better_home_management"

STORAGE_KEY: Final = DOMAIN
# Where the integration kept its house while it was called Better Home
# Heating; taken over once, on the first start under the new name.
LEGACY_STORAGE_KEY: Final = "better_home_heating"
# 2: the house has floors, each with its own plan (1: one plan per house).
# Sent with every new result; outlives a reload of the entry, as pages do.
SIGNAL_RESULT: Final = f"{DOMAIN}_result"
STORAGE_VERSION: Final = 4

PANEL_URL: Final = "better-home-management"
PANEL_ELEMENT: Final = "better-home-management-panel"
PANEL_ICON: Final = "mdi:floor-plan"
STATIC_URL: Final = "/better_home_management_static"

# The largest floor plan the panel may store. A drawn plan is a few kilobytes;
# an exported architect's SVG can be large, but beyond this it almost always
# carries embedded raster data that the panel would render slowly anyway.
MAX_SVG_BYTES: Final = 2_000_000

# How long an opening must stay open before it counts, and how long it goes on
# counting once it is shut. One opened for a moment cools nothing down.
MAX_DELAY_SECONDS: Final = 3600
DEFAULT_OPEN_DELAY: Final = 10
DEFAULT_CLOSE_DELAY: Final = 0
# What a room's target and frost protection take, in °C, and in what steps.
MIN_ROOM_TEMPERATURE: Final = 5.0
MAX_ROOM_TEMPERATURE: Final = 30.0
ROOM_TEMPERATURE_STEP: Final = 0.5
# Thickest wall the plan takes, in metres.
MAX_WALL_METRES: Final = 2.0

# A measured size missed by more than this (metres) no longer holds: a move
# that would do it is refused, a fit that does it is a contradiction.
MEASURE_TOLERANCE: Final = 0.005
# A wall whose ends differ by less than this share of a plan unit (a
# hundredth of the plan's longer side) runs along an axis: only such walls
# take part in measured sizes.
AXIS_TOLERANCE: Final = 0.05
# Narrowest and widest flight of stairs the plan takes, in metres.
MIN_STAIR_METRES: Final = 0.1
MAX_STAIR_METRES: Final = 5.0
# Widest a door leaf opens, in degrees: flat against the wall.
MAX_DOOR_ANGLE: Final = 180
# The longest side of a roof window.
MAX_SKYLIGHT_METRES: Final = 10.0

# A sloping ceiling: how high it may start at its wall (metres), and how
# steep it may rise (degrees). At 90 degrees it would be a wall.
MAX_KNEE_METRES: Final = 5.0
MAX_SLOPE_ANGLE: Final = 89
# Of left gap, width and right gap of a wall object, how many can be locked:
# the third always follows from the wall.
MAX_LOCKS: Final = 2

# Plan units for a metre, where a plan drawn here has no scale of its own; the
# panel draws by the same.
DEFAULT_SCALE: Final = 50.0
