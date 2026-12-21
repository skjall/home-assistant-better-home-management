# Better Home Heating

Which rooms cool down when a window is open - and through which doors the cold
gets there. Draw your floor plan in the Better Home Heating panel (or load an
existing SVG), mark the doors and windows, and every room gets a binary sensor
that your heating can react to.

<!-- Every heading below is required by a docs-* rule in the quality scale and
     is checked on each commit. -->

## Supported devices

Any contact sensor Home Assistant knows as a `binary_sensor` with the device
class `door`, `window`, `opening` or `garage_door`. The integration talks to no
device itself; it reads the states Home Assistant already has.

## What you get

- **A panel in the sidebar** with your floor plan, live: open windows, open
  and closed doors, the rooms the cold reaches, and the way it takes.
- **One binary sensor per room** (device class `cold`), on while cold from an
  open window reaches the room. Attributes: `source` (the window's entity),
  `path` (the areas the cold passed), `doors` (the door contacts it passed).
  Each sensor sits on a small device in the room's area, so
  `area_entities('<area>')` finds it.
- **A switch "Active"**: off, and no room counts as affected, whatever is
  open.

### How the plan shows it

The normal state is grey - colour only marks what deviates. An open window
that lets cold in is the one strongly coloured element, thick and with an
icon. Rooms the cold reaches are tinted *and* hatched, so the state never
depends on colour alone. Arrows across the doors show the way the cold takes;
tap a room and everything not on its way fades. A contact that cannot report
is dashed, a missing one is marked with a warning sign at the spot. A door
or window without a contact is dotted.
Animations stop when the system asks for reduced motion.

## Installation

Through [HACS](https://hacs.xyz): add this repository as a custom repository
of type *Integration*, install **Better Home Heating**, and restart Home Assistant.

Manually: copy `custom_components/better_home_heating/` into your configuration
directory and restart.

## Setup

Settings → Devices & services → Add integration → **Better Home Heating**. There is
nothing to fill in. Then open **Better Home Heating** in the sidebar and press the
pencil (administrators only).

## Configuration

Everything is configured in the panel:

| Tool | What it does |
|---|---|
| Room (rectangle / polygon) | Draws a room and binds it to a Home Assistant area. Corners snap to the grid and to the corners of other rooms, so shared walls line up. |
| Load SVG floor plan | Uses an existing drawing instead. Its shapes become the rooms: tap one and pick the area. The file is cleaned first - scripts, links and embedded documents are removed. |
| Interior door | Drawn on a shared wall; the two rooms are filled in from the plan. Pick its contact. A door without a contact counts as closed: the cold never passes it. |
| Window / exterior door | Drawn on an outer wall. Pick its contact; without one it never lets cold in. *Counts after* delays it - useful for a front door someone only walks through. |
| Add floor | Adds another floor with its own plan, drawn or loaded as SVG. With more than one floor, a selector next to the title switches between them, and each floor can be bound to a Home Assistant floor - it then carries that floor's name, and its areas are the ones offered for its rooms. Doors take areas of every floor, so a stair door can join two floors. A house with one floor shows no selector. |

Undo and redo work with the buttons and Ctrl+Z / Ctrl+Shift+Z. Nothing is
stored until you press Save.

## How data is fetched

Nothing is polled. The integration listens to the contacts on the plan and
recalculates the moment one changes; a delayed opening is re-evaluated exactly
when its delay runs out.

## Use cases

- Drop the heating to frost protection in every room the cold reaches, not
  only in the room with the open window.
- See at a glance why a room is cold: tap it, and the way from the open window
  through the open doors lights up.

## Examples

Keep a room's heating down while cold comes in, in a template condition:

```yaml
condition: template
value_template: >
  {{ integration_entities('better_home_heating')
     | select('in', area_entities('bathroom'))
     | select('match', 'binary_sensor\.')
     | select('is_state', 'on') | list | count > 0 }}
```

## Notes and limitations

- An area is placed on one floor only. A door counts the same whichever
  floors its two rooms are on: a stair door carries the cold only while its
  contact reports open.
- The plan does not zoom or pan yet; it scales to the window.
- Only a contact that reports open counts as open. A door or window whose
  state is not known - no contact, or a contact that is unknown or
  unavailable - counts as closed, so the cold never passes it. A doorway
  without a door therefore needs a contact to carry the cold.
- The integration decides *which rooms are affected*. What the heating does
  about it is up to your automations.

## Troubleshooting

- **A door or window is dashed:** its contact is unavailable or unknown; it
  counts as closed until it reports again.
- **A warning sign on the plan, and a number next to it in the header:** a
  contact or area no longer exists (renamed or deleted). Tap the number to go
  through them, then pick the new one in the editor.
- **The panel is not in the sidebar:** it appears once the integration is set
  up; reload the browser after an update.

## Removal

Settings → Devices & services → **Better Home Heating** → delete the entry. The panel
disappears with it; the stored floor plan is removed by Home Assistant.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). The gates come from
[ha-integration-standards](https://github.com/skjall/ha-integration-standards).
