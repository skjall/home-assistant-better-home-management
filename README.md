# Better Home Management

Which rooms cool down when a window is open - and through which doors the cold
gets there. Draw your floor plan in the Better Home Management panel (or load an
existing SVG), mark the doors and windows, and every room gets a binary sensor
that your heating can react to.

It can also set the thermostats for you: give a room a target temperature, from
an automation or by hand, and every thermostat of the room is set to it, and
down while cold comes in. A room without a target is left alone. See
[Setting a room from outside](#setting-a-room-from-outside).

And it lays your Thread and Zigbee networks over the same plan: who is connected
through whom, how good each link is, and where in the house a battery device
would be well served. See [Radio mesh](#radio-mesh).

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
  open window, a cold room or outside reaches the room. Attributes: `source`
  (the window's entity, or that of the door to outside the cold came in
  through), `cold_room` (the area of the cold room, when the cold comes from
  one), `path` (the areas the cold passed), `doors` (the door contacts it
  passed).
  Each sensor sits on a small device in the room's area, so
  `area_entities('<area>')` finds it.
- **One sensor per room, "Set point"**: the temperature Better Home Management
  sets the room's thermostats to, unknown while it does not set the
  room. Attributes: `reason` (`target`, `window_open`, `cold_through_doors`,
  `by_hand`) and `target` (the target the room was given).
- **Per room, settings on the room's device** - see *Setting a room from
  outside*: *Target temperature*, *Frost protection*, *Reaction time* and a
  switch *Steering*.
- **A switch "Active"**: off, and no room counts as affected, whatever is
  open, and no thermostat is set.

- **A card for every room**: tap a room, and what is in it is listed by kind -
  lights, outlets, windows, heating, locks, detectors and whatever else Home
  Assistant has in that area, or the plan puts there. What is on, open or
  raising an alarm comes first. Lights and outlets are switched on the card;
  anything else opens its dialog. Above the list are temperature and humidity
  (the area's humidity sensor, else its room thermostat's), an open window and
  the way the cold came; below it, the rooms next door.

### How the plan shows it

The normal state is grey - colour only marks what deviates. An open window
that lets cold in is the one strongly coloured element, thick and with an
icon. Rooms the cold reaches are tinted *and* hatched, so the state never
depends on colour alone. Arrows across the doors show the way the cold takes;
tap a room and everything not on its way fades. A contact that cannot report
is dashed, a missing one is marked with a warning sign at the spot. A door
or window without a contact is dotted; while editing, a door without a
contact is drawn as on a floor plan, its leaf open at its angle on its hinge.
Animations stop when the system asks for reduced motion.

The plan zooms with the mouse wheel or two fingers; zoomed in, dragging moves
it - while editing, too, from a room or an empty spot - and the button in its
corner shows the whole plan again.

## Installation

Through [HACS](https://hacs.xyz): add this repository as a custom repository
of type *Integration*, install **Better Home Management**, and restart Home Assistant.

Manually: copy `custom_components/better_home_management/` into your configuration
directory and restart.

## Setup

Settings → Devices & services → Add integration → **Better Home Management**. There is
nothing to fill in. Then open **Better Home Management** in the sidebar and press the
pencil (administrators only).

## Configuration

Everything is configured in the panel. While editing, the tools sit at the top
of the card beside the plan (above the plan on a phone), with the name of the
one in use under them. An object moves only once it is selected: the first
press on it selects it, so nothing is moved by accident. Escape steps back: it
cancels what is being drawn, then the selection, then goes back to *Select*.

Beside the plan the card shows what is going on: where cold comes in and which
rooms it reaches, the units, and the switch that turns the integration on and
off. A cold room that reaches no other room is left out, as it is always cold.
What the backend marks - a sensor offline or missing, an area unknown - is
marked on the plan, as big as what it marks, counted in the header, and named
in the card of the object. Tapping the number lists all of it, the most
pressing first - what heats with a window open, then what is missing, then what
is offline - and in that by unit and room; a tap on one goes to it. The legend
is behind its own button there.
A button in the header folds the card away and back, so a small screen
gives the plan the room; while editing, the tools then sit above the plan.
Each device remembers it for itself.

| Tool | What it does |
|---|---|
| Wall | Draws walls corner by corner, at right angles only; tap the last corner again to stop. Each wall has its own thickness and length, set when it is selected; a new wall takes the thickness of the last one. Corners snap to the ends of other walls and onto them, so walls join. Moving a wall or one of its ends keeps every angle square: a wall moves only across itself, a wall in line with it goes along, and a cross wall is moved or stretched with it - doors, windows and radiators on them too. A wall goes into no stair - nor, on the floor above, into the part of one that comes up there, drawn solid; what lies under that floor, drawn dashed, does not hold it up: moved, stretched or drawn, it stops at a stair in its way and catches onto its edge; one a stair already stands in can be moved out of it, not further in; with *Joined to neighbouring walls* switched off, the selected wall moves alone and comes away from them. *Permeable* marks a wall that parts two rooms but shuts nothing off, such as beams with nothing between them: the rooms stay rooms of their own, cold always passes, and the plan shows the wall as a dashed outline in its true thickness. Hold Ctrl or Shift and click to select several walls, or other things: a thickness typed then is given to all of them, and dragging one moves all the walls. *Move together* couples them for good: from then on, moving one of them moves the others as far, such as two walls in line with a stair between them. |
| Split wall | Tap a wall to split it there; the cut catches onto corners, those of the floor showing through too. The shorter part is selected, to be removed or changed on its own. Walls alike in one line otherwise become one; the parts stay apart. |
| Sloping ceiling | A switch on the outer wall the slope starts at, with the height of the ceiling there (0 where the roof comes down to the floor), its pitch and the way it rises. Where a knee wall stands further in, with a crawl space behind it, switch it on there too: it is a wall like any other, placed where the ceiling is as high as you say. Moving it changes its height, and it keeps its height when the slope or the outer wall changes; rooms and inner walls end at it. The plan then shows where the ceiling is 1 m and 2 m high, and the rooms under it show their living area beside their floor area: below 1 m nothing counts, up to 2 m half. The question mark beside the switch shows a cut through the house that says which size is which. |
| Room (rectangle) | Draws four walls at once with a room inside and binds it to a Home Assistant area. |
| Rooms | Are not drawn: every space the walls close is one. A space without a room is tapped and given an area, or a new one: *New area …* makes it in Home Assistant, on the floor shown, at once. An area may be given to several spaces, on one floor or on several, such as a hall that goes on upstairs: all of them are one room, with one temperature, one card and the same settings, and cold in one part is cold in all of it. Sizes are measured from wall face to wall face; a selected room shows its floor area inside its walls. What heats it are the thermostats of the radiators placed in it. A room switched to *Cold* - an unheated hall, say - lets cold in all the time, like an open window: every open door into it carries the cold on. Its own heating is left alone. |
| Load SVG floor plan | Uses an existing drawing instead. Its shapes become the rooms: tap one and pick the area. The file is cleaned first - scripts, links and embedded documents are removed. |
| Door | Tap a wall for a door of the common width, 81 cm clear, with its middle there, or drag along it for one as wide as you draw; the rooms on both sides are filled in from the plan - *Outside* where the house ends: outside counts as cold all the time, like a cold room, so an open front or terrace door lets the cold in. Pick its contact, the room it opens into, its hinge side and its opening angle. A door with a contact is drawn that far open while it is open. A door without one stands as its angle says: open above 0°, so the cold passes it - an open passage, say - and shut at 0°; with no angle it is not known and counts as closed. Switched to *Passage*, it is a way through with no door in it: open for good, drawn as a gap, with no contact. |
| Window | Drawn on an outer wall. Pick its contact; without one it never lets cold in. *Open delay* is how long it has to be open before it counts (10 s unless set), so one opened for a moment changes nothing; *Close delay* is how long it goes on counting once it is shut (0 s unless set). Opened again in that time, it never stopped. Switched to *Fixed window*, it cannot be opened: no contact, no delays, always shut. |
| Shutters | A window, also a fixed or a roof window, takes an *Outer shutter* and an *Inner shutter*: any cover, such as a roller shutter, a blind or an awning. While the plan is looked at, tapping the window shows where each stands, as it reports it, and moves it: open, stop, close, or to a position. One that reports no movement within 20 seconds is told of. |
| Roof window | Tap where it lies in the ceiling. Its card takes width and height as on its type plate; the plan shows it from above, so under a sloping ceiling its height appears shortened by the pitch. It belongs to the room it lies over and counts like any other window: contact, *Open delay* and *Close delay*. |
| Stairs | Drag a rectangle: the flight runs along its longer side, upwards in the direction you dragged, and is as wide as the shorter side. Width, length, course - straight, or turning left or right with a landing at its head - and direction are set when it is selected, or by dragging its grips: the sides change its width, an end its length - and pulled off to a side, foot or head turns the flight: a square landing takes its place and the new run follows the pointer, while the rest of the stair stays; pulled back into the landing, it is straight again. Dragging a corner makes one of its runs longer or shorter; the other goes along. Each run has its own width, and a corner is a landing or steps that wind round it. The grip on the walking line is where the stair stops being this floor's: up to there it is drawn solid, beyond it dashed, with a break line between. The floor above shows the same stair the other way round. A stair goes into no wall: drawn, moved or stretched, it stops at the first wall in its way and lines up with its face. *Room beneath* takes the area of the room under the dashed part of the flight - over head height - such as a cupboard under the stairs, or makes a new one: that part becomes a room of its own, with its size, its doors and its unit, whichever room the stair stands in, and it goes along when the stair is moved. No walls need drawing for it; where the room is larger, draw its walls - they may run under the dashed part then - and give the space beside the stair the same area. Without a room, the whole flight keeps walls out. The heating takes no notice of the stairs themselves. |
| Solid area | Drag a rectangle for something solid that is neither a wall nor a room: an offset wall, the base of a chimney, a service shaft. It is filled in the colour of the walls, so where it meets one the two read as one mass; it may lie over walls. Its sides move by the grips in their middles, width and depth can be typed in. It changes nothing about rooms or the cold. |
| Dimension | Drag from the face of a wall to the face of the wall opposite and type the size you measured there. It holds: the walls move to fit it (see *Measured sizes*). Drawn while editing; selected, it can be changed or removed. |
| Room thermostat | Tap a wall to put the thermostat - a round knob on the wall - there and pick its climate entity. A room thermostat never counts as heating the room, but is set along with it; it is the room's temperature, unless the room names its own sensor. |
| Smart home device | Tap where a device of the radio mesh stands - a plug that routes, a border router, the Zigbee coordinator - and pick it; or pick it first from the list of those not on the plan, then tap where it stands. The select tool moves it. Doors, windows, radiators and room thermostats with a device need none: they stand where they are drawn. |
| Floors | Are the floors of Home Assistant, each with its own plan, drawn or loaded as SVG. With more than one, a selector switches between them, and the arrows beside it go one floor up or down; a floor offers its own areas for its rooms, and drops the floor's name from them. Doors take areas of every floor, so a stair door can join two floors. The panel opens with the lowest floor that has a plan, or with the one *Show this floor first* is switched on for, while editing with nothing selected. A house with one floor shows no selector. While a floor is edited, the one below it shows through faintly (for the lowest floor, the one above), and walls catch onto its corners, so one floor can be traced from another. Tap a wall that shows through to take it over onto the floor shown: same place, thickness and side, and joined to the walls it joined there. |
| Units | Home Assistant labels taken as one unit - a flat, an office, a hall - added under *Units* while editing. A room is put into one on its card, which gives its area the label in Home Assistant at once. Each unit gets a band in its own muted colour along the inside of its border - its outside walls and the walls it shares with another unit, not those between its own rooms - about a third as wide as the walls, so it scales with the plan. Every unit has a colour of its own while the palette lasts; past that, units that share a wall still never share one. A unit keeps its colour on every floor. The unit's name, in capitals and its colour, heads the label of the largest room of each of its parts. The *Units* list beside the plan is its legend. Tapping a room or a unit in that list tints that unit and pales the others. A unit that is not on the floor shown takes the plan to the floor with most of its area. Room names leave the unit's name out ("Upstairs Kitchen" in the unit Upstairs is "Kitchen"); where no plan is beside them the unit is named next to the room. *Whole unit cold* makes every room with that label cold, as if each were marked cold. Which rooms belong to a unit is the label's business in Home Assistant. |
| Scale | Drag from one wall to another: the measure runs from the face of the first, straight across, to the face of the second. Type what it really measures and the plan takes that scale. A loaded SVG plan without walls is measured where you drag. |
| Reference point | A point you mark on each floor, such as a corner of the house. Plans drawn or loaded separately are laid on top of each other there, metre for metre where both plans know their scale; until two floors both have one, their plans share the same coordinates. A loaded SVG plan shows through as well. |

While a door, window, radiator, room thermostat or stair is being drawn, the
pointer shows what a press does: a cross where one can be added, a stop sign
where none can (doors, windows and radiators go only onto a wall, stairs only
off the walls). A drawing tool only draws: what is already there is moved and
stretched with the select tool. The arrow keys move a zoomed plan. With Tab the
keyboard gets onto the plan itself: there the arrow keys go from object to
object, and Enter picks one.

Everything stores by itself, as soon as it is drawn, moved, changed or
removed; there is no button for it. Undo and redo work with the buttons and
Ctrl+Z / Ctrl+Shift+Z, store like any other change, and still reach back after
*Done* has left editing. Every store is read back, and counts only when Home
Assistant has all of it; one that fails is told of and tried again. An object
that still lacks its room or device does not hold up the rest: it is listed as
not stored and stays in the editor until it has one; loading the page anew
drops it. A plan that was changed on another device meanwhile is loaded anew
instead of being overwritten.
A sensor
or device belongs to one object: picking one that another object of the room
has swaps the two, and an object placed in a room where exactly one fitting device is
free gets that one.

Outer walls run along their outer face, inner walls along their middle, as
in CAD programs: where an outer wall changes thickness the facade stays
flush and the step goes inwards. Plans drawn before are turned to this once,
keeping where each wall stands; pieces of one outer wall that differed in
thickness line up with the outer face of the longest.

### Measured sizes

What you measured holds; what you did not gives way. Measure the house from
the outside once - that frame is what the floors share - and fill it with
the rooms as measured from the inside:

1. Draw the outline and the rooms roughly.
2. Use *Dimension* to drag from a wall to the wall opposite and type what
   you measured - across the house from outside face to outside face, or
   across a room.
3. Type a wall's thickness where you know it, such as at a door or window
   reveal.

The walls then move to fit. A thicker outer wall grows inwards, so the
facade stays; an inner wall grows away from a measured room, or to both
sides between two that are not. Where a row of rooms between two measured
outside faces leaves a remainder, the walls not measured take it, shared by
their thickness - the way a surveyor shares a closing error. The button
beside a thickness says where it comes from: measured (a lock), computed
from such a remainder, or assumed as drawn; pressing it makes it measured or
not. Measured sizes are drawn in the plan while editing. A wall that would
change one does not move. Measurements that cannot all be right - rooms and
walls that add up to more than the outside measure - are marked in red.

### Setting up a unit

A unit groups rooms - a flat, an office, a shared hall. It is a Home Assistant
label, given to the areas that belong to it:

1. Press the pencil and type its name, e.g. *Flat 1*, under *Units* - or pick
   a label you already have there.
2. Tap each room that belongs to it and pick the unit on its card. A name that
   is new there makes the unit as well.

### Radio mesh

Where Home Assistant has a Thread or Zigbee network, a button in the header
lays it over the plan, in place of the cold and the units: a line from each
device to the one it is connected through. A link to a device on another
floor runs, dashed, to where that device stands above or below and names its
floor. Tapping a device shows, beside the one it is connected through, all others
in its reach.

The networks name that partner for battery devices and for Zigbee routers: a
Zigbee router's way to the coordinator is read with the scan. A Thread router has
none, it uses all its neighbours; for it, as for a device whose partner is not
known, the best link is drawn.

A Thread border router that Home Assistant knows as a device, such as a HomePod or
an Apple TV, has that device's name and room; others of one model have the name
they announce on the network.
The radar sign in the header reads the networks anew, for administrators.

Each device carries the colour of its radio standard: Thread blue, Zigbee
magenta - as the ring around its dot, with what the card shows inside, and as the
colour of its sign while editing. Devices on top of each other are one stack with
their number; under the pointer, or at a tap, it opens into a list of their names
to pick each one.

Thread and Zigbee are two radio networks that do not hear each other, so one is
shown at a time - lines, devices, lists and heatmap. With both in the house you
switch between them on the card. While placing devices, all that were placed by
hand stay on the plan, with the lines of the one picked.

The card also chooses what the colours show, and says what each means. Each
browser remembers both choices.

- *Quality*: strong, medium or weak. Strong links step back, so that the
  others stand out; each device has the colour of the link it is on.
- *Signal*: the power received, in four bands: from -70 dBm up, which leaves
  room for closed doors, people and weather; from -80, a strong Thread link;
  from -90, a medium one; and below. That is 30, 20 and 10 dB above the about
  -100 dBm a receiver needs.
- *Heatmap*: the floor in the colours of what a battery device would get at each
  place, and in each dot how good the link is that device is on now. A weak dot on
  a good floor is on a poor way; on a weak floor there is no router near enough.
  Between the devices nothing is measured: it is foretold as described below, from
  the router that serves the place best, through the walls. In a Zigbee network the
  way from that router to the coordinator counts as well, so a lamp near by that
  hardly reaches the coordinator itself does not make a place good. The scale is
  the same in every house. It takes a plan with its scale. It shows now, or the
  median of the last day, 7 or 30 days from the record below. The strip under it
  shows, for each step of that time, the share of this floor's devices in each
  colour, the worst at the bottom and those not heard left empty, so a bad time
  stands out; the slider on it shows the floor at that time.
- *Parent*, only while there is something to show: the Zigbee battery devices
  that would do much better at another parent - the link they are on, and an
  arrow to the better one, with all else stepped back.

A battery device measures only the parent it has. What another would be to it is
foretold from what the routers of your house measured among each other: what a
metre, a wall and a ceiling cost there, which devices are heard better than
others, and how the links that end near by differ from that. That takes the plan
with its walls and its scale, and the routers on it; a device not on the plan
counts as in the middle of its room. A parent is named when it promises at least
40 of 255 more and its own way to the coordinator is not weak, nor worse than the
link now, unless that way is strong. A link of 180 or more is good enough: none is
named for it. In the flat this was made with, on measurements hidden from it, every such parent was
better, and 97 of 100 by 20 or more. Mains devices are left out; they find their
way anew by themselves.

Zigbee does not report the power received: it has no *Signal*, and its heatmap
shows the link quality from 0 to 255 instead - 150 and up is strong, 80 and up
medium. It is measured by a scan, at night or when you read the mesh again, so
looking back goes by the day, 7 or 30 of them.

A Thread device that reports more power than two radios a
metre apart receive counts as not measured.

The card also lists the devices whose link is not strong, the five weakest
first and the others unfolded on demand; the devices of the mesh not yet on the plan, by the room they are in;
and as of when the network was read.

*Place* on the card of a device not yet on the plan opens the editor with that
device held: tap the plan where it stands. The devices still missing stay listed
beside the plan, and the next one of the same room is held already.

The radar sign on a device's card measures that one anew, for administrators:
within seconds instead of the minutes a scan of the whole Zigbee network takes. A
battery device is asleep, so the routers are asked for it one after the other,
the likeliest first, until one has it.

*Reconnect* on the card of a Zigbee battery device leads it to a better parent, in
two stages and measured after each. First without power for a moment, where it is
mounted: often it finds a better router by itself, and it keeps its settings. What
it found is shown beside the best parent for it, and you accept that or go on. To go
on, it is reset: joining is then open at that router alone,
so that no other takes it - without a better one, at the likeliest. Should it leave
again, as when it is reset twice, that router is opened once more. It is not
removed before, so its entities and automations stay; what is set in the device
itself may go back to the factory settings with the reset. Later on it may still
choose another parent by itself. One device joins at a time.
Works with Zigbee2MQTT and ZHA.

While the mesh is shown it is read again every five minutes.

For troubleshooting, the quality of every link is written down every 15
minutes: strength, link quality and received power, one file a day in
`better_home_management/mesh/` in the configuration folder, kept for 30 days.
Each line is one JSON object. Links of a device that does not answer are left
out, and a Zigbee scan is written down once.

The record can be fetched with a Home Assistant access token. `start` and `end`
are ISO 8601 times, by default the last 24 hours; write a `+` in them as `%2B`:

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "http://homeassistant.local:8123/api/better_home_management/mesh_record?start=2026-01-05T00:00:00Z"
```

- **Thread** comes from the Matter server's network topology (OHF Matter
  Server with network topology, Home Assistant 2026.9 or newer). It is read
  from what the server already keeps; *Read again* asks every device anew.
- **Zigbee** comes from ZHA's neighbour tables, or from Zigbee2MQTT's network
  map over MQTT. A scan slows the Zigbee network for up to two minutes, so it
  runs once a night at 3:40 and on *Read again*; a Zigbee2MQTT map is kept until the next one,
  also over a restart.
- A Zigbee device paired since the last scan can be put on the plan at once;
  its links are known after the next one.
- A sleepy device, such as a battery contact, reports only the device it
  talks through.

## How data is fetched

Nothing is polled. The integration listens to the contacts on the plan and
recalculates the moment one changes; a delayed opening is re-evaluated exactly
when its delay runs out, a shut one when it stops counting. What is in a room
is read while its card is open, and only then.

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
  {{ integration_entities('better_home_management')
     | select('in', area_entities('bathroom'))
     | select('match', 'binary_sensor\.')
     | select('is_state', 'on') | list | count > 0 }}
```

## Setting a room from outside

Which temperature a room should have is not decided here: that is up to you,
a schedule, an automation, a booking system. They set the room's *Target
temperature*, an entity on the room's device, like any number:

```yaml
action: number.set_value
target:
  entity_id: number.living_room_better_home_management_target_temperature
data:
  value: 21
```

The ids of your rooms are on their devices; they follow the names of your areas
and the language of Home Assistant.

| Entity of the room | What it does | From the start |
|---|---|---|
| *Target temperature* (5-30 °C) | What the room should have. With the first one, Better Home Management starts to set the room's thermostats. | none |
| *Frost protection* (5-30 °C) | What the room goes to while cold comes in. | 7 °C |
| *Reaction time* (0-3600 s) | How long the cold must last before that, on top of the window's own delay. | 0 s |
| *Steering* | Off: the room's thermostats are left alone, and the target is kept. | on |
| *Set point* (sensor) | What the thermostats are set to now, and why (`reason`). | unknown |

**One place sets the thermostats.** *Steering* is on from the start, but does
nothing until the room has a target. From then on, no automation should
set the room's thermostats itself any more: such a change looks like one made
by hand, and holds until the next target comes. A target cannot be taken away
again; to set the thermostats yourself, turn *Steering* off.

Better Home Management carries the target out on every thermostat that heats the
room (the room's heating, as shown in the panel) and on the room thermostat on
its wall, which so shows what the room is set to, with its own rule on top:

- **Cold comes first.** While a window of the room is open, or cold reaches it
  through open doors, and once that has lasted the room's *Reaction time*,
  the thermostats go down to the room's *Frost protection* (7 °C unless set;
  never below what a thermostat takes). Once the cold has stopped, the room
  is set back - to a target that came in the meantime, if one did.
- **A hand on a thermostat counts.** A set point changed at one of the
  thermostats holds for the whole room until the next target comes; every
  other thermostat of the room follows it. Every target written counts as the
  next one, also one with the same value: an automation that writes it every
  few minutes undoes each change by hand. Write it only when it changes.
- **Turned up while the room is down, it is heated.** The room then gets that
  value, or a target that comes after it, until the window or door the cold
  comes through is reported shut; the next time one opens, the room goes down
  again. So a contact stuck at open, dropping out now and then, leaves nobody
  in the cold. Turned back down to the frost protection, the room goes down. The panel marks such a room *Heated with a
  window open*: either somebody heats the outdoors, or the contact needs a look.
  *Heating with a window open* set to *Blocked* - on the card of the unit, or of
  a room in no unit - sets the thermostats back instead.
- **A thermostat can be told that a window is open**, if it has a switch for
  it, as some do that then show it and stop heating. Pick it as *Switch for an
  open window* on the card of the thermostat or radiator: it is on while the
  room is down and off otherwise. A set point the thermostat takes by itself
  then is not a change by hand.
- **A radiator's thermostat regulates on the temperature of the room**, if it
  can be told it. On the radiator it measures next to the heat and shuts too
  early. What the room's sensor measures - the one the room names, else its room
  thermostat, else its area's - is sent with every change and at least every 10
  minutes; nothing has to be set up. Recognised is a number named
  `remote_temperature` on the same device, as the Bosch Radiator Thermostat II
  has with Zigbee2MQTT. Without that sensor nothing is sent, and the thermostat
  goes back to its own after about half an hour.
- **A thermostat with a range** (heat and cool set points) gets the heating
  end of it.
- *Steering* off leaves the room's thermostats alone and keeps its target. A
  room without a target is not steered. Every setting outlasts a restart.
- **Only set points are set, never the mode.** A thermostat that is off is not
  switched to heating; that is up to you or your automation.

### Deciding about windows yourself

The rule for the cold is always on in a room that is steered. An automation
that decides itself what an open window or door means gives the room the same
value twice, as *Target temperature* and as *Frost protection*: the room then
goes down to what it has already. *Reaction time* makes no difference to that. This one lowers the room to 16 °C once its window has been
open for five minutes, and writes only what changes:

```yaml
alias: Living room temperature
triggers:
  - trigger: state
    entity_id: input_number.living_room_comfort
  - trigger: state
    entity_id: binary_sensor.living_room_window
    to: "on"
    for: "00:05:00"
  - trigger: state
    entity_id: binary_sensor.living_room_window
    to: "off"
actions:
  - variables:
      lowered: >
        {{ is_state('binary_sensor.living_room_window', 'on')
           and now() - states.binary_sensor.living_room_window.last_changed
           >= timedelta(minutes=5) }}
      wanted: >
        {{ 16 if lowered else states('input_number.living_room_comfort') | float }}
  - repeat:
      for_each:
        - number.living_room_better_home_management_frost_protection
        - number.living_room_better_home_management_target_temperature
      sequence:
        - condition: template
          value_template: "{{ states(repeat.item) | float(0) != wanted }}"
        - action: number.set_value
          target:
            entity_id: "{{ repeat.item }}"
          data:
            value: "{{ wanted }}"
```

A change by hand still gives way to the cold: one made before is back once the
cold has stopped, and one made meanwhile holds only if it is above that value and
*Heating with a window open* is not *Blocked*.

## Notes and limitations

- A door counts the same whichever floors its two rooms are on: a stair door
  carries the cold only while its contact reports open.
- Only a contact that reports open counts as open. A door or window whose
  state is not known - no contact, or a contact that is unknown or
  unavailable - counts as closed, so the cold never passes it, unless the
  door is drawn standing open or as a *Passage*.
- The integration decides *which rooms are affected*. It sets thermostats
  only in a room that was given a target; elsewhere, what the heating does
  about it is up to your automations. When a room should have which
  temperature is always up to you.
- A thermostat that does not report what it was sent - out of reach, say - is
  sent it again after five minutes, or at once when it reports an older value
  late. A value it reports late is not taken for a
  change by hand; turned by hand to exactly such a value, it is not either.

## Troubleshooting

- **A door or window is dashed:** its contact is unavailable or unknown; it
  counts as closed until it reports again.
- **A warning sign on the plan, and a number next to it in the header:** tap the
  number for the list. *Contact missing* or *Area missing*: it no longer exists
  (renamed or deleted), pick the new one in the editor. *Not on the plan*: a
  door or window names a room that is not drawn. *Sensor offline*: check the
  contact's battery and radio link. *Heated with a window open*: somebody turned
  it up by hand, or the contact is stuck at open. *Does not take the room
  temperature*: for half an hour the thermostat has shown another one than it was
  sent; check its battery and radio link.
- **The panel is not in the sidebar:** it appears once the integration is set
  up; reload the browser after an update.

## Removal

Settings → Devices & services → **Better Home Management** → delete the entry. The panel
disappears with it; the stored floor plan is removed by Home Assistant.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). The gates come from
[ha-integration-standards](https://github.com/skjall/ha-integration-standards).
