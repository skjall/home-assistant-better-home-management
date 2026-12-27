// Better Home Management panel: the floor plan, live, and the editor for it.
//
// Plain web component, no build step: Home Assistant loads this file as a
// module, and nothing between the repository and the browser can drift.
//
// Visual language (see README, "How the plan shows it"):
// - The normal state is grey. Colour marks only what deviates: an opening
//   letting cold in, a room the cold reaches, a contact that cannot report.
// - Colour never carries a state alone. Affected rooms are hatched, open
//   openings are thick and carry an icon, unavailable contacts are dashed,
//   doors and windows without a contact are dotted.
// - The way the cold takes is drawn as arrows across the doors it passes.

const GRID = 10;
const SNAP = 12;
const DOOR_PROBE = 18;
// Plan units per metre of a drawn plan nobody has measured: 1000 units are 20 m.
const DEFAULT_SCALE = 50;
// Metres: the wall a plan starts with, before any wall has a thickness of its own.
const DEFAULT_WALL = 0.24;
// How wide a room thermostat is drawn, in metres: a box on the wall.
const ROOM_THERMOSTAT_WIDTH = 0.1;
// The clear width of a common room door, in metres: what a tap on a wall draws.
const DOOR_WIDTH = 0.81;
// Screen pixels between two dimension chains along the same wall.
const DIM_ROW_PX = 34;
const CONTACT_CLASSES = new Set(["door", "window", "opening", "garage_door"]);

const ICON = {
  menu: "mdi:menu",
  up: "mdi:arrow-up",
  down: "mdi:arrow-down",
  add: "mdi:plus",
  edit: "mdi:pencil",
  legend: "mdi:map-legend",
  help: "mdi:help-circle-outline",
  done: "mdi:check",
  mesh: "mdi:access-point-network",
  mesh_better: "mdi:arrow-right",
  plug: "mdi:power-socket",
  unfold: "mdi:chevron-down",
  fold: "mdi:chevron-up",
  passage: "mdi:door-open",
  fixed: "mdi:window-closed-variant",
  cover_closed: "mdi:blinds-horizontal-closed",
  stop: "mdi:stop",
  favorite: "mdi:star",
  no_favorite: "mdi:star-outline",
  radio: "mdi:access-point",
  scan: "mdi:radar",
  busy: "mdi:loading",
  to_come: "mdi:circle-outline",
  now: "mdi:arrow-right-circle",
  rejoin: "mdi:restart",
  no_help: "mdi:minus-circle-outline",
  side: "mdi:dock-right",
  side_below: "mdi:dock-bottom",
  undo: "mdi:undo",
  redo: "mdi:redo",
  discard: "mdi:close",
  select: "mdi:cursor-default-outline",
  room: "mdi:vector-square",
  wall: "mdi:wall",
  door: "mdi:door",
  opening: "mdi:window-open-variant",
  skylight: "mdi:home-roof",
  radiator: "mdi:radiator",
  room_thermostat: "mdi:thermostat-box",
  stair: "mdi:stairs",
  block: "mdi:rectangle",
  anchor: "mdi:crosshairs",
  fit: "mdi:fit-to-screen-outline",
  swap: "mdi:swap-vertical",
  measure: "mdi:ruler",
  dimension: "mdi:tape-measure",
  computed: "mdi:calculator-variant-outline",
  assumed: "mdi:approximately-equal",
  locked: "mdi:lock",
  unlocked: "mdi:lock-open-variant-outline",
  import: "mdi:file-upload-outline",
  assign: "mdi:gesture-tap",
  cold: "mdi:snowflake",
  cold_room: "mdi:snowflake-thermometer",
  outside: "mdi:home-export-outline",
  slope: "mdi:home-roof",
  together: "mdi:link-variant",
  joined: "mdi:vector-polyline",
  split: "mdi:content-cut",
  permeable: "mdi:swap-horizontal",
  source: "mdi:window-open-variant",
  pending: "mdi:timer-sand",
  unavailable: "mdi:help-circle-outline",
  problem: "mdi:alert-outline",
  heat: "mdi:fire",
  delete: "mdi:delete-outline",
  power: "mdi:home-thermometer",
  off: "mdi:home-off-outline",
  chevron: "mdi:chevron-right",
  temperature: "mdi:thermometer",
  humidity: "mdi:water-percent",
};

// The kinds of things in a room, in the order its card lists them.
const ROOM_KINDS = {
  light: "mdi:lightbulb",
  tv: "mdi:television",
  speaker: "mdi:speaker",
  media: "mdi:multimedia",
  plug: "mdi:power-socket-eu",
  switch: "mdi:light-switch",
  fan: "mdi:fan",
  window: "mdi:window-closed-variant",
  door: ICON.door,
  cover: "mdi:blinds",
  heating: ICON.radiator,
  lock: ICON.locked,
  vacuum: "mdi:robot-vacuum",
  motion: "mdi:motion-sensor",
  smoke: "mdi:smoke-detector",
  water: "mdi:water-alert",
  gas: "mdi:molecule-co",
  camera: "mdi:cctv",
  other: "mdi:devices",
};
// What deviates in a room: how its row looks, and the sign where the kind's
// own would say the opposite. The most urgent comes first.
const DEVICE_LOOK = {
  alarm: { tone: "i-warn" },
  open: { tone: "i-cold", icon: { window: ICON.opening, door: ICON.passage } },
  unlocked: { tone: "i-warn", icon: { lock: ICON.unlocked } },
  on: { tone: "i-on" },
  detected: { tone: "i-on" },
  // Not there is no news to put first: it is said, no more.
  offline: { tone: "muted", quiet: true },
};

// --- geometry ---------------------------------------------------------------

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

let textContext;
// How wide a text is drawn at 12 px, in the font of the page.
function textWidth(text) {
  textContext ||= document.createElement("canvas").getContext("2d");
  textContext.font = "500 12px Roboto, sans-serif";
  return textContext.measureText(text).width;
}

// A text no wider than that, cut with an ellipsis.
function cutText(text, width) {
  if (textWidth(text) <= width) return text;
  let kept = text;
  while (kept && textWidth(`${kept}…`) > width) kept = kept.slice(0, -1);
  return `${kept}…`;
}

function centroid(poly) {
  let x = 0, y = 0, area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    const f = x0 * y1 - x1 * y0;
    area += f;
    x += (x0 + x1) * f;
    y += (y0 + y1) * f;
  }
  if (Math.abs(area) < 1e-6) {
    const n = poly.length;
    return [poly.reduce((s, p) => s + p[0], 0) / n, poly.reduce((s, p) => s + p[1], 0) / n];
  }
  return [x / (3 * area), y / (3 * area)];
}

function project(p, a, b, unbounded = false) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const raw = len ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len : 0;
  const t = unbounded ? raw : Math.max(0, Math.min(1, raw));
  return [a[0] + t * dx, a[1] + t * dy];
}

function normal(a, b) {
  const len = dist(a, b) || 1;
  return [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
}

// Plan symbols, drawn the way floor plans draw them: a gap in the wall with
// jambs at both ends, and in it a door leaf or a window. Sizes follow the
// plan's unit, so a symbol looks the same on any plan size.
const line = (a, b, cls, w, extra = "") =>
  `<line class="${cls}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${w}" ${extra}/>`;

// How far a door's or window's jambs reach out from the wall line, each way.
// In a wall drawn at its thickness they end at its faces: a floor plan is
// true to size, nothing of a door or window stands out of its wall.
const jambReach = (unit, wall) => (wall > 0 ? wall / 2 : unit * 0.9);

// A line drawn in a wall: no wider than the wall when it has its thickness.
const inWall = (w, wall) => (wall > 0 ? Math.min(w, wall) : w);

// `wall` is the thickness of the wall it sits in, when walls are drawn thick.
function frame(a, b, unit, wall = 0) {
  const n = normal(a, b);
  const j = jambReach(unit, wall);
  const jamb = (p) => line([p[0] + n[0] * j, p[1] + n[1] * j], [p[0] - n[0] * j, p[1] - n[1] * j], "jamb", unit * 0.45);
  return line(a, b, "gap", wall > 0 ? wall : unit * 0.8) + jamb(a) + jamb(b);
}

// The hinge is at a; the leaf swings to normal(a, b), or the other side when `flipped`.
// The leaf swung open by 90 degrees from the hinge at a, with its arc.
// `ghost` draws it faint: where it would go, while it is shut.
// The leaf from its hinge at `a`, `angle` degrees out of the wall to the
// side `n` points to, and the arc its edge sweeps back to the frame at `b`.
function doorSwing(a, b, n, unit, ghost = false, angle = DOOR_OPEN_ANGLE) {
  const width = dist(a, b) || 1, u = [(b[0] - a[0]) / width, (b[1] - a[1]) / width];
  const t = (angle * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const tip = [a[0] + (u[0] * c + n[0] * s) * width, a[1] + (u[1] * c + n[1] * s) * width];
  const cls = ghost ? " ghost" : "";
  return line(a, tip, `leaf${cls}`, unit * 0.5, ghost ? `stroke-dasharray="${unit * 0.8} ${unit * 0.6}"` : "")
    + `<path class="swing${cls}" d="M${tip[0]},${tip[1]} A${width},${width} 0 0 ${n[0] * (b[1] - a[1]) - n[1] * (b[0] - a[0]) > 0 ? 1 : 0} ${b[0]},${b[1]} L${a[0]},${a[1]} Z" style="stroke-width:${unit * 0.25}"/>`;
}

// `showSwing`: also draw where a shut leaf would swing, for editing.
// `angle`: how far the leaf is drawn open. `editing`: a door without a
// contact is drawn as on a floor plan, its leaf open at its angle on its hinge.
function doorSymbol(state, a, b, unit, wall = 0, flipped = false, showSwing = false, angle = null, editing = false) {
  const n = normal(a, b).map((v) => (flipped ? -v : v));
  let out = frame(a, b, unit, wall);
  if (state === "open" || (editing && state === "no_sensor")) return out + doorSwing(a, b, n, unit, false, angle ?? DOOR_OPEN_ANGLE);
  // A door without a contact shows its swing only once an angle is set for it.
  if (showSwing && (state !== "no_sensor" || angle != null)) out += doorSwing(a, b, n, unit, true, angle ?? DOOR_OPEN_ANGLE);
  if (state === "closed") {
    // Closed: the leaf lies in the gap, as thin as when it stands open.
    out += line(a, b, "leaf", inWall(unit * 0.5, wall));
  } else if (state === "no_sensor") {
    // Dotted like a window without a sensor: drawn where it is, nothing reports it.
    out += line(a, b, "nosensor", inWall(unit * 0.5, wall), `stroke-dasharray="0 ${unit * 1.3}"`);
  } else {
    out += line(a, b, `leaf ${state}`, inWall(unit * 0.45, wall), `stroke-dasharray="${unit * 1.2} ${unit * 0.8}"`);
  }
  return out;
}

function windowSymbol(look, a, b, unit, wall = 0) {
  const n = normal(a, b);
  // Two panes side by side, each inside a wall drawn at its thickness.
  const fit = (w) => inWall(w, wall / 2);
  const shift = (p, k, w) => {
    const o = wall > 0 ? Math.max(0, Math.min(unit * 0.35, wall / 2 - fit(w) / 2)) : unit * 0.35;
    return [p[0] + n[0] * o * k, p[1] + n[1] * o * k];
  };
  let out = frame(a, b, unit, wall);
  if (look === "fixed") {
    // One pane set into the wall: nothing in it moves.
    out += line(a, b, "glass", inWall(unit * 0.7, wall)) + line(a, b, "pane", fit(unit * 0.25));
  } else if (look === "closed") {
    const w = unit * 0.25;
    out += line(a, b, "glass", inWall(unit * 0.7, wall));
    out += line(shift(a, 1, w), shift(b, 1, w), "pane", fit(w)) + line(shift(a, -1, w), shift(b, -1, w), "pane", fit(w));
  } else if (look === "no_sensor") {
    // Dotted like a door without a sensor: drawn where it is, nothing reports it.
    const dots = `stroke-dasharray="0 ${unit * 1.3}"`;
    const w = unit * 0.4;
    out += line(shift(a, 1, w), shift(b, 1, w), "pane nosensor", fit(w), dots) + line(shift(a, -1, w), shift(b, -1, w), "pane nosensor", fit(w), dots);
  } else if (look === "source") {
    out += line(a, b, "window-halo", unit * 2.4) + line(a, b, "window-open source", unit * 1.6);
  } else if (look === "open" || look === "pending") {
    out += line(a, b, `window-open ${look}`, unit * 0.9, look === "pending" ? `stroke-dasharray="${unit * 1.2} ${unit * 0.8}"` : "");
  } else {
    out += line(a, b, `pane ${look}`, inWall(unit * 0.45, wall), `stroke-dasharray="${unit * 1.2} ${unit * 0.8}"`);
  }
  return out;
}

// A roof window from above: its frame, true to size, and its pane inside it.
function skylightSymbol(look, corners, unit) {
  const [m, w] = [mid(corners[0], corners[2]), Math.min(unit * 0.3, dist(corners[0], corners[1]) / 6, dist(corners[1], corners[2]) / 6)];
  // Each side `k` nearer the middle, so that strokes stay inside the frame.
  const ring = (k, cls, width, extra = "") => {
    const points = corners.map((q, i) => {
      const [p, n] = [corners[(i + 3) % 4], corners[(i + 1) % 4]], step = (o) => { const l = dist(q, o) || 1; return [(o[0] - q[0]) / l * k, (o[1] - q[1]) / l * k]; };
      const [a, b] = [step(p), step(n)];
      return [q[0] + a[0] + b[0], q[1] + a[1] + b[1]].join(",");
    });
    return `<polygon class="${cls}" points="${points.join(" ")}" style="stroke-width:${width}" ${extra}/>`;
  };
  const dashes = `stroke-dasharray="${w * 3} ${w * 2}"`;
  const inner = look === "source" || look === "open" || look === "pending"
    ? ring(w * 2.2, `window-open ${look}`, w * 2, look === "pending" ? dashes : "")
    : ring(w * 2.2, `pane ${look === "no_sensor" ? "nosensor" : look === "fixed" ? "closed" : look}`, w * 0.8, look === "closed" || look === "fixed" ? "" : look === "no_sensor" ? `stroke-dasharray="0 ${w * 2.4}"` : dashes);
  // The upper edge of the sash, where it turns.
  const [a, b] = [mid(corners[0], m), mid(corners[1], m)].map((q, i) => { const e = corners[i]; return [q[0] + (e[0] - q[0]) * 0.4, q[1] + (e[1] - q[1]) * 0.4]; });
  return ring(w / 2, "jamb skylight", w) + inner + (look === "fixed" ? "" : line(a, b, "jamb", w * 0.6));
}

// A radiator: a ribbed panel on the inner side of the wall, glowing while it
// heats. `side` (1 or -1) points into its room.
// `wall` is the thickness of the wall drawn behind it: the panel stands in front of its face.
// Where a radiator stands in front of its wall: `inset` from the wall line to
// its back, `depth` from back to front.
const radiatorBody = (unit, wall) => ({ inset: Math.max(unit * 0.5, wall / 2 + unit * 0.25), depth: unit * 1.1 });

function radiatorSymbol(heating, a, b, unit, side, wall = 0) {
  const n = normal(a, b);
  const { depth, inset } = radiatorBody(unit, wall);
  const at = (p, k) => [p[0] + n[0] * side * k, p[1] + n[1] * side * k];
  const [a0, b0, b1, a1] = [at(a, inset), at(b, inset), at(b, inset + depth), at(a, inset + depth)];
  const len = dist(a, b);
  // Slim, with fine fins close together, as a panel radiator seen from above.
  const ribs = Math.max(5, Math.round(len / (unit * 0.6)));
  // While it heats, warmth spreads into the room in front of it.
  let out = heating ? `<polygon class="radiator-warmth" filter="url(#warmth)" points="${[a0, b0, at(b, inset + depth * 3), at(a, inset + depth * 3)].map((q) => q.join(",")).join(" ")}"/>` : "";
  out += `<polygon class="radiator ${heating ? "heating" : ""}" points="${[a0, b0, b1, a1].map((q) => q.join(",")).join(" ")}" style="stroke-width:${unit * 0.15}"/>`;
  for (let i = 1; i < ribs; i++) {
    const t = i / ribs;
    const p = [a0[0] + (b0[0] - a0[0]) * t, a0[1] + (b0[1] - a0[1]) * t];
    out += line(at(p, depth * 0.2), at(p, depth * 0.8), `rib ${heating ? "heating" : ""}`, unit * 0.1);
  }
  return out;
}

// A segment at least `min` long, grown evenly at both ends: a small device
// stays big enough to see and to tap.
function atLeast([a, b], min) {
  const len = dist(a, b);
  if (len >= min || !len) return [a, b];
  const k = (min - len) / 2 / len;
  const d = [(b[0] - a[0]) * k, (b[1] - a[1]) * k];
  return [[a[0] - d[0], a[1] - d[1]], [b[0] + d[0], b[1] + d[1]]];
}

// A room thermostat: a small box on the inner side of the wall, with its dial.
const ROOM_THERMOSTAT_MIN = 1.4; // in plan units of planUnit()

// Where a room thermostat's box stands: grown to be seen, in front of its wall.
function roomThermostatBody(a0, b0, unit, wall) {
  const [a, b] = atLeast([a0, b0], unit * ROOM_THERMOSTAT_MIN);
  return { a, b, inset: radiatorBody(unit, wall).inset, depth: dist(a, b) * 0.8 };
}

// A straight flight as plans draw it: its outline, a line per tread, and the
// walking line with its arrow pointing up. `line` runs foot to head, `width`
// and `tread` are in plan units.
const STAIR_TREAD = 0.27;
// How much closer than the whole plan it can be zoomed.
const ZOOM_MAX = 8;
// How far one press of an arrow key moves a zoomed plan, in screen pixels.
const ARROW_STEP = 80;
// Colours a unit can take, light and dark: muted, so none reads as a
// state, and no orange, blue or red - warmth, cold and errors have those.
const UNIT_PALETTE = [
  ["#7B5EA7", "#B9A3DA"],  // violet
  ["#2F7F76", "#7CC3B9"],  // petrol
  ["#7A7A2E", "#C4C46A"],  // olive
  ["#8E4A7A", "#D39BC4"],  // plum
  ["#5E7D4A", "#A7C495"],  // moss
  ["#A0566B", "#E0A3B4"],  // rosewood
];
const UNIT_COLOURS = UNIT_PALETTE.length;
// What a sloping ceiling starts as: its height at the outer wall in metres, its pitch in degrees.
const SLOPE_KNEE = 1, SLOPE_ANGLE = 45;
// A new knee wall, in metres: how high and thick it is, and the least room
// behind it.
const KNEE_WALL = { height: 1, thickness: 0.1, behind: 0.2 };
// The rectangle `width` wide along a line: left start, left end, right end,
// right start. A flight of stairs, or the body of a wall.
// Where a wall's two faces lie off its line, along normal(line): the line is
// its middle (ref 0) or the face on one side (ref 1 or -1). As the backend's
// layout.sides.
function wallSides(ref, t) {
  return [-(1 + (ref || 0)) * t / 2, (1 - (ref || 0)) * t / 2];
}

function band([a, b], width) {
  const n = normal(a, b), h = width / 2;
  return [[a[0] + n[0] * h, a[1] + n[1] * h], [b[0] + n[0] * h, b[1] + n[1] * h], [b[0] - n[0] * h, b[1] - n[1] * h], [a[0] - n[0] * h, a[1] - n[1] * h]];
}

// The stair on the straight way from `from` (t = 0) to `to` (t = 1).
const between = (from, to) => (t) => {
  const w = runWidths(to);
  return {
    ...from,
    line: from.line.map((v, i) => [v[0] + (to.line[i][0] - v[0]) * t, v[1] + (to.line[i][1] - v[1]) * t]),
    widths: runWidths(from).map((v, i) => v + (w[i] - v) * t),
  };
};

// The width of each run of a stair, in metres: its first run's, and those
// after it as wide where nothing else is said. `widths` carries them all
// while a stair is worked on; `storedWidths` is how the house keeps them.
const runWidths = (stair) => {
  const own = stair.widths || [stair.width, ...(stair.run_widths || [])];
  return cleanPath(stair.line).slice(1).map((_, i) => own[i] ?? own[0]);
};
const storedWidths = ([first, ...rest]) => ({ width: first, run_widths: rest.some((w) => w !== first) ? rest : null });

// How deep two convex polygons go into each other; 0 when they only touch.
function overlapDepth(p, q) {
  let depth = Infinity;
  for (const poly of [p, q]) {
    for (const [a, b] of edges(poly)) {
      if (dist(a, b) === 0) continue;
      const n = normal(a, b);
      const along = (shape) => shape.map((v) => v[0] * n[0] + v[1] * n[1]);
      const pp = along(p), qq = along(q);
      const o = Math.min(Math.max(...pp), Math.max(...qq)) - Math.max(Math.min(...pp), Math.min(...qq));
      if (o <= 0) return 0;
      depth = Math.min(depth, o);
    }
  }
  return depth === Infinity ? 0 : depth;
}

// Where a shape lies along the direction v: its lowest and highest point.
function spanAlong(poly, v) {
  const t = poly.map((p) => p[0] * v[0] + p[1] * v[1]);
  return [Math.min(...t), Math.max(...t)];
}

// The middles of a flight's two long sides, left and right of its way up.
function stairSides([a, b], width) {
  const n = normal(a, b), m = mid(a, b), half = width / 2;
  return [[m[0] + n[0] * half, m[1] + n[1] * half], [m[0] - n[0] * half, m[1] - n[1] * half]];
}

// The walking line with run `i` moved sideways by s, along its left normal;
// the runs beside it get longer or shorter.
function shiftRun(line, i, s) {
  const n = normal(line[i], line[i + 1]);
  return line.map((v, k) => (k === i || k === i + 1 ? [v[0] + n[0] * s, v[1] + n[1] * s] : v));
}

// A walking line without corners that lie on top of each other.
const cleanPath = (line) => line.filter((q, i) => i === 0 || dist(q, line[i - 1]) > 1e-6);

// How far along a walking line the point on it nearest to p lies.
function pathPosition(line, p) {
  let best = 0, bestD = Infinity, s = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const [a, b] = [line[i], line[i + 1]], q = project(p, a, b, true), d = dist(p, q);
    if (d < bestD) { bestD = d; best = s + dist(a, q); }
    s += dist(a, b);
  }
  return best;
}

// How long a walking line is, and the point and direction at s along it.
const pathLength = (line) => line.slice(1).reduce((sum, q, i) => sum + dist(line[i], q), 0);
function alongPath(line, s) {
  for (let i = 0; i < line.length - 1; i++) {
    const [a, b] = [line[i], line[i + 1]], len = dist(a, b) || 1;
    if (s <= len || i === line.length - 2) {
      const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      return { at: [a[0] + u[0] * s, a[1] + u[1] * s], u, i };
    }
    s -= len;
  }
  return { at: line[0], u: [1, 0], i: 0 };
}

// The walking line between s1 and s2 along it, corners included.
function pathBetween(line, s1, s2) {
  const pts = [alongPath(line, s1).at];
  let s = 0;
  for (let i = 1; i < line.length - 1; i++) {
    s += dist(line[i - 1], line[i]);
    if (s > s1 && s < s2) pts.push(line[i]);
  }
  pts.push(alongPath(line, s2).at);
  return pts;
}

// The body of a flight, one band per run; a run reaches across the landing
// at each of its corners, so together they cover it. `widths`: one per run,
// or one for all.
function stairParts(path, widths) {
  const line = cleanPath(path), last = line.length - 2, half = halfOf(widths);
  return line.slice(0, -1).map((a, i) => {
    const b = line[i + 1], len = dist(a, b) || 1, u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const before = half(i - 1), after = half(i + 1);
    return band([i > 0 ? [a[0] - u[0] * before, a[1] - u[1] * before] : a, i < last ? [b[0] + u[0] * after, b[1] + u[1] * after] : b], half(i) * 2);
  });
}

// Where the fault a stair has in itself is kept among the walls it stands in.
const ITSELF = Symbol("itself");
// Half the width of run i.
const halfOf = (widths) => (i) => (Array.isArray(widths) ? widths[Math.max(0, Math.min(i, widths.length - 1))] : widths) / 2;

// A flight as floor plans draw it: its outline, a tread line per step, a
// square landing at each corner, the walking line with an arrow up. `cut`
// is the share of it from the foot that belongs to the floor it starts on;
// `side` says which floor draws it: "lower", where it starts, shows its part
// solid and the rest dashed, "upper" the other way round. A break line marks
// where the floor changes. `winding`: steps go round its corners, fanned out
// from the inner one, instead of a landing.
function stairSymbol(raw, widths, tread, unit, cut = 1, side = "lower", winding = false) {
  const path = cleanPath(raw), half = halfOf(widths), last = path.length - 2, parts = stairParts(path, widths);
  const total = pathLength(path) || 1, sc = cut * total;
  const look = (s) => ((side === "lower") === (s <= sc) ? "" : " beyond");
  let svg = parts.map((o) => `<polygon class="stair-outline" points="${o.map((q) => q.join(",")).join(" ")}" style="stroke-width:${unit * 0.25}"/>`).join("");
  let s0 = 0;
  for (let i = 0; i <= last; i++) {
    const [a, b] = [path[i], path[i + 1]], len = dist(a, b) || 1, n = normal(a, b);
    const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const h = half(i), start = i > 0 ? half(i - 1) : 0, end = i < last ? len - half(i + 1) : len, run = Math.max(0, end - start);
    const steps = Math.max(1, Math.round(run / tread));
    // From a corner on, the edge of the first step too.
    for (let k = i > 0 ? 0 : 1; k < steps; k++) {
      const t = start + run * k / steps, p = [a[0] + u[0] * t, a[1] + u[1] * t];
      svg += line([p[0] + n[0] * h, p[1] + n[1] * h], [p[0] - n[0] * h, p[1] - n[1] * h], `stair-step${look(s0 + t)}`, unit * 0.15);
    }
    if (winding && i < last) {
      const c = path[i + 2], l = dist(b, c) || 1, v = [(c[0] - b[0]) / l, (c[1] - b[1]) / l], g = half(i + 1);
      const inner = [b[0] - u[0] * g + v[0] * h, b[1] - u[1] * g + v[1] * h];
      // As many as the walking line round it takes, three at least.
      const round = Math.max(3, Math.round(Math.PI / 2 * Math.min(h, g) / tread));
      for (let k = 1; k < round; k++) {
        const a1 = Math.PI / 2 * k / round, r = Math.min(2 * h / Math.cos(a1), 2 * g / Math.sin(a1));
        const out = [0, 1].map((x) => inner[x] + (u[x] * Math.sin(a1) - v[x] * Math.cos(a1)) * r);
        svg += line(inner, out, `stair-step${look(s0 + end + (g + h) * k / round)}`, unit * 0.15);
      }
    }
    s0 += len;
  }
  // The walking line, split where the floor changes, and its arrow up.
  const from = Math.min(tread * 0.5, total * 0.1), to = Math.max(from, total - unit * 0.6);
  const run = (s1, s2, cls) => (s2 > s1 ? `<polyline class="${cls}" points="${pathBetween(path, s1, s2).map((q) => q.join(",")).join(" ")}" style="stroke-width:${unit * 0.25}"/>` : "");
  const split = Math.min(Math.max(sc, from), to);
  svg += run(from, split, `stair-run${look(from)}`) + run(split, to, `stair-run${look(to)}`);
  const { at: tip, u } = alongPath(path, to), n = [-u[1], u[0]], head = Math.min(half(last) * 0.7, unit * 2);
  for (const k of [1, -1]) svg += line(tip, [tip[0] - u[0] * head + n[0] * head * k, tip[1] - u[1] * head + n[1] * head * k], `stair-run${look(to)}`, unit * 0.25);
  if (cut > 0 && cut < 1) {
    const { at, u: v, i } = alongPath(path, sc), m = [-v[1], v[0]], z = unit * 0.6, h = half(i);
    const zig = [[m[0] * h * 1.15, m[1] * h * 1.15], [m[0] * h * 0.2 + v[0] * z, m[1] * h * 0.2 + v[1] * z], [-m[0] * h * 0.2 - v[0] * z, -m[1] * h * 0.2 - v[1] * z], [-m[0] * h * 1.15, -m[1] * h * 1.15]];
    svg += `<polyline class="stair-cut" points="${zig.map((d) => [at[0] + d[0], at[1] + d[1]].join(",")).join(" ")}" style="stroke-width:${unit * 0.2}"/>`;
  }
  return { outlines: parts, svg };
}

// How a room the cold reaches looks: the room it comes in through, with an
// open window ("source") or cold itself ("cold-room"), stands out.
function sourceLook(cause) {
  if (!cause || cause.areas.length !== 1) return "";
  return cause.kind === "cold_room" ? "cold-room" : "source";
}

// What a switch looks like, on or off; the button around it is what is tapped.
function switchKnob(on) { return `<span class="switch ${on ? "on" : ""}"><span></span></span>`; }

// What tapping an element of the plan selects.
function selOf({ dataset }) { return { type: dataset.type, id: dataset.id, part: dataset.part }; }

// What an object is drawn with, on the plan: tapped, it is that object.
function drawnOf(type, id) { return `data-drawn data-type="${type}" data-id="${esc(id)}"`; }

// Where a device on a wall may be meant, for _hitOf to tell: from its back, or from where the
// jambs of a window above it end, into the room - never the wall line or a
// window's frame, where the window is tapped.
function deviceHit(type, id, [a, b], side, { inset }, unit, wall) {
  const reach = unit * 4, n = normal(a, b);
  const k = Math.max(inset, jambReach(unit, wall)) + reach / 2;
  const [p, q] = [a, b].map((r) => [r[0] + n[0] * side * k, r[1] + n[1] * side * k]);
  return `<line class="hit" data-type="${type}" data-id="${esc(id)}" x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" style="stroke-width:${reach}"/>`;
}

// A room thermostat as it hangs on the wall: a round knob, its pointer
// turned a little up.
function roomThermostatSymbol(a0, b0, unit, side, wall = 0) {
  const { a, b, inset, depth } = roomThermostatBody(a0, b0, unit, wall);
  const n = normal(a, b), len = dist(a, b) || 1, u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const r = Math.min(len, depth) / 2;
  const c = [mid(a, b)[0] + n[0] * side * (inset + r), mid(a, b)[1] + n[1] * side * (inset + r)];
  // The pointer, from the middle towards the room and a little to one side.
  const k = Math.SQRT1_2, d = [(n[0] * side + u[0]) * k, (n[1] * side + u[1]) * k];
  const tip = [c[0] + d[0] * r * 0.62, c[1] + d[1] * r * 0.62];
  return `<circle class="room-thermostat" cx="${c[0]}" cy="${c[1]}" r="${r}" style="stroke-width:${unit * 0.15}"/>`
    + `<circle class="dial" cx="${c[0]}" cy="${c[1]}" r="${r * 0.62}" style="stroke-width:${unit * 0.1}"/>`
    + line(c, tip, "dial-pointer", unit * 0.14);
}

// How far a door leaf is drawn open when no angle is set for it.
const DOOR_OPEN_ANGLE = 90;

// How each look of a door or opening reads in the details: icon, tone of
// the status line, and its label key. The look itself comes from the backend.
const CONTACT_LOOK = {
  open: { icon: { door: ICON.door, opening: ICON.opening }, tone: { door: "calm", opening: "cold" }, label: "open" },
  closed: { icon: { door: ICON.door, opening: ICON.opening }, tone: { door: "calm", opening: "calm" }, label: "closed" },
  no_sensor: { icon: { door: ICON.door, opening: ICON.opening }, tone: { door: "muted", opening: "muted" }, label: "no_sensor" },
  unavailable: { icon: { door: ICON.unavailable, opening: ICON.unavailable }, tone: { door: "muted", opening: "muted" }, label: "problem_unavailable", problem: "unavailable" },
  missing: { icon: { door: ICON.problem, opening: ICON.problem }, tone: { door: "warn", opening: "warn" }, label: "problem_missing_entity", problem: "missing_entity" },
};

// One plan unit: a hundredth of the plan's longer side. Every size on the
// plan is a multiple of it, so symbols look alike on any plan.
// How warm a room is, as a tint of its floor: 18 °C and colder stays
// neutral, 25 °C and warmer is the full tint. Absolute, not against the
// thermostat: a thermostat on eco would make every room look hot. Blue is
// never used here; it belongs to "cold coming in".
const WARM_FROM = 18, WARM_TO = 25;
function roomWarmth(current, isDark) {
  if (current === null || !Number.isFinite(current)) return 0;
  const t = Math.min(1, Math.max(0, (current - WARM_FROM) / (WARM_TO - WARM_FROM)));
  return Math.round(t * 30);
}

// The parts of edge a-b that no edge in `others` covers: a wall shared with
// another room of the same zone is dropped, so the zone reads as one space.
function uncoveredParts(a, b, others, tol) {
  const len = dist(a, b);
  if (!len) return [];
  const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
  const along = (p) => (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
  const off = (p) => Math.abs((p[0] - a[0]) * uy - (p[1] - a[1]) * ux);
  const covered = [];
  for (const [c, d] of others) {
    if (off(c) > tol || off(d) > tol) continue;  // not on the same line
    const lo = Math.max(0, Math.min(along(c), along(d))), hi = Math.min(len, Math.max(along(c), along(d)));
    if (hi - lo > tol) covered.push([lo, hi]);
  }
  covered.sort((x, y) => x[0] - y[0]);
  const parts = [];
  let at = 0;
  for (const [lo, hi] of covered) {
    if (lo > at + tol) parts.push([at, lo]);
    at = Math.max(at, hi);
  }
  if (at < len - tol) parts.push([at, len]);
  return parts.map(([lo, hi]) => [[a[0] + ux * lo, a[1] + uy * lo], [a[0] + ux * hi, a[1] + uy * hi]]);
}

// [x0, y0, x1, y1] around a shape.
function bbox(shape) {
  const xs = shape.map((q) => q[0]), ys = shape.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// Positions along the wall p-q: `at(x)` how far along x lies, `off(x)` how far
// beside it, `point(t)` the spot t along.
// A wall at its true size. A permeable one, known by the id of its `clip`, is
// an outline that stays within that size.
function wallShape(body, clip, extra = "") {
  const points = body.map((q) => q.join(",")).join(" ");
  if (!clip) return `<polygon class="wallbody ${extra}" points="${points}"/>`;
  return `<clipPath id="${esc(clip)}"><polygon points="${points}"/></clipPath><polygon class="wallbody permeable ${extra}" clip-path="url(#${esc(clip)})" points="${points}"/>`;
}

function alongWall(p, q) {
  const len = dist(p, q) || 1;
  const ux = (q[0] - p[0]) / len, uy = (q[1] - p[1]) / len;
  return {
    len,
    at: (x) => (x[0] - p[0]) * ux + (x[1] - p[1]) * uy,
    off: (x) => Math.abs((x[0] - p[0]) * uy - (x[1] - p[1]) * ux),
    point: (t) => [p[0] + ux * t, p[1] + uy * t],
  };
}

// The parts of `shape`'s edges that `other`'s edges run along: the walls two
// rooms share.
function sharedEdges(shape, other, tol) {
  const out = [];
  for (const [p, q] of edges(shape)) {
    const w = alongWall(p, q);
    for (const [r, s] of edges(other)) {
      if (w.off(r) > tol || w.off(s) > tol) continue;
      const lo = Math.max(0, Math.min(w.at(r), w.at(s))), hi = Math.min(w.len, Math.max(w.at(r), w.at(s)));
      if (hi - lo > tol) out.push([w.point(lo), w.point(hi)]);
    }
  }
  return out;
}

// How far two segments on the same wall share it - negative for a gap
// between them; null when they are not on one wall.
function sharedOnWall(p, q, tol) {
  if (!dist(p[0], p[1])) return null;
  const w = alongWall(p[0], p[1]);
  if (w.off(q[0]) > tol || w.off(q[1]) > tol) return null;
  const lo = Math.min(w.at(q[0]), w.at(q[1])), hi = Math.max(w.at(q[0]), w.at(q[1]));
  return Math.min(hi, w.len) - Math.max(lo, 0);
}

// Do two segments lie on the same wall and overlap or touch?
function overlapOnWall(p, q, tol) {
  const shared = sharedOnWall(p, q, tol);
  return shared != null && shared >= -tol;
}

// Do two segments lie on the same wall and share more than an end?
function overlapInside(p, q, tol) {
  const shared = sharedOnWall(p, q, tol);
  return shared != null && shared > tol;
}

// The segment along p's wall that covers both p and q.
function spanOnWall(p, q) {
  const w = alongWall(p[0], p[1]);
  const ts = [0, w.len, w.at(q[0]), w.at(q[1])];
  return [w.point(Math.min(...ts)), w.point(Math.max(...ts))];
}

// `line` running the same way as `old`: a door's first end is its hinge,
// so placing it anew must not turn it round.
function sameWay(old, line) {
  const dot = (line[1][0] - line[0][0]) * (old[1][0] - old[0][0]) + (line[1][1] - line[0][1]) * (old[1][1] - old[0][1]);
  return dot < 0 ? [line[1], line[0]] : line;
}

// A segment of `length` on wall p-q, centred as near `center` as the wall allows.
function segmentOnWall([p, q], center, length) {
  const w = alongWall(p, q);
  const half = Math.min(length, w.len) / 2;
  const at = Math.min(w.len - half, Math.max(half, w.at(center)));
  return [w.point(at - half), w.point(at + half)];
}

// Real lengths: metres in the model, cm on screen.
const metresToCm = (m) => Math.round(m * 1000) / 10;
const cmToMetres = (cm) => cm / 100;

// A typed number; a decimal comma counts like a point.
const parseNumber = (value) => parseFloat(String(value).replace(",", "."));

// Where a tag of tw x th goes beside the segment a-b: in front of it on its
// `side` if free, else slid along the wall or a row further in, or straight
// behind an outer wall; never outside `shape`, its room, unless outside every
// room. Returns the centre and whether it had to move away.
function placeTag({ a, b, side, wall, inFront, tw, th, taken, shape, outlines }) {
  const n = normal(a, b), m = mid(a, b);
  const along = dist(a, b) || 1;
  const u = [(b[0] - a[0]) / along, (b[1] - a[1]) / along];
  const put = (k, depth) => [m[0] + u[0] * k * tw + n[0] * side * depth, m[1] + u[1] * k * tw + n[1] * side * depth];
  const corners = (c) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [c[0] + i * tw / 2, c[1] + j * th / 2]);
  const inRoom = (c) => !shape || corners(c).every((q) => inside(q, shape));
  const outside = (c) => corners(c).every((q) => !outlines.some((sh) => inside(q, sh)));
  const overlap = (c) => taken.reduce((sum, bx) => sum
    + Math.max(0, (tw + bx[2]) / 2 - Math.abs(c[0] - bx[0])) * Math.max(0, (th + bx[3]) / 2 - Math.abs(c[1] - bx[1])), 0);
  const steps = [0, 0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2];
  const front = put(0, inFront);
  const inside_ = [];
  for (let row = 0; row <= 3; row++) for (const k of steps) inside_.push(put(k, inFront + row * th * 1.3));
  const roomy = inside_.filter(inRoom);
  // Straight behind it only: beside an inner wall that would be the next room.
  const behind = [0, 0.5, -0.5].flatMap((k) => [0, 1].map((row) => put(k, -(wall / 2 + th * (0.9 + row * 1.3))))).filter(outside);
  const near = [...roomy.slice(0, 5), ...behind];
  const c = near.find((q) => !overlap(q)) || roomy.find((q) => !overlap(q))
    || [...roomy].sort((x, y) => overlap(x) - overlap(y))[0] || front;
  return { c, moved: dist(c, front) > th * 1.2 && dist(c, m) > inFront + th };
}

// Is point q inside the polygon `shape`?
function inside(q, shape) {
  let hit = false;
  for (const [a, b] of edges(shape)) {
    if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < a[0] + (q[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) hit = !hit;
  }
  return hit;
}

// --- walls and the spaces they enclose ---------------------------------------
//
// Walls are lines along their middle. Where one ends on another, or two
// cross, they are joined there; every closed space between them is a face. A
// room is the face around its point: rooms are never drawn, only found.

// The part of a polygon on the inner side of every edge of a convex one.
function clipTo(poly, convex) {
  const turn = signedArea(convex) >= 0 ? 1 : -1;
  let out = poly;
  for (const [a, b] of edges(convex)) {
    const side = (p) => turn * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
    const kept = [];
    for (const [p, q] of out.length ? edges(out) : []) {
      const sp = side(p), sq = side(q);
      if (sp >= 0) kept.push(p);
      if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) { const t = sp / (sp - sq); kept.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
    out = kept;
  }
  return out;
}

const signedArea = (poly) => edges(poly).reduce((s, [a, b]) => s + a[0] * b[1] - b[0] * a[1], 0) / 2;
const pointKey = (p) => `${Math.round(p[0] * 100) / 100},${Math.round(p[1] * 100) / 100}`;

// Where segment a-b and c-d cross, as t along a-b and u along c-d; null if parallel.
function crossing(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return null;
  const q = [c[0] - a[0], c[1] - a[1]];
  return { t: (q[0] * s[1] - q[1] * s[0]) / den, u: (q[0] * r[1] - q[1] * r[0]) / den };
}

// The point of the endless line through a segment where it crosses another's.
function lineAt([a, b], other) {
  const x = crossing(a, b, ...other);
  return x && [a[0] + (b[0] - a[0]) * x.t, a[1] + (b[1] - a[1]) * x.t];
}

// Every wall cut at the ends of the others on it and where walls cross; a
// stretch two walls both cover is kept once, as the thicker one.
function wallPieces(walls, tol) {
  const pieces = new Map(), nodes = [];
  // Points closer than tol are one corner, however they were worked out:
  // a corner at 33.845 and one at 33.84499… must not part the walls.
  const node = (p) => nodes.find((q) => dist(p, q) < tol) || (nodes.push(p), p);
  for (const w of walls) {
    const [a, b] = w.line, len = dist(a, b);
    if (len < tol) continue;
    const cuts = [0, 1];
    for (const o of walls) {
      if (o === w) continue;
      for (const q of o.line) {
        const t = ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / (len * len);
        const off = Math.abs((q[0] - a[0]) * (b[1] - a[1]) - (q[1] - a[1]) * (b[0] - a[0])) / len;
        if (t * len > tol && (1 - t) * len > tol && off < tol) cuts.push(t);
      }
      const x = crossing(a, b, ...o.line);
      const olen = dist(...o.line);
      if (x && x.t * len > tol && (1 - x.t) * len > tol && x.u * olen > -tol && (1 - x.u) * olen > -tol) cuts.push(x.t);
    }
    cuts.sort((x, y) => x - y);
    const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    for (let i = 1; i < cuts.length; i++) {
      if ((cuts[i] - cuts[i - 1]) * len < tol) continue;
      const p = node(at(cuts[i - 1])), q = node(at(cuts[i]));
      if (p === q) continue;
      const key = [pointKey(p), pointKey(q)].sort().join("|");
      const had = pieces.get(key);
      if (!had || had.thickness < w.thickness) pieces.set(key, { a: p, b: q, wall: w.id, thickness: w.thickness });
    }
  }
  return [...pieces.values()];
}

// The closed spaces of a set of pieces, each as a polygon along the wall
// middles: corners where the walls turn, none where a wall only goes on.
function wallFaces(pieces) {
  const nodes = new Map();
  const node = (p) => { const k = pointKey(p); if (!nodes.has(k)) nodes.set(k, { p, out: [] }); return nodes.get(k); };
  const half = [];
  for (const piece of pieces) {
    const u = node(piece.a), v = node(piece.b);
    if (u === v) continue;
    const h1 = { from: u, to: v }, h2 = { from: v, to: u };
    h1.twin = h2; h2.twin = h1;
    h1.angle = Math.atan2(v.p[1] - u.p[1], v.p[0] - u.p[0]);
    h2.angle = Math.atan2(u.p[1] - v.p[1], u.p[0] - v.p[0]);
    u.out.push(h1); v.out.push(h2); half.push(h1, h2);
  }
  for (const n of nodes.values()) n.out.sort((x, y) => x.angle - y.angle);
  // From each edge, turn as far one way as the next node allows: every
  // bounded face comes out turning the same way round.
  const next = (h) => {
    const out = h.to.out, i = out.indexOf(h.twin);
    return out[(i - 1 + out.length) % out.length];
  };
  const faces = [];
  const seen = new Set();
  for (const h of half) {
    if (seen.has(h)) continue;
    const ring = [];
    let e = h;
    while (!seen.has(e)) { seen.add(e); ring.push(e.from.p); e = next(e); }
    faces.push(ring);
  }
  return faces.map(cleanRing).filter((r) => r.length >= 3 && signedArea(r) > 1e-6);
}

// A ring without spikes (a wall that ends in the room, walked there and
// back) and without corners where it runs straight on.
function cleanRing(ring) {
  let pts = ring.slice();
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[(i - 1 + pts.length) % pts.length], q = pts[i], r = pts[(i + 1) % pts.length];
      const cross = (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]);
      const dot = (q[0] - p[0]) * (r[0] - q[0]) + (q[1] - p[1]) * (r[1] - q[1]);
      if (pointKey(p) === pointKey(r) || (Math.abs(cross) < 1e-6 * (dist(p, q) + dist(q, r)) && dot > 0)) {
        pts.splice(i, 1);
        if (pointKey(p) === pointKey(r)) pts.splice(i % pts.length, 1);
        changed = true;
        break;
      }
    }
  }
  return pts;
}

// The faces of a floor and which room holds each: the smallest face around
// a room's point is its room; a face no room holds is free. `beneath` are
// the outlines of rooms beneath stairs, by area: they part the space as
// walls do, and a room whose point they take keeps what is left of it.
function layoutOf(walls, rooms, tol, beneath = new Map()) {
  const lines = [...beneath.values()].flatMap((poly) => edges(poly).map((line) => ({ line, thickness: 0 })));
  const pieces = wallPieces([...walls, ...lines], tol);
  const faces = wallFaces(pieces).map((poly) => ({ poly, area: signedArea(poly), key: poly.map(pointKey).sort().join(";"), room: null, part: null }));
  // `part`: the room of the list, as one area may have several.
  const take = (face, part) => Object.assign(face, { room: part.area_id, part });
  const hold = (point, part) => {
    const around = faces.filter((f) => !f.room && inside(point, f.poly)).sort((x, y) => x.area - y.area)[0];
    if (around) take(around, part);
  };
  for (const [part, poly] of beneath) hold(pointInside(poly), part);
  const lost = rooms.filter((room) => room.point && [...beneath.values()].some((poly) => inside(room.point, poly)));
  for (const room of rooms) if (room.point && !lost.includes(room)) hold(room.point, room);
  if (lost.length) {
    const whole = layoutOf(walls, rooms, tol).faces;
    for (const room of lost) {
      const was = whole.find((f) => f.part === room);
      const rest = was && faces.filter((f) => !f.room && inside(pointInside(f.poly), was.poly)).sort((x, y) => y.area - x.area)[0];
      if (rest) take(rest, room);
    }
  }
  return { pieces, faces };
}

// The outline of the part of a flight beyond its `cut`, each side beside a
// wall moved onto the wall's line, as a room's walls are its border. A cut
// in a landing takes the landing whole. Null when nothing lies beyond.
function beneathStair(raw, cut, widths, walls, tol) {
  const line = cleanPath(raw), total = pathLength(line);
  if (cut * total > total - tol) return null;
  const { at, u, i: run } = alongPath(line, cut * total), wide = halfOf(widths), last = line.length - 2;
  const before = (k, v) => [line[k][0] - v[0] * wide(k), line[k][1] - v[1] * wide(k)];
  let path = [at, ...line.slice(run + 1)];
  if (run > 0 && dist(line[run], at) < wide(run - 1)) path = [before(run, alongPath(line.slice(run - 1), 0).u), ...line.slice(run)];
  else if (run < last && dist(at, line[run + 1]) < wide(run + 1)) path = [before(run + 1, u), ...line.slice(run + 1)];
  path = cleanPath(path);
  const half = halfOf(widths.slice(1 - path.length));
  const ns = path.slice(1).map((q, i) => normal(path[i], q));
  const beside = (s) => path.map((p, i) => {
    const [m, n] = [ns[i - 1], ns[i]], on = (v, k) => (v ? [v[0] * k * s, v[1] * k * s] : [0, 0]);
    const straight = m && n && Math.abs(m[0] * n[0] + m[1] * n[1]) > 0.999;
    const [d, e] = [straight ? [0, 0] : on(m, half(i - 1)), on(n, half(i))];
    return [p[0] + d[0] + e[0], p[1] + d[1] + e[1]];
  });
  const sides = edges([...beside(1), ...beside(-1).reverse()]).map(([a, b]) => {
    for (const w of walls) {
      if (!parallel([a, b], w.line)) continue;
      const n = normal(...w.line), off = (a[0] - w.line[0][0]) * n[0] + (a[1] - w.line[0][1]) * n[1];
      const along = alongWall(a, b), [t0, t1] = w.line.map(along.at).sort((x, y) => x - y);
      if (off < w.lo - tol || off > w.hi + tol || Math.min(t1, along.len) - Math.max(t0, 0) < tol) continue;
      return [a, b].map((q) => [q[0] - n[0] * off, q[1] - n[1] * off]);
    }
    return [a, b];
  });
  return sides.map((side, i) => {
    const x = crossing(...sides[(i - 1 + sides.length) % sides.length], ...side);
    return x ? [side[0][0] + (side[1][0] - side[0][0]) * x.u, side[0][1] + (side[1][1] - side[0][1]) * x.u] : side[0];
  });
}

// A point well inside a polygon: the middle of its widest span across.
function pointInside(poly) {
  const ys = [...new Set(poly.map((p) => p[1]))].sort((a, b) => a - b);
  let best = [-1, poly[0]];
  for (let i = 1; i < ys.length; i++) {
    const y = (ys[i - 1] + ys[i]) / 2;
    const xs = edges(poly).filter(([a, b]) => (a[1] > y) !== (b[1] > y))
      .map(([a, b]) => a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])).sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) if (xs[k + 1] - xs[k] > best[0]) best = [xs[k + 1] - xs[k], [(xs[k] + xs[k + 1]) / 2, y]];
  }
  return best[1];
}

// What can be selected and edited, and where each kind lives in the house.
// `wall`: it sits on a wall. A wall itself is a line of its own.
// `moves`: a drag on it moves it. A room does not: its walls make it.
// `at` names the field holding where a kind lies (a line, a shape, corners or
// a point); `reach(panel, o)` how far it is drawn beyond that, from the
// helper its drawing uses.
const KINDS = {
  wall: { list: "walls", id: "id", wall: false, moves: true, at: "line", reach: (panel, o) => panel._wallWidth(o) },
  room: { list: "rooms", id: "area_id", wall: false, moves: false, at: "shape" },
  // `clash`: what on a wall may not lie over one another. Doors and windows
  // are both holes in it; a radiator may sit under a window, not on another.
  door: { list: "doors", id: "id", wall: true, moves: true, at: "line", clash: "hole" },
  opening: { list: "openings", id: "id", wall: true, moves: true, at: "line", clash: "hole" },
  radiator: { list: "radiators", id: "id", wall: true, moves: true, at: "line", clash: "radiator" },
  // A fixed-size box: moved along its wall, never stretched.
  room_thermostat: { list: "room_thermostats", id: "id", wall: true, fixed: true, moves: true, at: "line", clash: "room_thermostat" },
  // A flight of stairs: on the floor, not on a wall.
  // Stairs and solid areas are drawn on the grid, not onto walls.
  stair: { list: "stairs", id: "id", wall: false, moves: true, onGrid: true, at: "line", reach: (panel, o) => Math.max(...panel._runUnits(o)) / 2 },
  // A device of the radio mesh, put where it stands; moved by dragging.
  radio: { list: "radios", id: "id", wall: false, moves: true, at: "point" },
  // A solid area: an offset wall, a chimney base, a shaft. Neither wall nor room.
  block: { list: "blocks", id: "id", wall: false, moves: true, onGrid: true, at: "corners" },
  // A size measured between two wall faces: it holds, the rest gives way.
  dimension: { list: "dimensions", id: "id", wall: false, moves: false },
};
// What the id of a room starts with that waits for its area: no area's id
// in Home Assistant has a hyphen.
const NEW_ROOM = "new-room";
// The lists of everything that sits on a wall.
const ON_WALL = Object.values(KINDS).filter((k) => k.wall).map((k) => k.list);
// The lists a wall that moves may change: rooms have a point a knee wall
// must not pass.
const MOVED = ["walls", "rooms", ...ON_WALL];
// What a roof window measures unless another was drawn: a common size, in metres.
const SKYLIGHT_SIZE = { width: 0.78, height: 1.18 };
// The tools that add a door, window, radiator, box or stair.
const OBJECT_TOOLS = ["split", "door", "opening", "radiator", "room_thermostat", "stair", "block"];

// The four corners of a rectangle along the axes, from two opposite ones.
const rectShape = ([[x0, y0], [x1, y1]]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

const edges = (shape) => shape.map((p, i) => [p, shape[(i + 1) % shape.length]]);

const planUnit = (model) => Math.max(model.plan.width, model.plan.height) / 100;

// Plan units per metre: measured, or for a drawn plan the default. An
// imported plan has no real sizes until it is measured.
const planScale = (plan) => plan.scale || (plan.svg ? null : DEFAULT_SCALE);

// A stair's width in the plan units of its floor; without a scale, one to see.
const stairUnitsOn = (floor, width) => (planScale(floor.plan) ? width * planScale(floor.plan) : planUnit(floor) * 8);

// Where a floor's walls and rooms were worked out, kept on the floor and
// never saved: JSON leaves a symbol out.
const LAYOUT = Symbol("layout");
// An area may lie on the plan in several parts, on one floor or on several:
// each part is a room in the lists, and all of them are one room. Which part
// one is, on its floor:
const partKey = (room) => room.svg_id || (room.point ? pointKey(room.point) : room.stair || "");
// What selects a part.
const selOfRoom = (room) => ({ type: "room", id: room.area_id, part: partKey(room) });
// It lies beneath a stair, with no point or shape of its own.
const isPointless = (room) => !room.point && !room.svg_id;
// What is set for the area, and so is the same in all its parts.
const ROOM_SETTINGS = ["temperature_entity_id", "cold", "hand_in_cold"];
// Where this device remembers that the side area is folded away.
const SIDE_KEY = "better_home_management.side_hidden";

// What a call is refused with when the connection to Home Assistant is gone.
const ERR_CONNECTION_LOST = 3;
// What the integration refuses with while it is being set up.
const ERR_NOT_LOADED = "not_loaded";
// What an object cannot be stored without, apart from a room its area.
const NEEDED = { doors: "areas", openings: "area_id", radiators: "area_id", room_thermostats: "area_id", radios: "node" };
// What the backend stores as it is sent; only where things lie is tidied.
// How long a window waits to count once opened, and to stop once shut.
// What the links of the radio mesh are coloured by, the first unless chosen:
// how good the backend calls them, the power received, or their network. Or
// no links, but the floor in the colours of the power received on it.
const MESH_BY = ["quality", "signal", "heat", "parent"];
const MESH_KEY = "better-home-management-mesh-by", NET_KEY = "better-home-management-mesh-network";
// The kinds of problem, the most pressing first: what wastes heat now, what
// has to be put right on the plan, what only does not answer.
const PROBLEM_ORDER = ["heated_window_open", "heated_cold_through_doors", "room_temperature_refused", "missing_entity", "unknown_area", "area_not_on_plan", "unavailable"];
// How often the mesh is read again while it is shown.
const MESH_EVERY = 5 * 60 * 1000;
// The bands the power received is shown in, in dBm, the best first. A Thread
// link is strong with 20 dB above what a receiver needs, about -100, medium
// with 10; planned for is another 10, for doors, people and weather.
const SIGNAL_BANDS = [
  { from: -70, colour: "var(--signal-good)", label: "≥ −70" },
  { from: -80, colour: "var(--signal-fair)", label: "−80 … −70" },
  { from: -90, colour: "var(--signal-weak)", label: "−90 … −80" },
  { from: -Infinity, colour: "var(--signal-bad)", label: "< −90 dBm" },
];
const bandOf = (value, bands) => bands.find((b) => value >= b.from);
// How many devices a list of the mesh shows before it is unfolded.
const MESH_ROWS = 5;
// The heatmap's scale of the power received: the same in every house, so that
// weak is weak everywhere.
const HEAT_POWER = [-80, -70, -60, -50, -40];
const DELAYS = ["open_delay", "close_delay"];
// What shades a window: in front of it and behind it.
const COVERS = ["outer_cover", "inner_cover"];
// Covers that are no shade but a way in.
const NO_SHADE = new Set(["door", "garage", "gate", "window"]);
// How long a cover may take to report that it moves, in ms.
const COVER_WITHIN = 20000;
const KEPT = ["areas", "area_id", "entity_id", "temperature_entity_id", "node", "cold", "open_delay", "close_delay", "room_below", "fixed", "outer_cover", "inner_cover"];
// How often a store is tried while the integration or the connection comes
// back, and how long it waits in between, in ms.
const STORE_TRIES = 10, STORE_PAUSE = 1000;
// How long an answer may take, in ms.
const ANSWER_WITHIN = 15000;
// How often a failed store is tried again by itself, how long it waits in
// between, and how long leaving the editor waits for one, in ms.
const KEEP_TRIES = 5, KEEP_PAUSE = 10000, LEAVE_WITHIN = 1000;
// From when on a store under way is worth showing, in ms.
const SLOW_AFTER = 3000;
// A stored house as it came, to see whether it was changed elsewhere since.
// Whether it calculates is no part of the drawing.
const asStored = (house) => JSON.stringify({ ...house, enabled: null });
// What could not be stored yet when the panel was left for another page of
// Home Assistant, which makes a new one on the way back.
let leftOver = null;

// The kind of device each list's objects take, for the only free one to be
// picked when an object comes into a room.
const DEVICE_KIND = { doors: "contact", openings: "contact", radiators: "thermostat", room_thermostats: "thermostat" };

// Is anything on the plan of this floor: an imported drawing or any object?
const isDrawn = (floor) => !!floor.plan.svg || Object.values(KINDS).map((k) => k.list).some((list) => floor[list]?.length);

// Are two segments parallel?
const secondsTo = (when) => Math.max(0, Math.round((new Date(when) - Date.now()) / 1000));
const parallel = ([a, b], [c, d]) => Math.abs((b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0])) <= 1e-6 * dist(a, b) * dist(c, d);

// A name without the floor's name at its start or end: "Upstairs Kitchen" on
// Upstairs is "Kitchen". A name that is nothing but the floor's stays.
const withoutFloor = (name, floor) => {
  const f = floor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rest = name.replace(new RegExp(`^${f}[\\s\\-–:/]+|[\\s\\-–:/]+${f}$`, "i"), "");
  return rest.trim() ? rest : name;
};

// A choice as one line of text: its label, and what tells it apart.
const optionText = (o) => (o.note ? `${o.label} · ${o.note}` : o.label);

// The same, but for what is not there or null alike, and a hair's breadth.
const alike = (a, b) => {
  if (a === b || (a ?? null) === (b ?? null)) return true;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-3;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => alike(a[k], b[k]));
};

const uid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const clone = (v) => JSON.parse(JSON.stringify(v));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// --- the element ------------------------------------------------------------

class BetterHomeManagementPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._house = null;
    this._draft = null;
    // The floor shown, by id; unset or gone, the one the panel opens with.
    this._floor = null;
    this._result = null;
    this._t = {};
    this._selected = null;
    this._tool = "select";
    this._undo = [];
    this._redo = [];
    this._gesture = null;
    this._chain = null; this._hover = null;
    this._signature = "";
    this._built = false;
  }

  // Home Assistant sets these. hass changes on every state change anywhere,
  // so rendering waits until something the plan shows has changed.
  _choices = new Map();
  _makes = new Map();  // the fields that also make something new, and what

  set hass(hass) {
    const first = !this._hass;
    const floorsChanged = !first && hass.floors !== this._hass.floors;
    this._hass = hass;
    this.toggleAttribute("dark", !!hass.themes?.darkMode);
    if (first) this._init();
    else if (floorsChanged && this._house) { this._house = this._withHaFloors(this._house); this._keepFloor(); this._render(); }
    else this._maybeRender();
  }
  get hass() { return this._hass; }
  set narrow(v) { this._narrow = v; this.toggleAttribute("narrow", !!v); if (this._built) this._render(); }
  set panel(p) { this._panel = p; }

  connectedCallback() {
    if (this._house) {
      leftOver = null;
      if (this._open.length || this._unconfirmed) this._autosave();
    }
    if (this._hass && !this._unsubscribe && this._house) this._subscribe();
    this._keepMeshFresh(this._meshShown);
  }

  disconnectedCallback() {
    Promise.resolve(this._writing).then(() => {
      if (!this.isConnected && this._open.length) leftOver = { left: this._draft || this._left, storedDraft: this._storedDraft, known: this._known };
    });
    this._hass?.connection.removeEventListener("ready", this._reconnected);
    this._followRoom(null);
    this._keepMeshFresh(false);
    clearInterval(this._ticking);
    this._ticking = null;
    if (this._unsubLabels) {
      this._unsubLabels.then((unsub) => unsub()).catch(() => {});
      this._unsubLabels = null;
    }
    if (this._unsubscribe) {
      this._unsubscribe.then((unsub) => unsub()).catch(() => {});
      this._unsubscribe = null;
    }
  }

  async _init() {
    const lang = (this._hass.locale?.language || this._hass.language || "en").split("-")[0];
    const base = this._panel.config.static;
    const version = this._panel?.config?.version || "";
    for (const candidate of [lang, "en"]) {
      try {
        const res = await fetch(`${base}/i18n/${candidate}.json?v=${version}`);
        if (res.ok) { this._t = await res.json(); break; }
      } catch (_) { /* try the next language */ }
    }
    this._build();
    try {
      const stored = await this._hass.callWS({ type: `${this._domain}/get` });
      this._known = asStored(stored);
      this._house = this._withHaFloors(stored);
      // Drawn on only while nobody changed the plan since.
      if (leftOver?.known === this._known) { this._left = leftOver.left; this._storedDraft = leftOver.storedDraft; }
      leftOver = null;
      // It stays while floors are drawn, emptied or made the favorite.
      if (this._house) this._floor = this._firstFloor(this._house).id;
    } catch (err) {
      this._fatal = err.message || String(err);
    }
    await this._loadLabels();
    this._subscribe();
    this._render();
  }

  // The names of Home Assistant's labels: the units are labels, and the
  // panel gets the areas' labels but not what they are called.
  async _loadLabels() {
    try {
      const labels = await this._hass.callWS({ type: "config/label_registry/list" });
      this._labels = new Map(labels.map((l) => [l.label_id, l.name]));
    } catch (err) {
      console.error(`${this._domain}: labels not loaded`, err);
      this._labels = new Map();
    }
  }

  // The connection is back: what it kept from being stored is stored.
  _reconnected = () => { if (this._open.length || this._unconfirmed) this._autosave(); };

  _subscribe() {
    this._hass.connection.addEventListener("ready", this._reconnected);
    this._unsubLabels ||= this._hass.connection.subscribeEvents(
      () => this._loadLabels().then(() => this._render()), "label_registry_updated");
    this._unsubscribe = this._hass.connection.subscribeMessage(
      (result) => {
        const before = this._result;
        this._result = result;
        // Measured or scanned, here or elsewhere: it is read again.
        if (before && before.mesh !== result.mesh) this._loadMesh(false, true);
        this._rejoined(before?.rejoins || {}, result.rejoins || {});
        // Forgotten there, its window is not opened by the next one to start it.
        if (before?.rejoins?.[this._rejoinShown] && !result.rejoins?.[this._rejoinShown]) this._rejoinShown = null;
        this._sentCovers?.forEach((hear) => hear());
        // A room asked for while the integration was still loading is asked for again.
        if (this._room?.failed) this._room = null;
        // With nothing left to list it is closed, not only empty.
        if (!result.problems?.length) this._problemsOpen = false;
        this._render();
      },
      { type: `${this._domain}/subscribe` },
    );
    this._unsubscribe.catch((err) => { this._fatal = err.message || String(err); this._render(); });
    // Whether the house has a radio mesh decides whether it is offered at all.
    this._loadMesh(false, true);
    // Refusals come with a key; their words are loaded once.
    Promise.resolve(this._hass.loadBackendTranslation?.("exceptions", this._domain))
      .catch((err) => console.warn(`${this._domain}: refusal texts not loaded`, err));
  }

  tr(key, vars = {}) {
    let s = this._t[key] ?? key;
    for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, v);
    return s;
  }

  _num(value, digits = 1) {
    const lang = this._hass.locale?.language || this._hass.language || "en";
    return new Intl.NumberFormat(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  }

  // What a new window waits once opened and once shut.
  get _delays() { return Object.fromEntries(DELAYS.map((name) => [name, this._panel?.config?.[name] ?? 0])); }
  get _maxSkylight() { return this._panel?.config?.max_skylight ?? 0; }
  get _maxDelay() { return this._panel?.config?.max_delay ?? 0; }
  // The integration's domain, which prefixes its websocket commands.
  get _domain() { return this._panel.config.domain; }

  get _maxDoorAngle() { return this._panel?.config?.max_door_angle ?? 0; }
  // Nothing until the backend stores slopes: then the panel offers them.
  get _maxSlope() { return this._panel?.config?.max_slope_angle ?? 0; }
  get _maxKnee() { return this._panel?.config?.max_knee ?? 0; }
  get _maxWall() { return this._panel?.config?.max_wall ?? 0; }
  // The narrowest and widest flight, in metres.
  // The side of a door where no room is.
  get _outside() { return this._panel?.config?.outside; }

  get _stairWidths() { return [this._panel?.config?.min_stair ?? 0, this._panel?.config?.max_stair ?? 0]; }
  get _maxLocks() { return this._panel?.config?.max_locks ?? 2; }

  get _sideHidden() {
    if (this.__sideHidden === undefined) {
      try { this.__sideHidden = localStorage.getItem(SIDE_KEY) === "1"; } catch (err) {
        console.warn("Better Home Management: cannot read whether the side area was folded:", err);
        this.__sideHidden = false;
      }
    }
    return this.__sideHidden;
  }

  // Kept on this device only: a phone may fold it, a desktop not.
  set _sideHidden(value) {
    this.__sideHidden = value;
    try { localStorage.setItem(SIDE_KEY, value ? "1" : ""); } catch (err) { console.warn("Better Home Management: the folded side area is kept for this visit only:", err); }
  }

  // What needs the card - a value to type, the legend, a problem's name -
  // brings it back.
  _showCard() { if (this._sideHidden) this._sideHidden = false; }

  // The tool buttons name themselves where they have the room: above the
  // plan on a wide screen. Elsewhere only the active one is named.
  get _toolLabels() { return this._sideHidden && !this._narrow; }

  // The tools sit above the plan where the side area is not beside it - on
  // a phone, or folded away - and in the side area otherwise.
  get _toolsOnStage() { return this._narrow || this._sideHidden; }

  get _isAdmin() { return !!this._hass?.user?.is_admin; }
  get _editing() { return this._draft !== null; }
  // The floor shown, of the draft while editing: everything drawn is on it.
  get _model() { return this._floorOf(this._draft || this._house); }

  // A room takes the shape of the walls around its point. Worked out again
  // whenever walls or points change; the shape is never part of what is saved.
  _derive(floor) {
    if (!floor) return floor;
    const key = JSON.stringify([floor.walls || [], floor.rooms.map((r) => [r.area_id, r.point || null]), this._beneathKey(floor), planScale(floor.plan)]);
    if (floor[LAYOUT]?.key === key && floor.rooms.every((r) => "shape" in r)) return floor;
    const beneath = this._roomsBeneath(floor);
    const lay = { ...layoutOf(floor.walls || [], floor.rooms, this._axisTol(floor), beneath), beneath };
    for (const room of floor.rooms) {
      const face = lay.faces.find((f) => f.part === room);
      Object.defineProperty(room, "shape", { value: face ? face.poly : null, writable: true, configurable: true, enumerable: false });
    }
    floor[LAYOUT] = { key, ...lay };
    return floor;
  }

  _beneathKey(floor) {
    return (floor.stairs || []).filter((s) => s.room_below).map((s) => [s.room_below, s.line, runWidths(s), s.cut]);
  }

  // Does a stair of the floor give this room its place? One with a point has
  // walls of its own, and reaches as far as they do.
  _isBeneath(floor, room) {
    return isPointless(room) && (floor.stairs || []).some((s) => this._beneathRoom(floor, s) === room);
  }

  // The room that has its place beneath this stair alone, if there is one.
  // One stored before rooms named their stair is found by its area.
  _beneathRoom(floor, stair) {
    return floor.rooms.find((r) => isPointless(r) && r.area_id === stair.room_below && (!r.stair || r.stair === stair.id)) || null;
  }

  // The room at the middle of the part of a flight beyond its cut.
  _roomUnder(stair, model) {
    const line = cleanPath(stair.line), { at } = alongPath(line, (1 + (stair.cut ?? 0.5)) / 2 * pathLength(line));
    return model.rooms.filter((r) => r.shape && inside(at, r.shape))
      .sort((x, y) => Math.abs(signedArea(x.shape)) - Math.abs(signedArea(y.shape)))[0] || null;
  }

  // The outlines of rooms beneath stairs that stand free in this room: its
  // own outline runs around them.
  _freeBeneath(room, model) {
    return [...this._derive(model)[LAYOUT].beneath]
      .filter(([part, poly]) => part !== room && inside(pointInside(poly), room.shape)).map(([, poly]) => poly);
  }

  // Where a stair changes floor: a room beneath it keeps some of the flight.
  _cutOf(stair, cut) {
    return stair.room_below ? Math.min(cut, Math.floor((1 - planUnit(this._model) / (pathLength(stair.line) || 1)) * 100) / 100) : cut;
  }

  // The outlines of the rooms beneath the stairs of a floor, by room.
  _roomsBeneath(floor) {
    const scale = planScale(floor.plan), unit = planUnit(floor);
    const walls = (floor.walls || []).map((w) => {
      const [lo, hi] = wallSides(w.ref, (scale && w.thickness * scale) || unit * 0.3);
      return { line: w.line, lo, hi };
    });
    const out = new Map();
    for (const s of floor.stairs || []) {
      const room = this._beneathRoom(floor, s);
      if (!room) continue;
      const poly = beneathStair(s.line, s.cut ?? 0.5, runWidths(s).map((w) => stairUnitsOn(floor, w)), walls, unit * 0.5);
      if (poly) out.set(room, poly);
    }
    return out;
  }

  // A room beneath a stair goes with it, and a stair does not name a room
  // that is gone.
  _pairStairRooms(floor, before) {
    const was = new Set((before?.rooms || []).filter((r) => this._isBeneath(before, r)).map((r) => r.area_id));
    floor.rooms = floor.rooms.filter((r) => !isPointless(r) || !was.has(r.area_id) || this._isBeneath(floor, r));
    // What named it takes the room that has its space now.
    for (const id of was) {
      if (floor.rooms.some((r) => r.area_id === id)) continue;
      const beside = (o, not) => (o.line && this._doorSides(...o.line, floor).find((a) => a && a !== this._outside && a !== not)) || null;
      for (const d of floor.doors || []) {
        const i = d.areas.indexOf(id);
        if (i >= 0) d.areas[i] = beside(d, d.areas[1 - i]) ?? id;
      }
      for (const kind of ["openings", "radiators", "room_thermostats"]) {
        for (const o of floor[kind] || []) if (o.area_id === id) o.area_id = beside(o) ?? id;
      }
    }
    for (const s of floor.stairs || []) {
      if (!s.room_below || this._beneathRoom(floor, s)) continue;
      // Its own room is gone, and no other of that area reaches beneath it.
      const old = (before?.stairs || []).find((x) => x.id === s.id), had = old && old.room_below === s.room_below && this._beneathRoom(before, old);
      if (!floor.rooms.some((r) => r.area_id === s.room_below) || (had && this._roomUnder(s, this._derive(floor))?.area_id !== s.room_below)) s.room_below = null;
    }
  }

  // A part of a room given another area: what belongs to it goes along. An
  // area already on the plan keeps its settings, and one that stays there in
  // another part keeps its own.
  _reassignRoom(m, room, value) {
    const old = room.area_id, others = this._draft.floors.flatMap((f) => f.rooms).filter((r) => r !== room);
    if (others.some((r) => r.area_id === old || r.area_id === value)) for (const k of ROOM_SETTINGS) delete room[k];
    const stays = m.rooms.some((r) => r !== room && r.area_id === old);
    // Where the area has another part on this floor, only what lies at this one.
    const goes = (o) => !stays || (o.roof && this._inPart(o.roof.point, room)) || (!!o.line && this._probesBeside(...o.line, m).some((p) => this._inPart(p, room)));
    for (const d of m.doors) {
      if (!goes(d)) continue;
      // Between two parts of the area only this one's side changes.
      const both = stays && d.areas.every((a) => a === old);
      d.areas = d.areas.map((a, i) => (a === old && !(both && i) ? value : a));
    }
    for (const kind of ["openings", "radiators", "room_thermostats"]) {
      for (const o of m[kind] || []) if (o.area_id === old && goes(o)) o.area_id = value;
    }
    const over = (m.stairs || []).filter((s) => s.room_below === old && (isPointless(room) ? this._beneathRoom(m, s) === room : !stays));
    for (const s of over) s.room_below = value;
    room.area_id = value;
  }

  // Does `p` lie in this part? One of an imported plan is asked its drawing.
  _inPart(p, room) {
    if (room.shape) return inside(p, room.shape);
    const el = room.svg_id && this._svg.querySelector(`g.import #${CSS.escape(room.svg_id)}`), ctm = this._svg.getScreenCTM();
    if (!el?.isPointInFill || !ctm) return false;
    return el.isPointInFill(new DOMPoint(p[0], p[1]).matrixTransform(ctm).matrixTransform(el.getScreenCTM().inverse()));
  }

  // The parts of an area on a floor that have a shape.
  _partsOf(model, areaId) {
    return model.rooms.filter((r) => r.area_id === areaId && r.shape);
  }

  // The part of an area a wall object lies at, else its first.
  _partAt(line, areaId, model) {
    const parts = this._partsOf(model, areaId);
    return (parts.length > 1 && line && parts.find((r) => this._probesBeside(...line, model).some((p) => inside(p, r.shape)))) || parts[0] || null;
  }

  // What is set for a room holds in all its parts: what `before` did not have
  // is what was set now, and a new part takes what the others have.
  _shareSettings(before) {
    const parts = new Map();
    for (const f of this._draft.floors) for (const r of f.rooms) parts.set(r.area_id, [...(parts.get(r.area_id) || []), r]);
    const was = new Map(before.floors.flatMap((f) => f.rooms).map((r) => [r.area_id, r]));
    const said = (r) => JSON.stringify(ROOM_SETTINGS.map((k) => r[k] ?? null));
    for (const [id, all] of parts) {
      if (all.length < 2) continue;
      const set = all.filter((r) => ROOM_SETTINGS.some((k) => k in r)), old = was.get(id);
      const from = (old && set.find((r) => said(r) !== said(old))) || set[0];
      if (from) for (const r of all) for (const k of ROOM_SETTINGS) if (k in from) r[k] = clone(from[k] ?? null);
    }
  }

  // The spaces of the floor shown that no room holds yet.
  _freeFaces(model) {
    return this._derive(model)[LAYOUT].faces.filter((f) => !f.room);
  }

  _floorOf(house) {
    if (!house) return null;
    return this._derive(house.floors.find((f) => f.id === this._floor) || this._firstFloor(house));
  }

  // One that is gone leaves the floor shown to the one the panel opens with.
  _keepFloor() {
    const house = this._draft || this._house;
    if (!house.floors.some((f) => f.id === this._floor)) this._floor = this._firstFloor(house).id;
  }

  // The floor the panel opens with: the favorite, else the lowest one drawn.
  _firstFloor(house) {
    return house.floors.find((f) => f.id === house.favorite_floor) || house.floors.find(isDrawn) || house.floors[0];
  }

  // The plan `step` places on from the one shown, in the order of the
  // floors: -1 is the floor below, 1 the one above.
  _floorNext(step) {
    const floors = (this._draft || this._house)?.floors || [];
    const i = floors.findIndex((f) => f.id === this._model?.id);
    return i < 0 ? null : floors[i + step] || null;
  }

  // The floor that shows through while editing: the one below, or for the
  // lowest the one above.
  _traceFloor() { return this._floorNext(-1) || this._floorNext(1); }

  // Where a point of `other` lies on this floor: the floors' anchors on top
  // of each other. Until both have one, the plans share their coordinates.
  _mapFrom(other) {
    const { k, dx, dy } = this._traceMap(other);
    return (p) => [p[0] * k + dx, p[1] * k + dy];
  }

  // The same as a scale and a shift: metres stay metres where both plans
  // know their scale, and the anchors fall on top of each other.
  _traceMap(other) {
    const here = this._model, from = planScale(other?.plan || {}), to = planScale(here?.plan || {});
    const k = from && to ? to / from : 1;
    const a = other?.anchor, b = here?.anchor;
    return a && b ? { k, dx: b[0] - a[0] * k, dy: b[1] - a[1] * k } : { k, dx: 0, dy: 0 };
  }

  // The wall corners of the traced floor, where this one's walls may catch.
  _traceCorners() {
    const trace = this._editing ? this._traceFloor() : null;
    if (!trace) return [];
    const to = this._mapFrom(trace);
    return (trace.walls || []).flatMap((w) => w.line.map(to));
  }

  // The whole house as one model, for what spans floors: lists, chains, labels.
  _whole(house) {
    house.floors.forEach((f) => this._derive(f));
    const all = Object.fromEntries(Object.values(KINDS).map((k) => [k.list, house.floors.flatMap((f) => f[k.list] || [])]));
    return { ...this._floorOf(house), ...all };
  }

  // Show the floor the object `sel` is drawn on.
  _showFloorOf(sel) {
    if (sel?.type === "unit") return this._showFloorOfUnit(sel.id);
    const floor = sel?.type === "mesh" ? this._meshPlaces().get(sel.id)?.floor
      : [this._model, ...((this._draft || this._house)?.floors || [])].find((f) => f && this._objectOf(f, sel));
    if (floor) this._floor = floor.id;
  }

  // A unit that is not on this floor: the floor with most of its area, which
  // is its main part; of two with as much, the nearer, then the upper one.
  _showFloorOfUnit(labelId) {
    const floors = (this._draft || this._house).floors, here = floors.findIndex((f) => f.id === this._model.id);
    const found = floors.map((floor, i) => ({ floor, i, away: Math.abs(i - here), rooms: floor.rooms.filter((r) => this._inUnit(r.area_id, labelId)) }))
      .filter((f) => f.rooms.length);
    if (!found.length || found.some((f) => f.i === here)) return;
    for (const f of found) {
      this._derive(f.floor);
      f.area = f.rooms.reduce((sum, r) => sum + (this._roomArea(r, f.floor) || 0), 0);
    }
    this._floor = found.sort((a, b) => b.area - a.area || a.away - b.away || b.i - a.i)[0].floor.id;
  }

  // The floors are Home Assistant's: one plan per floor there, in its order.
  // A stored plan whose floor is gone stays while something is drawn on it.
  _withHaFloors(house) {
    const ha = Object.values(this._hass.floors || {}).sort((a, b) => (a.level ?? 0) - (b.level ?? 0));
    if (!house || !ha.length) return house;
    const plan = { ...house.floors[0].plan, svg: null };
    const own = ha.map((f) => house.floors.find((p) => p.floor_id === f.floor_id)
      || { id: `floor_${f.floor_id}`, floor_id: f.floor_id, plan, walls: [], rooms: [], doors: [], openings: [], radiators: [], room_thermostats: [] });
    return { ...house, floors: [...own, ...house.floors.filter((p) => !own.includes(p) && isDrawn(p))] };
  }

  _floorName(floor, index) {
    return this._hass.floors?.[floor.floor_id]?.name || this.tr("floor_n", { n: index + 1 });
  }

  // A house with one floor shows nothing of floors: it looks as it always did.
  get _hasFloors() { return ((this._draft || this._house)?.floors.length || 0) > 1; }

  _floorChoice() {
    if (!this._hasFloors) return "";
    const floors = (this._draft || this._house).floors;
    const step = (action, by, icon) => `<button class="icon" data-action="${action}" ${this._floorNext(by) ? "" : "disabled"} title="${esc(this.tr(action.replace("-", "_")))}"><ha-icon icon="${icon}"></ha-icon></button>`;
    return `<div class="floors"><div class="floor">${this._choice("floor", floors.map((f, i) => ({ value: f.id, label: this._floorName(f, i) })), this._model.id, { label: this.tr("floor") })}</div>
      <div class="floor-steps">${step("floor-up", 1, ICON.up)}${step("floor-down", -1, ICON.down)}</div></div>`;
  }

  // --- Home Assistant lookups ---------------------------------------------

  // An area of the floor shown goes without that floor's name: the floor is
  // already on screen. Areas of other floors keep it.
  // Nor does it carry the name of its unit: the unit says it beside it.
  _areaName(areaId) {
    if (areaId === this._outside) return this.tr("outside");
    const area = this._hass.areas?.[areaId];
    // Drawn, but not yet given its area.
    if (!area && areaId.startsWith(NEW_ROOM)) return this.tr("room");
    if (!area) return areaId;
    const shown = (this._draft || this._house) ? this._model.floor_id : null;
    const floor = area.floor_id && area.floor_id === shown ? this._hass.floors?.[shown]?.name : null;
    return [floor, ...this._unitsOf(areaId).map((u) => u.name)].filter(Boolean).reduce(withoutFloor, area.name);
  }

  // The units an area belongs to: those of its labels the house takes as units.
  _unitsOf(areaId) {
    const labels = this._hass.areas?.[areaId]?.labels || [];
    return this._units.filter((u) => labels.includes(u.label_id));
  }

  // Does an area carry a unit's label?
  _inUnit(areaId, labelId) { return (this._hass.areas?.[areaId]?.labels || []).includes(labelId); }

  // The units on a floor: for each, where it ends - every stretch of its
  // rooms' edges with no room of the same unit beyond the wall, as [from,
  // to, way into the room] - its parts, rooms joined through a wall, and
  // the units beyond its border. The far side is looked up just past the
  // thickest wall, every half plan unit.
  _unitPlan(model) {
    const unit = planUnit(model), step = unit * 0.5;
    const reach = Math.max(unit * 0.5, ...(model.walls || []).map((w) => this._wallWidth(w))) + unit * 0.3;
    const beyond = (p) => model.rooms.find((r) => r.shape && inside(p, r.shape));
    const plan = new Map();
    for (const { label_id: labelId } of this._units) {
      const rooms = model.rooms.filter((r) => r.shape && this._inUnit(r.area_id, labelId));
      if (!rooms.length) continue;
      const link = new Map(rooms.map((r) => [r, r]));
      const root = (a) => (link.get(a) === a ? a : root(link.get(a)));
      const border = [], touches = new Set();
      for (const room of rooms) {
        room.shape.forEach((p, i) => {
          const q = room.shape[(i + 1) % room.shape.length], len = dist(p, q);
          if (len < 1e-6) return;
          const u = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
          // The edge's normal that points into the room.
          let n = [-u[1], u[0]];
          const m = mid(p, q);
          if (!inside([m[0] + n[0] * unit * 0.2, m[1] + n[1] * unit * 0.2], room.shape)) n = [-n[0], -n[1]];
          const steps = Math.max(1, Math.round(len / step));
          let from = null;
          for (let k = 0; k <= steps; k++) {
            let open = false;
            if (k < steps) {
              const t = (k + 0.5) * len / steps;
              const other = beyond([p[0] + u[0] * t - n[0] * reach, p[1] + u[1] * t - n[1] * reach]);
              if (other && link.has(other)) link.set(root(other), root(room));
              else {
                open = true;
                for (const x of this._units) if (other && this._inUnit(other.area_id, x.label_id)) touches.add(x.label_id);
              }
            }
            if (open && from == null) from = k * len / steps;
            if (!open && from != null) {
              const to = k * len / steps;
              border.push([[p[0] + u[0] * from, p[1] + u[1] * from], [p[0] + u[0] * to, p[1] + u[1] * to], n]);
              from = null;
            }
          }
        });
      }
      const parts = new Map();
      for (const r of rooms) parts.set(root(r), [...(parts.get(root(r)) || []), r]);
      plan.set(labelId, { border, parts: [...parts.values()], touches });
    }
    return plan;
  }

  // Each unit's colour, the same on every floor, in the order the units were
  // made, so a new unit never recolours an old one. Worked out once per house.
  _unitColours() {
    const house = this._draft || this._house;
    const floors = (house?.floors || []).map((f) => this._derive(f));
    // Everything the borders depend on: the walls, the rooms and their labels.
    const key = JSON.stringify([this._units.map((u) => u.label_id), floors.map((f) => [f.walls || [], this._beneathKey(f),
      f.rooms.map((r) => [r.area_id, r.point, this._hass.areas?.[r.area_id]?.labels || []])])]);
    if (this._colourMemo?.key === key) return this._colourMemo.colours;
    const touches = new Map(this._units.map((u) => [u.label_id, new Set()]));
    for (const f of floors) {
      for (const [id, { touches: t }] of this._unitPlan(f)) for (const o of t) { touches.get(id)?.add(o); touches.get(o)?.add(id); }
    }
    const colours = new Map();
    // The first colour no earlier unit has; once all are given, the first
    // none of its neighbours has.
    for (const u of this._units) {
      const used = new Set(colours.values());
      const taken = new Set([...touches.get(u.label_id)].map((o) => colours.get(o)).filter((c) => c != null));
      let c = 0;
      while (used.size < UNIT_COLOURS ? used.has(c) : taken.has(c)) c++;
      colours.set(u.label_id, c);
    }
    this._colourMemo = { key, colours };
    return colours;
  }

  // How a unit is drawn: its palette colour, dashed once the palette is used up.
  _unitLook(labelId, colours = this._unitColours()) {
    const c = colours.get(labelId) ?? 0;
    return { cls: `u${c % UNIT_COLOURS}`, dashed: c >= UNIT_COLOURS };
  }

  // The units in focus: the one tapped, or those of the room tapped.
  _unitFocus() {
    const sel = this._selected;
    if (sel?.type === "unit") return new Set([sel.id]);
    if (sel?.type === "room") {
      const ids = this._units.filter((u) => this._inUnit(sel.id, u.label_id)).map((u) => u.label_id);
      return ids.length ? new Set(ids) : null;
    }
    return null;
  }

  // Every unit of the house, with its label's name.
  get _units() {
    return ((this._draft || this._house)?.units || [])
      .map((u) => ({ ...u, name: this._labels?.get(u.label_id) || u.label_id }));
  }

  // An area's name where the plan is not beside it: with its unit, apart.
  _areaText(areaId) {
    const units = this._unitNote(areaId);
    return `${esc(this._areaName(areaId))}${units ? ` <span class="unit-of">${esc(units)}</span>` : ""}`;
  }

  // An area on the card of room `from`: with its unit where that is another.
  _areaTextFrom(areaId, from) {
    const unit = (id) => this._unitsOf(id).map((u) => u.label_id).join();
    return unit(areaId) === unit(from) ? esc(this._areaName(areaId)) : this._areaText(areaId);
  }

  // The units to name beside an area: a name that still says the unit,
  // being nothing but it, does not need it twice.
  _unitNote(areaId) {
    const name = this._areaName(areaId).toLocaleLowerCase();
    return this._unitsOf(areaId).map((u) => u.name).filter((n) => !name.includes(n.toLocaleLowerCase())).join(", ");
  }

  // A room without an area yet has no name on the plan: its id is nobody's word.
  _roomName(room) {
    return this._hass.areas?.[room.area_id] ? this._areaName(room.area_id) : "";
  }

  _entityArea(entityId) {
    const entry = this._hass.entities?.[entityId];
    if (!entry) return null;
    return entry.area_id || this._hass.devices?.[entry.device_id]?.area_id || null;
  }

  // A contact is named after its device ("Küche Fenster"), not its entity
  // ("Küche Fenster Zustand"): the device is what hangs on the wall.
  _entityName(entityId) {
    if (!entityId) return "";
    const deviceId = this._hass.entities?.[entityId]?.device_id;
    const device = deviceId ? this._hass.devices?.[deviceId] : null;
    if (device) return device.name_by_user || device.name;
    return this._hass.states[entityId]?.attributes?.friendly_name || entityId;
  }

  // How the backend saw a door or opening. While editing, a new object has
  // no verdict yet; it shows as what it will be once a contact reports.
  _look(id, entityId) {
    return this._result?.looks?.[id] ?? (entityId ? "closed" : "no_sensor");
  }

  _openingName(opening) {
    if (opening.fixed) return `${this._areaName(opening.area_id)} – ${this.tr("window_fixed")}`;
    return opening.entity_id ? this._entityName(opening.entity_id) : `${this._areaName(opening.area_id)} – ${this.tr("no_sensor")}`;
  }

  // What leads from one room into another: the doors, and the walls that shut
  // nothing off, which are open for good.
  _ways(model) {
    return [
      ...model.doors.map((d) => ({ id: d.id, areas: d.areas, door: d, open: this._look(d.id, d.entity_id) === "open" })),
      ...(model.walls || []).filter((w) => w.permeable).flatMap((w) => (w.between || []).map((areas) => ({ id: w.id, areas, wall: w, open: true }))),
    ];
  }

  // Rooms joined by open doors form one zone: area id -> zone id.
  _zones(model) {
    const parent = new Map(model.rooms.map((r) => [r.area_id, r.area_id]));
    const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
    for (const { areas, open } of this._ways(model)) {
      if (open && areas.every((a) => parent.has(a))) parent.set(find(areas[0]), find(areas[1]));
    }
    return new Map([...parent.keys()].map((a) => [a, find(a)]));
  }

  // The selection, if its object exists in `model`; else nothing.
  _stillThere(model, sel) {
    return model && this._objectOf(model, sel) ? sel : null;
  }

  _objectType(model, id) {
    if (model.rooms.some((r) => r.area_id === id)) return "room";
    if ((model.walls || []).some((w) => w.id === id)) return "wall";
    if (model.doors.some((d) => d.id === id)) return "door";
    if ((model.room_thermostats || []).some((t) => t.id === id)) return "room_thermostat";
    if ((model.radios || []).some((r) => r.id === id)) return "radio";
    return (model.radiators || []).some((h) => h.id === id) ? "radiator" : "opening";
  }

  // A refusal in the language of the instance: Home Assistant writes its
  // message in English, its key says what it is in the user's words.
  _reason(err) {
    const key = err?.translation_key, domain = err?.translation_domain || this._domain;
    const said = key && this._hass.localize?.(`component.${domain}.exceptions.${key}.message`, err.translation_placeholders || {});
    return said || err?.message || err?.error?.message || String(err);
  }

  // Temperature and heating of a room, as the backend read it: value,
  // whether it is an estimate, and the thermostats that heat the room. Only
  // their live state (heating, target) is looked up here, for display.
  _roomClimate(areaId) {
    const t = this._result?.temperatures?.[areaId] || { value: null, estimated: false, heaters: [] };
    // How its heaters are set and whether they heat, as the backend read them.
    const set = t.heaters.map((id) => this._result?.thermostats?.[id]).filter(Boolean);
    return {
      entityId: t.heaters[0] || null,
      current: t.value,
      estimated: t.estimated,
      target: set[0]?.target ?? null,
      heating: set.some((h) => h.heating),
      unit: "°C",
    };
  }

  _contacts() {
    return Object.values(this._hass.states)
      .filter((s) => s.entity_id.startsWith("binary_sensor.") && CONTACT_CLASSES.has(s.attributes.device_class))
      .sort((a, b) => this._entityName(a.entity_id).localeCompare(this._entityName(b.entity_id)));
  }

  _maybeRender() {
    const model = this._model;
    if (!model) return;
    const ids = [
      ...model.openings.flatMap((o) => COVERS.map((name) => o[name])).filter(Boolean),
      ...model.doors.map((d) => d.entity_id).filter(Boolean),
      ...model.openings.map((o) => o.entity_id),
      ...(model.radiators || []).map((h) => h.entity_id).filter(Boolean),
    ];
    const parts = ids.map((id) => `${id}:${this._hass.states[id]?.state}`);
    for (const room of model.rooms) {
      const c = this._roomClimate(room.area_id);
      parts.push(`${room.area_id}:${c.target}:${c.heating}:${this._areaName(room.area_id)}`);
    }
    const signature = parts.join("|");
    if (signature !== this._signature) {
      this._signature = signature;
      this._render();
    }
  }

  // --- skeleton -------------------------------------------------------------

  _build() {
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <header class="toolbar"></header>
      <div class="body">
        <section class="stage">
          <div class="tools" hidden></div>
          <svg class="plan" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet"></svg>
          <button class="icon fit" data-action="zoom-reset" hidden><ha-icon icon="${ICON.fit}"></ha-icon></button>
          <div class="time-bar" hidden></div>
          <div class="empty" hidden></div>
        </section>
        <aside class="details" tabindex="-1"></aside>
      </div>
      <dialog class="window" aria-labelledby="window-title"></dialog>
      <input type="file" accept=".svg,image/svg+xml" hidden>
    `;
    const root = this.shadowRoot;
    this._svg = root.querySelector("svg.plan");
    this._svg.addEventListener("pointerdown", (e) => this._onPointerDown(e));
    this._svg.addEventListener("pointermove", (e) => this._onPointerMove(e));
    this._svg.addEventListener("pointerup", (e) => this._onPointerUp(e));
    this._svg.addEventListener("pointercancel", (e) => this._onPointerUp(e));
    this._svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse" && !this._gesture) this._openStackAt(null); });
    this._svg.addEventListener("wheel", (e) => {
      e.preventDefault();
      this._zoomAt(Math.exp(-e.deltaY * 0.0015), e);
    }, { passive: false });
    // Two fingers are for the plan, also where one scrolls the page.
    for (const type of ["touchstart", "touchmove"]) {
      this._svg.addEventListener(type, (e) => { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); }, { passive: false });
    }
    this._svg.addEventListener("click", (e) => this._onPlanClick(e));
    this._svg.addEventListener("keydown", (e) => this._onPlanKey(e));
    root.addEventListener("pointerdown", () => { this._byKeys = false; }, true);
    root.addEventListener("keyup", (e) => { if (e.key === "Tab") this._byKeys = true; }, true);
    root.addEventListener("click", (e) => this._onAction(e));
    root.querySelector("dialog.window").addEventListener("cancel", (e) => { e.preventDefault(); this._shutRejoin(); });
    root.addEventListener("change", (e) => this._onChange(e));
    root.addEventListener("input", (e) => {
      if (e.target.dataset?.field === "heat-step") this._slideHeat(e.target);
      else if (e.target === this._typedIn) this._type();
    });
    // Before anything else hears of a press: it may pick something else.
    root.addEventListener("pointerdown", (e) => this._onPress(e), true);
    for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, () => setTimeout(() => this._endPress()));
    root.addEventListener("keydown", (e) => { this._key = e.key; }, true);
    root.addEventListener("focusout", () => {
      if (this._replacing || !(this._cardDue || this._typing)) return;
      // Left as it was, a value typed in is open no longer.
      setTimeout(() => { if (this._cardDue || (this._typing && !this._typingIn)) this._render(); });
    });
    for (const type of ["focusin", "focusout", "input", "keydown", "pointerdown"]) {
      root.addEventListener(type, (e) => this._onAcEvent(e));
    }
    root.querySelector('input[type="file"]').addEventListener("change", (e) => this._onFile(e));
    this._keys = (e) => this._onKey(e);
    window.addEventListener("keydown", this._keys);
    this._built = true;
  }

  // --- rendering ------------------------------------------------------------

  _render() {
    if (!this._built) return;
    if (this._pressing) { this._renderDue = true; return; }
    this._renderDue = false;
    this._followRoom(this._roomShown);
    const root = this.shadowRoot;
    this._redraw(root.querySelector(".toolbar"), this._renderToolbar());
    // On a phone the floors have a row of their own under the bar.
    this.toggleAttribute("floors", this._hasFloors);
    const tools = root.querySelector(".tools");
    // The tools are in the card beside the plan; a phone has the card under
    // the plan, out of reach, so there they stay above it.
    tools.hidden = !this._editing || !this._toolsOnStage;
    this._redraw(tools, this._editing && this._toolsOnStage ? this._renderTools() : "");
    const model = this._model;
    const empty = root.querySelector(".empty");
    const hasPlan = model && isDrawn(model);
    empty.hidden = !!hasPlan || this._editing;
    empty.innerHTML = this._fatal
      ? `<p>${esc(this._fatal)}</p>`
      : `<ha-icon icon="${ICON.room}"></ha-icon><h2>${esc(this.tr("empty_title"))}</h2>
         ${this._isAdmin ? `<button class="primary" data-action="edit">${esc(this.tr("edit"))}</button>` : ""}`;
    this._svg.style.display = hasPlan || this._editing ? "" : "none";
    if (model) this._renderPlan(model);
    const bar = root.querySelector(".time-bar");
    const held = bar.contains(this.shadowRoot.activeElement);
    bar.innerHTML = model && this._timeUnderPlan ? this._heatTimeline() : "";
    if (held) bar.querySelector("input")?.focus();
    bar.hidden = !bar.innerHTML;
    // Without a plan there is nothing to explain or switch yet.
    const details = root.querySelector(".details");
    details.hidden = (!hasPlan && !this._editing) || this._sideHidden;
    const typing = this._typing;
    this._replaceCard(details, model && !details.hidden ? this._renderDetails(model) : "");
    // A value being typed went with its field: it is open no longer.
    if (typing && !this._typing) this._redraw(root.querySelector(".toolbar"), this._renderToolbar());
    if (this._bringCard) {
      // On a phone the card is below the plan.
      this._bringCard = false;
      if (this._narrow) details.scrollIntoView({ block: "start" });
    }
    this._followSelection(details);
    this._drawWindow(this._rejoinWindow());
  }

  // What was picked is told in the card: folded away it comes back, and on a
  // phone, where it lies below the plan, its beginning comes into view. A
  // drag under way goes first.
  _followSelection(details) {
    if (this._gesture) return;
    const about = this._selected ? `${this._selected.type}|${this._selected.id}` : "";
    if (about === this._followed) return;
    this._followed = about;
    if (!about) return;
    if (this._sideHidden && !this._editing) { this._showCard(); this._render(); }
    if (this._narrow && !details.hidden) details.firstElementChild?.scrollIntoView({ block: "nearest" });
  }

  // Draw a bar anew: the keys stay on the button they were on, or on the one
  // that took its place.
  _redraw(bar, html) {
    const at = this.shadowRoot.activeElement, was = bar.contains(at) ? at.dataset : null;
    bar.innerHTML = html;
    if (!was) return;
    const all = [...bar.querySelectorAll("button, select, input")], same = (key) => was[key] && all.find((b) => b.dataset[key] === was[key] && !b.disabled);
    // Nothing left to undo, there is something to redo; done is where edit was.
    const instead = { undo: "redo", redo: "undo", edit: "done", done: "edit" }[was.action];
    (same("tool") || (!was.tool && same("action")) || same("field")
      || all.find((b) => instead && b.dataset.action === instead && !b.disabled))?.focus({ preventScroll: true });
  }

  // The field of the card a value is typed in, if any. One that is picked
  // from its list is none: it is given at once.
  get _typedIn() {
    const field = this.shadowRoot.activeElement;
    return field?.matches('.details input[data-field]:not(.choice):not([type="radio"]):not([type="range"])') ? field : null;
  }

  // The field a value is being typed in; one gone on from is not it.
  get _typingIn() { return this._typing && this._typing === this._typedIn ? this._typing : null; }

  _type() {
    if (!this._typingIn) this._typing = this._typedIn;
  }

  // The list of suggestions is open in the card.
  get _choosing() {
    const field = this.shadowRoot.activeElement;
    return !!field?.matches(".details input.choice") && !field.nextElementSibling.hidden;
  }

  // What was typed is for what is picked now: it is taken before the press
  // picks something else. A pressed button stays where it is until the press
  // is over; drawn anew under the pointer it would never hear of its click.
  _onPress(e) {
    this._key = null;
    this._pressing = !!e.target.closest?.('button, input[type="range"]');
    const typed = this._typedIn;
    if (typed && e.composedPath()[0] !== typed) typed.blur();
  }
  _endPress() {
    if (!this._pressing) return;
    this._pressing = false;
    if (this._renderDue) this._render();
  }

  // Draw the card anew. While something is typed or chosen in it, it waits
  // until the field is left, as long as it is about the same thing: a value
  // is never lost, taken half typed or for something else.
  _replaceCard(details, html) {
    const about = JSON.stringify([this._floor, this._picks, this._editing]), same = about === this._cardAbout;
    // Tab leaves the field only after the change: the next one must be there.
    const leaving = this._changing && this._key === "Tab";
    if (same && (leaving || (!this._changing && (this._typingIn || this._choosing)))) {
      this._cardDue = true;
      return;
    }
    // The keys go on to the field they went to, not to the plan.
    const parts = () => [...details.querySelectorAll("input:not(.choice), button")];
    const had = same && (!this._changing || this._key) ? parts().indexOf(this.shadowRoot.activeElement) : -1;
    const within = details.contains(this.shadowRoot.activeElement);
    this._cardAbout = about;
    this._cardDue = false;
    this._typing = null;
    this._replacing = true;
    details.innerHTML = html;
    this._replacing = false;
    const now = parts()[had];
    now?.focus({ preventScroll: true });
    // About something else now, the keys go on from its beginning.
    if (within && !same) details.focus({ preventScroll: true });
    if (now && now === this._typedIn) now.select();
  }

  _renderToolbar() {
    const problems = this._result?.problems?.length || 0;
    const left = this._narrow
      ? `<button class="icon" data-action="menu" title="${esc(this.tr("menu"))}"><ha-icon icon="${ICON.menu}"></ha-icon></button>`
      : "";
    let right = "";
    if (this._editing) {
      right = `
        <button class="icon" data-action="undo" ${this._undo.length ? "" : "disabled"} title="${esc(this.tr("undo"))}"><ha-icon icon="${ICON.undo}"></ha-icon></button>
        <button class="icon" data-action="redo" ${this._redo.length ? "" : "disabled"} title="${esc(this.tr("redo"))}"><ha-icon icon="${ICON.redo}"></ha-icon></button>
        <button class="primary done" data-action="done" title="${esc(this.tr("done"))}"><ha-icon icon="${ICON.done}"></ha-icon><span>${esc(this.tr("done"))}</span></button>`;
    } else {
      const left = this._stuck.length;
      right = `
        ${this._hasMesh ? `<button class="icon" data-action="mesh" aria-pressed="${!!this._meshOn}" title="${esc(this.tr("mesh"))}"><ha-icon icon="${ICON.mesh}"></ha-icon></button>` : ""}
        <button class="icon ${this._legendShown ? "on" : ""}" data-action="legend" title="${esc(this.tr("legend"))}"><ha-icon icon="${ICON.legend}"></ha-icon></button>
        ${problems ? `<button class="icon badged" data-action="problems" aria-pressed="${!!this._problemsOpen}" title="${esc(this.tr("problems"))}"><ha-icon icon="${ICON.problem}"></ha-icon><span class="count">${problems}</span></button>` : ""}
        ${this._isAdmin ? `<button class="icon ${left ? "badged" : ""}" data-action="edit" title="${esc(this.tr("edit"))}"><ha-icon icon="${ICON.edit}"></ha-icon>${left ? `<span class="count">${left}</span>` : ""}</button>` : ""}`;
    }
    // On a phone the edit bar needs the title's room.
    const title = this._narrow && this._editing ? "" : `<h1>${esc(this.tr("title"))}</h1>`;
    // The side area folds away, so a small screen gives the plan its room.
    const side = `<button class="icon" data-action="side" aria-pressed="${this._sideHidden}" title="${esc(this.tr("side_area"))}"><ha-icon icon="${this._narrow ? ICON.side_below : ICON.side}"></ha-icon></button>`;
    // Reads the radio networks anew; it turns until they are read.
    const reading = this._meshBusy === "refresh", scan = this._hasMesh && this._isAdmin
      ? `<button class="icon ${reading ? "turning" : ""}" data-action="mesh-refresh" ${this._meshBusy ? "disabled" : ""} title="${esc(this.tr(reading ? "mesh_reading" : "mesh_refresh"))}"><ha-icon icon="${ICON.scan}"></ha-icon></button>` : "";
    return `${left}${title}<div class="spacer"></div>${this._floorChoice()}${side}${scan}${right}`;
  }

  _renderTools() {
    const tool = (name, icon, label) =>
      `<button class="tool ${this._tool === name ? "active" : ""}" data-action="tool" data-tool="${name}" title="${esc(label)}" aria-pressed="${this._tool === name}">
         <ha-icon icon="${icon}"></ha-icon><span>${esc(label)}</span></button>`;
    const imported = !!this._model.plan.svg;
    return `
      <div class="toolrow">
        ${tool("select", ICON.select, this.tr("tool_select"))}
        ${imported ? tool("assign", ICON.assign, this.tr("tool_assign")) : tool("wall", ICON.wall, this.tr("tool_wall")) + tool("split", ICON.split, this.tr("tool_split")) + tool("room", ICON.room, this.tr("tool_room"))}
        ${tool("door", ICON.door, this.tr("tool_door"))}
        ${tool("opening", ICON.opening, this.tr("tool_opening"))}
        ${tool("skylight", ICON.skylight, this.tr("tool_skylight"))}
        ${tool("radiator", ICON.radiator, this.tr("tool_radiator"))}
        ${tool("room_thermostat", ICON.room_thermostat, this.tr("tool_room_thermostat"))}
        ${this._hasMesh ? tool("radio", ICON.radio, this.tr("tool_radio")) : ""}
        ${tool("stair", ICON.stair, this.tr("tool_stair"))}
        ${tool("block", ICON.block, this.tr("tool_block"))}
        ${tool("anchor", ICON.anchor, this.tr("tool_anchor"))}
        ${tool("dimension", ICON.dimension, this.tr("tool_dimension")).replace('class="tool', `class="tool${planScale(this._model.plan) ? "" : " unset"}`)}
        ${tool("measure", ICON.measure, this.tr("tool_measure")).replace('class="tool', `class="tool${planScale(this._model.plan) ? "" : " unset"}`)}
        <button class="tool" data-action="import" title="${esc(this.tr("tool_import"))}"><ha-icon icon="${ICON.import}"></ha-icon><span>${esc(this.tr("tool_import"))}</span></button>
      </div>
      ${this._toolLabels && !this._held ? "" : `<div class="tool-name">${esc(this._held ? this._nodeName(this._held) : this.tr(`tool_${this._tool}`))}</div>`}
`;
  }

  // What each object looks like right now, derived once per render.
  _states(model) {
    const result = this._editing ? null : this._result;
    const affected = result?.affected || {};
    const problems = new Map();
    for (const p of result?.problems || []) problems.set(p.object_id, p.kind);
    // While editing: what still lacks its room or device, or lost its area.
    if (this._editing) for (const { id } of this._lacking(model)) problems.set(id, "lacking");
    const chain = { rooms: new Set(), doors: new Set(), sources: new Set() };
    const focus = this._selected?.type === "room" ? affected[this._selected.id] : null;
    if (focus) {
      focus.areas.forEach((a) => chain.rooms.add(a));
      focus.doors.forEach((d) => chain.doors.add(d));
      chain.sources.add(focus.source);
    }
    const sources = new Set(Object.values(affected).map((c) => c.source));
    const flowDoors = new Set(Object.values(affected).flatMap((c) => c.doors));
    return { result, affected, problems, chain, focus, sources, flowDoors, pending: result?.pending || {}, closing: result?.closing || {} };
  }

  // The plan and everything drawn on the floor, also beyond the plan's edge:
  // a room added outside it can still be seen and reached.
  _extent(model) {
    const pts = [[0, 0], [model.plan.width, model.plan.height]];
    const grow = (p, r) => (r ? [[p[0] - r, p[1] - r], [p[0] + r, p[1] + r]] : [p]);
    for (const kind of Object.values(KINDS)) {
      if (!kind.at) continue;
      for (const o of model[kind.list] || []) {
        const at = o[kind.at];
        if (!at) continue;
        // Drawn this much wider than where it lies, on either side.
        const r = kind.reach ? kind.reach(this, o) : 0;
        for (const p of kind.at === "point" ? [at] : at) pts.push(...grow(p, r));
      }
    }
    for (const o of model.openings || []) if (o.roof) pts.push(...this._skylight(o.roof, model));
    if (model.anchor) pts.push(model.anchor);
    if (this._editing) pts.push(...this._traceCorners());
    return bbox(pts);
  }

  _renderPlan(model) {
    const svg = this._svg;
    // What the view shows: the plan, and whatever is drawn beyond its edge.
    const [x0, y0, x1, y1] = this._extent(model), width = x1 - x0, height = y1 - y0;
    const unit = planUnit(model);
    // A margin, so symbols on the outer walls are not cut off.
    const pad = unit * 3;
    this._full = [x0 - pad, y0 - pad, width + 2 * pad, height + 2 * pad];
    this._applyViewBox();
    svg.style.setProperty("--u", unit);
    this.shadowRoot.querySelector(".stage").style.setProperty("--plan-ratio", this._full[3] / this._full[2]);
    // Plan units per screen pixel: labels keep a readable size on a phone,
    // and on a zoomed plan.
    const shown = svg.getBoundingClientRect().width || width;
    this._px = Math.max(width / shown, height / (svg.getBoundingClientRect().height || height)) / (this._zoomed() ? this._zoom.k : 1);
    svg.style.setProperty("--px", this._px);
    this.shadowRoot.querySelector(".fit").hidden = !this._zoomed();
    // A finger on the whole plan scrolls the page, unless it draws or drags.
    svg.classList.toggle("scrolls", !this._zoomed() && (!this._editing || this._tool === "select"));
    svg.classList.toggle("movable", this._editing);
    this.shadowRoot.querySelector(".fit").title = this.tr("zoom_reset");
    this._coarse = matchMedia("(pointer: coarse)").matches;
    const st = this._states(model);
    svg.classList.toggle("editing", this._editing);
    svg.classList.toggle("focus", !!st.focus);
    svg.classList.toggle("disabled", !!st.result && !st.result.enabled);
    // The mesh alone, without the cold and the units, whose colours it needs.
    svg.classList.toggle("mesh-on", this._meshShown);
    this._keepMeshFresh(this._meshShown);
    svg.classList.toggle("tool-draw", this._editing && this._tool !== "select");
    // Walls at their true thickness are the rooms' edges: a room then draws
    // no outline of its own, which would widen every wall beside it.
    svg.classList.toggle("true-walls", this._wallsDrawn());

    this._lists = new Map();
    const parts = [];
    parts.push(`<defs>
      <pattern id="hatch" width="${unit * 1.6}" height="${unit * 1.6}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="${unit * 1.6}" class="hatch-line" style="stroke-width:${unit * 0.35}"/>
      </pattern>
      <pattern id="hatch-cross" width="${unit * 1.6}" height="${unit * 1.6}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="${unit * 1.6}" class="hatch-line" style="stroke-width:${unit * 0.35}"/>
        <line x1="0" y1="0" x2="${unit * 1.6}" y2="0" class="hatch-line" style="stroke-width:${unit * 0.35}"/>
      </pattern>
      <pattern id="gridpat" width="${GRID * unit / 10 * 5}" height="${GRID * unit / 10 * 5}" patternUnits="userSpaceOnUse">
        <path d="M ${GRID * unit / 10 * 5} 0 L 0 0 0 ${GRID * unit / 10 * 5}" class="grid-line" style="stroke-width:${unit * 0.15}"/>
      </pattern>
      <filter id="warmth" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${unit * 1.4}"/></filter>
      <marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="${3.2}" markerHeight="${3.2}" orient="auto-start-reverse">
        <path d="M0,0 L10,5 L0,10 z" class="arrow-head"/>
      </marker>
    </defs>`);

    if (this._editing) {
      parts.push(`<rect class="grid" x="${x0}" y="${y0}" width="${width}" height="${height}"/>`);
    }
    if (model.plan.svg) parts.push(`<g class="import">${this._importedInner(model.plan.svg)}</g>`);

    // Rooms.
    const shaped = model.rooms.filter((r) => r.shape);
    const dark = !!this._hass.themes?.darkMode;
    const zone = this._zones(model);
    // A unit in focus - the one tapped, or the room tapped's - and the others pale.
    const focus = this._unitFocus();
    const pale = (areaId) => focus && this._units.some((u) => !focus.has(u.label_id) && this._inUnit(areaId, u.label_id))
      && ![...focus].some((id) => this._inUnit(areaId, id));
    // The largest first: one that stands free in another lies on top of it.
    for (const room of [...shaped].sort((x, y) => Math.abs(signedArea(y.shape)) - Math.abs(signedArea(x.shape)))) {
      const affected = !!st.affected[room.area_id];
      const climate = this._roomClimate(room.area_id);
      const warm = affected ? 0 : roomWarmth(climate.current, dark);
      const look = sourceLook(st.affected[room.area_id]);
      const cls = ["room", affected ? "affected" : "", look, st.chain.rooms.has(room.area_id) ? "on-chain" : "",
        this._isPicked(room, model) ? "selected" : "", st.problems.has(room.area_id) ? "problem" : "",
        pale(room.area_id) ? "unit-pale" : ""].join(" ");
      parts.push(`<polygon class="${cls}" data-type="room" data-id="${esc(room.area_id)}" data-part="${esc(partKey(room))}" data-area="${esc(room.area_id)}" style="--w:${warm}%" points="${room.shape.map((p) => p.join(",")).join(" ")}"/>`);
      if (warm) {
        // A warm glow along the inside of the walls: reads as warmth on a
        // dark floor, where a flat orange tint turns brown.
        // Along the walls of its zone only: where an open door joins two
        // rooms, the wall between them has no glow.
        const pts = room.shape.map((p) => p.join(",")).join(" ");
        const clip = `clip-${room.area_id}-${partKey(room)}`;
        const mates = model.rooms.filter((o) => o !== room && o.shape && zone.get(o.area_id) === zone.get(room.area_id)).flatMap((o) => edges(o.shape));
        const d = edges(room.shape).flatMap(([a, b]) => uncoveredParts(a, b, mates, unit * 0.8))
          .map(([a, b]) => `M${a[0]},${a[1]}L${b[0]},${b[1]}`).join("");
        if (d) parts.push(`<clipPath id="${esc(clip)}"><polygon points="${pts}"/></clipPath><path class="glow ${pale(room.area_id) ? "unit-pale" : ""}" clip-path="url(#${esc(clip)})" style="--g:${warm / 30};stroke-width:${unit * 2.4}" d="${d}"/>`);
      }
      if (affected) parts.push(`<polygon class="hatch ${look} ${st.chain.rooms.has(room.area_id) ? "on-chain" : ""} ${pale(room.area_id) ? "unit-pale" : ""}" points="${room.shape.map((p) => p.join(",")).join(" ")}"/>`);
    }

    // Under the walls, so the plan stays readable over it.
    if (this._meshShown && this._mesh && this._meshBy === "heat") parts.push(this._meshHeat(model));

    // While editing, the spaces the walls close that no room holds yet: those
    // are picked to become a room.
    if (this._editing) {
      for (const face of this._freeFaces(model)) {
        parts.push(`<polygon class="face ${this._isSelected("face", face.key) ? "selected" : ""}" data-type="face" data-id="${esc(face.key)}" points="${face.poly.map((p) => p.join(",")).join(" ")}"/>`);
      }
    }
    // While editing, the floor next to this one shows through, to trace.
    const trace = this._editing ? this._traceFloor() : null;
    if (trace) {
      const to = this._mapFrom(trace);
      if (trace.plan?.svg) {
        const { k, dx, dy } = this._traceMap(trace);
        parts.push(`<g class="trace-import" transform="translate(${dx} ${dy}) scale(${k})">${this._importedInner(trace.plan.svg)}</g>`);
      }
      // See-through as one: where walls overlap, they do not darken.
      const ghost = (w) => `<polygon class="trace-wall" data-type="trace_wall" data-id="${esc(w.id)}" points="${this._wallBody(w, trace).map(to).map((q) => q.join(",")).join(" ")}"/>`;
      parts.push(`<g class="trace-walls">${(trace.walls || []).map(ghost).join("")}</g>`);
      const picked = this._tracedWall();
      if (picked) parts.push(`<g class="trace-picked">${ghost(picked.wall)}</g>`);
    }
    // Stairs on the floor, under the walls: those coming up from the floor
    // below, then this floor's own.
    const tread = this._toUnits(STAIR_TREAD) || unit * 2.5;
    // While editing, the top of one is taken hold of here, where it ends.
    for (const stair of this._stairsFromBelow(model)) {
      const { outlines, svg } = stairSymbol(stair.line, this._runUnits(stair), tread, unit, stair.cut ?? 0.5, "upper", stair.winding);
      parts.push(`<g class="stair below ${this._isSelected("stair_below", stair.id) ? "selected" : ""}">${svg}
        ${this._editing ? outlines.map((o) => `<polygon class="stair-hit" data-type="stair_below" data-id="${esc(stair.id)}" points="${o.map((p) => p.join(",")).join(" ")}"/>`).join("") : ""}</g>`);
    }
    for (const stair of model.stairs || []) {
      const { svg } = stairSymbol(stair.line, this._runUnits(stair), tread, unit, stair.cut ?? 0.5, "lower", stair.winding);
      // Over a room beneath it, a tap is the room's.
      parts.push(`<g class="stair ${this._isSelected("stair", stair.id) ? "selected" : ""}">${svg}
        ${this._stairBlock(stair).map((o) => `<polygon class="stair-hit" data-type="stair" data-id="${esc(stair.id)}" points="${o.map((p) => p.join(",")).join(" ")}"/>`).join("")}</g>`);
    }
    // Units: a band in the unit's colour inside its border - its outside
    // walls and those it shares with another unit, not those between its
    // own rooms - beside the wall, under what hangs on it.
    const unitPlan = this._unitPlan(model), colours = this._unitColours();
    // As wide as a good third of the walls, so it grows and shrinks with the plan.
    const walls = (model.walls || []).map((w) => this._wallWidth(w)).sort((a, b) => a - b);
    const bandWidth = Math.max(unit * 0.15, (walls[Math.floor(walls.length / 2)] || unit) * 0.35);
    for (const [labelId, { border, parts: pieces }] of unitPlan) {
      const look = this._unitLook(labelId, colours);
      // The unit in focus is tinted, so it stands out from the paled rest.
      if (focus?.has(labelId)) {
        parts.push(pieces.flat().map((r) => `<path class="unit-tint ${look.cls}" fill-rule="evenodd" d="${[r.shape, ...this._freeBeneath(r, model)].map((ring) => `M${ring.map((p) => p.join(",")).join("L")}Z`).join("")}"/>`).join(""));
      }
      const w = bandWidth * (focus?.has(labelId) ? 1.6 : 1);
      const d = this._alongFaces(border, model, w / 2).map((pts) => `M${pts.map((v) => v.join(",")).join("L")}`).join("");
      const dash = look.dashed ? `;stroke-dasharray:${w * 2} ${w}` : "";
      parts.push(`<path class="unit-band ${look.cls}${focus && !focus.has(labelId) ? " unit-pale" : ""}" d="${d}" style="stroke-width:${w}${dash}"/>`);
    }
    // Under a slope, where the ceiling is 1 m and 2 m high, inside the house.
    if ((model.walls || []).some((w) => w.slope)) {
      const f = this._screen(10);
      const inside = this._derive(model)[LAYOUT].faces.map((face) => `<polygon points="${face.poly.map((p) => p.join(",")).join(" ")}"/>`).join("");
      parts.push(`<clipPath id="indoors">${inside}</clipPath><g class="heights" clip-path="url(#indoors)">${[1, 2].map((height) => this._heightLines(model, height).map(([p, q]) => {
        const m = [0, 1].map((i) => p[i] + (q[i] - p[i]) * 0.5), flat = Math.abs(q[0] - p[0]) >= Math.abs(q[1] - p[1]);
        const line = `<line x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" style="stroke-width:${this._screen(1.25)};stroke-dasharray:${this._screen(6)} ${this._screen(4)}"/>`;
        // A stretch shorter than its label goes without.
        return dist(p, q) < f * 4 ? line : `${line}<text x="${m[0]}" y="${m[1]}" ${flat ? "" : `transform="rotate(-90 ${m[0]} ${m[1]})"`} style="font-size:${f}px;stroke-width:${this._screen(3)}" text-anchor="middle" dominant-baseline="central">${height} m</text>`;
      }).join("")).join("")}</g>`);
    }
    // The walls at their thickness, the same whether viewed or edited, and
    // grabbable while editing. Doors and windows cut their gap through them.
    const together = new Set(this._editing ? this._picks.filter((s) => s.type === "wall")
      .flatMap((s) => this._togetherWith(this._objectOf(model, s), model).map((w) => w.id)) : []);
    // One that shuts nothing off is only outlined, under the ends of the others.
    for (const w of [...(model.walls || [])].sort((a, b) => !!b.permeable - !!a.permeable)) {
      const body = this._wallBody(w, model);
      parts.push(wallShape(body, w.permeable && `permeable-${w.id}`, `${this._isSelected("wall", w.id) ? "selected" : together.has(w.id) ? "together" : ""}${this._editing && this._settled?.conflicts.has(w.id) ? " conflict" : ""}`));
      // Grabbed along its middle, wherever its line runs.
      const [a, b] = this._onBody(w.line, model, w);
      if (this._editing) parts.push(`<line class="hit" data-type="wall" data-id="${esc(w.id)}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${Math.max(unit * 4, this._wallWidth(w) + this._screen(this._reachPx * 2))}"/>`);
    }
    // Measured sizes while editing, where everyone can see what holds.
    if (this._editing) {
      for (const dim of model.dimensions || []) {
        const at = this._dimLine(dim, model);
        if (!at) continue;
        const cls = [this._isSelected("dimension", dim.id) ? "selected" : "", this._settled?.conflicts.has(dim.id) ? "conflict" : ""].filter(Boolean).join(" ");
        parts.push(`<g class="measured ${cls}">${this._dimChain(at.line, at.n, 30)}</g>`);
        const lift = this._screen(30);
        const [p, q] = at.line.map((v) => [v[0] + at.n[0] * lift, v[1] + at.n[1] * lift]);
        parts.push(`<line class="hit" data-type="dimension" data-id="${esc(dim.id)}" x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}"/>`);
      }
    }
    // Solid areas in the wall's colour: where they meet a wall, they read as one.
    for (const block of model.blocks || []) {
      const [x0, y0, x1, y1] = bbox(block.corners);
      const hit = this._editing ? ` ${drawnOf("block", block.id)}` : "";
      parts.push(`<rect class="block ${this._isSelected("block", block.id) ? "selected" : ""}"${hit} x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" style="stroke-width:${this._screen(2)}"/>`);
    }
    // A room picked colours its walls, as thick as they are and no further.
    // Its problem, and without walls the pick too, is marked on its outline,
    // which the walls cover: drawn again on top of them.
    for (const room of model.rooms) {
      const picked = this._isPicked(room, model), walls = this._wallsDrawn();
      if (room.shape && picked && walls) parts.push(...this._roomWalls(room.shape, model).map(({ body, permeable }, i) => wallShape(body, permeable && `permeable-room-${partKey(room)}-${i}`, "selected")));
      const marks = [picked && !walls ? "selected" : "", st.problems.has(room.area_id) ? "problem" : ""].filter(Boolean);
      if (room.shape && marks.length) parts.push(`<polygon class="room-mark ${marks.join(" ")}" points="${room.shape.map((p) => p.join(",")).join(" ")}"/>`);
    }


    // Flow arrows: from each room on a cold path, across the door, into the next.
    const flows = new Set();
    for (const cause of Object.values(st.affected)) {
      for (let i = 0; i < cause.doors.length; i++) {
        const key = `${cause.areas[i]}>${cause.doors[i]}>${cause.areas[i + 1]}`;
        if (flows.has(key)) continue;
        flows.add(key);
        const door = this._ways(model).find((d) => d.id === cause.doors[i] && d.areas.includes(cause.areas[i]) && d.areas.includes(cause.areas[i + 1]));
        const line = door && (door.door ? door.door.line : this._between(door.wall, door.areas, model));
        if (!line) continue;
        const m = mid(...line), n = normal(...line);
        // From the side the room lies on right there: its middle may be
        // anywhere, as that of a room reaching around another.
        const at = this._doorSides(...line, model).indexOf(cause.areas[i]);
        const from = at < 0 && this._roomCenter(model, cause.areas[i]);
        const side = at === 1 ? -1 : from ? Math.sign((from[0] - m[0]) * n[0] + (from[1] - m[1]) * n[1]) || 1 : 1;
        const a = [m[0] + n[0] * side * unit * 2.8, m[1] + n[1] * side * unit * 2.8];
        const b = [m[0] - n[0] * side * unit * 2.8, m[1] - n[1] * side * unit * 2.8];
        const onChain = st.chain.doors.has(door.id);
        parts.push(`<line class="flow ${onChain ? "on-chain" : ""}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" marker-end="url(#arrow)"/>`);
      }
    }

    // Doors and openings: a gap in the wall, and the symbol in it.
    for (const door of model.doors) {
      if (!door.line) continue;
      const state = this._look(door.id, door.entity_id);
      const extra = [st.problems.has(door.id) ? "problem" : "", st.chain.doors.has(door.id) ? "on-chain" : "",
        door.areas.every((a) => !a || pale(a)) ? "unit-pale" : "",
        this._isSelected("door", door.id) ? "selected" : "", st.flowDoors.has(door.id) ? "cold" : ""].join(" ");
      const [a, b] = this._onBody(door.line, model);
      parts.push(`<g class="sym ${extra}" ${drawnOf("door", door.id)}><title>${esc(this._doorTitle(door, state))}</title>${door.passage ? frame(a, b, unit, this._drawnWall(door.line, model)) : doorSymbol(state, a, b, unit, this._drawnWall(door.line, model), door.swing_flipped, this._editing && this._isSelected("door", door.id), door.angle ?? null, this._editing)}</g>`);
      parts.push(`<line class="hit" data-type="door" data-id="${esc(door.id)}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`);
      if (st.problems.get(door.id) === "lacking") parts.push(this._badge(mid(a, b), ICON.problem, "badge warn", this._markSize([a, b], model), drawnOf("door", door.id)));
      else if (state === "unavailable" || state === "missing") parts.push(this._badge(mid(a, b), state === "missing" ? ICON.problem : ICON.unavailable, `badge ${state === "missing" ? "warn" : "muted"}`, this._markSize([a, b], model), drawnOf("door", door.id)));
    }

    for (const opening of model.openings) {
      if (!opening.line && !opening.roof) continue;
      const state = this._look(opening.id, opening.entity_id);
      const pending = st.pending[opening.id];
      const counting = st.sources.has(opening.id);
      const look = opening.fixed ? "fixed" : state === "open" ? (counting ? "source" : pending ? "pending" : "open") : state;
      const extra = [st.chain.sources.has(opening.id) ? "on-chain" : "", this._isSelected("opening", opening.id) ? "selected" : "",
        pale(opening.area_id) ? "unit-pale" : ""].join(" ");
      const corners = opening.roof && this._skylight(opening.roof, model);
      const [a, b] = corners ? [mid(corners[0], corners[3]), mid(corners[1], corners[2])] : this._onBody(opening.line, model);
      const symbol = corners ? skylightSymbol(look, corners, unit) : windowSymbol(look, a, b, unit, this._drawnWall(opening.line, model));
      parts.push(`<g class="sym opening ${extra}" ${drawnOf("opening", opening.id)}><title>${esc(this._openingName(opening))}</title>${symbol}</g>`);
      if (!corners) parts.push(`<line class="hit" data-type="opening" data-id="${esc(opening.id)}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`);
      const m = mid(a, b), size = corners ? Math.min(dist(a, b), dist(corners[1], corners[2])) * 0.55 : this._markSize([a, b], model);
      if (st.problems.get(opening.id) === "lacking") parts.push(this._badge(m, ICON.problem, "badge warn", size, drawnOf("opening", opening.id)));
      else if (look === "source") parts.push(this._badge(m, ICON.source, "badge cold", size, drawnOf("opening", opening.id)));
      else if (look === "pending" || st.closing[opening.id]) parts.push(this._badge(m, ICON.pending, "badge cold-soft", size, drawnOf("opening", opening.id)));
      else if (state === "unavailable") parts.push(this._badge(m, ICON.unavailable, "badge muted", size, drawnOf("opening", opening.id)));
      else if (state === "missing") parts.push(this._badge(m, ICON.problem, "badge warn", size, drawnOf("opening", opening.id)));
    }

    const radiatorTags = [];
    for (const radiator of model.radiators || []) {
      if (!radiator.line) continue;
      const [a, b] = this._onBody(radiator.line, model);
      // How it is set and whether it heats, as the backend read it.
      const driver = this._result?.radiators?.[radiator.id];
      const thermostat = driver ? this._result?.thermostats?.[driver] : null;
      const side = this._insideSide(...radiator.line, radiator.area_id, model);
      const missing = st.problems.has(radiator.id);
      const extra = [this._isSelected("radiator", radiator.id) ? "selected" : "", pale(radiator.area_id) ? "unit-pale" : ""].join(" ");
      const wall = this._drawnWall(radiator.line, model);
      parts.push(`<g class="sym ${extra}" ${drawnOf("radiator", radiator.id)}><title>${esc(radiator.entity_id ? this._entityName(radiator.entity_id) : this.tr("radiator"))}</title>${radiatorSymbol(!!thermostat?.heating, a, b, unit, side, wall)}</g>`);
      const room = this._partAt(radiator.line, radiator.area_id, model);
      if (thermostat) radiatorTags.push({ id: radiator.id, thermostat, line: [a, b], side, wall, shape: room?.shape });
      parts.push(deviceHit("radiator", radiator.id, [a, b], side, radiatorBody(unit, wall), unit, wall));
      if (missing) parts.push(this._badge(mid(a, b), ICON.problem, "badge warn", this._markSize([a, b], model), drawnOf("radiator", radiator.id)));
    }
    for (const thermostat of model.room_thermostats || []) {
      if (!thermostat.line) continue;
      const [a, b] = this._onBody(thermostat.line, model);
      const side = this._insideSide(...thermostat.line, thermostat.area_id, model);
      const extra = [this._isSelected("room_thermostat", thermostat.id) ? "selected" : "", pale(thermostat.area_id) ? "unit-pale" : ""].join(" ");
      const wall = this._drawnWall(thermostat.line, model);
      parts.push(`<g class="sym ${extra}" ${drawnOf("room_thermostat", thermostat.id)}><title>${esc(thermostat.entity_id ? this._entityName(thermostat.entity_id) : this.tr("room_thermostat"))}</title>${roomThermostatSymbol(a, b, unit, side, wall)}</g>`);
      const body = roomThermostatBody(a, b, unit, wall);
      parts.push(deviceHit("room_thermostat", thermostat.id, [body.a, body.b], side, body, unit, wall));
      if (st.problems.has(thermostat.id)) parts.push(this._badge(mid(a, b), ICON.problem, "badge warn", this._markSize([a, b], model), drawnOf("room_thermostat", thermostat.id)));
    }

    // Labels last, so nothing covers them; radiator tags keep clear of room labels.
    // A unit's name heads the label of the largest room of each of its parts.
    const heads = new Map();
    for (const [labelId, { parts: pieces }] of unitPlan) {
      const u = this._units.find((x) => x.label_id === labelId);
      for (const piece of pieces) {
        const largest = piece.map((r) => [r, Math.abs(signedArea(r.shape))]).sort((x, y) => y[1] - x[1])[0][0];
        heads.set(largest, u);
      }
    }
    const labelBoxes = [];
    for (const room of model.rooms) {
      const center = this._partCenter(room);
      if (!center || !room.shape) continue;
      const head = heads.get(room);
      parts.push(this._label(room, center, st, unit, head, pale(room.area_id)));
      labelBoxes.push(this._labelBox(room, center, head));
    }
    // Each tag in turn: the boxes taken so far are the labels and the tags before it.
    const taken = [...labelBoxes];
    const outlines = shaped.map((x) => x.shape);
    for (const tag of radiatorTags) {
      const drawn = this._radiatorTag(tag, unit, taken, outlines);
      if (!drawn) continue;
      parts.push(drawn.html);
      taken.push(drawn.box);
    }

    // The point the floors are laid on top of each other by: this floor's,
    // and the traced one's where it falls.
    if (this._editing) {
      const mark = (p, cls, hit) => `<g class="anchor-mark ${cls}"><circle cx="${p[0]}" cy="${p[1]}" r="${unit * 1.2}" style="stroke-width:${unit * 0.25}"/>
        ${line([p[0] - unit * 2, p[1]], [p[0] + unit * 2, p[1]], "", unit * 0.25)}${line([p[0], p[1] - unit * 2], [p[0], p[1] + unit * 2], "", unit * 0.25)}
        ${hit ? `<circle class="anchor-hit" data-type="anchor" data-id="anchor" cx="${p[0]}" cy="${p[1]}" r="${unit * 2}"/>` : ""}</g>`;
      if (trace?.anchor) parts.push(mark(this._mapFrom(trace)(trace.anchor), "traced", false));
      if (model.anchor) parts.push(mark(model.anchor, this._isSelected("anchor", "anchor") ? "selected" : "", true));
    }
    // The radio mesh on top of the plan, while it is shown; the devices put
    // there over its links, and the grips over both.
    if (this._meshShown && this._mesh) parts.push(this._meshLayer(model));
    if (this._editing) parts.push(this._radioMarks(model));
    // Handles of the selected object while editing: ends of a wall object,
    // corners of a drawn room.
    // A drawing tool only draws, so it shows none.
    const gripped = this._tool === "select";
    if (this._editing && gripped && !this._gesture?.preview && this._selected?.type === "stair_below") {
      const stair = this._stairFromBelow(this._selected.id, model);
      const head = stair && stair.line[stair.line.length - 1];
      if (head) parts.push(`<circle class="handle" data-handle="b" cx="${head[0]}" cy="${head[1]}" r="${this._handleRadius()}" style="stroke-width:${this._screen(1.5)};cursor:move"/>`);
    } else if (this._editing && gripped && !this._gesture?.preview && !this._many) {
      const obj = this._objectOf(model, this._selected);
      // A loose wall's ends move alone: their grips are broken.
      const loose = this._selected?.type === "wall" && this._isLoose(obj?.id);
      const r = this._handleRadius();
      for (const grip of this._gripsOf(this._selected, obj, model)) {
        parts.push(`<circle class="handle${loose ? " loose" : ""}" data-handle="${grip.name}" cx="${grip.at[0]}" cy="${grip.at[1]}" r="${r}" style="stroke-width:${this._screen(1.5)};cursor:${grip.cursor}${loose ? `;stroke-dasharray:${r * 0.5} ${r * 0.4}` : ""}"/>`);
      }
    }
    if (this._tool === "measure" && this._measureLine) {
      const [a, b] = this._measureLine;
      parts.push(`<line class="measure" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${this._screen(2)}"/>`);
      parts.push(this._dimChain([a, b], normal(a, b)));
    }

    // Drafting previews
    if (this._gesture?.preview) parts.push(this._gesture.preview);
    if (this._gesture?.dims) parts.push(this._gesture.dims);
    // The selected object shows its sizes the whole time it is being edited,
    // not only while it is dragged: what is typed in the details is seen here.
    else if (this._editing && this._tool === "select" && this._selected && !this._many) {
      const obj = this._objectOf(model, this._selected);
      if (this._selected.type === "wall" && obj) parts.push(this._dimsForWall(obj.line, obj.ref));
      else if (this._selected.type === "stair" && obj) parts.push(this._dimsForStair(obj.line));
      else if (this._selected.type === "block" && obj) parts.push(this._dimsForBlock(obj.corners));
      else if (this._selected.type === "stair_below") {
        const stair = this._stairFromBelow(this._selected.id, model);
        if (stair) parts.push(this._dimsForStair(stair.line));
      }
      else if (obj?.line) parts.push(this._dimsForSegment(obj.line, model, obj));
      else if (obj?.shape) {
        // All chains of the room share one set of placed numbers.
        const taken = [];
        parts.push(this._dimsForRoom(obj.shape, model, taken) + this._dimsForRoomWalls(obj, model, taken));
      }
    }
    // Wall corners while editing: an end that meets no other wall is marked,
    // so a gap where two walls should meet is seen; where walls meet is the
    // normal case and has no mark.
    if (this._editing && (this._tool === "select" || this._tool === "wall")) {
      const r = this._handleRadius(), open = new Map();
      for (const w of model.walls || []) {
        for (const q of w.line) if (!this._joins(q, model, w)) open.set(pointKey(q), q);
      }
      for (const q of open.values()) parts.push(`<circle class="corner-open" cx="${q[0]}" cy="${q[1]}" r="${r}" style="stroke-width:${this._screen(2)}"/>`);
      // The pointer of the wall tool: a dot where the corner docks onto a
      // wall, a ring where it would stand free.
      if (this._tool === "wall" && this._hover) {
        const docks = this._joins(this._hover, model);
        parts.push(`<circle class="${docks ? "corner-docks" : "corner-open"}" cx="${this._hover[0]}" cy="${this._hover[1]}" r="${docks ? r * 1.2 : r}" style="stroke-width:${this._screen(2)}"/>`);
      }
    }
    // The wall being drawn: from its last corner to the pointer, with its length.
    if (this._chain?.length) {
      const last = this._chain[this._chain.length - 1];
      parts.push(`<circle class="preview-start" cx="${this._chain[0][0]}" cy="${this._chain[0][1]}" r="${this._handleRadius()}"/>`);
      if (this._hover && dist(last, this._hover) > 0) {
        parts.push(`<line class="preview wall" x1="${last[0]}" y1="${last[1]}" x2="${this._hover[0]}" y2="${this._hover[1]}" style="stroke-width:${Math.max(this._toUnits(this._newThickness(model)) || 0, unit * 0.3)}"/>`);
        parts.push(this._dimsForWall([last, this._hover]));
      }
    }

    // Where a wall would be split, and how long both parts get.
    if (this._editing && this._tool === "split" && this._hover) {
      const { wall, at } = this._hover, [a, b] = wall.line, n = normal(a, b);
      const [lo, hi] = wallSides(wall.ref, this._wallWidth(wall)), over = this._screen(8);
      const [p, q] = [lo - over, hi + over].map((k) => [at[0] + n[0] * k, at[1] + n[1] * k]);
      parts.push(`<line class="preview" x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" style="stroke-width:${this._screen(2.5)}"/>`);
      parts.push(this._dimsForWall([a, at], wall.ref) + this._dimsForWall([at, b], wall.ref));
    }

    // The lists of the stacks lie over everything else.
    if (!this._lists.has(this._openStack)) this._openStack = null;
    parts.push(...this._lists.values());
    const at = this._planFocus;
    svg.innerHTML = parts.join("");
    this._makeReachable(svg, model, at);
    // While dimensions show, room labels step back so the numbers stay readable.
    svg.classList.toggle("dimming", !!svg.querySelector(".dimline"));
    if (model.plan.svg) this._decorateImported(model, st);
    if (!this._gesture) this._showCursor();
  }

  // How big the mark on a door, window or device is: as big as what it marks
  // lets it be - a little wider than its wall, never longer than itself - so
  // it grows and shrinks with the plan.
  _markSize(line, model) {
    const len = dist(...line), wall = this._drawnWall(line, model) || this._wallWidth({ thickness: this._newThickness(model) });
    return Math.min(len * 0.8, wall * 1.5);
  }

  // `drawn`: of which object, from drawnOf().
  _badge(point, icon, cls, size, drawn = "") {
    return `<g class="${cls}" ${drawn} transform="translate(${point[0] - size / 2},${point[1] - size / 2})" pointer-events="none" style="--s:${size}">
      <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 * 0.94}"/>
      <foreignObject x="${size * 0.18}" y="${size * 0.18}" width="${size * 0.64}" height="${size * 0.64}">
        <ha-icon xmlns="http://www.w3.org/1999/xhtml" icon="${icon}" style="--mdc-icon-size:100%;width:100%;height:100%;display:flex"></ha-icon>
      </foreignObject></g>`;
  }

  // Beside a radiator, in its room: what it is set to, and a flame while it heats.
  // Beside a radiator: what it is set to, and a flame while it heats. Placed
  // clear of `taken` boxes; returns its markup and the box it takes, or null.
  _radiatorTag({ id, thermostat, line: [a, b], side, wall, shape }, unit, taken, outlines) {
    const font = this._screen(12);
    const target = thermostat.off ? this.tr("off") : thermostat.target === null ? "" : `${this._num(thermostat.target, Number.isInteger(thermostat.target) ? 0 : 1)}°`;
    if (!target && !thermostat.heating) return null;
    const tw = font * (target.length * 0.6 + (thermostat.heating ? 2 : 0.8)), th = font * 1.4;
    const { inset, depth } = radiatorBody(unit, wall);
    const spot = placeTag({ a, b, side, wall, inFront: inset + depth + th * 0.8, tw, th, taken, shape, outlines });
    const m = mid(a, b);
    // Moved away from its radiator: a fine line leads back to it.
    const lead = spot.moved ? `<line class="rad-lead" x1="${m[0]}" y1="${m[1]}" x2="${spot.c[0]}" y2="${spot.c[1]}" style="stroke-width:${this._screen(1)}"/>` : "";
    const state = thermostat.heating ? "heating" : thermostat.off ? "off" : "idle";
    const w = font * 6, h = font * 1.8;
    return {
      box: [spot.c[0], spot.c[1], tw, th],
      html: `${lead}<foreignObject class="label-fo" x="${spot.c[0] - w / 2}" y="${spot.c[1] - h / 2}" width="${w}" height="${h}" pointer-events="none">
      <div xmlns="http://www.w3.org/1999/xhtml" class="rad-tag ${state}" ${drawnOf("radiator", id)} style="font-size:${font}px">
        ${thermostat.heating ? `<ha-icon icon="${ICON.heat}"></ha-icon>` : ""}<span>${esc(target)}</span>
      </div></foreignObject>`,
    };
  }

  // Where a room label sits and how big it is: [x, y, width, height].
  _labelBox(room, center, head = null) {
    const font = this._screen(12.5);
    const climate = this._roomClimate(room.area_id);
    const temp = climate.current !== null ? 6 : 0;
    const name = this._labelName(room, head);
    const width = Math.max(name.length * 0.9 * 0.58, (head?.name.length || 0) * 0.9 * 0.68, temp * 1.2 * 0.6) * font + font * 0.6;
    return [center[0], center[1], width, font * ((temp ? 2.6 : 1.3) + (head ? 1.2 : 0) - (head && !name ? 1.2 : 0))];
  }

  // A room's name on its label: none where it says no more than the unit's name above it.
  _labelName(room, head) {
    const name = this._roomName(room);
    return head && name.toLocaleLowerCase() === head.name.toLocaleLowerCase() ? "" : name;
  }

  _label(room, center, st, unit, head = null, paled = false) {
    const climate = this._roomClimate(room.area_id);
    const affected = !!st.affected[room.area_id];
    const name = this._labelName(room, head);
    const font = this._screen(12.5);
    const w = font * 11, h = font * 4.2;
    const temp = climate.current !== null ? `${climate.estimated ? "≈ " : ""}${this._num(climate.current)}°` : "";
    // Name and temperature only: the hatching already says "cold coming in",
    // and an icon next to a number reads as a verdict on that number.
    return `<foreignObject class="label-fo" x="${center[0] - w / 2}" y="${center[1] - h / 2}" width="${w}" height="${h}" pointer-events="none">
      <div xmlns="http://www.w3.org/1999/xhtml" class="label ${affected ? "affected" : ""} ${st.chain.rooms.has(room.area_id) ? "on-chain" : ""} ${paled ? "unit-pale" : ""}" ${drawnOf("room", room.area_id)} style="font-size:${font}px">
        ${head ? `<div class="unit ${this._unitLook(head.label_id).cls}">${esc(head.name)}</div>` : ""}${name ? `<div class="name">${esc(name)}</div>` : ""}
        <div class="meta">${temp ? `<span class="temp">${esc(temp)}</span>` : ""}</div>
      </div></foreignObject>`;
  }

  // Where the keys are on the plan, if there.
  get _planFocus() {
    const el = this.shadowRoot.activeElement;
    return el && this._svg.contains(el) ? { type: el.dataset.type, id: el.dataset.id, part: el.dataset.part } : null;
  }

  // One stop on the plan for the keys: Tab reaches it, the arrows go on from
  // object to object, Enter picks as a tap does. `at`: where they were.
  _makeReachable(svg, model, at) {
    svg.setAttribute("role", "group");
    svg.setAttribute("aria-label", [this.tr("plan"), this._floorName(model, (this._draft || this._house).floors.indexOf(model))].join(" "));
    const seen = new Set(), stops = [];
    for (const el of svg.querySelectorAll(".hit[data-type][data-id], polygon[data-type][data-id], .radio-mark[data-type][data-id]")) {
      const { type, id, part } = el.dataset, key = [type, id, part].join("|");
      if (!KINDS[type] || seen.has(key)) continue;
      seen.add(key);
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "-1");
      el.setAttribute("aria-label", this._spoken(type, id, model));
      el.setAttribute("aria-pressed", String(this._isSelected(type, id)));
      stops.push(el);
    }
    const is = (q) => q && stops.find((el) => el.dataset.type === q.type && el.dataset.id === q.id && (!q.part || el.dataset.part === q.part));
    const stop = is(at) || is(this._stop) || is(this._selected) || stops[0];
    if (!stop) return;
    stop.setAttribute("tabindex", "0");
    if (at) stop.focus({ preventScroll: true });
  }

  // An object of the plan in words, for who does not see it.
  _spoken(type, id, model) {
    const o = this._objectOf(model, { type, id }), result = this._result;
    if (type === "room") {
      const { current } = this._roomClimate(id), cause = result?.affected?.[id];
      return [this._areaName(id), ...this._unitsOf(id).map((u) => u.name), current === null ? "" : `${this._num(current)} °C`,
        cause ? this.tr(cause.doors.length ? "room_reached" : cause.kind === "cold_room" ? "cold_room" : "room_source") : ""].filter(Boolean).join(", ");
    }
    if (type === "door" && o) {
      const look = this._look(id, o.entity_id);
      return look === "closed" && !o.passage ? [this.tr("door"), o.areas.map((a) => this._areaName(a)).join(" – ")].join(" ") : `${this.tr("door")} ${this._doorTitle(o, look)}`;
    }
    const look = type === "opening" && o?.entity_id ? this._look(id, o.entity_id) : null;
    const name = type === "opening" && o ? this._openingName(o) : o?.entity_id ? this._entityName(o.entity_id) : o?.node ? this._nodeName(o.node) : "";
    return [this.tr(type), name, look && look !== "closed" ? this.tr(CONTACT_LOOK[look].label) : "", o?.area_id && !name ? this._areaName(o.area_id) : ""].filter(Boolean).join(", ");
  }

  _onPlanKey(e) {
    const el = this.shadowRoot.activeElement;
    // A click leaves the focus on what was clicked: the arrows then move the plan.
    if (!this._byKeys || !el?.dataset.type || e.ctrlKey || e.metaKey || e.altKey) return;
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const middle = (x) => { const b = x.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; };
    if (way) {
      e.preventDefault(); e.stopPropagation();
      const from = middle(el);
      let next = null;
      for (const x of this._svg.querySelectorAll('[role="button"]')) {
        if (x === el) continue;
        const to = middle(x), along = (to[0] - from[0]) * way[0] + (to[1] - from[1]) * way[1], aside = Math.abs((to[0] - from[0]) * way[1]) + Math.abs((to[1] - from[1]) * way[0]);
        if (along <= 1 || aside > along * 2) continue;
        const d = along + aside * 2;
        if (!next || d < next.d) next = { d, el: x, to };
      }
      if (!next) return;
      el.setAttribute("tabindex", "-1");
      next.el.setAttribute("tabindex", "0");
      next.el.focus({ preventScroll: true });
      this._stop = this._planFocus;
      // Zoomed in, the plan follows.
      const box = this._svg.getBoundingClientRect(), off = (v, lo, hi) => (v < lo ? lo - v : v > hi ? hi - v : 0);
      const dx = off(next.to[0], box.left + 40, box.right - 40), dy = off(next.to[1], box.top + 40, box.bottom - 40);
      if (dx || dy) this._panBy(dx, dy);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault(); e.stopPropagation();
      const { type, id, part } = el.dataset;
      this._selected = part === undefined ? { type, id } : { type, id, part };
      this._render();
    }
  }

  _doorTitle(door, state) {
    const between = door.areas.map((a) => this._areaName(a)).join(" – ");
    const what = door.passage ? this.tr("door_passage") : this.tr(CONTACT_LOOK[state].label);
    return `${between}: ${what}`;
  }

  _isSelected(type, id) {
    return this._picks.some((s) => s.type === type && s.id === id);
  }

  // A room is picked in all its parts; while editing, the one tapped alone,
  // as that is what is changed or removed.
  _isPicked(room, model) {
    return this._picks.some((s) => s.type === "room" && s.id === room.area_id && (!this._editing || this._objectOf(model, s) === room));
  }

  // What is selected: one thing, or several while editing. Setting
  // `_selected` selects that alone; `_picks` is all of it, the last first
  // meant.
  get _selected() { return this.__selected; }
  set _selected(sel) { this.__selected = sel; this.__also = []; }
  get _picks() { return this.__selected ? [...this.__also, this.__selected] : []; }
  set _picks(sels) { this._selected = sels.at(-1) || null; this.__also = sels.slice(0, -1); }
  get _many() { return this._editing && this.__also.length > 0; }

  // Select what was pressed; with Ctrl, Cmd or Shift held it joins what is
  // selected, or leaves it.
  _pick(sel, e) {
    const more = this._editing && (e.ctrlKey || e.metaKey || e.shiftKey);
    if (!more || !KINDS[sel?.type] || !this._picks.every((s) => KINDS[s.type])) { this._selected = sel; return; }
    const rest = this._picks.filter((s) => s.type !== sel.type || s.id !== sel.id || s.part !== sel.part);
    this._picks = rest.length < this._picks.length ? rest : [...rest, sel];
  }

  _importedInner(svgText) {
    // The server cleaned the plan before it was stored or shown (clean_svg).
    const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
    const root = doc.documentElement;
    return root.innerHTML;
  }

  _decorateImported(model, st) {
    const layer = this._svg.querySelector("g.import");
    if (!layer) return;
    for (const room of model.rooms) {
      if (!room.svg_id) continue;
      const el = layer.querySelector(`#${CSS.escape(room.svg_id)}`);
      if (!el) continue;
      el.classList.add("room", "imported");
      el.dataset.type = "room";
      el.dataset.id = room.area_id;
      el.dataset.area = room.area_id;
      el.classList.toggle("affected", !!st.affected[room.area_id]);
      el.classList.toggle("on-chain", st.chain.rooms.has(room.area_id));
      el.dataset.part = partKey(room);
      el.classList.toggle("selected", this._isPicked(room, model));
      if (st.affected[room.area_id]) {
        // A copy of the shape next to it carries the hatching; next to it, it
        // shares the shape's transforms. (<use> does not resolve ids inside a
        // shadow root in every browser.)
        const hatch = el.cloneNode(false);
        hatch.removeAttribute("id");
        hatch.removeAttribute("style");
        hatch.setAttribute("class", `hatch ${sourceLook(st.affected[room.area_id])} ${st.chain.rooms.has(room.area_id) ? "on-chain" : ""}`);
        el.after(hatch);
      }
    }
    if (this._editing && this._tool === "assign") {
      layer.querySelectorAll("[id]").forEach((el) => {
        if (el instanceof SVGGeometryElement) el.classList.add("assignable");
      });
      if (this._selected?.type === "shape") {
        layer.querySelector(`#${CSS.escape(this._selected.id)}`)?.classList.add("selected");
      }
    }
    // Labels for imported rooms need their position, known only once drawn.
    const unit = planUnit(model);
    const extra = [];
    for (const room of model.rooms) {
      if (room.shape || !room.svg_id) continue;
      const center = this._partCenter(room);
      if (center) extra.push(this._label(room, center, st, unit));
    }
    if (extra.length) this._svg.insertAdjacentHTML("beforeend", extra.join(""));
  }

  _roomCenter(model, areaId) {
    const room = model.rooms.find((r) => r.area_id === areaId);
    return room ? this._partCenter(room) : null;
  }

  _partCenter(room) {
    if (room.shape) return centroid(room.shape);
    if (!room.svg_id) return null;
    const el = this._svg.querySelector(`g.import #${CSS.escape(room.svg_id)}`);
    if (!el || !el.getBBox) return null;
    const box = el.getBBox();
    const m = this._svg.getScreenCTM()?.inverse().multiply(el.getScreenCTM());
    const p = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2).matrixTransform(m);
    return [p.x, p.y];
  }

  // --- details --------------------------------------------------------------

  _renderDetails(model) {
    // Editing: the tools, then what is selected.
    if (this._editing) {
      return `${this._toolsOnStage ? "" : `<div class="tools">${this._renderTools()}</div>`}${this._renderEditDetails(model)}${this._renderOpen()}`;
    }
    // Lists and chains span every floor.
    model = this._whole(this._house);
    const sel = this._selected;
    if (this._legendShown) {
      return `<div class="head"><h2>${esc(this.tr("legend"))}</h2>
        <button class="icon" data-action="legend" title="${esc(this.tr("close"))}"><ha-icon icon="${ICON.discard}"></ha-icon></button></div>${this._renderLegend()}`;
    }
    if (sel?.type === "mesh") return this._renderMeshNode(sel.id) || this._renderOverview(model);
    if (sel?.type === "room") return this._renderRoomDetails(model, sel.id);
    if (sel?.type === "door" || sel?.type === "opening") return this._renderContactDetails(model, sel);
    if (sel?.type === "radiator" || sel?.type === "room_thermostat") {
      const device = this._objectOf(model, sel);
      if (device) return this._renderRoomDetails(model, device.area_id, device.id);
    }
    return (!sel && this._problemsOpen && this._renderProblems(model)) || this._renderOverview(model);
  }

  // Everything the backend marks: by kind, the most pressing first, and in a
  // kind by unit, room and name. A tap goes to the object; closing it comes back.
  _renderProblems(model) {
    const rows = (this._result?.problems || []).map(({ kind, object_id: id }) => {
      const type = this._objectType(model, id), o = this._objectOf(model, { type, id });
      const { name, rooms, areas } = this._wordsOf(type, type === "room" ? { area_id: id } : o);
      const sort = [this._unitsOf(areas[0]).map((u) => u.name).join(), ...areas.map((a) => this._areaName(a)), name].join("\n");
      return { kind, sort, html: `<button class="row" data-action="select" data-type="${type}" data-id="${esc(id)}"><ha-icon icon="${ICON[type]}" class="muted"></ha-icon>
        <span class="grow"><span class="strong">${name || rooms || esc(id)}</span>${name && rooms ? `<span class="sub">${rooms}</span>` : ""}</span></button>` };
    });
    if (!rows.length) return "";
    const kinds = [...new Set(rows.map((p) => p.kind))], rank = (k) => (PROBLEM_ORDER.includes(k) ? PROBLEM_ORDER.indexOf(k) : PROBLEM_ORDER.length);
    return `<div class="head"><h2>${esc(this.tr("problems"))}</h2>
        <button class="icon" data-action="problems" title="${esc(this.tr("close"))}"><ha-icon icon="${ICON.discard}"></ha-icon></button></div>
      ${kinds.sort((a, b) => rank(a) - rank(b)).map((kind) => {
        const own = rows.filter((p) => p.kind === kind).sort((a, b) => a.sort.localeCompare(b.sort, undefined, { numeric: true }));
        return `<h3 class="problem-kind ${kind === "unavailable" ? "" : "warn"}"><ha-icon icon="${kind === "unavailable" ? ICON.unavailable : ICON.problem}"></ha-icon>${esc(this.tr(`problem_${kind}`))} · ${own.length}</h3>${own.map((p) => p.html).join("")}`;
      }).join("")}`;
  }

  // --- radio mesh ------------------------------------------------------------

  // The mesh is shown while switched on, and while radios are being placed.
  // While editing, only placing radios shows it; the header that switches it
  // is the viewing one.
  get _meshShown() { return this._editing ? this._tool === "radio" : !!this._meshOn; }

  // Power is offered only where some network reports it: Zigbee does not.
  get _meshModes() {
    const { net, links } = this._meshPart, measure = this._mesh?.measures[net], measured = links.some((l) => l[measure] != null);
    // What was written down can be looked at while the network is out.
    const offered = { quality: true, signal: measured && measure === "rssi", heat: measured || !!this._mesh?.days[net]?.length,
      parent: this._meshMisplaced(this._meshUsed()).length > 0 };
    return MESH_BY.filter((by) => offered[by]);
  }

  // What the links are coloured by, and which network is shown; each device
  // remembers it for itself.
  get _meshBy() {
    // The heatmap is for looking at; devices are placed by their links.
    if (this._editing) return MESH_BY[0];
    this.__meshBy ??= this._kept(MESH_KEY) || MESH_BY[0];
    return this._meshModes.includes(this.__meshBy) ? this.__meshBy : MESH_BY[0];
  }

  set _meshBy(value) {
    this.__meshBy = value;
    this._keep(MESH_KEY, value);
  }

  // Thread and Zigbee are two radio networks that do not hear each other:
  // one is shown at a time. The ones there is something to tell of.
  get _meshNets() {
    const mesh = this._mesh;
    // Asked for each line and dot: worked out once for each reading.
    if (!mesh) return [];
    if (this._netsOf?.mesh === mesh && this._netsOf.days === mesh.days) return this._netsOf.nets;
    const has = (net) => mesh.days[net].length || mesh.nodes.some((n) => n.network === net);
    const nets = [...new Set(mesh.sources.filter((s) => s.error || s.unread || has(s.network)).map((s) => s.network))]
      .sort((a, b) => !has(a) - !has(b) || a.localeCompare(b));
    this._netsOf = { mesh, days: mesh.days, nets };
    return nets;
  }

  // The one chosen.
  get _meshChosen() {
    const nets = this._meshNets;
    this.__meshNet ??= this._kept(NET_KEY) || "";
    return nets.includes(this.__meshNet) ? this.__meshNet : nets[0];
  }

  // The one shown: that of a device picked that is not in the one chosen, as
  // one just placed can be.
  get _meshNet() {
    const net = this._meshChosen, focus = this.__held || (this._selected && this._model ? this._meshFocus(this._model) : null);
    const picked = focus && this._mesh?.nodes.find((n) => n.key === focus);
    if (!picked || picked.network === net || !this._meshNets.includes(picked.network)) return net;
    // A device can be in both.
    return this._mesh.links.some((l) => l.network === net && (l.a === focus || l.b === focus)) ? net : picked.network;
  }

  // The network shown, its links, its devices and their keys.
  get _meshPart() {
    const net = this._meshNet, mesh = this._mesh;
    if (this._partOf && this._partOf.mesh === mesh && this._partOf.net === net) return this._partOf;
    // What was last heard of a device that does not answer is no measurement.
    const gone = new Set((mesh?.nodes || []).filter((n) => n.silent).map((n) => n.key));
    const links = (mesh?.links || []).filter((l) => l.network === net)
      .map((l) => (gone.has(l.a) || gone.has(l.b) ? { ...l, strength: "silent", rssi: null, lqi: null } : l)), linked = new Set(links.flatMap((l) => [l.a, l.b]));
    const nodes = (mesh?.nodes || []).filter((n) => n.network === net || linked.has(n.key));
    this._partOf = { mesh, net, links, nodes, keys: new Set(nodes.map((n) => n.key)) };
    return this._partOf;
  }

  _kept(key) {
    try { return localStorage.getItem(key); } catch (err) { console.warn("Better Home Management: what was chosen for the radio mesh cannot be read:", err); return null; }
  }

  _keep(key, value) {
    try { localStorage.setItem(key, value); } catch (err) { console.warn("Better Home Management: what is chosen for the radio mesh is kept for this visit only:", err); }
  }

  // The colour of a link, as what is chosen says.
  _linkColour(link) {
    if (["quality", "parent"].includes(this._meshBy) || link.strength === "silent") return `var(--mesh-${link.strength})`;
    return this._meshBy === "heat" ? this._heatColour(this._measured(link)) : this._signalColour(this._measured(link));
  }

  // The colour of what was measured: that of its band.
  _signalColour(value) {
    return value == null ? "var(--mesh-unknown)" : bandOf(value, SIGNAL_BANDS).colour;
  }

  // Where on the heatmap's scale each of its five colours is: of link quality
  // parted as the backend parts strong from medium and weak.
  get _heatScale() {
    if (this._mesh.measures[this._meshNet] !== "lqi") return HEAT_POWER;
    const [strong, medium] = this._mesh.lqi_steps, top = this._mesh.lqi_top;
    return [medium, Math.round((medium + strong) / 2), strong, Math.round((strong + top) / 20) * 10, top];
  }

  // How far along the scale a value is, from 0 to 4 for its five colours.
  _heatPlace(value) {
    const scale = this._heatScale, i = scale.findIndex((at) => value < at);
    return i < 0 ? scale.length - 1 : i ? i - 1 + (value - scale[i - 1]) / (scale[i] - scale[i - 1]) : 0;
  }

  _heatColour(value) {
    if (value == null) return "var(--mesh-unknown)";
    const at = this._heatPlace(value), i = Math.floor(at);
    return `color-mix(in srgb, var(--heat-${Math.min(i + 2, 5)}) ${Math.round((at - i) * 100)}%, var(--heat-${i + 1}))`;
  }

  // What the colours mean, for the links there are.
  _meshKey() {
    const { nodes, keys } = this._meshPart, used = this._meshUsed(), partner = this._meshBy === "parent";
    const links = partner ? this._meshMisplaced(used).map((row) => row.link) : this._meshDrawn(used).map((d) => d.link), item = (colour, label) => `<span class="mesh-key-item"><span class="mesh-swatch" style="background:${colour}"></span>${esc(label)}</span>`;
    if (["signal", "heat"].includes(this._meshBy)) {
      // What is still being read is not yet known to be missing.
      const heat = this._meshBy === "heat";
      const signals = this._heatSignals(), silent = new Set(nodes.filter((n) => n.silent).map((n) => n.key));
      const missing = this._meshBy === "signal" ? links.filter((l) => this._measured(l) == null).map((l) => l.strength === "silent")
        : !this._heatDays || this._heatPast ? [...this._meshPlaces()].filter(([key, pl]) => pl.floor.id === this._model.id && keys.has(key) && !signals.has(key)).map(([key]) => silent.has(key)) : [];
      return `${heat ? this._heatKey() : ""}<div class="mesh-key">${heat ? this._heatMarks() : SIGNAL_BANDS.map((b) => item(b.colour, b.label)).join("")}${missing.includes(true) ? item("var(--mesh-silent)", this.tr("strength_silent")) : ""}${missing.includes(false) ? item("var(--mesh-unknown)", this.tr("not_measured")) : ""}</div>`;
    }
    return `<div class="mesh-key">${["strong", "medium", "weak", "none", "unknown", "silent"].filter((v) => links.some((l) => l.strength === v)).map((v) => item(`var(--mesh-${v})`, this.tr(`strength_${v}`))).join("")}${partner ? item("var(--primary-color)", this.tr("mesh_better")) : ""}</div>`;
  }

  // The heatmap's scale in the unit measured.
  _heatKey() {
    const scale = this._heatScale, unit = this._mesh.measures[this._meshNet] === "lqi" ? "LQI" : "dBm";
    return `<div class="heat-key"><div class="heat-bar"></div><div class="heat-marks">${scale.map((at, i) => `<span>${this._num(at, 0)}${i === scale.length - 1 ? ` ${unit}` : ""}</span>`).join("")}</div>
      ${planScale(this._model.plan) ? "" : `<div class="chips"><span class="chip off">${esc(this.tr("no_scale"))}</span></div>`}</div>`;
  }

  // Its floor is foretold, its dots are measured.
  _heatMarks() {
    const mark = (kind, more = "") => `<span class="mesh-key-item"><i class="heat-${kind}"${more}></i>${esc(this.tr(`heat_${kind}`))}</span>`;
    return `${planScale(this._model.plan) ? mark("square") : ""}${mark("dot", ` style="border-color:var(--net-${this._meshNet})"`)}`;
  }

  // What a link is measured by: the power received, in dBm, or for Zigbee,
  // which does not tell it, the link quality.
  _measured(link) { return link[this._mesh.measures[link.network]]; }

  // The better of two links comes first.
  _betterLink(l, than) {
    const rank = ["strong", "medium", "weak", "none", "unknown", "silent"];
    return rank.indexOf(l.strength) - rank.indexOf(than.strength) || (than.rssi ?? -999) - (l.rssi ?? -999) || (than.lqi ?? -1) - (l.lqi ?? -1);
  }

  // The link each device is on: to the partner its network names, or where it
  // names none, its best one.
  _meshUsed() {
    const { links, nodes } = this._meshPart, used = new Map(), partner = new Map(nodes.map((n) => [n.key, n.partner]));
    for (const link of links) {
      for (const [key, other] of [[link.a, link.b], [link.b, link.a]]) {
        const had = used.get(key), named = partner.get(key);
        if (named ? named === other : !had || this._betterLink(link, had) < 0) used.set(key, link);
      }
    }
    return used;
  }

  // The links on the plan: the one each device is on. All that are only in
  // reach are shown for the device picked.
  _meshDrawn(used, focus = null) {
    // All others are on their way to a coordinator; it is on the way to none.
    const roots = new Set(this._meshPart.nodes.filter((n) => n.role === "coordinator").map((n) => n.key));
    const own = new Set([...used].filter(([key]) => !roots.has(key)).map(([, link]) => link));
    return this._meshPart.links.filter((l) => own.has(l) || l.a === focus || l.b === focus).map((link) => ({ link, own: own.has(link) }));
  }

  // How good the link is that each device is on.
  _meshSignals() {
    return new Map([...this._meshUsed()].map(([key, link]) => [key, this._measured(link)]).filter(([, value]) => value != null));
  }

  // The devices whose link is not strong, the weakest first.
  _meshWeakest(used) {
    const nodes = new Map(this._meshPart.nodes.map((n) => [n.key, n])), rank = ["none", "weak", "medium"];
    const rows = [...used].filter(([key, l]) => nodes.has(key) && rank.includes(l.strength))
      .sort(([, a], [, b]) => rank.indexOf(a.strength) - rank.indexOf(b.strength) || (a.rssi ?? 0) - (b.rssi ?? 0) || (a.lqi ?? 0) - (b.lqi ?? 0));
    if (!rows.length) return "";
    // It is of now, also while the heatmap looks back.
    const title = [this.tr("mesh_weakest"), this._meshBy === "heat" && this._heatDays ? this.tr("now") : ""].filter(Boolean).join(" · ");
    return this._meshList(title, rows.map(([key, l]) => {
      const node = nodes.get(key), via = nodes.get(l.a === key ? l.b : l.a);
      return this._meshRow(node, l, via ? esc(this.tr(node.partner ? "mesh_via" : "mesh_best_to", { name: this._meshName(via) })) : "");
    }));
  }

  // The first rows of a list, those that matter most; the others on demand.
  _meshList(title, rows) {
    const rest = rows.slice(MESH_ROWS), open = !!this._meshAll;
    return `<h3>${esc(title)}</h3>${rows.slice(0, MESH_ROWS).join("")}${rest.length ? this._meshFold("mesh-all", this.tr("mesh_others"), rest.length, open) : ""}${open ? rest.join("") : ""}`;
  }

  _meshFold(action, title, count, open) {
    return `<button class="row mesh-fold" data-action="${action}" aria-expanded="${open}"><span class="grow strong">${esc(title)}</span>
      <span class="sub">${count}</span><ha-icon icon="${open ? ICON.fold : ICON.unfold}" class="muted"></ha-icon></button>`;
  }

  // A device in a list: its name, one line on it, and how good its link is in
  // the colour the key explains. All else is on its card.
  _meshRow(node, link, sub) {
    const word = esc(this.tr(`strength_${link.strength}`)), value = this._measured(link);
    return `<button class="row" data-action="select" data-type="mesh" data-id="${esc(node.key)}"><ha-icon icon="${this._meshIcon(node.key)}" style="color:${this._netColour(node.key)}"></ha-icon>
        <span class="grow"><span class="strong">${esc(this._meshName(node))}</span><span class="sub">${sub}</span></span>
        ${link.strength === "strong" ? "" : `<span class="mesh-swatch" role="img" aria-label="${word}" title="${word}" style="background:${this._linkColour(link)}"></span>`}${value == null ? "" : `<span class="mesh-number">${this._num(value, 0)}</span>`}</button>`;
  }

  // The Zigbee battery devices the backend found much better off at another
  // parent, each with that one and the link it is on, the weakest first.
  _meshMisplaced(used) {
    const nodes = new Map(this._meshPart.nodes.map((n) => [n.key, n]));
    return Object.entries(this._mesh?.better || {}).map(([key, { key: to, lqi }]) => ({ node: nodes.get(key), link: used.get(key), better: nodes.get(to), lqi }))
      .filter((row) => row.node && row.link && row.better).sort((a, b) => this._betterLink(b.link, a.link));
  }

  _meshMisplacedList(used) {
    const rows = this._meshMisplaced(used);
    if (!rows.length) return "";
    return this._meshList(this.tr("mesh_better"), rows.map((row) => this._meshRow(row.node, row.link,
      `<span class="mesh-better-to"><ha-icon icon="${ICON.mesh_better}"></ha-icon>${esc(this._meshName(row.better))}</span>`)));
  }

  // What was measured of a link; each network measures on its own scale:
  // shown with its top.
  _linkMeasure(l) {
    return [l.rssi != null ? `${l.rssi} dBm` : "", l.lqi != null ? `LQI ${l.lqi}/${l.lqi_max}` : ""].filter(Boolean).join(" · ");
  }

  // The floor in the colours of what a battery device would get at each place,
  // as the backend foretells it from the walls and from what was measured.
  _meshHeat(model) {
    const found = this._coverage(model.id);
    if (!found) return "";
    // Rooms of an imported plan have no outline to cut it to.
    const shapes = model.rooms.every((o) => o.shape) ? model.rooms.map((o) => o.shape) : [];
    const { at: [x, y], side, columns, values } = found, id = JSON.stringify([!!this._hass.themes?.darkMode, this._hass.themes?.theme, this._heatScale]);
    if (found.image?.id !== id) found.image = { id, url: this._heatImage(columns, values) };
    const clip = shapes.length ? `<clipPath id="mesh-floor">${shapes.map((o) => `<polygon points="${o.map((p) => p.join(",")).join(" ")}"/>`).join("")}</clipPath>` : "";
    return `${clip}<image class="mesh-heat" href="${found.image.url}" x="${x}" y="${y}" width="${columns * side}" height="${values.length / columns * side}" preserveAspectRatio="none" ${clip ? 'clip-path="url(#mesh-floor)"' : ""}/>`;
  }

  // One square of the coverage a pixel, drawn larger so that they run into
  // each other.
  _heatImage(columns, values) {
    const large = 12, rows = values.length / columns, [small, big] = [1, large].map((k) => Object.assign(document.createElement("canvas"), { width: columns * k, height: rows * k }));
    // The colours as the theme has them, read off a probe.
    const probe = document.createElement("i"), one = small.getContext("2d", { willReadFrequently: true });
    this.shadowRoot.append(probe);
    const colours = [1, 2, 3, 4, 5].map((n) => {
      probe.style.color = `var(--heat-${n})`;
      one.fillStyle = getComputedStyle(probe).color;
      one.fillRect(0, 0, 1, 1);
      return [...one.getImageData(0, 0, 1, 1).data];
    });
    probe.remove();
    const image = one.createImageData(columns, rows);
    values.forEach((value, k) => {
      const at = this._heatPlace(value), i = Math.floor(at), low = colours[i], high = colours[Math.min(i + 1, 4)];
      image.data.set(low.map((c, n) => Math.round(c + (high[n] - c) * (at - i))), k * 4);
    });
    one.putImageData(image, 0, 0);
    const two = big.getContext("2d");
    two.imageSmoothingQuality = "high";
    two.drawImage(small, 0, 0, big.width, big.height);
    return big.toDataURL();
  }

  // What is foretold for a floor at the time chosen: asked for when first
  // drawn, and anew once the mesh or the house is another. Until it is there,
  // that of the time before stays.
  _coverage(floor) {
    if (this._covers?.mesh !== this._mesh || this._covers.house !== this._house || this._covers.past !== this._past) {
      this._covers = { mesh: this._mesh, house: this._house, past: this._past, found: new Map(), last: this._covers?.last || {} };
    }
    const covers = this._covers, past = this._heatPast, network = this._meshNet;
    // While the days are still being read, their steps are not known.
    if (this._heatDays && !past) return null;
    const start = past && this._heatStep != null ? past.start + this._heatStep * past.step : null;
    const key = [network, floor, past?.days || 0, start].join("|"), place = `${network}|${floor}`;
    if (covers.found.has(key)) return (covers.last[place] = covers.found.get(key));
    if (covers.asked !== key) {
      covers.asked = key;
      clearTimeout(this._covering);
      // The slider passes many steps on its way to one.
      this._covering = setTimeout(async () => {
        try {
          covers.found.set(key, await this._hass.callWS({ type: `${this._domain}/mesh_coverage`, network, floor, days: past?.days || 0, ...(start == null ? {} : { start }) }));
        } catch (err) {
          covers.found.set(key, null);
          this._toast(this.tr("mesh_failed", { reason: this._reason(err) }));
        }
        if (this._covers === covers && this._meshShown && this._meshBy === "heat") this._renderPlan(this._model);
      }, start == null ? 0 : 150);
    }
    return covers.last[place] || null;
  }

  // What a device of the mesh is, by the entities it brings.
  _meshIcon(key) {
    const of = Object.entries(this._mesh.entities || {}).filter(([, node]) => node === key).map(([id]) => id);
    const has = (domain) => of.some((id) => id.startsWith(`${domain}.`));
    if (has("climate")) return ICON.room_thermostat;
    if (this._contacts().some((st) => of.includes(st.entity_id))) return ICON.opening;
    return has("switch") || has("light") ? ICON.plug : ICON.mesh;
  }

  // The devices of the mesh not on the plan, by the room they are in, so it
  // is clear where they belong; those in no room last. Each room's by name.
  get _missingRooms() {
    const places = this._meshPlaces(), rooms = new Map();
    for (const node of this._meshPart.nodes) {
      if (places.has(node.key)) continue;
      const at = this._areaOfNode(node.key);
      rooms.set(at, [...(rooms.get(at) || []), { key: node.key, name: this._meshName(node) }]);
    }
    const word = (area) => [this._unitNote(area), this._areaName(area)].join(" ");
    return [...rooms].sort(([a], [b]) => !a - !b || (a && b ? word(a).localeCompare(word(b)) : 0))
      .map(([area, nodes]) => [area, nodes.sort((x, y) => x.name.localeCompare(y.name))]);
  }

  // The room Home Assistant has a device of the mesh in, or "".
  _areaOfNode(key) {
    const area = this._hass.devices?.[this._mesh?.nodes.find((n) => n.key === key)?.device_id]?.area_id;
    return this._hass.areas?.[area] ? area : "";
  }

  // They are looked at one by one; while devices are placed, the one pressed
  // is the one the next tap on the plan places.
  _meshMissing() {
    const rooms = this._missingRooms, placing = this._editing;
    if (!rooms.length) return "";
    const count = rooms.reduce((n, [, nodes]) => n + nodes.length, 0), open = placing || !!this._missingOpen;
    const title = this.tr("mesh_not_on_plan");
    const head = placing ? `<h3>${esc(title)} · ${count}</h3>` : this._meshFold("mesh-missing", title, count, open);
    const does = (key) => (placing ? `data-action="mesh-hold" aria-pressed="${key === this._held}"` : 'data-action="select" data-type="mesh"');
    return !open ? head : `${head}${rooms.map(([area, nodes]) => `<div class="mesh-room">
        <span class="sub">${area ? this._areaText(area) : esc(this.tr("without_area"))}</span>
        ${nodes.map(({ key, name }) => `<button class="row" ${does(key)} data-id="${esc(key)}"><ha-icon icon="${this._meshIcon(key)}" style="color:${this._netColour(key)}"></ha-icon><span class="grow">${esc(this._nameUnder(name, ...(area ? this._namesOver(area) : [])))}</span></button>`).join("")}</div>`).join("")}`;
  }

  // The device the next tap on the plan places, while one is held for it.
  get _held() {
    return this._editing && this._tool === "radio" && this.__held && !this._meshPlaces().has(this.__held) ? this.__held : null;
  }

  // Hold a device to be placed, on the floor its room is drawn on. A spot
  // tapped before it, still without a device, is where it goes.
  _hold(key) {
    const sel = this._selected, spot = sel?.type === "radio" && this._objectOf(this._model, sel);
    if (spot && !spot.node) {
      this._change((m) => { this._objectOf(m, sel).node = key; });
      this._selected = null;
      return;
    }
    this._selected = null;
    this.__held = key === this._held ? null : key;
    const area = this._held && this._areaOfNode(key);
    const floor = area && [this._model, ...this._draft.floors].find((f) => f.rooms.some((o) => o.area_id === area));
    if (floor) this._floor = floor.id;
  }

  // On a phone the list is below the plan it is placed on.
  _bringPlan() { if (this._narrow) this.shadowRoot.querySelector(".tools").scrollIntoView({ block: "start" }); }

  // Place the device held; the next one is held then: of its room, then of
  // the rooms on this floor, then of any.
  _placeHeld(point) {
    const key = this._held, area = this._areaOfNode(key);
    this._change((m) => (m.radios ||= []).push({ id: uid("radio"), node: key, point }));
    if (this._held) return;
    this.__held = null;
    this._holdNext(area);
  }

  // With `stay`, only one whose room is on this floor.
  _holdNext(area = null, stay = false) {
    const rooms = this._missingRooms, here = (a) => this._model.rooms.some((o) => o.area_id === a);
    const next = rooms.find(([a]) => a && a === area) || rooms.find(([a]) => here(a)) || (stay ? null : rooms[0]);
    if (next) this._hold(next[1][0].key);
  }

  // A house with no radio network the integration can read is offered none.
  get _hasMesh() { return !!this._mesh?.sources.length; }

  // Reads the mesh; a refresh, which costs radio traffic, asks each network anew.
  // Read on opening the panel is quiet: a failure there is logged, and the
  // mesh is then simply not offered.
  async _loadMesh(refresh = false, quiet = false) {
    // Asked for meanwhile, it is read once more after.
    if (this._meshBusy) { this._meshAgain ||= !refresh; return; }
    this._meshBusy = refresh ? "refresh" : "load";
    this._render();
    try {
      const net = this._meshChosen;
      this._mesh = await this._hass.callWS({ type: `${this._domain}/mesh`, refresh });
      // A network that is gone leaves the other, and not all can be looked
      // back as many days.
      if (net !== this._meshChosen) this._heatStep = null;
      if (!this._mesh.days[this._meshChosen]?.includes(this._heatDays)) this._heatDays = 0;
      if (this._heatDays) await this._loadSignals();
    } catch (err) {
      if (quiet) console.warn(`${this._domain}: radio mesh not read`, err);
      else this._toast(this.tr("mesh_failed", { reason: this._reason(err) }));
    } finally {
      this._meshFree();
    }
  }

  _meshFree() {
    this._meshBusy = null;
    this._render();
    if (!this._meshAgain) return;
    this._meshAgain = false;
    this._loadMesh(false, true);
  }

  // Measures one device anew and tells through whom it sends now.
  async _measure(key) {
    if (this._meshBusy) return;
    this._meshBusy = "measure";
    this._measures = key;
    this._render();
    try {
      this._mesh = await this._hass.callWS({ type: `${this._domain}/mesh_measure`, key });
      const at = (k) => this._mesh.nodes.find((n) => n.key === k), via = at(at(key)?.partner), link = via && this._meshUsed().get(key);
      this._toast([this.tr("mesh_measured"), via ? [this.tr("mesh_via", { name: this._meshName(via) }), link ? this._linkMeasure(link) : ""].filter(Boolean).join(" · ") : ""].filter(Boolean).join(": "));
    } catch (err) {
      this._toast(this._reason(err));
    } finally {
      this._meshFree();
    }
  }

  // Gets one device to a better parent; how it goes comes with the result and
  // is told in a window of its own.
  async _rejoin(key) {
    this._rejoinShown = key;
    try {
      await this._hass.callWS({ type: `${this._domain}/mesh_rejoin`, key });
    } catch (err) {
      this._rejoinShown = null;
      this._toast(this._reason(err));
    }
    this._render();
  }

  // `what`: "go_on" once it has its power again, "stop" to leave it.
  async _rejoinTell(what, extra = {}, said = "") {
    try {
      await this._hass.callWS({ type: `${this._domain}/mesh_rejoin_${what}`, key: this._rejoinShown, ...extra });
      if (said) this._toast(said);
    } catch (err) {
      this._toast(this._reason(err));
    }
  }

  // The window is shut: under way it goes on, over it is forgotten.
  _shutRejoin() {
    if (this._result?.rejoins?.[this._rejoinShown]?.step === "done") this._rejoinTell("stop");
    this._rejoinShown = null;
    this._render();
  }

  // Where one has just ended and no window tells it, a toast does.
  _rejoined(before, now) {
    for (const [key, r] of Object.entries(now)) {
      if (!["done", "choosing"].includes(r.step) || !before[key] || before[key].step === r.step || this._rejoinShown === key) continue;
      this._toast(`${this._nodeName(key)}: ${[r.parent && this.tr("mesh_via", { name: this._nodeName(r.parent) }), this._rejoinLqi(r), this._rejoinElsewhere(r), ...r.failed.map((step) => this.tr(`rejoin_failed_${step}`))].filter(Boolean).join(" · ")}`);
    }
  }

  _rejoinElsewhere(r) {
    return r.elsewhere ? this.tr("rejoin_elsewhere", { name: this._nodeName(r.via) }) : "";
  }

  // Foretold, not measured: to the nearest five.
  _expectedLqi(lqi) {
    return this.tr("mesh_expected", { lqi: Math.round(lqi / 5) * 5 });
  }

  _rejoinLqi(r) {
    return r.lqi == null ? "" : `LQI ${r.before == null || r.before === r.lqi ? r.lqi : this.tr("rejoin_instead", { now: r.lqi, before: r.before })}`;
  }

  // What is going on with a device led to a better parent: a word, a sign
  // that turns only while it is worked on, and whether something went wrong.
  _rejoinNow(r) {
    if (!r || r.step === "done") return null;
    if (r.after) return { icon: ICON.to_come, word: this.tr("rejoin_after", { name: this._nodeName(r.after) }) };
    if (!["power", "choosing"].includes(r.step) && !(r.step === "joining" && r.until)) return { icon: ICON.busy, turning: true, word: this.tr(`rejoin_${r.step}`) };
    return { icon: r.left ? ICON.problem : ICON.now, wrong: r.left, word: this.tr(`rejoin_${r.step}`), sub: r.left ? this.tr("rejoin_left") : "" };
  }

  // The window that leads to a better parent: first without power for a moment,
  // and only where that did not help joining anew. What comes later is named,
  // what to do is told only for the stage it is at.
  _rejoinWindow() {
    const key = this._rejoinShown, r = key && this._result?.rejoins?.[key];
    if (!r) return null;
    const over = r.step === "done";
    const second = r.reset, found = [r.parent && this._nodeName(r.parent), this._rejoinLqi(r)].filter(Boolean).join(" · ");
    const marked = (mark, look, title, lines = []) => `<div class="row mesh-step ${look}">${mark}<span class="grow"><span class="strong">${esc(title)}</span>${lines.filter(Boolean).map((l) => `<span class="sub">${l}</span>`).join("")}</span></div>`;
    const row = (look, ...rest) => marked(`<ha-icon icon="${{ failed: ICON.problem, done: ICON.done, turning: ICON.busy, "to-come": ICON.to_come, now: ICON.now, "no-help": ICON.no_help }[look]}"></ha-icon>`, look, ...rest);
    const failed = (...steps) => r.failed.filter((s) => steps.includes(s)).map((s) => esc(this.tr(`rejoin_failed_${s}`)));
    const bad = r.failed.length || r.elsewhere, elsewhere = this._rejoinElsewhere(r);
    const rows = [];
    if (!r.skipped) {
      const title = this.tr("rejoin_power");
      if (r.step === "power") rows.push(row("now", title, [esc(this.tr("rejoin_power_do"))]));
      else if (r.step === "checking") rows.push(row("turning", title, [esc(this.tr("rejoin_checking"))]));
      else if (r.step === "choosing") rows.push(row(r.failed.length ? "failed" : r.better ? "no-help" : "done", title, failed("checking")));
      else if (failed("power", "checking").length) rows.push(row("failed", title, failed("power", "checking")));
      else if (second) rows.push(row("no-help", title, [over ? "" : esc(found)]));
      else rows.push(row("done", title));
    }
    const title = this.tr("rejoin_joining"), left = r.left ? `<span class="failed"><ha-icon icon="${ICON.problem}"></ha-icon>${esc(this.tr("rejoin_left"))}</span>` : "";
    if (!second) { if (!over) rows.push(row("to-come", title, [esc(this.tr("rejoin_optional"))])); }
    else if (over) rows.push(row(bad ? "failed" : "done", title, [esc(elsewhere), r.left ? esc(this.tr("rejoin_left")) : "", ...failed("joining", "setting_up", "measuring")]));
    else if (r.step !== "joining") rows.push(row("turning", title, [esc(this.tr(`rejoin_${r.step}`)), ...failed("setting_up").map((s) => `<span class="failed"><ha-icon icon="${ICON.problem}"></ha-icon>${s}</span>`)]));
    else if (r.after) rows.push(row("to-come", title, [left, esc(this.tr("rejoin_after", { name: this._nodeName(r.after) }))]));
    else rows.push(row(r.until ? "now" : "turning", title, r.until ? [left, esc(this.tr("rejoin_joining_do")),
      `${esc(this.tr(r.via ? "rejoin_open" : "rejoin_open_all", { name: r.via ? this._nodeName(r.via) : "" }))} · <span class="num" data-until="${esc(r.until)}">${this._timeLeft(r.until)}</span>`] : []));
    if ((over || r.step === "choosing") && r.parent) {
      const link = this._mesh.links.find((l) => [l.a, l.b].includes(key) && [l.a, l.b].includes(r.parent));
      rows.push(`<h3>${esc(this.tr("mesh_connected_via"))}</h3>`, marked(`<span class="mesh-swatch" style="background:${link ? this._linkColour(link) : "var(--mesh-unknown)"}"></span>`, "", this._nodeName(r.parent), [esc(this._rejoinLqi(r))]));
    }
    if (r.step === "choosing" && r.better) rows.push(`<h3>${esc(this.tr("mesh_better"))}</h3>`, marked(`<ha-icon icon="${ICON.mesh_better}"></ha-icon>`, "now", this._nodeName(r.better), [esc(this._expectedLqi(r.expected))]));
    const button = (cls, action, word) => ({ cls, action, word: this.tr(word) });
    const take = "rejoin-take", anew = "rejoin-skip";
    const actions = r.step === "choosing" ? (r.better || !r.parent ? [button("text", take, "rejoin_take"), button("primary", anew, "rejoin_joining")] : [button("text", anew, "rejoin_joining"), button("primary", take, "rejoin_take")])
      : over ? (bad ? [button("text", "rejoin-shut", "close"), button("primary", "rejoin-again", "rejoin_again")] : [button("text", "rejoin-again", "rejoin_again"), button("primary", "rejoin-shut", "done")])
      : [button("text", "rejoin-stop", "mesh_rejoin_stop"), ...(r.step === "power" ? [button("text", "rejoin-skip", "rejoin_skip"), button("primary", "rejoin-back", "rejoin_back")] : [])];
    return { title: this.tr("mesh_rejoin"), about: this._nodeName(key), body: rows.join(""), actions };
  }

  _timeLeft(until) {
    const s = Math.max(0, Math.round((new Date(until) - Date.now()) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  // A window over the page: it owns its looks and takes a title, what it is
  // about, its body, and the buttons, the main one last.
  _drawWindow(content) {
    const box = this.shadowRoot.querySelector("dialog.window");
    if (!content) { if (box.open) box.close(); box.innerHTML = ""; clearInterval(this._ticking); this._ticking = null; return; }
    this._redraw(box, `<div class="head"><h2 id="window-title">${esc(content.title)}</h2>
        <button class="icon" data-action="window-close" title="${esc(this.tr("close"))}"><ha-icon icon="${ICON.discard}"></ha-icon></button></div>
      <div class="sub">${esc(content.about)}</div>${content.body}
      <div class="window-actions">${content.actions.map((a) => `<button class="${a.cls}" data-action="${a.action}">${esc(a.word)}</button>`).join("")}</div>`);
    if (!box.open) box.showModal();
    this._ticking ||= setInterval(() => { for (const el of box.querySelectorAll("[data-until]")) el.textContent = this._timeLeft(el.dataset.until); }, 1000);
  }

  // The middle of an object on a wall as it is drawn: a radiator and a room
  // thermostat stand in front of the wall, a door and a window in it.
  _middleOf(list, o, model) {
    if (o.roof) return o.roof.point;
    const [a, b] = this._onBody(o.line, model), m = mid(a, b);
    if (list !== KINDS.radiator.list && list !== KINDS.room_thermostat.list) return m;
    const unit = planUnit(model), wall = this._drawnWall(o.line, model), side = this._insideSide(...o.line, o.area_id, model), n = normal(a, b);
    const { inset, depth } = list === KINDS.radiator.list ? radiatorBody(unit, wall) : roomThermostatBody(a, b, unit, wall);
    return [m[0] + n[0] * side * (inset + depth / 2), m[1] + n[1] * side * (inset + depth / 2)];
  }

  // What was looked back at, once it is that of the network and days chosen.
  get _heatPast() {
    const past = this._past;
    return this._heatDays && past?.days === this._heatDays && past.network === this._meshChosen ? past : null;
  }

  // The power received over the days the heatmap looks back.
  async _loadSignals() {
    const days = this._heatDays, network = this._meshChosen;
    const past = await this._hass.callWS({ type: `${this._domain}/mesh_signals`, network, days });
    // Something else may have been chosen meanwhile.
    if (days !== this._heatDays || network !== this._meshChosen) return;
    // The time picked stays the same while the days move on.
    if (this._heatStep != null && this._heatPast) {
      const step = this._heatStep - Math.round((past.start - this._heatPast.start) / past.step);
      this._heatStep = step < 0 ? null : step;
    }
    this._past = { network, days, ...past };
  }

  async _lookBack(days, network = this._meshChosen) {
    if (network !== this._meshChosen) {
      this.__meshNet = network;
      this._keep(NET_KEY, network);
    }
    // Not every network can be looked back as many days.
    days = this._mesh.days[network].includes(days) ? days : 0;
    this._heatDays = days;
    this._heatStep = null;
    this._render();
    if (!days) return;
    try {
      await this._loadSignals();
    } catch (err) {
      if (days !== this._heatDays || network !== this._meshChosen) return;
      this._heatDays = 0;
      this._toast(this.tr("mesh_failed", { reason: this._reason(err) }));
    }
    this._render();
    // On a phone it is under the plan, above the card.
    const bar = this.shadowRoot.querySelector(".time-bar");
    if (!bar.hidden) bar.scrollIntoView({ block: "end" });
  }

  // What the heatmap's dots tell: how good the link each is on is now, over the days
  // chosen, or in the one step of them picked on the timeline.
  _heatSignals() {
    if (!this._heatDays) {
      // The last heard of a device that does not answer is not now.
      return this._meshSignals();
    }
    const step = this._heatStep;
    return new Map(Object.entries(this._heatPast?.signals || {}).map(([key, s]) => [key, step == null ? s.median : s.steps[step]]).filter(([, v]) => v != null));
  }

  _days(n) {
    return new Intl.NumberFormat(this._hass.locale?.language || this._hass.language || "en", { style: "unit", unit: "day", unitDisplay: "long" }).format(n);
  }

  // The time the heatmap is of, in words.
  _heatTime() {
    const { start, step, days } = this._heatPast, at = this._heatStep;
    const day = { day: "numeric", month: "numeric" }, time = { hour: "2-digit", minute: "2-digit" };
    const lang = this._hass.locale?.language || this._hass.language || "en";
    const format = new Intl.DateTimeFormat(lang, { ...day, ...time });
    const [from, to] = at == null ? [start, start + days * 86400] : [start + at * step, start + (at + 1) * step];
    return format.formatRange(new Date(from * 1000), new Date(Math.min(to * 1000, Date.now())));
  }

  // On a phone the card is under the plan, and the map would be out of sight
  // while the time is picked.
  get _timeUnderPlan() { return this._narrow && this._meshShown && this._meshBy === "heat"; }

  // The days looked back as a strip in the colours of the map, each step
  // with the share of this floor's devices in each band, the worst at the
  // bottom and the ones not heard left empty, so a bad time shows; a slider
  // on it picks one step, the button all of them again.
  _heatTimeline() {
    const past = this._heatPast;
    if (!past) return "";
    const places = this._meshPlaces(), here = Object.entries(past.signals).filter(([key]) => places.get(key)?.floor.id === this._model.id);
    if (!here.length) return `<div class="chips"><span class="chip off">${esc(this.tr("no_measurements"))}</span></div>`;
    const count = here[0][1].steps.length, bands = this._heatScale.map((from, i) => ({ from: i ? from : -Infinity, colour: `var(--heat-${i + 1})` })).reverse();
    const strip = Array.from({ length: count }, (_, i) => {
      let to = 0;
      const parts = [...bands].reverse().map((b) => {
        const from = to;
        to += 100 * here.filter(([, d]) => d.steps[i] != null && bandOf(d.steps[i], bands) === b).length / here.length;
        return `${b.colour} ${from}% ${to}%`;
      });
      return `<span ${to ? `style="background:linear-gradient(to top, ${parts.join(", ")}, transparent ${to}%)"` : ""}></span>`;
    }).join("");
    return `<div class="timeline"><div class="strip">${strip}</div>
        <input type="range" class="${this._heatStep == null ? "whole" : ""}" data-field="heat-step" min="0" max="${count - 1}" value="${this._heatStep ?? count - 1}" aria-label="${esc(this.tr("point_in_time"))}" aria-valuetext="${esc(this._heatTime())}"></div>
      <div class="heat-time"><span class="grow">${esc(this._heatTime())}</span>${this._heatStep == null ? "" : `<button class="text" data-action="heat-whole">${esc(this.tr("whole_period"))}</button>`}</div>`;
  }

  // The slider is dragged: the map follows, the card stays under the finger.
  _slideHeat(input) {
    this._heatStep = Number(input.value);
    input.classList.remove("whole");
    const time = this._heatTime();
    input.setAttribute("aria-valuetext", time);
    this.shadowRoot.querySelector(".heat-time .grow").textContent = time;
    this._renderPlan(this._model);
  }

  // While the mesh is shown it is read again from time to time.
  _keepMeshFresh(shown) {
    // An answer may still come in once the panel is left.
    const on = shown && this.isConnected;
    if (on === !!this._meshTimer) return;
    clearInterval(this._meshTimer);
    this._meshTimer = on ? setInterval(() => this._loadMesh(false, true), MESH_EVERY) : null;
  }

  // Where each device of the mesh stands: its floor and its point. A radio
  // put on the plan counts first, then the first object on a wall whose
  // entity the backend names as the device's. The plan read is the one being
  // edited, so a radio just placed shows at once.
  _meshPlaces() {
    const places = new Map(), nodeOf = { ...this._heatPast?.entities, ...this._mesh?.entities };
    for (const floor of (this._draft || this._house)?.floors || []) {
      for (const r of floor.radios || []) if (r.node && !places.has(r.node)) places.set(r.node, { floor, p: r.point });
    }
    for (const floor of (this._draft || this._house)?.floors || []) {
      for (const list of ON_WALL) {
        for (const o of floor[list] || []) {
          const node = o.entity_id && (o.line || o.roof) ? nodeOf[o.entity_id] : null;
          if (node && !places.has(node)) places.set(node, { floor, p: this._middleOf(list, o, this._derive(floor)) });
        }
      }
    }
    return places;
  }

  // The key of the mesh node the selection stands for, if it does.
  _meshFocus(model) {
    const sel = this._selected;
    if (sel?.type === "mesh") return sel.id;
    if (sel?.type === "radio") return this._objectOf(model, sel)?.node || null;
    return null;
  }

  // The links of the mesh over the plan, coloured as chosen. A link
  // to a device on another floor runs to where that device stands above or
  // below, dashed, and names its floor there.
  _meshLayer(model) {
    const places = this._meshPlaces(), floors = (this._draft || this._house).floors;
    const at = (key) => {
      const pl = places.get(key);
      if (!pl) return null;
      return pl.floor.id === model.id ? { p: pl.p, here: true } : { p: this._mapFrom(pl.floor)(pl.p), here: false, floor: pl.floor };
    };
    const focus = this._meshFocus(model), w = this._screen(2.5), r = this._meshDot, font = this._screen(11);
    const { keys: known } = this._meshPart, used = this._meshUsed(), heat = this._meshBy === "heat", signals = heat ? this._heatSignals() : this._meshSignals();
    const colour = (key) => (heat ? this._heatColour(signals.get(key)) : this._meshBy === "signal" ? this._signalColour(signals.get(key)) : used.has(key) ? this._linkColour(used.get(key)) : "var(--mesh-unknown)");
    const items = [];
    let lines = "", far = "";
    const farShown = new Set();
    // A device on another floor is its floor's name where it stands, not a
    // dot: no one takes it for a device of this floor.
    const nameFar = (end, key) => {
      if (end.here || farShown.has(key)) return;
      farShown.add(key);
      const label = this._floorName(end.floor, floors.indexOf(end.floor)), lh = font * 1.6;
      // Over a device of this floor, the label steps aside above it.
      const over = [...places.values()].some((pl) => pl.floor.id === model.id && dist(pl.p, end.p) < lh);
      const [cx, cy] = [end.p[0], end.p[1] - (over ? lh : 0)];
      far += `<text class="mesh-far" x="${cx}" y="${cy + font * 0.35}" text-anchor="middle" style="font-size:${font}px;stroke-width:${font * 0.3}px">${esc(label)}</text>`;
    };
    // Of the partners, only those are shown another would do better for.
    const misplaced = this._meshMisplaced(used), partner = this._meshBy === "parent", wrong = new Set(misplaced.map((row) => row.link));
    for (const { link, own } of this._meshDrawn(used, focus)) {
      const a = at(link.a), b = at(link.b);
      if (!a || !b || (!a.here && !b.here)) continue;
      const on = focus && (link.a === focus || link.b === focus);
      if ((heat || (partner && !wrong.has(link))) && !on) continue;
      // What is good steps back, so that what is not is seen; and what is
      // only in reach of the device picked, behind what it is on.
      const quiet = on ? !own : link.strength === "strong" && !partner;
      const cls = `mesh-link ${focus && !on ? "faded" : quiet && !on ? "quiet" : ""}`;
      const dash = a.here && b.here ? "" : `;stroke-dasharray:${w * 3} ${w * 2}`;
      lines += `<line class="${cls}" x1="${a.p[0]}" y1="${a.p[1]}" x2="${b.p[0]}" y2="${b.p[1]}" style="stroke:${this._linkColour(link)};stroke-width:${quiet ? w * 0.6 : on ? w * 1.8 : w}${dash}"/>`;
      nameFar(a, link.a);
      nameFar(b, link.b);
    }
    // Whom a device would be better off with: no link yet, but the way to go,
    // an arrow from edge to edge. One on top of the other needs none.
    for (const row of misplaced) {
      const from = at(row.node.key), to = at(row.better.key);
      if (!from || !to || (!from.here && !to.here) || (focus ? row.node.key !== focus : !partner)) continue;
      const far = dist(from.p, to.p), [ux, uy] = [0, 1].map((i) => (to.p[i] - from.p[i]) / (far || 1)), end = far - r * 1.9, head = Math.min(w * 3.4, end - r * 1.4);
      const on = (along, aside = 0) => `${from.p[0] + ux * along - uy * aside},${from.p[1] + uy * along + ux * aside}`;
      if (head > w) lines += `<path class="mesh-better" d="M${on(0)}L${on(end - head)}" style="stroke-width:${w * 1.6}"/><polygon class="mesh-better-tip" points="${on(end)} ${on(end - head, head * 0.7)} ${on(end - head, -head * 0.7)}"/>`;
      nameFar(from, row.node.key);
      nameFar(to, row.better.key);
    }
    // Marked itself too: an arrow has no room where the two stand close.
    const moved = new Set(partner ? misplaced.map((row) => row.node.key) : []);
    const told = new Set(partner ? [focus, ...misplaced.flatMap((row) => [row.node.key, row.node.partner, row.better.key])] : []);
    // A device put there by hand has its own mark while editing.
    const marked = new Set(this._editing ? (model.radios || []).map((radio) => radio.node) : []);
    for (const [key, pl] of places) {
      if (pl.floor.id !== model.id || !known.has(key) || marked.has(key)) continue;
      // The colour inside is what is chosen, the ring around it its network.
      const size = key === focus ? r * 1.4 : r;
      items.push({ type: "mesh", id: key, node: key, p: pl.p, selected: key === focus, draw: ([x, y]) => `<g${partner && !told.has(key) ? ' class="mesh-aside"' : ""}>${moved.has(key) ? `<circle class="mesh-moved" cx="${x}" cy="${y}" r="${size + w * 2.4}" style="stroke-width:${w}"/>` : ""}<circle class="mesh-ring" cx="${x}" cy="${y}" r="${size + w * 1.2}" style="fill:${this._netColour(key)}"/>
        <circle class="mesh-node ${key === focus ? "selected" : ""}" data-type="mesh" data-id="${esc(key)}" cx="${x}" cy="${y}" r="${size}" style="fill:${colour(key)};stroke-width:${w}"/></g>` });
    }
    return `<g class="mesh">${lines}${this._stacked(items, r * 1.5)}${far}</g>`;
  }

  // Where a device put at `p` stands: across and down on the line of another
  // device within half a grid step, else on the grid, so they line up.
  _radioPoint(p, model, id = null) {
    return this._linedUp(p, (model.radios || []).filter((o) => o.id !== id).map((o) => o.point));
  }

  // Does a roof window there lie over another one?
  _overSkylight(roof, model, id = null) {
    const own = bbox(this._skylight(roof, model)), tol = this._axisTol(model);
    return model.openings.some((o) => {
      if (!o.roof || o.id === id) return false;
      const [x0, y0, x1, y1] = bbox(this._skylight(o.roof, model));
      return Math.min(own[2], x1) - Math.max(own[0], x0) > tol && Math.min(own[3], y1) - Math.max(own[1], y0) > tol;
    });
  }

  // The same for a roof window among the others.
  _skylightPoint(p, model, id = null) {
    return this._linedUp(p, model.openings.filter((o) => o.roof && o.id !== id).map((o) => o.roof.point));
  }

  _linedUp(p, others) {
    const reach = this._gridStep / 2;
    return p.map((v, i) => {
      const near = others.map((q) => q[i]).filter((w) => Math.abs(w - v) <= reach).sort((a, b) => Math.abs(a - v) - Math.abs(b - v));
      return near.length ? near[0] : this._gridSnap(v);
    });
  }

  // The size of a device's dot on the plan.
  get _meshDot() { return this._screen(6); }

  // The colour of the radio standard a device speaks.
  _netColour(key) {
    const net = this._mesh?.nodes.find((n) => n.key === key)?.network;
    return net ? `var(--net-${net})` : "var(--mesh-unknown)";
  }

  // Devices on the plan; those on top of each other, closer than `reach`, are
  // one stack with their number. It opens under the pointer, or at a tap, into
  // a list with their names, to pick each one.
  _stacked(items, reach) {
    const stacks = [];
    for (const item of items) {
      // What is being moved stays by itself, wherever it passes.
      const moved = (o) => this._gesture?.sel?.type === o.type && this._gesture.sel.id === o.id;
      const near = moved(item) ? null : stacks.find(([first]) => !moved(first) && dist(first.p, item.p) < reach);
      if (near) near.push(item);
      else stacks.push([item]);
    }
    const font = this._screen(12), row = this._screen(this._narrow ? 40 : 30), pad = this._screen(20), badge = this._screen(7);
    const [vx, vy, vw, vh] = this._shownBox();
    const single = stacks.filter((s) => s.length === 1).map(([o]) => o.draw(o.p)).join("");
    return single + stacks.filter((s) => s.length > 1).map((stack) => {
      const [x, y] = stack[0].p, id = this._stackId(stack[0]);
      const room = (vw - pad * 2 - this._screen(26)) * 12 / font, names = stack.map((o) => cutText(this._nodeName(o.node), room)), text = Math.max(...names.map((n) => textWidth(n))) * font / 12;
      const w = pad * 2 + text + this._screen(18), h = row * stack.length + this._screen(8);
      // From the devices to the right, or to the left where that is outside.
      const left = Math.max(vx, Math.min(x - pad, vx + vw - w)), top = Math.max(vy, Math.min(y - h / 2, vy + vh - h));
      // On top the one picked, else one that still lacks its device.
      const rank = (o) => (o.selected ? 2 : o.node ? 0 : 1);
      const shut = [...stack].sort((a, b) => rank(a) - rank(b)).map((o) => o.draw(o.p)).join("");
      const rows = stack.map((o, i) => {
        const cy = top + this._screen(4) + row * (i + 0.5);
        return `<g class="stack-row ${o.selected ? "selected" : ""}" data-type="${o.type}" data-id="${esc(o.id)}"><rect x="${left + this._screen(4)}" y="${cy - row / 2}" width="${w - this._screen(8)}" height="${row}" rx="${this._screen(4)}"/>
          ${o.draw([left + pad, cy])}<text x="${left + pad * 2 + this._screen(4)}" y="${cy + font * 0.35}" style="font-size:${font}px">${esc(names[i])}</text></g>`;
      }).join("");
      const at = [x + this._meshDot * 1.5, y - this._meshDot * 1.5];
      const open = this._openStack === id ? "open" : "";
      this._lists.set(id, `<g class="stack-list ${open}" data-stack="${esc(id)}"><rect class="stack-card" x="${left}" y="${top}" width="${w}" height="${h}" rx="${this._screen(8)}" style="stroke-width:${this._screen(1)}"/>${rows}</g>`);
      return `<g class="stack ${open}" data-stack="${esc(id)}">${shut}<circle class="stack-count" cx="${at[0]}" cy="${at[1]}" r="${badge}"/><text class="stack-number" x="${at[0]}" y="${at[1] + badge * 0.5}" text-anchor="middle" style="font-size:${badge * 1.5}px">${stack.length}</text></g>`;
    }).join("");
  }

  _stackId(first) { return `${first.type}:${first.id}`; }

  // The part of the plan in view, as x, y, width and height: the drawing
  // area is seldom as wide as high as the plan, so more than the plan is seen.
  _shownBox() {
    const b = this._svg.getBoundingClientRect(), m = this._svg.getScreenCTM()?.inverse();
    if (!m || !b.width) return this._full;
    const [p, q] = [[b.left, b.top], [b.right, b.bottom]].map((c) => new DOMPoint(...c).matrixTransform(m));
    return [p.x, p.y, q.x - p.x, q.y - p.y];
  }

  // Opens the stack of that id, or shuts the one that is open. The plan is
  // not drawn anew for it: the pointer stays on what it is on.
  _openStackAt(id) {
    if (id && this._editing && this._tool !== "select") id = null;
    if (id === (this._openStack || null)) return;
    this._openStack = id;
    for (const el of this._svg.querySelectorAll("[data-stack]")) el.classList.toggle("open", el.dataset.stack === id);
  }

  // The stack whose signs or list the pointer is on, not only the ring around
  // a sign.
  _stackUnder(e) {
    const stack = e.target.closest?.("[data-stack]");
    const ring = !stack?.matches(".stack-list") && e.target.matches?.(".radio-hit") && this._beside(e.target, e, this._point(e)) > 0;
    return (!ring && stack?.dataset.stack) || null;
  }

  // A press on a stack that is shut opens it, as a finger does not hover;
  // one beside it, in the ring around its sign too, shuts it.
  _tapStack(e) {
    const id = this._stackUnder(e), was = this._openStack;
    this._openStackAt(id);
    return !!id && was !== id && this._openStack === id;
  }

  // What a device put on the plan is called.
  _nodeName(key) {
    const node = this._mesh?.nodes.find((n) => n.key === key);
    if (node) return this._meshName(node);
    const device = this._hass.devices?.[key?.replace(/^device:/, "")];
    return device?.name_by_user || device?.name || this.tr(key ? "mesh_unknown_device" : "choose");
  }

  // The devices put on the plan by hand, while editing: moved like anything
  // else on it. They carry the sign of their tool, waves to both sides, in
  // the colour of a problem while no device is picked.
  _radioMarks(model) {
    const r = this._meshDot;
    const waves = ([x, y]) => [1.7, 2.6].flatMap((k) => [-1, 1].map((s) => {
      const d = r * k * Math.SQRT1_2;
      return `M${x + s * d} ${y - d}A${r * k} ${r * k} 0 0 ${s > 0 ? 1 : 0} ${x + s * d} ${y + d}`;
    })).join("");
    return this._stacked((model.radios || []).map((radio) => {
      const selected = this._isSelected("radio", radio.id);
      return { type: "radio", id: radio.id, node: radio.node, p: radio.point, selected, draw: (p) => {
        const at = `cx="${p[0]}" cy="${p[1]}"`;
        return `<g class="radio-mark ${selected ? "selected" : ""} ${radio.node ? "" : "unset"}" data-type="radio" data-id="${esc(radio.id)}" ${radio.node ? `style="color:${this._netColour(radio.node)}"` : ""}>
          <circle class="radio-hit" ${at} r="${r * 2.8}"/><circle class="radio-dot" ${at} r="${r}"/><path d="${waves(p)}" style="stroke-width:${r * 0.45}"/></g>`;
      } };
    }), r * 2.8);
  }

  // A device in words: its name; a border router Home Assistant has no device
  // of says it is one; a device
  // nothing names is called after its role and told apart by the end of its
  // radio address.
  _meshName(node) {
    const tail = node.address ? `…${node.address.slice(-4)}` : "";
    if (node.role === "border_router" && !node.device_id) return [this.tr("role_border_router"), node.name || tail].filter(Boolean).join(" ");
    if (node.name) return node.name;
    return [node.role ? this.tr(`role_${node.role}`) : this.tr("mesh_unknown_device"), tail].filter(Boolean).join(" ");
  }

  _meshTime(iso) {
    const lang = this._hass.locale?.language || this._hass.language || "en";
    return new Date(iso).toLocaleString(lang, { dateStyle: "short", timeStyle: "short" });
  }

  // The mesh in the card: each network as of when it was read, or why not;
  // reading it anew; and the devices of the mesh not yet on the plan.
  // Which of the networks is shown, where there is more than one.
  _meshWhich() {
    const nets = this._meshNets;
    return nets.length > 1 ? this._toggle("mesh-net", this.tr("mesh_network"), nets.map((value) => ({ value, label: this.tr(`net_${value}`), colour: `var(--net-${value})` })), this._meshNet) : "";
  }

  // What is still to be placed, while the tool for it is chosen.
  _renderPlacing() {
    return this._hasMesh ? `<h3>${esc(this.tr("tool_radio"))}</h3>${this._meshWhich()}${this._meshMissing()}` : "";
  }

  _renderMeshOverview() {
    const mesh = this._mesh;
    if (!this._hasMesh) return "";
    // That one could not be read is told whichever is shown.
    const nets = this._meshNets, part = this._meshPart;
    const states = mesh.sources.filter((s) => s.network === part.net || s.error).map((s) => {
      const name = this.tr(`net_${s.network}`);
      const chip = s.error ? `<span class="chip warn"><ha-icon icon="${ICON.problem}"></ha-icon>${esc(this.tr(`mesh_error_${s.error}`))}</span>`
        : s.unread ? `<span class="chip off">${esc(this.tr("mesh_not_read"))}</span>` : "";
      return `<div class="mesh-net"><span class="sub">${esc([name, s.collected ? this.tr("mesh_as_of", { time: this._meshTime(s.collected) }) : ""].filter(Boolean).join(" · "))}</span>${chip}</div>`;
    }).join("");
    // Which network it is of comes first: all below is of that one.
    const which = this._meshWhich();
    const colours = part.links.length || mesh.days[part.net]?.length ? `${this._toggle("mesh-by", this.tr("mesh_by"), this._meshModes.map((value) => ({ value, label: this.tr(`mesh_by_${value}`) })), this._meshBy)}${this._meshKey()}${this._meshBy === "heat" ? `${this._toggle("heat-days", this.tr("time_span"), [0, ...mesh.days[this._meshNet]].map((d) => ({ value: String(d), label: d ? this._days(d) : this.tr("now") })), String(this._heatDays || 0))}${this._timeUnderPlan ? "" : this._heatTimeline()}` : ""}` : "";
    const used = this._meshUsed();
    return `<h3>${esc(this.tr("mesh"))}</h3>${which}${colours}${this._meshBy === "parent" ? this._meshMisplacedList(used) : this._meshWeakest(used)}
      ${this._meshMissing()}<div class="mesh-nets">${states}</div>`;
  }

  // One device of the mesh: its network and role, and each of its links
  // with how good it is and, for a device on another floor, which floor.
  _renderMeshNode(key) {
    const node = this._mesh?.nodes.find((n) => n.key === key);
    if (!node) return null;
    const names = new Map(this._mesh.nodes.map((n) => [n.key, this._meshName(n)]));
    const places = this._meshPlaces(), floors = (this._draft || this._house).floors;
    const where = (other) => {
      const pl = places.get(other);
      return pl && pl.floor.id !== this._model.id ? this._floorName(pl.floor, floors.indexOf(pl.floor)) : "";
    };
    // All in the rows of the room's card: a mark, a name, its value at the end.
    const row = ({ mark, name, sub = "", value = "", look = "", open = "" }) => {
      const inner = `${mark}<span class="grow"><span class="strong">${esc(name)}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ""}</span>${value ? `<span class="mesh-value">${value}</span>` : ""}`;
      return open ? `<button class="row ${look}" ${open}>${inner}</button>` : `<div class="row ${look}">${inner}</div>`;
    };
    const icon = (name, turning = false) => `<span class="mesh-mark ${turning ? "turning" : ""}"><ha-icon icon="${name}"></ha-icon></span>`;
    // The power received says most; where it is told, the rest goes below.
    const link = (l) => {
      const other = l.a === key ? l.b : l.a, lqi = l.lqi == null ? "" : `LQI ${l.lqi}${l.lqi_max === 255 ? "" : `/${l.lqi_max}`}`, power = l.rssi == null ? "" : `${l.rssi} dBm`;
      const weak = l.strength === "strong" ? "" : `<span class="mesh-weakness ${l.strength}">${esc(this.tr(`strength_${l.strength}`))}</span>`;
      return row({ mark: `<span class="mesh-mark"><span class="mesh-swatch" style="background:${this._linkColour(l)}"></span></span>`, name: names.get(other) || other,
        sub: [power && lqi, where(other)].filter(Boolean).join(" · "), value: [weak, esc(power || lqi)].filter(Boolean).join(" · ") });
    };
    // Through whom it is connected, where its network says so, then who else
    // it hears.
    const heard = this._meshPart.links.filter((l) => l.a === key || l.b === key).sort((a, b) => this._betterLink(a, b));
    const via = heard.filter((l) => node.partner && (l.a === node.partner || l.b === node.partner)), near = heard.filter((l) => !via.includes(l));
    const part = (title, rows) => (rows.length ? `${title ? `<h3>${esc(this.tr(title))}</h3>` : ""}<div class="in-room">${rows.join("")}</div>` : "");
    // What it is on, what would be better and what to do about it belong
    // together, one under the other.
    const main = via.map(link), better = this._meshMisplaced(this._meshUsed()).find((o) => o.node.key === key);
    if (better) main.push(row({ mark: icon(ICON.mesh_better), name: names.get(better.better.key), sub: [this.tr("mesh_better"), where(better.better.key)].filter(Boolean).join(" · "), value: esc(this._expectedLqi(better.lqi)), look: "offered",
      open: `data-action="select" data-type="mesh" data-id="${esc(better.better.key)}"` }));
    const go = `<ha-icon icon="${ICON.chevron}" class="muted"></ha-icon>`;
    if (this._isAdmin && node.rejoinable) {
      const now = this._rejoinNow(this._result?.rejoins?.[key]);
      main.push(row({ mark: icon(now?.icon || ICON.rejoin, now?.turning), name: now?.word || this.tr("mesh_rejoin"), sub: now?.sub, value: go, look: `act ${now ? "running" : ""} ${now?.wrong ? "wrong" : ""} ${now || better ? "offered" : ""}`, open: `data-action="mesh-rejoin" data-id="${esc(key)}"` }));
    }
    const placed = places.has(key);
    if (!placed && this._isAdmin && !this._editing) main.push(row({ mark: icon(ICON.radio), name: this.tr("mesh_place"), value: go, look: "act offered", open: `data-action="mesh-place" data-id="${esc(key)}"` }));
    const role = node.role ? this.tr(`role_${node.role}`) : "";
    const measuring = this._meshBusy === "measure" && this._measures === key, measure = this._isAdmin && node.measurable
      ? `<button class="icon ${measuring ? "turning" : ""}" data-action="mesh-measure" data-id="${esc(key)}" ${this._meshBusy ? "disabled" : ""} title="${esc(this.tr(measuring ? "mesh_measuring" : "mesh_measure"))}"><ha-icon icon="${ICON.scan}"></ha-icon></button>` : "";
    return `<div class="head room-head"><div class="grow"><h2>${esc(this._meshName(node))}</h2></div><div class="mesh-tools">${measure}
        <button class="icon" data-action="deselect" title="${esc(this.tr("close"))}"><ha-icon icon="${ICON.discard}"></ha-icon></button></div></div>
      <div class="sub">${[this.tr(`net_${this._meshNet}`), role].filter(Boolean).map(esc).join(" · ")}${placed ? "" : ` · <span class="i-warn">${esc(this.tr("mesh_not_on_plan"))}</span>`}</div>
      ${part(via.length ? "mesh_connected_via" : "", main)}${part(via.length ? "mesh_also_near" : "mesh_near", near.map(link))}`;
  }

  // Draw on from what is stored, or from what could not be stored yet.
  _beginEdit() {
    if (this._left) this._draft = this._left;
    else { this._draft = clone(this._house); this._storedDraft = null; }
    this._left = null;
    this._tool = isDrawn(this._model) ? "select" : "wall";
    // Drawn on elsewhere since it was loaded, it is that plan that goes on.
    this._ask({ type: `${this._domain}/get` }).then((stored) => {
      if (this._editing && !this._storing && !this._gesture && !this._open.length && asStored(stored) !== this._known) this._takeOver(stored);
    }, (err) => console.error(`${this._domain}: plan not read again`, err));
  }

  // The plan as it was changed elsewhere, in place of the one here. Undo
  // would take back what was done there, so it starts anew.
  _takeOver(stored) {
    this._known = asStored(stored);
    this._house = this._withHaFloors(stored);
    this._storedDraft = null; this._left = null;
    this._undo = []; this._redo = []; this._chain = null; this._hover = null; this._gesture = null;
    if (this._draft) this._draft = clone(this._house);
    this._keepFloor();
    this._picks = this._picks.filter((sel) => this._stillThere(this._model, sel));
    this._render();
    this._settle();
  }

  // A radio being placed: which device of the mesh it is. A device already
  // on the plan is not offered again.
  _renderRadio(radio) {
    const places = this._meshPlaces();
    const options = (this._mesh?.nodes || []).filter((n) => n.key === radio.node || !places.has(n.key))
      .map((n) => ({ value: n.key, label: this._meshName(n), note: this.tr(`net_${n.network}`) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    // The device stored stays picked where the mesh does not name it now.
    if (radio.node && !options.some((o) => o.value === radio.node)) options.unshift({ value: radio.node, label: this._nodeName(radio.node) });
    return `<div class="head"><h2>${esc(this.tr("radio"))}</h2></div>
      <label>${esc(this.tr("radio_device"))}${this._choice("radio-node", [{ value: "", label: this.tr("choose") }, ...options], radio.node || "")}</label>
      ${this._deleteButton("radio")}
      ${this._tool === "radio" ? this._meshMissing() : ""}`;
  }

  _renderOverview(model) {
    if (!this._editing && this._meshShown && this._hasMesh) return this._renderMeshOverview();
    const st = this._states(model);
    // One block per open window: where it lets cold in, and which rooms it reaches.
    const bySource = new Map();
    for (const [area, cause] of Object.entries(st.affected)) {
      if (!bySource.has(cause.source)) bySource.set(cause.source, []);
      bySource.get(cause.source).push(area);
    }
    // A cold room that reaches no room but itself is how it always is: not news.
    const sources = [...bySource.entries()].map(([sourceId, all]) => [sourceId, all.filter((a) => a !== sourceId)])
      .filter(([sourceId, areas]) => areas.length || st.affected[sourceId]?.kind !== "cold_room").map(([sourceId, areas]) => {
      const head = this._sourceHead(model, st.affected[areas[0] ?? sourceId]);
      return `<button class="row" data-action="select" data-type="${head.type}" data-id="${esc(head.id ?? sourceId)}">
          <ha-icon icon="${head.icon}" class="i-cold"></ha-icon>
          <span class="grow"><span class="strong">${head.html ?? esc(head.name)}</span>
          <span class="sub">${esc(head.state)}</span></span></button>
        ${areas.length ? `<div class="chips reached">${areas.map((a) => `<button class="chip cold-soft" data-action="select" data-type="room" data-id="${esc(a)}"><ha-icon icon="${ICON.cold}"></ha-icon>${this._areaText(a)}</button>`).join("")}</div>` : ""}`;
    });
    const enabled = st.result ? st.result.enabled : this._house?.enabled;
    const toggle = this._switchRow({ action: "toggle-enabled", on: !!enabled, label: this.tr("active"),
      icon: enabled ? ICON.power : ICON.off, muted: !enabled, disabled: !this._isAdmin });
    const pending = Object.entries(st.pending).map(([id, when]) => {
      const opening = model.openings.find((o) => o.id === id);
      const seconds = secondsTo(when);
      return `<button class="row" data-action="select" data-type="opening" data-id="${esc(id)}">
          <ha-icon icon="${ICON.pending}" class="i-cold"></ha-icon>
          <span class="grow"><span class="strong">${esc(opening ? this._openingName(opening) : id)}</span>
          <span class="sub">${esc(this.tr("counts_in", { s: seconds }))}</span></span></button>`;
    });
    // Only what deviates is shown: nothing open is no state to report.
    let summary = "";
    if (st.result && !st.result.enabled) summary = `<div class="status off"><ha-icon icon="${ICON.off}"></ha-icon>${esc(this.tr("inactive"))}</div>`;
    else if (sources.length || pending.length) summary = `<h3>${esc(this.tr("affected_title"))}</h3>${sources.join("")}${pending.join("")}`;
    const units = this._units.map((u) => this._unitRow(u));
    return `${summary}${this._meshShown ? this._renderMeshOverview() : ""}${units.length ? `<h3>${esc(this.tr("units"))}</h3>${units.join("")}` : ""}
      <div class="settings">${toggle}</div>`;
  }

  _renderLegend() {
    const u = 2.4;
    const item = (svg, label) => `<div class="legend-item"><svg viewBox="0 0 48 26">${svg}</svg><span>${esc(label)}</span></div>`;
    const wall = (inner) => `<line class="legend-wall" x1="0" y1="18" x2="48" y2="18" style="stroke-width:${u}"/><g class="sym">${inner}</g>`;
    const badge = (icon, cls) => this._badge([24, 18], icon, `badge ${cls}`, 14);
    return `<div class="legend">
      ${item(wall(windowSymbol("source", [8, 18], [40, 18], u)) + badge(ICON.source, "cold"), this.tr("legend_source"))}
      ${item(`<defs><pattern id="legend-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" class="hatch-line" style="stroke-width:1.6"/></pattern></defs>
        <rect class="room affected" x="2" y="3" width="44" height="20" style="stroke-width:1"/><rect x="2" y="3" width="44" height="20" fill="url(#legend-hatch)"/>`, this.tr("legend_affected"))}
      ${item(`<defs><pattern id="legend-cross" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" class="hatch-line" style="stroke-width:1.6"/><line x1="0" y1="0" x2="5" y2="0" class="hatch-line" style="stroke-width:1.6"/></pattern></defs>
        <rect class="room cold-room" x="2" y="3" width="44" height="20" style="stroke-width:1"/><rect x="2" y="3" width="44" height="20" fill="url(#legend-cross)"/>`, this.tr("legend_cold_room"))}
      ${item(`<defs><linearGradient id="legend-warm"><stop offset="0" class="legend-warm-0"/><stop offset="1" class="legend-warm-1"/></linearGradient></defs>
        <rect x="2" y="3" width="44" height="20" fill="url(#legend-warm)" class="legend-warm"/>`, this.tr("legend_warm", { from: WARM_FROM, to: WARM_TO }))}
      ${item(wall(doorSymbol("open", [32, 18], [14, 18], u)), this.tr("legend_door_open"))}
      ${item(wall(doorSymbol("closed", [14, 18], [32, 18], u)), this.tr("legend_door_closed"))}
      ${item(wall(doorSymbol("unavailable", [12, 18], [36, 18], u)) + badge(ICON.unavailable, "muted"), this.tr("legend_unavailable"))}
      ${item(wall(doorSymbol("no_sensor", [12, 18], [36, 18], u)), this.tr("legend_door_no_sensor"))}
      ${item(wall(frame([12, 18], [36, 18], u)), this.tr("legend_passage"))}
      ${item(`<g style="--px:1">${wallShape([[3, 14], [45, 14], [45, 22], [3, 22]], "legend-permeable")}</g>`, this.tr("legend_permeable"))}
      ${item(wall(windowSymbol("no_sensor", [8, 18], [40, 18], u)), this.tr("legend_no_sensor"))}
      ${item(`<g class="sym opening">${skylightSymbol("closed", [[16, 3], [32, 3], [32, 25], [16, 25]], u)}</g>`, this.tr("tool_skylight"))}
      ${item(wall(radiatorSymbol(false, [10, 18], [38, 18], u, -1)), this.tr("legend_radiator"))}
      ${item(wall(radiatorSymbol(true, [10, 18], [38, 18], u, -1)), this.tr("legend_radiator_heating"))}
      ${item(wall(roomThermostatSymbol([17, 18], [31, 18], u, -1)), this.tr("legend_room_thermostat"))}
      ${item(stairSymbol([[4, 13], [44, 13]], 18, 6, 2).svg, this.tr("legend_stair"))}
      ${item(`<text x="24" y="19" text-anchor="middle" class="legend-text">≈ 21°</text>`, this.tr("legend_estimated"))}
    </div>`;
  }


  // A unit in a list: its colour, its name, the floors it is on, and a mark
  // when the whole unit is set cold.
  _unitRow(u, mark = null) {
    const floors = (this._draft || this._house).floors
      .map((f, i) => (f.rooms.some((r) => this._inUnit(r.area_id, u.label_id)) ? this._floorName(f, i) : null)).filter(Boolean);
    return `<button class="row unit-row ${this._isSelected("unit", u.label_id) ? "picked" : ""}" data-action="select" data-type="unit" data-id="${esc(u.label_id)}">
        <span class="unit-swatch ${this._unitLook(u.label_id).cls}"></span>
        <span class="grow"><span class="strong">${esc(u.name)}</span>${this._hasFloors && floors.length ? `<span class="sub">${esc(floors.join(" · "))}</span>` : ""}</span>
        ${mark === "cold" ? `<ha-icon icon="${ICON.cold_room}" class="i-cold"></ha-icon>` : ""}</button>`;
  }

  // What turning a thermostat up does while a window is open: the unit's
  // setting, or a room's own where it is in none.
  _handInColdField(of) {
    return this._toggle("hand-in-cold", this.tr("hand_in_cold"), ["allowed", "blocked"].map((value) => ({ value, label: this.tr(`hand_in_cold_${value}`) })), of.hand_in_cold || "allowed");
  }

  // The switch that tells a thermostat a window is open: one on the same
  // device. A thermostat without switches has nothing to choose.
  _windowSwitchField(obj, choice) {
    const device = this._hass.entities?.[obj.entity_id]?.device_id, now = obj.window_entity_id || "";
    const ids = device ? Object.keys(this._hass.states).filter((id) => id.startsWith("switch.") && this._hass.entities?.[id]?.device_id === device) : [];
    if (now && !ids.includes(now)) ids.unshift(now);
    if (!ids.length) return "";
    // They share the device: its name alone would not tell them apart.
    const name = (id) => this._hass.states[id]?.attributes.friendly_name || id;
    return `<label>${esc(this.tr("window_switch"))}${choice("window-switch", [{ value: "", label: this.tr("no_window_switch") }, ...ids.map((id) => ({ value: id, label: name(id) }))], now)}</label>`;
  }

  // An on/off setting: its icon, its name and the switch.
  _switchRow({ action, on, label, icon, muted = false, disabled = false }) {
    return `<button class="row toggle" data-action="${action}" role="switch" aria-checked="${on}" ${disabled ? "disabled" : ""}>
        <ha-icon icon="${icon}" class="${muted ? "muted" : ""}"></ha-icon>
        <span class="grow strong">${esc(label)}</span>
        ${switchKnob(on)}</button>`;
  }

  // Remove names what goes, so it is not taken for one of the fields above it.
  // The button beside a measured value that says where it comes from, and
  // makes it measured or not.
  _measuredButton(action, state, axis = null) {
    const icon = { measured: ICON.locked, computed: ICON.computed, assumed: ICON.assumed }[state];
    return this._pressButton(action, state === "measured", icon, this.tr(`size_${state}`), axis == null ? {} : { axis });
  }

  // An icon button that holds a state: pressed or not, with what it says.
  _pressButton(action, pressed, icon, title, data = {}) {
    const attrs = Object.entries(data).map(([k, v]) => ` data-${k}="${esc(String(v))}"`).join("");
    return `<button class="icon" data-action="${action}"${attrs} aria-pressed="${pressed}" title="${esc(title)}"><ha-icon icon="${icon}"></ha-icon></button>`;
  }

  // Lines `away` inside the faces of the walls along `border` - each edge
  // [p, q, n] with n pointing in - one point list per edge. An edge runs
  // along the walls' lines: it goes beside each wall as drawn, cut where one
  // wall gives way to another, with a step between where their faces differ.
  _alongFaces(border, model, away) {
    const tol = planUnit(model) * 0.2;
    const lines = border.map(([p, q, n]) => {
      const ax = alongWall(p, q), cuts = [0, ax.len];
      for (const wall of model.walls || []) {
        if (!parallel([p, q], wall.line)) continue;
        for (const e of wall.line) if (ax.off(e) < tol && ax.at(e) > tol && ax.at(e) < ax.len - tol) cuts.push(ax.at(e));
      }
      const at = cuts.sort((x, y) => x - y).filter((t, k, all) => k === 0 || t - all[k - 1] > tol);
      const pieces = at.slice(1).map((e, k) => {
        const a = ax.point(at[k]), b = ax.point(e), off = this._faceBeside(mid(a, b), [p, q], model, n, true) + away;
        return [a, b].map((v) => [v[0] + n[0] * off, v[1] + n[1] * off]);
      });
      return { ends: [p, q], pieces };
    });
    // Where two edges meet at a corner, each runs on to where the other
    // crosses it, so the band turns the corner closed, inner and outer alike.
    const meet = ([a, b], [c, e]) => {
      const r = [b[0] - a[0], b[1] - a[1]], s = [e[0] - c[0], e[1] - c[1]];
      const den = r[0] * s[1] - r[1] * s[0];
      if (Math.abs(den) < 1e-9 * (Math.hypot(...r) * Math.hypot(...s) || 1)) return null;
      const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
      return [a[0] + r[0] * t, a[1] + r[1] * t];
    };
    const endPiece = (l, i) => (i === 0 ? l.pieces[0] : l.pieces.at(-1));
    return lines.map((l) => {
      const pts = l.pieces.flat();
      l.ends.forEach((end, i) => {
        const other = lines.find((m) => m !== l && m.ends.some((q) => dist(q, end) < tol));
        if (!other) return;
        const k = dist(other.ends[0], end) < tol ? 0 : 1;
        const at = meet(endPiece(l, i), endPiece(other, k));
        if (at) pts[i === 0 ? 0 : pts.length - 1] = at;
      });
      return pts;
    });
  }

  // A room's floor area in square metres, inside its walls' faces; null
  // without a scale or a shape.
  _roomArea(room, model) {
    const scale = planScale(model.plan), metres = scale && 1 / scale, inner = this._roomInner(room, model);
    if (!inner || !metres) return null;
    // A room beneath a stair that stands free in this one is not part of it.
    return this._freeBeneath(room, model).reduce((sum, poly) => sum - Math.abs(signedArea(poly)), Math.abs(signedArea(inner))) * metres * metres;
  }

  // A room's outline inside its walls.
  _roomInner(room, model) {
    if (!room?.shape) return null;
    const k = signedArea(room.shape) > 0 ? 1 : -1;
    const border = edges(room.shape).map(([p, q]) => { const n = normal(p, q); return [p, q, [n[0] * k, n[1] * k]]; });
    return this._alongFaces(border, model, 0).flat();
  }

  // The sloping ceilings of a floor: for each, the wall's face it starts at,
  // the way it rises, and the height over a point in metres (null where it
  // does not reach) with the way from the face to a height, in plan units.
  _slopes(model) {
    const metre = this._toUnits(1);
    if (!metre) return [];
    return (model.walls || []).filter((w) => w.slope).map((w) => {
      const knees = this._kneesOf(w, model);
      const { knee, angle, side } = w.slope, rise = Math.tan(angle * Math.PI / 180);
      const n = normal(...w.line).map((v) => v * side), face = Math.abs(wallSides(w.ref, this._wallWidth(w))[side > 0 ? 1 : 0]);
      const [a, b] = w.line.map((q) => [q[0] + n[0] * face, q[1] + n[1] * face]), along = alongWall(a, b);
      const out = (p) => (p[0] - a[0]) * n[0] + (p[1] - a[1]) * n[1];
      const height = (d) => knee + Math.max(0, d) / metre * rise;
      return {
        a, b, n, out, wall: w,
        // Behind a knee wall nobody stands: its ceiling is of no account.
        behind: (p) => knees.some((k) => { const [t0, t1] = k.line.map(along.at).sort((x, y) => x - y), t = along.at(p); return t > t0 - 1e-6 && t < t1 + 1e-6 && this._kneeFace(k, { n, out }) >= out(p) - 1e-6; }),
        height,
        at: (p) => { const d = out(p), t = along.at(p); return d < -face - 1e-6 || t < -1e-6 || t > along.len + 1e-6 ? null : height(d); },
        reach: (height) => Math.max(0, (height - knee) / rise) * metre,
      };
    });
  }

  // The corners of a roof window as seen from above, its upper edge first: as
  // wide as it is, and as long as the slope over it lets its height appear.
  // Under no slope it lies flat.
  _skylight({ point: [x, y], width, height }, model) {
    const over = this._slopes(model).filter((s) => s.at([x, y]) !== null).sort((a, b) => a.at([x, y]) - b.at([x, y]))[0];
    const n = over ? over.n : [0, -1], u = [-n[1], n[0]], flat = over ? Math.cos(over.wall.slope.angle * Math.PI / 180) : 1;
    const [w, h] = [stairUnitsOn(model, width) / 2, stairUnitsOn(model, height * flat) / 2];
    return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([i, k]) => [x + u[0] * w * i + n[0] * h * k, y + u[1] * w * i + n[1] * h * k]);
  }

  // Where the ceiling is `height` metres high: along each slope, as far as no
  // other slope is lower there. Stretches of [from, to].
  _heightLines(model, height) {
    const slopes = this._slopes(model), steps = 200;
    return slopes.flatMap((s) => {
      const d = s.reach(height);
      if (!d) return [];
      const at = (k) => [0, 1].map((i) => s.a[i] + (s.b[i] - s.a[i]) * k / steps + s.n[i] * d);
      const open = (k) => !s.behind(at(k)) && slopes.every((o) => o === s || (o.at(at(k)) ?? height) >= height - 1e-6);
      const runs = [];
      let from = null;
      for (let k = 0; k <= steps; k++) {
        if (open(k)) from ??= k;
        if (from != null && (k === steps || !open(k + 1))) { if (k > from) runs.push([at(from), at(k)]); from = null; }
      }
      return runs;
    });
  }

  // The knee walls under the slope of a wall. They are walls like any other;
  // where one stands under the slope says how high it is.
  _kneesOf(wall, model) { return wall.slope ? (model.walls || []).filter((w) => w.knee_of === wall.id) : []; }

  // The slope a knee wall stands under, or null.
  _slopeOver(knee, model) { return (knee.knee_of && this._slopes(model).find((s) => s.wall.id === knee.knee_of)) || null; }

  // How far the face of a knee wall towards the room lies from where the slope starts.
  _kneeFace(knee, { n, out }) {
    const across = normal(...knee.line), turn = across[0] * n[0] + across[1] * n[1];
    return out(knee.line[0]) + Math.max(...wallSides(knee.ref, this._wallWidth(knee)).map((v) => v * turn));
  }

  // How high a knee wall is, in metres.
  _kneeHeight(knee, model) {
    const slope = this._slopeOver(knee, model);
    return slope && slope.height(this._kneeFace(knee, slope));
  }

  // How far from where the slope starts its face has to be at least.
  _leastBehind(knee) { return this._wallWidth(knee) + this._touch; }

  // Put a knee wall where it is `height` metres high; what is joined to it
  // goes along. False where no room would be left behind it.
  _placeKnee(knee, height, model) {
    const slope = this._slopeOver(knee, model), d = slope?.reach(height);
    if (!slope || d < this._leastBehind(knee)) return false;
    const from = this._kneeFace(knee, slope), by = d - from, orig = clone(model);
    if (Math.abs(by) < 1e-6) return true;
    const moves = new Map(knee.line.map((q) => [pointKey(q), [q[0] + slope.n[0] * by, q[1] + slope.n[1] * by]]));
    // The wall the slope starts at stays, coupled or not: the height is what changes.
    this._moveWalls(model, orig, [knee.id], moves, new Set(slope.wall.line.map(pointKey)));
    this._leaveBehind(slope, from, d, model);
    return true;
  }

  // Rooms marked between `from` and `to` under a slope are marked in front of
  // it: the knee wall there cuts off the crawl space, not the room.
  _leaveBehind(slope, from, to, model) {
    for (const room of model.rooms) {
      const d = room.point && slope.at(room.point) !== null ? slope.out(room.point) : null;
      if (d === null || d < from || d > to) continue;
      const by = to - d + planUnit(model);
      room.point = [room.point[0] + slope.n[0] * by, room.point[1] + slope.n[1] * by];
    }
  }

  // A new knee wall under the slope of a wall, along all of it.
  _addKnee(wall, model) {
    const slope = this._slopes(model).find((s) => s.wall.id === wall.id), { thickness, height, behind } = KNEE_WALL;
    if (!slope) return false;
    const d = Math.max(slope.reach(height), this._toUnits(thickness + behind)), mid = d - this._toUnits(thickness) / 2;
    const line = [slope.a, slope.b].map((q) => [q[0] + slope.n[0] * mid, q[1] + slope.n[1] * mid]);
    if (!this._addWalls(model, ...line, { thickness, knee_of: wall.id }).length) return false;
    this._leaveBehind(slope, 0, d, model);
    return true;
  }

  // A knee wall keeps its height when what is over it changes: the outer
  // wall moved, the slope another - unless a size measured to it holds it
  // where it is. One whose slope is gone goes too. False where one cannot
  // keep it, or was moved to where none can stand. `moved`: a knee wall that was itself moved gets
  // another height; when walls only settle, it does not.
  _keepKnees(before, model, moved = true) {
    for (const { id } of (model.walls || []).filter((w) => w.knee_of)) {
      const knee = model.walls.find((w) => w.id === id), was = (before.walls || []).find((w) => w.id === id);
      const height = this._kneeHeight(knee, model);
      if (height === null) { this._removeWall(model, id, before); continue; }
      if (!was || (model.dimensions || []).some((d) => d.faces.some((f) => f.wall === id))) continue;
      if (moved && JSON.stringify(was.line) !== JSON.stringify(knee.line)) {
        const slope = this._slopeOver(knee, model), over = this._slopeOver(was, before), d = this._kneeFace(knee, slope);
        if (d < this._leastBehind(knee) || height > this._maxKnee) return false;
        if (over) this._leaveBehind(slope, this._kneeFace(was, over), d, model);
        continue;
      }
      const held = this._kneeHeight(was, before);
      if (held !== null && Math.abs(held - height) > 1e-6 && !this._placeKnee(knee, held, model)) return false;
    }
    this._endAtKnees(before, model);
    return true;
  }

  // The ends of inner walls that cross the line of a knee wall, other end in
  // the room: [the wall, which end, how far that end is out, where they cross].
  // A wall at the very end of a knee wall closes the crawl space and is none.
  _endsOver(knee, slope, model) {
    const others = (model.walls || []).filter((w) => w.knee_of && w.id !== knee.id), [a, b] = knee.line, at = slope.out(a);
    return (model.walls || []).filter((w) => !w.ref && !w.knee_of && !parallel(w.line, knee.line)).flatMap((w) => [0, 1].flatMap((i) => {
      const x = lineAt(w.line, knee.line);
      if (!x || slope.out(w.line[1 - i]) <= at + this._touch) return [];
      const t = alongWall(a, b).at(x), len = dist(a, b), on = t > this._touch && t < len - this._touch;
      const between = Math.abs(t) <= this._touch || Math.abs(t - len) <= this._touch
        ? others.some((k) => parallel(k.line, knee.line) && k.line.some((q) => dist(q, x) <= this._touch)) : false;
      return on || between ? [[w, i, slope.out(w.line[i]), x]] : [];
    }));
  }

  // Which ends of inner walls stand at a knee wall, as "wall/end".
  _standAt(knee, model) {
    const slope = this._slopeOver(knee, model);
    if (!slope) return new Set();
    const at = slope.out(knee.line[0]);
    return new Set(this._endsOver(knee, slope, model).filter(([, , out]) => Math.abs(out - at) <= this._touch).map(([w, i]) => `${w.id}/${i}`));
  }

  // Inner walls end at a knee wall: the crawl space behind it is one. Those
  // that stood at it `before` go along with it.
  _endAtKnees(before, model) {
    for (const knee of (model.walls || []).filter((w) => w.knee_of)) {
      const slope = this._slopeOver(knee, model), was = (before.walls || []).find((w) => w.id === knee.id);
      if (!slope) continue;
      const moved = was && JSON.stringify(was.line) !== JSON.stringify(knee.line);
      const at = slope.out(knee.line[0]), stood = moved ? this._standAt(was, before) : new Set();
      for (const [w, i, out, x] of this._endsOver(knee, slope, model)) {
        const end = w.line[i], behind = out < at - 1e-6;
        if (behind || (stood.has(`${w.id}/${i}`) && out > at + 1e-6)) w.line[i] = x;
        if (behind) this._clearWall(model, [x, end]);
        if (out <= at + this._touch) this._endBehind(model, w, end, (q) => slope.out(q) <= at + this._touch);
      }
    }
  }

  // A wall was split at `at`: its knee walls are split there too, each piece
  // under the slope of the part it lies before.
  _splitKnees(m, was, part, at) {
    const along = alongWall(...part.line), before = (q) => { const t = along.at(q); return t > 0 && t < along.len; };
    for (const knee of (m.walls || []).filter((w) => w.knee_of === was.id)) {
      const [a, b] = knee.line, cut = project(at, a, b);
      if (dist(cut, a) > this._touch && dist(cut, b) > this._touch) {
        const piece = { ...clone(knee), id: uid("wall"), line: before(mid(a, cut)) ? [a, cut] : [cut, b], knee_of: part.id, apart: true };
        knee.line = before(mid(a, cut)) ? [cut, b] : [a, cut];
        m.walls.push(piece);
      } else if (before(mid(a, b))) knee.knee_of = part.id;
    }
  }

  // The pieces a wall goes on in from its end `q`, as far as they lie behind.
  _endBehind(m, wall, q, behind) {
    for (;;) {
      const next = m.walls.find((o) => o !== wall && !o.ref && !o.knee_of && parallel(o.line, wall.line)
        && o.line.every(behind) && o.line.some((p) => dist(p, q) <= this._touch));
      if (!next) return;
      q = next.line.find((p) => dist(p, q) > this._touch) || q;
      this._removeWall(m, next.id);
    }
  }

  // Take away what sat on a stretch where no wall is any more.
  _clearWall(m, stretch) {
    const tol = planUnit(m) * 0.8;
    const on = (o) => o.line && overlapOnWall(stretch, o.line, tol) && !(m.walls || []).some((w) => overlapOnWall(w.line, o.line, tol));
    for (const kind of ON_WALL) m[kind] = (m[kind] || []).filter((o) => !on(o));
  }

  // Take a wall away, and what sits on it. `before`: the floor where the
  // slope over a knee wall still was, if it is gone by now.
  _removeWall(m, id, before = m) {
    const wall = (m.walls || []).find((w) => w.id === id);
    if (!wall) return;
    // Without a knee wall the walls that ended at it reach the outer wall.
    const was = before.walls.find((w) => w.id === id), over = wall.knee_of && m.walls.find((w) => w.id === wall.knee_of);
    const stood = was && over ? this._standAt(was, before) : new Set();
    m.walls = m.walls.filter((w) => w.id !== id);
    for (const w of m.walls) {
      for (const i of [0, 1]) if (stood.has(`${w.id}/${i}`)) w.line[i] = lineAt(w.line, over.line);
    }
    this._clearWall(m, wall.line);
  }

  // The living area of a room under a slope, in square metres: what is lower
  // than 1 m does not count, up to 2 m half does. Null without a slope.
  _livingArea(room, model) {
    const metre = this._toUnits(1), inner = this._roomInner(room, model);
    if (!metre || !inner) return null;
    // The part of the room lower than `height`: the strips along the walls,
    // each stretch counted once where strips overlap.
    const lower = (height) => {
      const strips = this._slopes(model).map((s) => ({ s, d: s.reach(height) })).filter(({ d }) => d > 0)
        .map(({ s, d }) => [s.a, s.b, [s.b[0] + s.n[0] * d, s.b[1] + s.n[1] * d], [s.a[0] + s.n[0] * d, s.a[1] + s.n[1] * d]]);
      const count = (poly, from, sign) => strips.slice(from).reduce((sum, strip, i) => {
        const part = clipTo(poly, strip);
        return part.length < 3 ? sum : sum + sign * Math.abs(signedArea(part)) + count(part, from + i + 1, -sign);
      }, 0);
      return count(inner, 0, 1);
    };
    const two = lower(2);
    return two > 0 ? (Math.abs(signedArea(inner)) - (lower(1) + two) / 2) / (metre * metre) : null;
  }

  _helpButton(action, on) {
    return `<button class="icon" data-action="${action}" aria-pressed="${!!on}" title="${esc(this.tr("help"))}"><ha-icon icon="${ICON.help}"></ha-icon></button>`;
  }

  // The switch and sizes of the slope a wall carries, and which way it rises
  // as it is seen on the plan.
  _slopeFields(wall) {
    if (!this._maxSlope || !this._hasScale()) return "";
    const high = (knee) => `<label>${esc(this.tr("knee_height_cm"))}<input type="number" min="1" max="${metresToCm(this._maxKnee)}" step="1" data-field="knee-height" value="${Math.round(this._kneeHeight(knee, this._model) * 100)}"></label>`;
    // A knee wall stands under a slope and starts none.
    if (this._slopeOver(wall, this._model)) return high(wall);
    const slope = wall.slope, [knee] = this._kneesOf(wall, this._model);
    const row = `<div class="with-help">${this._switchRow({ action: "wall-slope", on: !!slope, label: this.tr("slope"), icon: ICON.slope, muted: !slope })}${this._helpButton("slope-help", this._slopeHelp)}</div>
      ${this._slopeHelp ? this._slopeDrawing() : ""}`;
    if (!slope) return row;
    const n = normal(...wall.line), across = Math.abs(n[0]) >= Math.abs(n[1]) ? 0 : 1;
    const plus = n[across] > 0 ? 1 : -1;  // the side towards right, or down
    const ways = across ? [["side_up", -plus], ["side_down", plus]] : [["side_left", -plus], ["side_right", plus]];
    return `${row}
      <div class="pair"><label>${esc(this.tr("slope_knee_cm"))}<input type="number" min="0" max="${metresToCm(this._maxKnee)}" step="1" data-field="slope-knee" value="${metresToCm(slope.knee)}"></label>
      <label>${esc(this.tr("slope_angle"))}<input type="number" min="1" max="${this._maxSlope}" step="1" data-field="slope-angle" value="${slope.angle}"></label></div>
      ${this._toggle("slope-side", this.tr("slope_side"), ways.map(([word, side]) => ({ value: String(side), label: this.tr(word) })), String(slope.side))}
      ${this._switchRow({ action: "knee-wall", on: !!knee, label: this.tr("knee_wall"), icon: ICON.wall, muted: !knee })}
      ${knee ? high(knee) : ""}`;
  }

  // What the sizes of a slope are, on a cut through the house: the same words
  // as the fields beside it.
  _slopeDrawing() {
    const ground = 150, wall = 34, eaves = 92, ridge = [214, 14], rise = (eaves - ridge[1]) / (ridge[0] - wall), roof = (x) => eaves - (x - wall) * rise;
    const knee = 104, name = (x, y, word, cls, anchor = "start") => `<text x="${x}" y="${y}" class="${cls}" text-anchor="${anchor}">${esc(this.tr(word))}</text>`;
    const size = (x, y0, y1, cls) => `<path class="size ${cls}" d="M${x} ${y0}V${y1}M${x - 4} ${y0}h8M${x - 4} ${y1}h8"/>`;
    const man = 172;  // somebody standing where the ceiling is high enough
    return `<svg class="slope-drawing" viewBox="0 0 300 190" role="img" aria-label="${esc(this.tr("slope"))}">
      <path class="crawl" d="M${wall} ${eaves}L${knee} ${roof(knee)}V${ground}H${wall}Z"/>
      <path class="room" d="M${knee + 6} ${roof(knee + 6)}L${ridge}V${ground}H${knee + 6}Z"/>
      <path class="solid" d="M${wall - 10} ${roof(wall - 10)}L${wall} ${eaves}V${ground}H${wall - 10}Z"/>
      <path class="solid" d="M14 ${ground}H${ridge[0] + 6}v7H14Z"/>
      <path class="roof" d="M12 ${roof(12)}L${ridge}"/>
      <path class="solid inner" d="M${knee} ${roof(knee)}L${knee + 6} ${roof(knee + 6)}V${ground}H${knee}Z"/>
      <circle class="man" cx="${man}" cy="${ground - 50}" r="6"/><path class="man" d="M${man} ${ground - 43}v23M${man - 8} ${ground - 34}h16M${man} ${ground - 20}l-6 19M${man} ${ground - 20}l6 19"/>
      ${size(wall + 9, eaves - 4, ground, "a")}${size(knee + 15, roof(knee + 15), ground, "b")}
      <path class="size c" d="M${wall + 9} ${eaves - 4}H${wall + 58}M${wall + 48} ${eaves - 4}A39 39 0 0 0 ${wall + 9 + 39 * Math.cos(Math.atan(rise))} ${eaves - 4 - 39 * Math.sin(Math.atan(rise))}"/>
      ${name(wall + 9, 176, "slope_knee", "a", "middle")}${name(knee + 15, 176, "knee_wall", "b", "middle")}
      ${name(70, 26, "slope_angle_name", "c", "middle")}<path class="lead c" d="M74 31L82 74"/>
      ${name((wall + knee) / 2 + 7, 126, "crawl_space", "d", "middle")}
    </svg>`;
  }

  _deleteButton(type) {
    return `<button class="text danger" data-action="delete"><ha-icon icon="${ICON.delete}"></ha-icon>${esc(this.tr(`delete_${type}`))}</button>`;
  }

  // Where cold comes from, as the overview and a room's way of the cold name
  // it; `state` is what it says there, `own` what the room the cold comes in
  // through says about itself.
  _sourceHead(model, cause) {
    if (cause.kind === "outside") {
      // Tapped, it shows the door the cold came in through.
      const door = this._isDoor(cause.doors[0]);
      return { type: door ? "door" : "wall", id: cause.doors[0], icon: ICON.outside, name: this.tr("outside"), state: this.tr(door ? "door_open" : "wall_permeable"), own: this.tr("room_reached") };
    }
    if (cause.kind === "cold_room") {
      return { type: "room", icon: ICON.cold_room, name: this._areaName(cause.source), html: this._areaText(cause.source), state: this.tr("room_cold"), own: this.tr("room_cold") };
    }
    const opening = model.openings.find((o) => o.id === cause.source);
    const still = this._stillCounts(cause.source);
    return { type: "opening", icon: still ? ICON.pending : ICON.source, name: opening ? this._entityName(opening.entity_id) : cause.source,
      state: still || this.tr("is_open"), own: still || this.tr("room_source") };
  }

  // A window that is shut but still counts says for how long; else null.
  _stillCounts(id) {
    const until = this._result?.closing?.[id];
    return until ? this.tr("counts_for", { s: secondsTo(until) }) : null;
  }

  // What is in the room whose card is open: asked for while it is, no longer.
  _followRoom(areaId) {
    if (!this.isConnected) areaId = null;
    if ((this._room?.areaId ?? null) === areaId) return;
    this._room?.unsubscribe.then((unsub) => unsub()).catch(() => {});
    this._room = null;
    if (!areaId) return;
    // `order`: the kinds as first listed, so no row moves away under a finger.
    // Opened from a radiator or thermostat, it shows the heating's devices.
    const room = { areaId, contents: null, order: [], deviated: new Map(), unfolded: new Set(DEVICE_KIND[KINDS[this._selected?.type]?.list] === "thermostat" ? ["heating"] : []), switching: new Set() };
    this._room = room;
    room.unsubscribe = this._hass.connection.subscribeMessage((contents) => {
      room.contents = contents;
      if (this._room === room) this._render();
    }, { type: `${this._domain}/subscribe_room`, area_id: areaId });
    room.unsubscribe.catch((err) => {
      room.failed = true;
      console.error(`${this._domain}: room not read`, err);
      this._toast(this.tr("room_failed", { reason: this._reason(err) }));
    });
  }

  // The room the card in sight is about, or null.
  get _roomShown() {
    const sel = this._selected;
    if (!sel || this._editing || !this._model) return null;
    if (sel.type === "room") return sel.id;
    return sel.type === "radiator" || sel.type === "room_thermostat" ? this._objectOf(this._model, sel)?.area_id ?? null : null;
  }

  // `deviceId`: the radiator or thermostat it was opened from, whose problem it names too.
  _renderRoomDetails(model, areaId, deviceId = null) {
    const contents = this._room?.areaId === areaId ? this._room.contents : null;
    const climate = this._roomClimate(areaId), humidity = contents?.humidity ?? null;
    const units = this._unitsOf(areaId).map((u) => `<button class="unit-link ${this._unitLook(u.label_id).cls}" data-action="select" data-type="unit" data-id="${esc(u.label_id)}">${esc(u.name)}<ha-icon icon="${ICON.chevron}"></ha-icon></button>`).join("");
    const values = [
      climate.current !== null ? `<span title="${esc(this.tr(climate.estimated ? "estimated" : "current"))}"><ha-icon icon="${ICON.temperature}"></ha-icon>${climate.estimated ? "≈ " : ""}${this._num(climate.current)} ${esc(climate.unit)}</span>` : "",
      humidity !== null ? `<span title="${esc(this.tr("humidity"))}"><ha-icon icon="${ICON.humidity}"></ha-icon>${this._num(humidity, 0)} %</span>` : "",
    ].join("");
    return `
      <div class="head room-head"><div class="grow">${units}<h2>${esc(this._areaName(areaId))}</h2></div>
        <button class="icon" data-action="deselect" title="${esc(this.tr("close"))}"><ha-icon icon="${ICON.discard}"></ha-icon></button></div>
      ${values ? `<div class="values">${values}</div>` : ""}
      ${this._roomDeviations(model, areaId)}
      ${this._problemStatus(areaId)}${deviceId ? this._problemStatus(deviceId) : ""}
      ${contents ? this._roomDevices(contents) : ""}
      ${this._roomsNextDoor(model, areaId)}`;
  }

  // The windows open in a room, and the cold that comes in from elsewhere.
  _roomDeviations(model, areaId) {
    const windows = model.openings.filter((o) => o.area_id === areaId);
    const open = windows.filter((o) => this._look(o.id, o.entity_id) === "open" || this._stillCounts(o.id)).map((o) => {
      const name = windows.length > 1 ? `<span class="sub">${esc(this._openingName(o))}</span>` : "";
      return `<button class="status cold" data-action="select" data-type="opening" data-id="${esc(o.id)}"><ha-icon icon="${ICON.source}"></ha-icon>
        <span class="grow"><span class="strong">${esc(this._stillCounts(o.id) || this.tr("room_source"))}</span>${name}</span><ha-icon icon="${ICON.chevron}" class="muted"></ha-icon></button>`;
    });
    return [...open, this._coldWay(model, areaId)].join("");
  }

  // Where the cold in a room comes from, through which rooms.
  _coldWay(model, areaId) {
    const cause = this._result?.affected?.[areaId];
    if (!cause) return "";
    const head = this._sourceHead(model, cause);
    if (!cause.doors.length) {
      return head.type === "room" ? `<div class="status cold"><ha-icon icon="${head.icon}"></ha-icon><span class="strong">${esc(head.own)}</span></div>` : "";
    }
    const from = cause.kind === "outside" ? esc(head.name) : this._areaTextFrom(cause.areas[0], areaId);
    const chips = [`<button class="chip cold" data-action="select" data-type="${head.type}" data-id="${esc(head.id ?? cause.source)}"><ha-icon icon="${head.icon}"></ha-icon><span>${from}</span></button>`,
      ...cause.areas.slice(1, -1).map((a) => `<button class="chip" data-action="select" data-type="room" data-id="${esc(a)}"><span>${this._areaTextFrom(a, areaId)}</span></button>`)];
    return `<div class="status cold way"><ha-icon icon="${ICON.cold}"></ha-icon><span class="grow strong">${esc(this.tr(cause.doors.some((id) => this._isDoor(id)) ? "room_reached" : cause.kind === "outside" ? "room_reached_outside" : "room_reached_open"))}</span>
      <div class="chain">${chips.join(`<ha-icon icon="${ICON.chevron}" class="muted sep"></ha-icon>`)}</div></div>`;
  }

  // What is in the room, one row for each kind; several of a kind unfold.
  _roomDevices(contents) {
    const room = this._room, kinds = new Map(Object.keys(ROOM_KINDS).map((kind) => [kind, []]));
    // Within a kind too: what deviated when the card opened comes first.
    for (const d of contents.devices) if (!room.deviated.has(d.entity_id)) room.deviated.set(d.entity_id, d.state && !DEVICE_LOOK[d.state].quiet ? 0 : 1);
    const devices = [...contents.devices].sort((a, b) => room.deviated.get(a.entity_id) - room.deviated.get(b.entity_id));
    for (const d of devices) kinds.get(d.kind).push(d);
    // The most urgent state of a kind's devices, in the order of DEVICE_LOOK.
    const stateOf = (kind) => Object.keys(DEVICE_LOOK).find((state) => kinds.get(kind).some((d) => d.state === state)) || null;
    const heats = (kind) => kind === "heating" && contents.heating?.state === "heating";
    const rank = (kind) => (stateOf(kind) === "alarm" ? 0 : heats(kind) || (stateOf(kind) && !DEVICE_LOOK[stateOf(kind)].quiet) ? 1 : 2);
    const there = [...kinds.keys()].filter((kind) => kinds.get(kind).length && !room.order.includes(kind));
    room.order.push(...there.sort((a, b) => rank(a) - rank(b)));
    const rows = room.order.filter((kind) => kinds.get(kind).length).map((kind) => {
      const devices = kinds.get(kind), many = devices.length > 1, open = many && room.unfolded.has(kind);
      const state = stateOf(kind), look = DEVICE_LOOK[state], n = (of) => devices.filter((d) => d.state === of).length;
      // Beside what they do otherwise, how many of them are not there.
      const gone = n("offline"), away = gone && state !== "offline" ? `${gone} ${this.tr("is_offline")}` : "";
      const power = devices.reduce((sum, d) => sum + (d.power || 0), 0);
      // Of a heating not there it is not known what it is set to.
      const value = kind === "heating" ? [gone === devices.length ? "" : this._heatingText(contents.heating), gone ? `${many && gone < devices.length ? `${gone} ` : ""}${this.tr("is_offline")}` : ""].filter(Boolean).join(" · ") : many ? [
        state ? `${n(state)} ${this._stateText(kind, state)}` : "", away, power ? this._watts(power) : "",
      ].filter(Boolean).join(" · ") : this._deviceText(devices[0]);
      const name = kind === "other" && !many ? this._nameUnder(devices[0].name, ...this._namesOver(room.areaId)) : this.tr(`${many ? "kinds" : "kind"}_${kind}`);
      const active = heats(kind) || (!!state && !look.quiet);
      const main = `<ha-icon icon="${look?.icon?.[kind] || ROOM_KINDS[kind]}" class="${heats(kind) ? "i-heat" : look?.tone || "muted"}"></ha-icon>
        <span class="grow strong">${esc(name)}</span>`;
      if (!many) return this._deviceRow(devices[0], main, value, active);
      return `<button class="row" data-action="room-unfold" data-kind="${kind}" aria-expanded="${open}">${main}<span class="${active ? "" : "muted"}">${gone ? this._goneSign : ""}${esc(value)}</span>
          <ha-icon icon="${open ? ICON.fold : ICON.unfold}" class="muted"></ha-icon></button>
        ${open ? `<div class="kids">${devices.map((d) => this._deviceRow(d, `<span class="grow">${esc(this._nameUnder(d.name, ...this._namesOver(room.areaId), this.tr(`kind_${kind}`)))}</span>`, this._deviceText(d), !!d.state && !DEVICE_LOOK[d.state].quiet)).join("")}</div>` : ""}`;
    });
    return rows.length ? `<div class="in-room">${rows.join("")}</div>` : "";
  }

  // What stands above the devices of a room: the units it is in, and itself.
  _namesOver(areaId) {
    // The name of a room may begin with that of its unit, or be told after it.
    const room = this._areaName(areaId);
    return [room, ...this._unitsOf(areaId).map((u) => u.name), room];
  }

  // A device's name below headings that say part of it already: without their
  // words at its beginning and end, unless nothing would be left of it.
  _nameUnder(name, ...headings) {
    // Only whole words: a "Hall" does not shorten a "Hallway lamp".
    const apart = "[\\s\\-–:,/]+", plain = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return headings.filter(Boolean).reduce((rest, heading) => {
      const said = plain(heading);
      return [new RegExp(`^${said}${apart}`, "i"), new RegExp(`${apart}${said}$`, "i")].reduce((left, part) => left.replace(part, "") || left, rest);
    }, name);
  }

  // One device: its dialog behind its name, and a switch where it has one.
  _deviceRow(d, main, value, on) {
    const says = value ? `<span class="${on ? "" : "muted"}">${d.state === "offline" ? this._goneSign : ""}${esc(value)}</span>` : "";
    const open = `data-action="more-info" data-entity="${esc(d.entity_id)}"`;
    const from = this._objectOf(this._whole(this._house), this._selected)?.entity_id === d.entity_id ? "picked" : "";
    if (d.switched === null) return `<button class="row ${from}" ${open}>${main}${says}<ha-icon icon="${ICON.chevron}" class="muted"></ha-icon></button>`;
    return `<div class="row switched"><button class="row-main" ${open}>${main}${says}</button>
      <button class="switch-hit" role="switch" aria-checked="${d.switched}" aria-label="${esc(d.name)}" data-action="device-switch" data-entity="${esc(d.entity_id)}" ${this._room.switching.has(d.entity_id) ? "disabled" : ""}>${switchKnob(d.switched)}</button></div>`;
  }

  // The sign of a device that is not there, as the plan has it.
  get _goneSign() { return `<ha-icon class="gone" icon="${ICON.unavailable}"></ha-icon>`; }

  // What a device says beside its switch, which says on and off itself.
  _deviceText(d) {
    const state = d.state && !(d.state === "on" && d.switched !== null) ? this._stateText(d.kind, d.state) : "";
    return [state, d.power ? this._watts(d.power) : ""].filter(Boolean).join(" · ");
  }

  _stateText(kind, state) { return this.tr(state === "alarm" ? `alarm_${kind}` : `is_${state}`); }
  _watts(power) { return `${this._num(power, 0)} W`; }

  _heatingText(heating) {
    if (!heating) return "";
    if (heating.state === "off") return this.tr("off");
    if (heating.temperature === null) return this.tr("heating");
    return this.tr(`heating_${heating.state}`, { t: `${this._num(heating.temperature, Number.isInteger(heating.temperature) ? 0 : 1)} °C` });
  }

  // The rooms behind the doors and permeable walls of this one; what stands
  // open shows it.
  _roomsNextDoor(model, areaId) {
    const near = new Map();
    for (const way of this._ways(model).filter((d) => d.areas.includes(areaId))) {
      const other = way.areas.find((a) => a !== areaId);
      if (other && (way.open || !near.has(other))) near.set(other, way);
    }
    if (!near.size) return "";
    // Outside is no room: it leads to the door.
    const chips = [...near].map(([other, { id, door, open }]) => {
      const room = this._hass.areas?.[other], to = room ? ["room", other] : [door ? "door" : "wall", id];
      return `<button class="chip" data-action="select" data-type="${to[0]}" data-id="${esc(to[1])}">${open ? `<ha-icon icon="${door ? ICON.passage : ICON.permeable}"></ha-icon>` : ""}<span>${room ? this._areaTextFrom(other, areaId) : esc(this.tr("outside"))}</span></button>`;
    });
    return `<h3>${esc(this.tr("next_door"))}</h3><div class="chips near">${chips.join("")}</div>`;
  }

  // The switch shows what the device reports, not what was tapped.
  async _switchDevice(entityId, on) {
    const room = this._room;
    room.switching.add(entityId);
    this._render();
    try {
      await this._hass.callService(entityId.split(".")[0], on ? "turn_on" : "turn_off", { entity_id: entityId }, undefined, false);
    } catch (err) {
      this._toast(this.tr("switch_failed", { name: this._entityName(entityId), reason: this._reason(err) }));
    }
    room.switching.delete(entityId);
    this._render();
  }

  // The legend shows in the card while it is asked for and nothing is selected.
  get _legendShown() { return !!this._legend && !this._selected && !this._editing; }

  // Why the backend marks an object, where its state does not say it already.
  // `named`: the kinds the card names already, as a door's or window's look does.
  // An object's problems as chips, as the plan marks them; nothing without one.
  _problemStatus(id, named = []) {
    const chips = (this._result?.problems || []).filter((x) => x.object_id === id && !named.includes(x.kind))
      .map((p) => `<span class="chip warn"><ha-icon icon="${ICON.problem}"></ha-icon>${esc(this.tr(`problem_${p.kind}`))}</span>`);
    return chips.length ? `<div class="chips">${chips.join("")}</div>` : "";
  }

  _renderContactDetails(model, sel) {
    const obj = this._objectOf(model, sel);
    if (!obj) return this._renderOverview(model);
    const state = this._look(obj.id, obj.entity_id);
    const look = CONTACT_LOOK[state], still = this._stillCounts(obj.id);
    const title = sel.type === "door" ? obj.areas.map((a) => this._areaText(a)).join(" – ") : this._areaText(obj.area_id);
    return `
      <div class="head"><h2>${title}</h2>
        <button class="icon" data-action="deselect" title="${esc(this.tr("close"))}"><ha-icon icon="${ICON.discard}"></ha-icon></button></div>
      <div class="sub">${esc(this.tr(obj.fixed ? "window_fixed" : sel.type))}</div>
      ${still ? `<div class="status cold"><ha-icon icon="${ICON.pending}"></ha-icon>${esc(still)}</div>` : state === "closed" ? "" : `<div class="status ${look.tone[sel.type]}"><ha-icon icon="${look.icon[sel.type]}"></ha-icon>${esc(this.tr(look.label))}</div>`}
      ${this._problemStatus(obj.id, Object.values(CONTACT_LOOK).map((l) => l.problem).filter(Boolean))}
      ${obj.entity_id && state !== "missing" ? `<button class="text" data-action="more-info" data-entity="${esc(obj.entity_id)}">${esc(this._entityName(obj.entity_id))}</button>` : ""}
      ${COVERS.map((name) => this._coverRow(name, obj[name])).join("")}`;
  }

  // The covers that can shade a window.
  _shades() {
    return Object.values(this._hass.states)
      .filter((s) => s.entity_id.startsWith("cover.") && !NO_SHADE.has(s.attributes.device_class))
      .map((s) => s.entity_id).sort((a, b) => this._entityName(a).localeCompare(this._entityName(b)));
  }

  // A window's cover: where it stands as it reports it, and what moves it.
  _coverRow(name, entity) {
    if (!entity) return "";
    const cover = this._result?.covers?.[entity], known = !!cover?.state, at = cover?.position;
    const moves = known && (cover.state === "opening" || cover.state === "closing");
    const says = !known ? this.tr("cover_unreachable") : moves ? this.tr(`cover_${cover.state}`)
      : at != null && at > 0 && at < 100 ? this.tr("cover_at", { n: at }) : this.tr(`cover_${cover.state}`);
    const button = (action, icon, off) => `<button class="icon" data-action="cover-${action}" data-entity="${esc(entity)}" title="${esc(this.tr(`cover_do_${action}`))}" ${off || !known ? "disabled" : ""}><ha-icon icon="${icon}"></ha-icon></button>`;
    return `<div class="cover" data-cover="${name}">
      <button class="row" data-action="more-info" data-entity="${esc(entity)}"><ha-icon icon="${known && cover.state === "closed" ? ICON.cover_closed : ROOM_KINDS.cover}" class="${known ? "" : "muted"}"></ha-icon>
        <span class="grow"><span class="strong">${esc(this.tr(name))}</span><span class="sub">${esc(this._entityName(entity))}</span></span><span class="${known ? "" : "muted"}">${esc(says)}</span></button>
      <div class="cover-does">${button("open", ICON.up, at === 100)}${cover?.stops ? button("stop", ICON.stop, false) : ""}${button("close", ICON.down, at === 0 || (at == null && cover?.state === "closed"))}
        ${cover?.settable && at != null ? `<input type="range" min="0" max="100" step="1" value="${at}" data-field="at-${name}" aria-label="${esc(this.tr(name))}" ${known ? "" : "disabled"}>` : ""}</div></div>`;
  }

  // Send a cover on its way. What shows is what it reports; one that does not
  // report anything new in time is told of.
  async _moveCover(entity, service, data = {}) {
    const cover = () => this._result?.covers?.[entity] || {}, said = () => JSON.stringify([cover().state, cover().position]);
    const { state, position } = cover(), before = said(), stops = service === "stop_cover";
    // Nothing new is to come from one that is there already or cannot tell.
    const quiet = state === "unknown" || position === data.position
      || (position == null && state === { open_cover: "open", close_cover: "closed" }[service]);
    let heard = false;
    const failed = (reason) => this._toast(this.tr("switch_failed", { name: this._entityName(entity), reason }));
    const sent = (this._sentCovers ||= new Map()), mine = () => { heard ||= said() !== before; };
    sent.set(entity, mine);
    this._render();
    try {
      await this._hass.callService("cover", service, { entity_id: entity, ...data }, undefined, false);
    } catch (err) {
      failed(this._reason(err));
      if (sent.get(entity) === mine) sent.delete(entity);
      this._render();
      return;
    }
    setTimeout(() => {
      // Sent elsewhere since, that is what is waited for.
      if (sent.get(entity) !== mine) return;
      sent.delete(entity);
      if (stops ? ["opening", "closing"].includes(cover().state) : !quiet && !heard) failed(this.tr(stops ? "cover_moves" : "cover_still"));
      this._render();
    }, COVER_WITHIN);
  }

  // Width of a wall object in cm, to type; only once the plan has a scale.
  // The wall a segment sits on as seen from inside its room, looking out:
  // `left` is the left corner, `w` measures from it, `n` points into the room.
  // `areaId` picks the room on a wall two rooms share: the sizes are its.
  _wallFrame(line, model, areaId = null) {
    // In its own room it is measured on that room's wall or not at all.
    const own = this._partAt(line, areaId, model);
    const wall = own ? this._wallOf(line, model, edges(own.shape)) : this._wallOf(line, model);
    const room = own || model.rooms.find((r) => r.shape && wall && edges(r.shape).some(([p, q]) => p === wall[0] && q === wall[1]));
    const n = normal(line[0], line[1]).map((v) => v * (room ? this._insideSide(line[0], line[1], room.area_id, model) : 1));
    if (!wall) return { wall: null, n };
    const leftward = [-n[1], n[0]];
    const score = (q) => q[0] * leftward[0] + q[1] * leftward[1];
    const [left, right] = score(wall[0]) >= score(wall[1]) ? wall : [wall[1], wall[0]];
    // A wall no closed room lies on (yet) is measured from corner to corner.
    const [before, after] = room ? this._cornerInsets(room, wall, model) : [0, 0];
    const inset = left === wall[0] ? [before, after] : [after, before];
    return { wall: [left, right], n, w: alongWall(left, right), inset };
  }

  // How far the faces of the walls meeting `wall` (an edge of `room`) lie
  // from its two corners: sizes along it end there.
  _cornerInsets(room, wall, model) {
    const sides = edges(room.shape);
    const i = sides.findIndex(([p, q]) => p === wall[0] && q === wall[1]);
    // Taken just beside the corner, on the wall that meets it there.
    const nearCorner = (edge, corner) => { const w = alongWall(corner, corner === edge[0] ? edge[1] : edge[0]); return w.point(Math.min(w.len / 2, planUnit(model))); };
    const prev = sides[(i - 1 + sides.length) % sides.length], next = sides[(i + 1) % sides.length];
    return [this._wallHalf(prev, room, model, nearCorner(prev, wall[0])), this._wallHalf(next, room, model, nearCorner(next, wall[1]))];
  }

  // Every wall of a room with doors, windows or radiators on it, dimensioned
  // inside the room as drawings do: one chain per kind, each in its own
  // row - doors and windows nearest the wall, radiators beyond - so that
  // things overlapping on a wall never share a chain.
  _dimsForRoomWalls(room, model, taken = []) {
    if (!this._hasScale() || !room.shape) return "";
    const tol = planUnit(model) * 0.8;
    const kinds = [
      [...model.doors.filter((d) => d.areas.includes(room.area_id)), ...model.openings.filter((o) => o.area_id === room.area_id)],
      (model.radiators || []).filter((h) => h.area_id === room.area_id),
      (model.room_thermostats || []).filter((t) => t.area_id === room.area_id),
    ].map((list) => list.map((o) => o.line).filter(Boolean));
    let out = "";
    for (const wall of edges(room.shape)) {
      const w = alongWall(wall[0], wall[1]);
      const [i0, i1] = this._cornerInsets(room, wall, model);
      const n = normal(wall[0], wall[1]).map((v) => v * this._insideSide(wall[0], wall[1], room.area_id, model));
      let row = 0;
      for (const lines of kinds) {
        const on = lines.filter((l) => l.every((q) => w.off(q) < tol && w.at(q) > -tol && w.at(q) < w.len + tol));
        if (!on.length) continue;
        const points = [w.point(i0), w.point(w.len - i1), ...on.flat()].sort((p, q) => w.at(p) - w.at(q));
        const kept = points.filter((q, k) => k === 0 || dist(q, points[k - 1]) > this._screen(1));
        out += this._dimChain(kept, n, 14 + row * DIM_ROW_PX, taken);
        row++;
      }
    }
    return out;
  }


  // How far the wall under `point` on a room's `edge` reaches into the room,
  // in plan units: outlines run along the walls' lines.
  _wallHalf(edge, room, model, point = mid(...edge)) {
    const k = signedArea(room.shape) > 0 ? 1 : -1, n = normal(...edge);
    return this._faceBeside(point, edge, model, [n[0] * k, n[1] * k]);
  }

  // The walls that run along `edge` at `point`.
  _wallsAlong(point, edge, model) {
    const tol = planUnit(model) * 0.2;
    return (model.walls || []).filter((w) => {
      const along = alongWall(...w.line);
      return along.off(point) < tol && along.at(point) > -tol && along.at(point) < along.len + tol && parallel(edge, w.line);
    });
  }

  // The thickness of the wall that runs along `edge` at `point`, in plan
  // units; where two lie on top of each other, the thicker one.
  _thicknessAt(point, edge, model) {
    return this._toUnits(Math.max(0, ...this._wallsAlong(point, edge, model).map((w) => w.thickness))) || 0;
  }

  // How far the face of the wall along `edge` at `point` lies from the
  // edge towards `dir`, in plan units; `drawn` takes the width it is drawn at.
  _faceBeside(point, edge, model, dir, drawn = false) {
    let out = 0;
    for (const w of this._wallsAlong(point, edge, model)) {
      const n = normal(...w.line), [lo, hi] = wallSides(w.ref, drawn ? this._wallWidth(w) : this._toUnits(w.thickness) || 0);
      out = Math.max(out, dir[0] * n[0] + dir[1] * n[1] >= 0 ? hi : -lo);
    }
    return out;
  }

  // A line on a wall moved onto the wall's middle, where what sits in the
  // wall is drawn: the line of an outer wall is its outer face.
  _onBody(line, model, wall = null) {
    const w = wall || (this._wallsDrawn() && line ? this._wallsAlong(mid(...line), line, model).sort((x, y) => y.thickness - x.thickness)[0] : null);
    if (!w?.ref) return line;
    const n = normal(...w.line), [lo, hi] = wallSides(w.ref, this._wallWidth(w)), c = (lo + hi) / 2;
    return line.map((q) => [q[0] + n[0] * c, q[1] + n[1] * c]);
  }

  // A new wall is as thick as the last one given a thickness, or the last
  // one drawn: walls drawn one after another are mostly alike.
  _newThickness(model) {
    return this._lastThickness ?? model.walls?.at(-1)?.thickness ?? DEFAULT_WALL;
  }

  // A wall's length along its line.
  // An outer wall is measured outside: its line is its outer face, and its
  // sizes stand on that side, away from its body. `ref` is the wall's side.
  _dimsForWall(line, ref = 0) {
    if (!this._hasScale() || !(dist(...line) > 0)) return "";
    const n = normal(...line), out = ref ? [n[0] * ref, n[1] * ref] : n;
    return this._dimChain(line, out);
  }

  // Walls are drawn at their thickness once sizes are real, viewed or edited.
  _wallsDrawn() {
    return this._hasScale();
  }

  // The thickness of the wall a door or window sits in, as drawn.
  _drawnWall(segment, model) {
    if (!this._wallsDrawn() || !segment) return 0;
    // As wide as the wall is drawn, so what sits in it ends at its faces.
    const w = this._wallsAlong(mid(...segment), segment, model).sort((x, y) => y.thickness - x.thickness)[0];
    return w ? this._wallWidth(w) : 0;
  }

  // How far each side of a rectangle's outline lies inside its walls:
  // [left, top, right, bottom] in plan units.
  _roomInsets(shape, model) {
    const room = model.rooms.find((r) => r.shape === shape) || { shape };
    const [x0, y0, x1, y1] = bbox(shape);
    // Corners the settling moved may lie a hair off each other.
    const tol = this._axisTol(model), side = (axis, v) => edges(shape).find((edge) => edge.every((q) => Math.abs(q[axis] - v) <= tol));
    const half = (edge) => (edge ? this._wallHalf(edge, room, model) : 0);  // its middle decides
    return [half(side(0, x0)), half(side(1, y0)), half(side(0, x1)), half(side(1, y1))];
  }

  // Which room a door opens into, and its hinge side seen from that room,
  // as floor plans state it (DIN left/right).
  _doorSwing(door, model) {
    const [a, b] = door.line, m = mid(a, b), to = door.swing_flipped ? -1 : 1;
    const ns = normal(a, b).map((v) => v * to);
    // The side of the door each room is on, right at the door: the middle of
    // a room that reaches around another can be anywhere. 0: not on the plan.
    const at = door.areas.map((id) => (id && this._roomCenter(model, id) ? this._insideSide(a, b, id, model) : 0));
    const [s0, s1] = [at[0] || -at[1], at[1] || -at[0]];
    // By side, not by area: both sides may still be without one. Then
    // nothing says which is which, and the way it swings on the plan does.
    const into = s0 === s1 ? Number(ns[0] + ns[1] > 0) : Number(s1 === to);
    // Standing in that room, facing the door: its left.
    const left = [-ns[1], ns[0]];
    return { into, hinge: (a[0] - m[0]) * left[0] + (a[1] - m[1]) * left[1] > 0 ? "left" : "right" };
  }

  _swingFields(door, model) {
    if (!door.line) return "";
    const swing = this._doorSwing(door, model);
    const rooms = door.areas.map((id, side) => ({ value: String(side), label: id ? this._areaName(id) : this.tr("without_area") }));
    const sides = ["left", "right"].map((v) => ({ value: v, label: this.tr(`hinge_${v}`) }));
    return `${this._toggle("door-into", this.tr("opens_into"), rooms, String(swing.into))}
      ${this._toggle("door-hinge", this.tr("hinge"), sides, swing.hinge)}
      <label>${esc(this.tr("door_angle"))}<input type="number" min="0" max="${this._maxDoorAngle}" step="5" data-field="door-angle" value="${door.angle ?? ""}" placeholder="${door.entity_id ? DOOR_OPEN_ANGLE : ""}"></label>`;
  }

  // Left gap, width and right gap in cm, each with its lock. A typed size
  // is locked; at most two hold, the third follows.
  _segmentFields(obj, model) {
    if (!obj.line || !this._hasScale()) return "";
    const size = this._segmentSizes(obj.line, model, obj.area_id);
    const field = (name, label, min) => {
      const lock = (obj.locked || []).includes(name);
      return `<label>${esc(this.tr(label))}<span class="inline"><input type="number" min="${min}" step="1" data-field="seg-${name}" value="${size[`seg-${name}`]}">
        ${this._pressButton("lock", lock, lock ? ICON.locked : ICON.unlocked, this.tr(`${name}_${lock ? "locked" : "free"}`), { lock: name })}</span></label>`;
    };
    let out = field("width", "width_cm", 1);
    if (size["seg-left"] !== null) out += `<div class="pair">${field("left", "gap_left_cm", 0)}${field("right", "gap_right_cm", 0)}</div>`;
    return out;
  }

  // Lock a size of a wall object; past the most that can hold, the oldest
  // gives way.
  _lockSize(obj, name) {
    obj.locked = [...(obj.locked || []).filter((n) => n !== name), name].slice(-this._maxLocks);
  }

  // Where a wall object lies when its `locked` sizes (cm by name) hold on
  // its wall, starting from `line`: the free size follows. Null when they
  // do not fit between the wall faces.
  _placeBySizes(line, sizes, locked, model, areaId = null) {
    const { wall, w, inset } = this._wallFrame(line, model, areaId);
    const units = (name) => this._toUnits(cmToMetres(sizes[name]));
    if (!wall) return locked.includes("width") ? segmentOnWall(line, mid(...line), units("width")) : line;
    const ts = line.map((q) => w.at(q));
    let lo = Math.min(...ts), hi = Math.max(...ts);
    const has = (n) => locked.includes(n);
    const start = () => inset[0] + units("left"), end = () => w.len - inset[1] - units("right");
    if (has("left") && has("right")) { lo = start(); hi = end(); }
    else if (has("width") && has("left")) { lo = start(); hi = lo + units("width"); }
    else if (has("width") && has("right")) { hi = end(); lo = hi - units("width"); }
    else if (has("width")) { const c = (lo + hi) / 2; lo = c - units("width") / 2; hi = c + units("width") / 2; }
    else if (has("left")) { hi = start() + (hi - lo); lo = start(); }
    else if (has("right")) { lo = end() - (hi - lo); hi = end(); }
    if (hi - lo <= 0 || lo < inset[0] - 0.01 || hi > w.len - inset[1] + 0.01) return null;
    return sameWay(line, [w.point(lo), w.point(hi)]);
  }

  // After the walls changed under them, wall objects that did not move
  // themselves are put back onto their locked sizes. False when one does
  // not fit any more: the change cannot keep them.
  _keepLocks(before, model) {
    // A copy knows no rooms yet, and sizes are measured from their corners.
    this._derive(before);
    for (const kind of ON_WALL) {
      for (const o of model[kind] || []) {
        const was = (before[kind] || []).find((x) => x.id === o.id);
        if (!o.locked?.length || !o.line || !was?.line || JSON.stringify(was.line) !== JSON.stringify(o.line)) continue;
        const sizes = this._sizesByName(was.line, before, o.area_id);
        if (o.locked.some((n) => sizes[n] === null)) continue;
        // Off its wall now, nothing can be measured: the lock cannot hold.
        if (!this._wallFrame(o.line, model, o.area_id).wall) return false;
        const line = this._placeBySizes(o.line, sizes, o.locked, model, o.area_id);
        if (!line) return false;
        // Worked out anew it comes out a hair beside where it was: no change.
        if (line.some((q, i) => dist(q, o.line[i]) > 1e-6)) o.line = line;
      }
    }
    return true;
  }

  // Whether `line` keeps every size `obj` has locked.
  _holds(obj, line, model) {
    const locked = obj.locked || [];
    if (!locked.length) return true;
    const before = this._sizesByName(obj.line, model, obj.area_id), after = this._sizesByName(line, model, obj.area_id);
    return locked.every((n) => before[n] === null || Math.abs(before[n] - after[n]) < 0.5);
  }

  // Which of its two ends a wall object can move with its locks kept:
  // those a nudge along its wall leaves every locked size alone.
  _freeEnds(obj, model) {
    const step = this._toUnits(0.01) || planUnit(model) * 0.1;
    const [a, b] = obj.line, u = [(b[0] - a[0]) / dist(a, b), (b[1] - a[1]) / dist(a, b)];
    return [0, 1].map((i) => {
      const line = obj.line.map((q, k) => (k === i ? [q[0] - u[0] * step * (i ? -1 : 1), q[1] - u[1] * step * (i ? -1 : 1)] : q));
      return this._holds(obj, line, model);
    });
  }



  // Only what sits in one of `areas`: a contact between two rooms is in one
  // of them, a window's contact and a thermostat in their room. The current
  // value stays offered even when it sits elsewhere.
  // `kind`: those another object there has are offered too, to be swapped.
  _entityOptions(ids, current, areas, empty, kind = null) {
    const near = ids.filter((id) => areas.includes(this._entityArea(id)));
    const others = kind ? this._devicesOf(kind).filter((id) => id !== current && !ids.includes(id) && areas.includes(this._entityArea(id))) : [];
    const kept = current && !near.includes(current)
      ? [{ value: current, label: this._entityName(current) }] : [];
    return [...(empty ? [{ value: "", label: empty }] : []), ...kept,
      ...near.map((id) => ({ value: id, label: this._entityName(id) })),
      ...others.map((id) => ({ value: id, label: this._entityName(id), note: this.tr("given_already"), icon: ICON.swap }))];
  }

  // Every device of a kind, whether or not an object has it.
  _devicesOf(kind) {
    return kind === "contact" ? this._contacts().map((st) => st.entity_id)
      : kind === "temperature" ? Object.values(this._hass.states)
        .filter((st) => st.entity_id.startsWith("sensor.") && st.attributes.device_class === "temperature").map((st) => st.entity_id)
      : this._thermostats();
  }

  // Give an object a device. One that another has is swapped: that one gets
  // the device this one had, so that each belongs to one object still.
  _giveDevice(house, obj, value) {
    const had = obj.entity_id;
    const other = value && house.floors.flatMap((f) => Object.keys(DEVICE_KIND).flatMap((list) => f[list] || [])).find((o) => o !== obj && o.entity_id === value);
    if (had === (value || null)) return;
    // A thermostat's window switch is its own and goes with it.
    const switched = [obj, other].map((o) => o?.window_entity_id ?? null);
    for (const [o, id, with_] of [[other, had, switched[0]], [obj, value || null, switched[1]]]) {
      if (!o) continue;
      if ("window_entity_id" in o) o.window_entity_id = with_;
      o.entity_id = id;
    }
  }

  _thermostats() {
    return Object.keys(this._hass.states).filter((id) => id.startsWith("climate."));
  }

  // The devices of a kind - "contact", "temperature" or "thermostat" - that
  // `own` can be given: each device belongs to one object of the house, so
  // those another object has are not offered.
  _deviceChoices(kind, own) {
    const all = this._whole(this._draft || this._house), taken = new Set();
    for (const o of [...all.doors, ...all.openings, ...(all.radiators || []), ...(all.room_thermostats || [])]) {
      if (o !== own && o.entity_id) taken.add(o.entity_id);
    }
    for (const r of all.rooms) {
      if (r !== own && !(all.rooms.includes(own) && r.area_id === own.area_id) && r.temperature_entity_id) taken.add(r.temperature_entity_id);
    }
    return this._devicesOf(kind).filter((id) => !taken.has(id));
  }

  // An object that came into a room - placed, moved there, or given the
  // room - and has no device yet is given the only free one of its kind there.
  _pickOnly(floor, before) {
    for (const [list, kind] of Object.entries(DEVICE_KIND)) {
      for (const obj of floor[list] || []) {
        if (obj.entity_id || obj.fixed) continue;
        const areas = [obj.areas || [obj.area_id]].flat().filter(Boolean);
        const was = (before?.[list] || []).find((x) => x.id === obj.id);
        if (!areas.length || (was && JSON.stringify([was.areas || [was.area_id]].flat()) === JSON.stringify([obj.areas || [obj.area_id]].flat()))) continue;
        const near = this._deviceChoices(kind, obj).filter((id) => areas.includes(this._entityArea(id)));
        if (near.length === 1) obj.entity_id = near[0];
      }
    }
  }

  // What a room measures with. Left empty, Home Assistant's assignment of
  // the area applies; it is shown as the placeholder. What heats it follows
  // from its radiators.
  _roomEntityFields(room, choice) {
    const sensors = this._deviceChoices("temperature", room);
    // Left empty, the room is read as the backend reads it now: its room
    // thermostat, else the area's sensor.
    const source = room.temperature_entity_id ? null : this._result?.temperatures?.[room.area_id]?.source;
    const fallback = source ? `${this.tr("from_area")}: ${this._entityName(source)}` : this.tr("from_area");
    const tempOptions = this._entityOptions(sensors, room.temperature_entity_id, [room.area_id], fallback);
    // Without a sensor in the room there is nothing to choose: the field is left out.
    const offerSensor = tempOptions.length > 1;
    return offerSensor ? `<label>${esc(this.tr("temperature_sensor"))}${choice("room-temperature", tempOptions, room.temperature_entity_id || "")}</label>` : "";
  }

  // A length in plan units as people read it, once the plan has a scale.
  _len(units) {
    if (this._toMetres(units) === null) return null;
    // Whole centimetres, as the fields take them, so the plan and a field never differ.
    const m = this._toCm(units) / 100;
    const lang = this._hass.locale?.language || this._hass.language || "en";
    const unit = (u, digits) => new Intl.NumberFormat(lang, { style: "unit", unit: u, minimumFractionDigits: digits, maximumFractionDigits: digits });
    return m < 1 ? unit("centimeter", 0).format(m * 100) : unit("meter", 2).format(m);
  }

  // Plan units and metres, through the plan's scale; null without one.
  _toMetres(units) {
    const scale = this._model && planScale(this._model.plan);
    return scale ? units / scale : null;
  }

  _toCm(units) {
    return Math.round(metresToCm(this._toMetres(units)));
  }

  // Width and the gaps to the left and right corner of its wall, in cm;
  // gaps are null off a wall. `areaId`: the room whose wall it is.
  _segmentSizes(line, model, areaId = null) {
    const { wall, w, inset } = this._wallFrame(line, model, areaId);
    const ts = wall ? line.map((q) => w.at(q)) : [];
    return {
      "seg-width": this._toCm(dist(...line)),
      "seg-left": wall ? this._toCm(Math.min(...ts) - inset[0]) : null,
      "seg-right": wall ? this._toCm(w.len - inset[1] - Math.max(...ts)) : null,
    };
  }

  // The same sizes by lock name: left, width, right.
  _sizesByName(line, model, areaId = null) {
    const s = this._segmentSizes(line, model, areaId);
    return { left: s["seg-left"], width: s["seg-width"], right: s["seg-right"] };
  }

  _toUnits(metres) {
    const scale = this._model && planScale(this._model.plan);
    return scale ? metres * scale : null;
  }

  // The wall a segment lies on, as its two ends: a room's side from corner
  // to corner, or where no room is yet, the wall itself.
  _wallOf(line, model, sides = this._sides(model)) {
    const tol = planUnit(model) * 0.8;
    for (const [p, q] of sides) {
      const w = alongWall(p, q);
      if (overlapOnWall([p, q], line, tol) && line.every((x) => w.at(x) >= -tol && w.at(x) <= w.len + tol)) return [p, q];
    }
    return null;
  }

  // Every room side, then every wall: what a door or window can sit on.
  _sides(model) {
    return [...model.rooms.flatMap((r) => edges(r.shape || [])), ...(model.walls || []).map((w) => w.line)];
  }

  // The wall nearest `point` within `reach`, at least `minLength` long, of
  // `sides` (every wall of the plan unless given).
  _nearestWall(point, reach, minLength = 0, sides = this._sides(this._model)) {
    let best = null, bestD = reach;
    for (const [p, q] of sides) {
      const d = dist(point, project(point, p, q));
      if (d < bestD && dist(p, q) >= minLength) { bestD = d; best = [p, q]; }
    }
    return best;
  }

  // A segment of `length` on the wall nearest `center`, kept inside that wall.
  // Given `sides`, only those count; `reach` is how far a wall may be.
  _placeOnWall(center, length, sides = null, reach = planUnit(this._model) * 6) {
    const wall = sides ? this._nearestWall(center, reach, length, sides) : this._nearestWall(center, reach, length);
    return wall ? { line: segmentOnWall(wall, center, length), wall } : null;
  }

  // The wall an object sits on: one of its own room's, never a neighbour's.
  _ownWall(obj, model) {
    const sides = this._ownSides(obj, model);
    return sides ? this._wallOf(obj.line, model, sides) : this._wallOf(obj.line, model);
  }

  // The walls an object may move along: those of its own room, and for a door
  // the wall its two rooms share. Null while its rooms have no shape yet.
  _ownSides(obj, model) {
    const shapes = (area) => this._partsOf(model, area).map((r) => r.shape);
    const sides = (own) => (own.length ? own.flatMap((x) => edges(x)) : null);
    if (obj.areas) {
      const [a, b] = obj.areas.map(shapes);
      if (a.length && b.length) return a.flatMap((x) => b.filter((y) => y !== x).flatMap((y) => sharedEdges(x, y, planUnit(model) * 0.8)));
      return sides([...a, ...b]);
    }
    return sides(shapes(obj.area_id));
  }

  // Screen pixels in plan units: what is drawn for the eye (text, handles,
  // dimension lines) keeps its size however far the plan is zoomed.
  _screen(px) {
    return px * (this._px || 1);
  }

  // Grip size of everything that is dragged or tapped: smaller for a mouse than for a finger.
  // Does a corner at `p` meet a wall other than `self`: at one of its
  // corners, or anywhere along it?
  // One test for every place that asks it: the ring, the drawn corner, the
  // click that closes a chain.
  _joins(p, model, self = null) {
    return (model.walls || []).some((w) => w.id !== self?.id && this._meets(p, w, model));
  }

  // Does a corner at `p` lie on wall `o`, its ends included?
  _meets(p, o, model) {
    const tol = this._axisTol(model), along = alongWall(...o.line);
    return along.off(p) < tol && along.at(p) > -tol && along.at(p) < along.len + tol;
  }

  _handleRadius() {
    return this._screen(this._coarse ? 9 : 5);
  }

  _hasScale() {
    return this._toMetres(1) !== null;
  }

  // A dimension chain as on a floor plan: `points` lie on one line; the
  // dimension line runs `side` of it (unit normal `n`), extension lines lead
  // to each point, a slash marks each point, and every gap is written along
  // the line. A number that does not fit between its marks moves one row out.
  // `taken` collects the boxes of the numbers already placed by other
  // chains drawn together with this one; a number that would cover one
  // moves out a row.
  _dimChain(points, n, offsetPx = 14, taken = []) {
    // The chain starts clear of the grips, which sit on the measured points.
    const clear = this._handleRadius() + this._screen(2);
    const f = this._screen(11), off = clear + this._screen(offsetPx - 7);
    const lift = (q, k) => [q[0] + n[0] * k, q[1] + n[1] * k];
    const at = (q) => lift(q, off);
    const sw = this._screen(1);
    let out = "";
    for (const q of points) {
      const [x1, y1] = lift(q, clear), [x2, y2] = lift(q, off + this._screen(3));
      out += `<line class="dimline" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" style="stroke-width:${sw}"/>`;
      // Architect's slash: 45° across the dimension line.
      const t = this._screen(3), d = [-n[1], n[0]];
      const c = at(q), s1 = [c[0] + (d[0] + n[0]) * t / 2, c[1] + (d[1] + n[1]) * t / 2], s2 = [c[0] - (d[0] + n[0]) * t / 2, c[1] - (d[1] + n[1]) * t / 2];
      out += `<line class="dimline" x1="${s1[0]}" y1="${s1[1]}" x2="${s2[0]}" y2="${s2[1]}" style="stroke-width:${sw * 1.5}"/>`;
    }
    const [a, b] = [at(points[0]), at(points[points.length - 1])];
    out += `<line class="dimline" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${sw}"/>`;
    let angle = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
    if (angle > 90) angle -= 180;
    if (angle <= -90) angle += 180;
    // Each number takes the first free place: in its gap, slid along it,
    // then rows further out with a thin line down to its gap. Free means
    // clear of every number already placed, in this chain or the others
    // drawn with it.
    const d = [-n[1], n[0]], hh = f * 0.6, step = this._screen(4);
    // How much of a box is covered by what is already placed.
    const covered = (q) => taken.reduce((sum, o) => sum + Math.max(0, Math.min(q[2], o[2]) - Math.max(q[0], o[0])) * Math.max(0, Math.min(q[3], o[3]) - Math.max(q[1], o[1])), 0);
    for (let i = 0; i + 1 < points.length; i++) {
      const len = dist(points[i], points[i + 1]);
      const text = this._len(len);
      if (!text || len < this._screen(2)) continue;
      const half = text.length * f * 0.3 + this._screen(3);
      const m = mid(at(points[i]), at(points[i + 1]));
      const u = [(points[i + 1][0] - points[i][0]) / len, (points[i + 1][1] - points[i][1]) / len];
      const place = (k, sh) => lift([m[0] + u[0] * sh, m[1] + u[1] * sh], this._screen(6 + k * 12));
      const box = (c) => { const hx = Math.abs(d[0]) * half + Math.abs(n[0]) * hh, hy = Math.abs(d[1]) * half + Math.abs(n[1]) * hh;
        return [c[0] - hx, c[1] - hy, c[0] + hx, c[1] + hy]; };
      // Where it may go, in order: in its gap; then rows out, barely slid.
      // Never past the ends: those are wall faces.
      const tries = [];
      const slide = (k, from, to) => { for (let x = from; x <= to + 1e-9; x += step) tries.push(...(x ? [[k, x], [k, -x]] : [[k, 0]])); };
      if (half * 2 <= len) slide(0, 0, len / 2 - half);
      slide(1, 0, half);
      slide(2, 0, len / 2 + half);
      slide(3, 0, len / 2 + half);
      // The first free place; if none is free, the least covered one.
      let best = null, least = Infinity;
      for (const t of tries) {
        const c = covered(box(place(...t)));
        if (c < least - 1e-9) { best = t; least = c; }
        if (!c) break;
      }
      const [k, sh] = best || [half * 2 > len ? 1 : 0, 0];
      const c = place(k, sh);
      taken.push(box(c));
      if (k) {
        // Square to the chain from the middle of its gap, then along the row.
        const o = lift(m, this._screen(k * 12)), e = lift([m[0] + u[0] * sh, m[1] + u[1] * sh], this._screen(k * 12));
        out += `<polyline class="dimline leader" points="${m[0]},${m[1]} ${o[0]},${o[1]} ${e[0]},${e[1]}" style="fill:none;stroke-width:${sw * 0.75}"/>`;
      }
      out += `<text class="dim" x="${c[0]}" y="${c[1]}" text-anchor="middle" transform="rotate(${angle} ${c[0]} ${c[1]})" style="font-size:${f}px;stroke-width:${f * 0.35}">${esc(text)}</text>`;
    }
    // The chain's own line, so that numbers of later chains keep off it.
    taken.push([Math.min(a[0], b[0]) - sw, Math.min(a[1], b[1]) - sw, Math.max(a[0], b[0]) + sw, Math.max(a[1], b[1]) + sw]);
    return out;
  }

  // A stair's length along each of its runs, beside it: a turned stair is
  // measured run by run, never across the turn.
  _dimsForStair(line) {
    if (!this._hasScale()) return "";
    const path = cleanPath(line);
    return path.slice(1).map((q, i) => this._dimChain([path[i], q], normal(path[i], q))).join("");
  }

  // Own length and the gaps to both corners of its wall, as one chain inside the room.
  // `door`: a door's chain clears the arc its leaf sweeps.
  // `obj` is what sits there: a door's swing and a device's room place the chain.
  _dimsForSegment(line, model, obj = null) {
    if (!this._hasScale()) return "";
    const door = obj?.areas ? obj : null;
    const { wall, n, w, inset } = this._wallFrame(line, model, obj?.area_id);
    const swing = door ? normal(...line).map((v) => (door.swing_flipped ? -v : v)) : null;
    const offset = swing && swing[0] * n[0] + swing[1] * n[1] > 0 ? 14 + dist(...line) / (this._px || 1) : 14;
    if (!wall) return this._dimChain(line, n);
    // The chain runs from wall face to wall face, not from corner to corner.
    const faces = [w.point(inset[0]), w.point(w.len - inset[1])];
    const points = [...faces, line[0], line[1]].sort((p, q) => w.at(p) - w.at(q));
    // Ends that sit on a corner add no gap.
    const kept = points.filter((q, i) => i === 0 || dist(q, points[i - 1]) > this._screen(1));
    return this._dimChain(kept, n, offset);
  }

  // Width along the top, depth along the right, outside the outline.
  // A solid area's outer sizes: along its top and its right side.
  // The axis a wall runs across - 0 for a wall along y, 1 along x - or null
  // for a wall at an angle, which measured sizes leave alone.
  _acrossAxis(wall) {
    const [a, b] = wall.line, tol = this._axisTol();
    if (Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) > tol) return 0;
    if (Math.abs(a[1] - b[1]) <= tol && Math.abs(a[0] - b[0]) > tol) return 1;
    return null;
  }

  // How far a wall's ends may differ and it still runs along an axis: the
  // backend's measure, so both take the same walls part.
  _axisTol(model = this._model) { return planUnit(model) * this._panel.config.axis_tolerance; }

  // Where a face of a wall is across it, in plan units.
  _facePos(face, model) {
    const wall = (model.walls || []).find((w) => w.id === face.wall);
    const axis = wall && this._acrossAxis(wall), t = wall && this._toUnits(wall.thickness);
    if (axis == null || t == null) return null;
    const n = normal(...wall.line), [lo, hi] = wallSides(wall.ref, t);
    return wall.line[0][axis] + face.side * (face.side * n[axis] > 0 ? hi : -lo);
  }

  // The distance between two faces, in metres; null where it cannot be told.
  _faceGap(faces, model) {
    const [p, q] = faces.map((f) => this._facePos(f, model));
    return p == null || q == null ? null : this._toMetres(Math.abs(q - p));
  }

  // Where a measured size is drawn: across the stretch both its walls share.
  _dimLine(dim, model) {
    const walls = dim.faces.map((f) => (model.walls || []).find((w) => w.id === f.wall));
    if (walls.some((w) => !w)) return null;
    const axis = this._acrossAxis(walls[0]);
    const pos = dim.faces.map((f) => this._facePos(f, model));
    if (axis == null || pos.some((v) => v == null)) return null;
    const spans = walls.map((w) => [w.line[0][1 - axis], w.line[1][1 - axis]].sort((x, y) => x - y));
    const lo = Math.max(spans[0][0], spans[1][0]), hi = Math.min(spans[0][1], spans[1][1]);
    const m = lo <= hi ? (lo + hi) / 2 : (spans[0][0] + spans[0][1] + spans[1][0] + spans[1][1]) / 4;
    const at = (v) => (axis === 0 ? [v, m] : [m, v]);
    return { line: [at(pos[0]), at(pos[1])], n: axis === 0 ? [0, -1] : [1, 0] };
  }

  // Do the measured sizes still measure what they did? A move that would
  // change one does not happen.
  _measuresHold(before, model) {
    return (model.dimensions || []).every((d) => {
      const was = this._faceGap(d.faces, before), now = this._faceGap(d.faces, model);
      return was == null || now == null || Math.abs(now - was) <= this._panel.config.measure_tolerance;
    });
  }

  // Settle the floor being edited: measured sizes hold, the rest gives way.
  // The rule is the backend's; `before` is the floor before an edit of a
  // measured size, `held` faces that stay as they were.
  async _settle(before = null, held = []) {
    const floor = this._model, scale = floor && planScale(floor.plan);
    if (!this._editing || !scale || !(floor.walls || []).length) { this._settled = null; return; }
    const seq = (this._settleSeq = (this._settleSeq || 0) + 1);
    // The walls settle, by the sizes measured between them. What else is on
    // the floor stays out: a door just drawn may still wait for its room, and
    // that is no reason to refuse.
    const bare = (f) => clone({ id: f.id, plan: { ...f.plan, svg: null }, walls: f.walls || [], dimensions: f.dimensions || [] });
    const msg = { type: `${this._domain}/settle`, floor: bare(floor), scale, held };
    if (before) msg.before = bare(before);
    // An edit of a measured size that cannot be settled does not happen.
    const takeBack = (reason) => {
      if (before && this._undo.length) { this._redo = []; this._draft = this._undo.pop(); }
      this._settled = null;
      this._toast(reason);
      this._render();
      this._autosave();
    };
    this._unsettled = () => {
      this._settleSeq += 1;
      this._settling = null;
      if (before) takeBack(this.tr("no_answer"));
    };
    let res;
    try {
      this._settling = this._ask(msg);
      res = await this._settling;
    } catch (err) {
      console.error(`${this._domain}: floor not settled`, err);
      if (seq === this._settleSeq) takeBack(this._reason(err));
      return;
    } finally {
      if (seq === this._settleSeq) this._settling = null;
    }
    if (seq !== this._settleSeq || this._model !== floor) return;
    const orig = clone(floor), moves = new Map();
    for (const w of res.walls) {
      const cur = (floor.walls || []).find((x) => x.id === w.id);
      if (!cur) continue;
      cur.line.forEach((q, i) => { if (dist(q, w.line[i]) > 1e-6) moves.set(pointKey(q), w.line[i]); });
      Object.assign(cur, { thickness: w.thickness, ref: w.ref });
    }
    if (moves.size) this._moveCorners(floor, orig, moves, null, true);
    const knees = this._keepKnees(orig, floor, false);
    // What the walls moved to keeps locked sizes and stays out of stairs, as
    // every change does; else the edit does not happen.
    const together = !before || this._togetherHolds(before, floor);
    const locks = together && knees && this._keepLocks(orig, floor), stairs = locks && this._stairsClear(orig, floor);
    if (!locks || !stairs) {
      for (const kind of MOVED) floor[kind] = orig[kind];
      this._derive(floor);
      takeBack(this.tr(!together ? "together_locked" : locks ? "stair_in_way" : "size_locked"));
      return;
    }
    this._reside(this._draft);
    // A wall being drawn goes on from where its corner is now.
    if (this._chain) this._chain = this._chain.map((q) => moves.get(pointKey(q)) || q);
    const was = this._settled?.conflicts || new Set();
    this._settled = { states: Object.fromEntries(res.walls.map((w) => [w.id, w.state])), conflicts: new Set(res.conflicts) };
    if (res.conflicts.some((c) => !was.has(c))) this._toast(this.tr("measures_conflict"));
    this._render();
    this._autosave();
  }

  // Where a wall's thickness comes from: measured, computed or assumed.
  _thicknessState(wall) {
    return wall.measured ? "measured" : this._settled?.states?.[wall.id] || "assumed";
  }

  // The smallest side a solid area may have, in plan units.
  _blockMin(model = this._model) { return planUnit(model) * 0.5; }

  _dimsForBlock(corners) {
    if (!this._hasScale()) return "";
    const [x0, y0, x1, y1] = bbox(corners);
    return this._dimChain([[x0, y0], [x1, y0]], [0, -1]) + this._dimChain([[x1, y0], [x1, y1]], [1, 0]);
  }

  _dimsForRoom(shape, model, taken = []) {
    if (!this._hasScale()) return "";
    const [x0, y0, x1, y1] = bbox(shape);
    const [l, t, rt, b] = this._roomInsets(shape, model);
    return this._dimChain([[x0 + l, y0], [x1 - rt, y0]], [0, -1], 14, taken) + this._dimChain([[x1, y0 + t], [x1, y1 - b]], [1, 0], 14, taken);
  }

  // Which side of wall a-b faces into the room, as 1 or -1 along normal().
  // The side of a wall its room is on: the side where a point just off the
  // wall lies inside the room - an L-shaped room's centre can be on the other.
  _insideSide(a, b, areaId, model) {
    const m = mid(a, b), n = normal(a, b);
    const k = planUnit(model) * 0.5;
    for (const { shape } of this._partsOf(model, areaId)) {
      for (const side of [1, -1]) {
        if (inside([m[0] + n[0] * side * k, m[1] + n[1] * side * k], shape)) return side;
      }
    }
    const c = this._roomCenter(model, areaId);
    if (!c) return 1;
    return (c[0] - m[0]) * n[0] + (c[1] - m[1]) * n[1] >= 0 ? 1 : -1;
  }

  _togetherRow(on) {
    return this._switchRow({ action: "walls-together", on, label: this.tr("together"), icon: ICON.together, muted: !on });
  }

  // Several selected: what they share, to set for all of them at once. A
  // value they do not share is left empty.
  _renderMany(model) {
    const objs = this._picks.map((s) => this._objectOf(model, s)).filter(Boolean), types = new Set(this._picks.map((s) => s.type));
    const type = types.size === 1 ? [...types][0] : null, kind = KINDS[type];
    const common = (of) => { const all = new Set(objs.map(of)); return all.size === 1 ? [...all][0] : ""; };
    const field = (name, label, value, attrs) => `<label>${esc(this.tr(label))}<input type="number" ${attrs} data-field="many-${name}" value="${value}"></label>`;
    let fields = "";
    if (type === "wall") {
      fields = `<div class="pair">${field("thickness", "thickness_cm", common((w) => metresToCm(w.thickness)), `min="0" max="${metresToCm(this._maxWall)}" step="0.5"`)}<span class="grow"></span></div>
        ${this._togetherRow(objs.every((w) => w.moves_with && w.moves_with === objs[0].moves_with))}`;
    } else if (kind?.wall && !kind.fixed && this._hasScale()) {
      const roofs = objs.every((o) => o.roof), width = (o) => (o.roof ? metresToCm(o.roof.width) : o.line ? this._toCm(dist(...o.line)) : "");
      fields = `<div class="pair">${field("width", "width_cm", common(width), 'min="1" step="1"')}${roofs ? field("height", "height_cm", common((o) => metresToCm(o.roof.height)), 'min="1" step="1"') : '<span class="grow"></span>'}</div>`;
    }
    if (type === "opening") fields += `<div class="pair">${DELAYS.map((name) => field(name, `${name}_s`, common((o) => o[name]), `min="0" max="${this._maxDelay}" step="5"`)).join("")}</div>`;
    return `<div class="head"><h2>${esc(this.tr("picked_many", { n: objs.length }))}</h2></div>${fields}${this._deleteButton("many")}`;
  }

  // Give a wall object a size: it is locked, the other locked one holds, and
  // what is free follows. False where it does not fit.
  _setSize(m, sel, name, cm) {
    const o = this._objectOf(m, sel);
    if (!o?.line) return false;
    const locked = [...(o.locked || []).filter((n) => n !== name), name].slice(-this._maxLocks);
    const line = this._placeBySizes(o.line, { ...this._sizesByName(o.line, m, o.area_id), [name]: cm }, locked, m, o.area_id);
    // Typed over a neighbour it may not lie on: not taken, as when dragged.
    if (!line || (this._clashes(m, sel, line) && !this._clashes(m, sel, o.line))) return false;
    o.line = line;
    this._lockSize(o, name);
    return true;
  }

  // Walls as thick as typed: measured, so the backend settles where they grow
  // to - inwards from a facade, away from a measured room.
  _setThickness(ids, value) {
    const cm = parseNumber(value), thickness = cmToMetres(cm);
    if (!(cm >= 0) || thickness > this._maxWall) { this._refuseInput(); return; }
    this._lastThickness = thickness;
    const orig = clone(this._model), walls = ids.map((id) => orig.walls.find((w) => w.id === id));
    // Beside a stair a wall grows away from it: its face at the stair stays.
    // It moves by no more than it grows on each side.
    const stair = (wall, model) => {
      const grow = (this._wallWidth({ thickness }) - this._wallWidth(wall)) / 2, n = normal(...wall.line);
      return { grow, n, into: grow > 0 ? this._stairCatch(this._wallBody({ ...wall, thickness }), n, model, 0) : 0 };
    };
    const set = (m, id) => Object.assign(m.walls.find((w) => w.id === id), { thickness, measured: true });
    if (planScale(orig.plan) && walls.every((w) => this._acrossAxis(w) != null)) {
      const held = walls.flatMap((w) => { const { n, into } = stair(w, orig); return into ? [{ wall: w.id, side: -Math.sign(into) * Math.sign(n[this._acrossAxis(w)]) || 1 }] : []; });
      this._change((m) => { for (const id of ids) set(m, id); }, { settle: orig, held });
      return;
    }
    this._change((m) => {
      for (const id of ids) {
        const was = clone(m), wall = was.walls.find((w) => w.id === id), { grow, n, into } = stair(wall, was);
        const away = Math.sign(into) * Math.min(Math.abs(into), grow);
        set(m, id);
        // A wall on its face keeps that face where it is.
        if (!away || wall.ref) continue;
        this._moveWalls(m, was, [id], new Map(wall.line.map((q) => [pointKey(q), [q[0] + n[0] * away, q[1] + n[1] * away]])));
      }
    });
  }

  // A delay as typed: whole seconds within its limits, nothing is none.
  _delayOf(value) { return Math.max(0, Math.min(this._maxDelay, parseInt(value, 10) || 0)); }

  // Gives a roof window a width or height in cm; false where it cannot be.
  _setSkylight(o, name, cm) {
    const metres = cmToMetres(cm);
    if (!(metres > 0 && metres <= this._maxSkylight)) return false;
    o.roof[name] = metres;
    return true;
  }

  // A value typed for several at once.
  _applyMany(name, value) {
    const sels = this._picks;
    if (name === "thickness") { this._setThickness(sels.map((s) => s.id), value); return; }
    const n = parseNumber(value);
    const sized = name === "width" || name === "height";
    if (!(sized ? n > 0 : n >= 0)) { this._refuseInput(); return; }
    this._change((m) => sels.every((sel) => {
      const o = this._objectOf(m, sel);
      if (sized && o.roof) return this._setSkylight(o, name, n);
      if (!sized) { o[name] = this._delayOf(value); return true; }
      return this._setSize(m, sel, name, n);
    }));
  }

  _renderEditDetails(model) {
    if (this._many) return this._renderMany(model);
    const sel = this._selected;
    if (sel?.type === "mesh") {
      const node = this._renderMeshNode(sel.id);
      if (node) return node;
    }
    if (sel?.type === "radio") {
      const radio = this._objectOf(model, sel);
      if (radio) return this._renderRadio(radio);
    }
    const traced = this._tracedWall();
    if (traced) {
      const floors = (this._draft || this._house).floors;
      return `<div class="head"><h2>${esc(this.tr("wall"))}</h2><span class="sub">${esc(this._floorName(traced.trace, floors.findIndex((f) => f.id === traced.trace.id)))}</span></div>
        <button class="text" data-action="take-over-wall"><ha-icon icon="${ICON.wall}"></ha-icon>${esc(this.tr("take_over_wall"))}</button>`;
    }
    // Choices as data; choice() decides how they are offered.
    // Rooms take the areas of their floor; doors, windows and radiators any
    // area, so a stair door can join rooms on two floors.
    const areaOptions = (current, areas = Object.values(this._hass.areas || {})) => [{ value: "", label: this.tr("no_area") },
      ...areas.map((a) => ({ value: a.area_id, label: this._areaName(a.area_id), note: this._unitNote(a.area_id) }))
        .sort((a, b) => a.label.localeCompare(b.label) || a.note.localeCompare(b.note))];
    // What a room can be: an area of its floor, or one that is on the plan
    // already, which gets a further part.
    const roomAreas = () => {
      const placed = new Set(this._whole(this._draft || this._house).rooms.map((r) => r.area_id)), own = this._floorAreas(model);
      return [...own, ...Object.values(this._hass.areas || {}).filter((a) => placed.has(a.area_id) && !own.includes(a))];
    };
    // A door's side may also be outside, where no room is.
    const doorSideOptions = (current) => { const [none, ...rest] = areaOptions(current); return [none, { value: this._outside, label: this.tr("outside") }, ...rest]; };
    const sensorOptions = (own, areas) => this._entityOptions(
      this._deviceChoices("contact", own), own.entity_id, areas, this.tr("no_sensor"), "contact");
    const choice = (field, options, current) => this._choice(field, options, current);
    const areaChoice = (field, options, current) => this._choice(field, options, current, { makes: "area" });

    const unitChoice = (field, options, current) => this._choice(field, options, current, { makes: "unit" });

    if (sel?.type === "unit") {
      const unit = this._units.find((u) => u.label_id === sel.id);
      if (unit) {
        return `<div class="head"><h2>${esc(unit.name)}</h2></div>
          ${this._switchRow({ action: "unit-cold", on: unit.cold, label: this.tr("cold_unit"), icon: ICON.cold_room, muted: !unit.cold })}
          ${this._handInColdField(unit)}
          ${this._deleteButton("unit")}`;
      }
    }
    if (sel?.type === "anchor" && model.anchor) {
      return `<div class="head"><h2>${esc(this.tr("anchor"))}</h2></div>${this._deleteButton("anchor")}`;
    }
    if (sel?.type === "stair_below") {
      const stair = this._stairFromBelow(sel.id, model);
      if (stair) {
        return `<div class="head"><h2>${esc(this.tr("stair"))}</h2></div>
          <div class="sub">${esc(this.tr("from_floor", { floor: this._floorName(this._floorNext(-1), (this._draft || this._house).floors.indexOf(this._floorNext(-1))) }))}</div>
          ${this._hasScale() ? `<label>${esc(this.tr("length_cm"))}<input type="number" min="1" step="1" data-field="stair-length" value="${this._toCm(pathLength(stair.line))}"></label>` : ""}
          ${this._deleteButton("stair")}`;
      }
    }
    if (sel?.type === "dimension") {
      const dim = this._objectOf(model, sel);
      if (dim) {
        return `<div class="head"><h2>${esc(this.tr("dimension"))}</h2></div>
          <label>${esc(this.tr("measured_cm"))}<input type="number" min="0.5" step="0.5" data-field="dimension-metres" value="${Math.round(dim.metres * 1000) / 10}"></label>
          ${this._deleteButton("dimension")}`;
      }
    }
    if (sel?.type === "block") {
      const block = this._objectOf(model, sel);
      if (block) {
        const [x0, y0, x1, y1] = bbox(block.corners);
        return `<div class="head"><h2>${esc(this.tr("block"))}</h2></div>
          ${this._hasScale() ? `<div class="pair"><label>${esc(this.tr("width_cm"))}<input type="number" min="1" step="1" data-field="block-width" value="${this._toCm(x1 - x0)}"></label>
          <label>${esc(this.tr("depth_cm"))}<input type="number" min="1" step="1" data-field="block-depth" value="${this._toCm(y1 - y0)}"></label></div>` : ""}
          ${this._deleteButton("block")}`;
      }
    }
    if (sel?.type === "stair") {
      const stair = this._objectOf(model, sel);
      if (stair) {
        return `<div class="head"><h2>${esc(this.tr("stair"))}</h2></div>
          ${this._stairSizes(stair)}
          <label>${esc(this.tr("stair_course"))}${choice("stair-turn", ["straight", "left", "right"].map((value) => ({ value, label: this.tr(`stair_${value}`) })), this._stairWay(stair))}</label>
          ${cleanPath(stair.line).length > 2 ? this._toggle("stair-corner", this.tr("stair_corner"), ["landing", "steps"].map((value) => ({ value, label: this.tr(`corner_${value}`) })), stair.winding ? "steps" : "landing") : ""}
          <button class="text" data-action="stair-flip"><ha-icon icon="${ICON.swap}"></ha-icon>${esc(this.tr("stair_flip"))}</button>
          <label>${esc(this.tr("stair_room_below"))}${areaChoice("stair-room", [{ value: "", label: this.tr("no_room") }, ...areaOptions(stair.room_below || "", roomAreas()).slice(1)], stair.room_below || "")}</label>
          ${this._deleteButton("stair")}`;
      }
    }
    if (sel?.type === "wall") {
      const wall = this._objectOf(model, sel);
      if (wall) {
        return `<div class="head"><h2>${esc(this.tr(this._slopeOver(wall, model) ? "knee_wall" : "wall"))}</h2></div>
          <div class="pair"><label>${esc(this.tr("thickness_cm"))}<span class="inline"><input type="number" min="0" max="${metresToCm(this._maxWall)}" step="0.5" data-field="wall-thickness" value="${metresToCm(wall.thickness)}">${this._measuredButton("thickness-measured", this._thicknessState(wall))}</span></label>
          ${this._hasScale() ? `<label>${esc(this.tr("length_cm"))}<input type="number" min="1" step="1" data-field="wall-length" value="${this._toCm(dist(...wall.line))}"></label>` : ""}</div>
          ${this._switchRow({ action: "wall-joined", on: !this._isLoose(wall.id), label: this.tr("wall_joined"), icon: ICON.joined, muted: this._isLoose(wall.id) })}
          ${this._togetherWith(wall, model).length ? this._togetherRow(true) : ""}
          ${this._switchRow({ action: "wall-permeable", on: !!wall.permeable, label: this.tr("wall_permeable"), icon: ICON.permeable, muted: !wall.permeable })}
          ${this._slopeFields(wall)}
          ${this._deleteButton("wall")}`;
      }
    }
    if (sel?.type === "room" || sel?.type === "shape" || sel?.type === "face") {
      const room = this._objectOf(model, sel), area = room ? this._roomArea(room, model) : null, living = room ? this._livingArea(room, model) : null;
      return `<div class="head"><h2>${esc(this.tr("room"))}</h2></div>
        <label>${esc(this.tr("area"))}${areaChoice("room-area", areaOptions(room?.area_id || "", roomAreas()), room?.area_id || "")}</label>
        ${room && this._hass.areas?.[room.area_id] ? `<label>${esc(this.tr("unit"))}${unitChoice("room-unit", [{ value: "", label: this.tr("no_unit") }, ...this._units.map((u) => ({ value: u.label_id, label: u.name }))], this._unitsOf(room.area_id)[0]?.label_id || "")}</label>` : ""}
        ${area != null ? `<div class="stats"><div><span class="sub">${esc(this.tr("floor_area"))}</span><span class="big">${this._num(area)} m²</span></div>${living != null ? `<div><span class="sub">${esc(this.tr("living_area"))}</span><span class="big">${this._num(living)} m²</span></div>` : ""}</div>` : ""}
        ${room ? this._switchRow({ action: "room-cold", on: !!room.cold, label: this.tr("cold_room"), icon: ICON.cold_room, muted: !room.cold }) : ""}
        ${room && !this._unitsOf(room.area_id).length ? this._handInColdField(room) : ""}
        ${room ? this._roomEntityFields(room, choice) : ""}
        ${room ? `${this._deleteButton(sel.type)}` : ""}`;
    }
    if (sel?.type === "door") {
      const door = this._objectOf(model, sel);
      if (door) {
        return `<div class="head"><h2>${esc(this.tr("door"))}</h2></div>
          <label>${esc(this.tr("between"))}${areaChoice("door-a", doorSideOptions(door.areas[0]), door.areas[0])}</label>
          <label>&nbsp;${areaChoice("door-b", doorSideOptions(door.areas[1]), door.areas[1])}</label>
          ${this._segmentFields(door, model)}
          ${this._switchRow({ action: "door-passage", on: !!door.passage, label: this.tr("door_passage"), icon: ICON.passage, muted: !door.passage })}
          ${door.passage ? "" : `${this._swingFields(door, model)}
          <label>${esc(this.tr("sensor"))}${choice("door-sensor", sensorOptions(door, door.areas), door.entity_id || "")}</label>`}
          ${this._deleteButton(sel.type)}`;
      }
    }
    if (sel?.type === "opening") {
      const opening = this._objectOf(model, sel);
      if (opening) {
        // A roof window's room is the one it lies over, where there is one.
        const { roof } = opening, size = (name) => `<label>${esc(this.tr(`${name}_cm`))}<input type="number" min="1" step="1" data-field="skylight-${name}" value="${metresToCm(roof[name])}"></label>`;
        const over = roof && !model.plan.svg && this._sideAt(roof.point, model), placed = !!over && over !== this._outside;
        return `<div class="head"><h2>${esc(this.tr(roof ? "tool_skylight" : "opening"))}</h2>${placed ? `<span class="sub">${this._areaText(opening.area_id)}</span>` : ""}</div>
          ${placed ? "" : `<label>${esc(this.tr("area"))}${areaChoice("opening-area", areaOptions(opening.area_id), opening.area_id)}</label>`}
          ${roof ? `<div class="pair">${size("width")}${size("height")}</div>` : this._segmentFields(opening, model)}
          ${this._switchRow({ action: "opening-fixed", on: !!opening.fixed, label: this.tr("window_fixed"), icon: ICON.fixed, muted: !opening.fixed })}
          ${opening.fixed ? "" : `<label>${esc(this.tr("sensor"))}${choice("opening-sensor", sensorOptions(opening, [opening.area_id]), opening.entity_id || "")}</label>
          <div class="pair">${DELAYS.map((name) => `<label>${esc(this.tr(`${name}_s`))}<input type="number" min="0" max="${this._maxDelay}" step="5" data-field="opening-${name}" value="${opening[name]}"></label>`).join("")}</div>`}
          ${COVERS.map((name) => `<label>${esc(this.tr(name))}${choice(`opening-${name}`, this._entityOptions(this._shades(), opening[name], [opening.area_id], this.tr("no_cover")), opening[name] || "")}</label>`).join("")}
          ${this._deleteButton(sel.type)}`;
      }
    }
    if (this._tool === "radio" && !sel) return this._renderPlacing();
    if (this._tool === "measure") {
      const metres = this._measureLine ? this._toMetres(dist(...this._measureLine)) : null;
      return `<div class="head"><h2>${esc(this.tr("tool_measure"))}</h2></div>
        ${this._measureLine ? `<label>${esc(this.tr("measure_length"))}<input type="number" min="0.01" step="0.01" data-field="measure-length" value="${metres === null ? "" : metres.toFixed(2)}"></label>` : ""}`;
    }
    if (sel?.type === "radiator") {
      const radiator = this._objectOf(model, sel);
      if (radiator) {
        return `<div class="head"><h2>${esc(this.tr("radiator"))}</h2></div>
          <label>${esc(this.tr("area"))}${areaChoice("radiator-area", areaOptions(radiator.area_id), radiator.area_id)}</label>
          ${this._segmentFields(radiator, model)}
          <label>${esc(this.tr("thermostat"))}${choice("radiator-entity", this._entityOptions(this._deviceChoices("thermostat", radiator), radiator.entity_id, [radiator.area_id], this.tr("no_thermostat"), "thermostat"), radiator.entity_id || "")}</label>
          ${this._windowSwitchField(radiator, choice)}
          ${this._deleteButton(sel.type)}`;
      }
    }
    if (sel?.type === "room_thermostat") {
      const thermostat = this._objectOf(model, sel);
      if (thermostat) {
        return `<div class="head"><h2>${esc(this.tr("room_thermostat"))}</h2></div>
          <label>${esc(this.tr("area"))}${areaChoice("room_thermostat-area", areaOptions(thermostat.area_id), thermostat.area_id)}</label>
          ${this._segmentFields(thermostat, model)}
          <label>${esc(this.tr("device"))}${choice("room_thermostat-entity", this._entityOptions(this._deviceChoices("thermostat", thermostat), thermostat.entity_id, [thermostat.area_id], this.tr("no_device"), "thermostat"), thermostat.entity_id || "")}</label>
          ${this._windowSwitchField(thermostat, choice)}
          ${this._deleteButton(sel.type)}`;
      }
    }
    const placed = new Set(this._whole(this._draft).rooms.map((r) => r.area_id));
    const unplaced = this._floorAreas(model).filter((a) => !placed.has(a.area_id));
    // One field adds a unit: a new one by its name, or a label there is.
    const labels = this._freeLabels.map(([value, label]) => ({ value, label }));
    const units = `<h3>${esc(this.tr("units"))}</h3>
      ${this._units.map((u) => this._unitRow(u, u.cold ? "cold" : null)).join("")}
      <div class="add-unit">${this._choice("unit-add", labels, "", { makes: "unit", hint: this.tr("unit_new") })}</div>`;
    return `${this._floorFields(model)}${units}${unplaced.length ? `<h3>${esc(this.tr("unplaced"))}</h3><div class="names">${unplaced.map((a) => `<span>${this._areaText(a.area_id)}</span>`).join("")}</div>` : ""}
      ${model.plan.svg ? `<button class="text danger" data-action="remove-import"><ha-icon icon="${ICON.delete}"></ha-icon>${esc(this.tr("remove_import"))}</button>` : ""}`;
  }

  // The areas a floor offers: those of its Home Assistant floor and those on
  // no floor; every area while it is bound to none.
  _floorAreas(floor) {
    const areas = Object.values(this._hass.areas || {});
    return floor.floor_id ? areas.filter((a) => !a.floor_id || a.floor_id === floor.floor_id) : areas;
  }

  // Whether the panel opens with this floor. Only a plan without its Home
  // Assistant floor can go; the others are the floors Home Assistant has.
  _floorFields(floor) {
    if (!this._hasFloors) return "";
    const on = this._draft.favorite_floor === floor.id;
    const favorite = this._switchRow({ action: "floor-favorite", on, label: this.tr("floor_favorite"), icon: on ? ICON.favorite : ICON.no_favorite, muted: !on });
    if (this._hass.floors?.[floor.floor_id]) return favorite;
    return `${favorite}<button class="text danger" data-action="delete-floor"><ha-icon icon="${ICON.delete}"></ha-icon>${esc(this.tr("delete_floor"))}</button>`;
  }

  // --- editing --------------------------------------------------------------

  // `mutate` gets the floor shown and the whole draft house.
  // `opts.settle`: the floor before an edit of a measured size, which the
  // backend then settles; such an edit may change what was measured.
  // `opts.split`: a wall cut in two, which moves nothing.
  _change(mutate, opts = {}) {
    const before = clone(this._draft);
    const floorBefore = this._floorOf(before);
    // What cannot be done does not happen.
    if (mutate(this._model, this._draft) === false) {
      this._draft = before;
      this._refuseInput();
      return;
    }
    if (this._model.id === floorBefore.id && !this._keepKnees(floorBefore, this._model)) {
      this._draft = before;
      this._refuseInput(this.tr("knee_too_low"));
      return;
    }
    for (const f of this._draft.floors) this._pairStairRooms(f, before.floors.find((x) => x.id === f.id));
    this._shareSettings(before);
    this._reside(this._draft);
    this._pickOnly(this._model, floorBefore);
    // A wall left alone has nothing to move with.
    for (const w of this._model.walls || []) if (w.moves_with && !this._togetherWith(w, this._model).length) w.moves_with = null;
    // A measured size goes with its walls, as a door does.
    const walls = new Set((this._model.walls || []).map((w) => w.id));
    if (this._model.dimensions) this._model.dimensions = this._model.dimensions.filter((d) => d.faces.every((f) => walls.has(f.wall)));
    if (!opts.settle && this._model.id === floorBefore.id && !this._togetherHolds(floorBefore, this._model)) {
      this._draft = before;
      this._refuseInput(this.tr("together_locked"));
      return;
    }
    // Locked and measured sizes hold through every change; one that cannot
    // keep them does not happen. An edit of a measured size is settled by
    // the backend instead, which keeps the others.
    const same = this._model.id === floorBefore.id;
    if (same && ((!opts.split && !this._keepLocks(floorBefore, this._model)) || (!opts.settle && !this._measuresHold(floorBefore, this._model)))) {
      this._draft = before;
      this._toast(this.tr("size_locked"));
      this._render();
      return;
    }
    // Nor does a wall go into a stair; a settled edit keeps clear of it there.
    if (!opts.settle && this._model.id === floorBefore.id && !this._stairsClear(floorBefore, this._model, opts.split)) {
      this._draft = before;
      this._toast(this.tr("stair_in_way"));
      this._render();
      return;
    }
    this._undo.push(before);
    if (this._undo.length > 100) this._undo.shift();
    this._redo = [];
    this._render();
    this._settle(opts.settle || null, opts.held || []);
    this._autosave();
  }

  // Undo (from the undo stack onto redo) or redo (the other way round).
  _step(from, to) {
    if (!this._draft || !from.length) return;
    const before = this._draft;
    const kept = clone(before);
    to.push(kept);
    (this._chains ||= new WeakMap()).set(kept, this._chain);
    this._draft = from.pop();
    // A wall being drawn goes back to the corner it was at before.
    this._chain = (this._chain && this._chains.get(this._draft)) || null;
    this._hover = null;
    // What changed is shown, on whatever floor it is.
    const changed = this._draft.floors.filter((f) => JSON.stringify(f) !== JSON.stringify(before.floors.find((x) => x.id === f.id)));
    if (changed.length && !changed.some((f) => f.id === this._model.id)) this._floor = changed[0].id;
    // The favorite is set on the floor it was, or now is.
    const { favorite_floor: now } = this._draft, { favorite_floor: then } = before;
    if (now !== then && this._draft.floors.some((f) => f.id === (now || then))) this._floor = now || then;
    this._keepFloor();
    this._picks = this._picks.filter((sel) => this._stillThere(this._model, sel));
    this._render();
    this._settle();
    this._autosave();
  }

  // What is drawn or set but not stored, one entry for each object. The
  // backend tidies what it stores, so it is held against what was sent.
  get _open() {
    const draft = this._draft || this._left;
    if (!draft) return [];
    const base = this._storedDraft || this._house, key = JSON.stringify(draft);
    if (this._openFor?.base === base && this._openFor.key === key) return this._openFor.list;
    const list = this._changesFrom(base, draft);
    this._openFor = { base, key, list };
    return list;
  }

  // What does not store by itself: all that is open once storing failed or
  // takes long, or the editor was left meanwhile; else what still lacks its
  // room or device.
  get _stuck() {
    const open = this._open;
    if (!open.length || this._failed || this._slow || !this._draft) return open;
    const waiting = new Set(this._storable(this._draft || this._left).waiting.map((w) => `${w.floor}|${w.type}|${w.id}`));
    return open.filter(({ type, floor, o }) => floor && waiting.has(`${floor.id}|${type}|${o[KINDS[type]?.id]}`));
  }

  _changesFrom(base, draft) {
    const list = [], pair = (type, floor, was, is) => {
      if (!alike(was, is)) list.push({ type, floor, o: is || was, state: !was ? "new" : is ? "changed" : "gone" });
    };
    // Pairs by id. A room can be drawn in several parts under one: those
    // that are as they were go together first.
    const both = (a, b, of) => [...new Set([...a, ...b].map(of))].flatMap((id) => {
      const [x, y] = [a, b].map((all) => all.filter((o) => of(o) === id));
      if (x.length < 2 && y.length < 2) return [[x[0], y[0]]];
      const rest = x.filter((o) => { const k = y.findIndex((q) => alike(o, q)); if (k >= 0) y.splice(k, 1); return k < 0; });
      return (rest.length > y.length ? rest : y).map((_, k) => [rest[k], y[k]]);
    });
    for (const [was, is] of both(base.floors, draft.floors, (f) => f.id)) {
      const floor = is || was;
      // A floor nothing was ever drawn on is no change.
      if ((!was || !is) && !isDrawn(floor)) continue;
      if (!is) { list.push({ type: "floor", floor, o: floor, state: "gone" }); continue; }
      for (const [type, { list: name, id }] of Object.entries(KINDS)) {
        for (const [x, y] of both(was?.[name] || [], is[name] || [], (o) => o[id])) pair(type, floor, x, y);
      }
      if (was) pair("plan", floor, was.plan, is.plan);
      pair("anchor", floor, was?.anchor, is.anchor);
    }
    for (const [x, y] of both(base.units || [], draft.units || [], (u) => u.label_id)) pair("unit", null, x, y);
    const named = (h) => h.floors.find((f) => f.id === h.favorite_floor);
    if ((base.favorite_floor ?? null) !== (draft.favorite_floor ?? null)) list.push({ type: "floor_favorite", floor: named(draft) || named(base) || null, o: {}, state: draft.favorite_floor ? "changed" : "gone" });
    return list;
  }

  // What is not stored, each with what became of it; a press goes to it.
  _renderOpen() {
    const stuck = this._stuck;
    if (!stuck.length) return "";
    const shown = this._model.id, floors = this._draft.floors, id = (type, o) => (type === "unit" ? o.label_id : o[KINDS[type]?.id]);
    const rows = stuck.map(({ type, floor, o, state }) => {
      const { name, rooms } = this._wordsOf(type, o, floor), kind = type === "floor" ? this.tr("plan") : this.tr(type);
      const where = floor && (floor.id !== shown || !KINDS[type]) ? this._floorName(floor, floors.indexOf(floor)) : "";
      const said = name || rooms, sub = [said && !name.startsWith(esc(kind)) ? esc(kind) : "", name ? rooms : "", esc(where)].filter(Boolean).join(" · ");
      const goes = state !== "gone" && (KINDS[type] || type === "unit"), tag = goes ? "button" : "div";
      return `<${tag} class="row" ${goes ? `data-action="select" data-type="${type}" data-id="${esc(id(type, o))}" ${type === "room" ? `data-part="${esc(partKey(o))}"` : ""} ${floor ? `data-floor="${esc(floor.id)}"` : ""}` : ""}><ha-icon icon="${ICON[type] || ICON.edit}" class="muted"></ha-icon>
        <span class="grow"><span class="strong">${said || esc(kind)}</span>${sub ? `<span class="sub">${sub}</span>` : ""}</span><span class="chip off">${esc(this.tr(`unsaved_${state}`))}</span></${tag}>`;
    });
    return `<div class="open"><h3>${esc(this.tr("unsaved"))} · ${rows.length}</h3><div class="open-rows">${rows.join("")}</div></div>`;
  }

  // What an object is called: by its device or size, and by its rooms. As
  // HTML. `floor` is the one it is drawn on.
  _wordsOf(type, o, floor = this._model) {
    if (type === "unit") return { name: esc(this._labels?.get(o.label_id) || ""), rooms: "", areas: [] };
    const areas = (type === "room" ? [o?.area_id] : o?.areas || [o?.area_id]).filter(Boolean);
    const metres = type === "wall" ? dist(...o.line) / (planScale(floor.plan) || Infinity) : type === "dimension" ? o.metres : null;
    const name = o?.entity_id ? this._entityName(o.entity_id) : o?.node ? this._nodeName(o.node) : metres ? `${this.tr(type)} ${metres.toLocaleString(this._hass.locale?.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m` : "";
    return { name: esc(name), rooms: areas.map((a) => this._areaText(a)).join(" – "), areas };
  }

  // What on a floor lacks its room or device, or names an area that Home
  // Assistant does not have.
  _lacking(floor) {
    const known = (a) => !!a && (a === this._outside || !!this._hass.areas?.[a]);
    return [
      ...floor.rooms.filter((r) => !known(r.area_id)).map((r) => ({ type: "room", id: r.area_id })),
      ...Object.entries(NEEDED).flatMap(([list, field]) => (floor[list] || [])
        .filter((o) => (field === "node" ? !o.node : ![o[field]].flat().every(known)))
        .map((o) => ({ type: Object.keys(KINDS).find((k) => KINDS[k].list === list), id: o.id }))),
    ];
  }

  // The draft as it can be stored, and what of it cannot yet: an object that
  // lacks something. One stored before keeps what it had there; a new one
  // waits in the editor. A room whose area is gone from Home Assistant stays
  // as it is stored, and so does what lies in it.
  _storable(draft) {
    const house = clone(draft), waiting = [];
    for (const floor of house.floors) {
      const saved = this._house.floors.find((f) => f.id === floor.id);
      const kept = (a) => !!a && (a === this._outside || !!this._hass.areas?.[a] || !!saved?.rooms.some((r) => r.area_id === a));
      for (const { type, id } of this._lacking(floor)) {
        const { list, id: key } = KINDS[type], field = NEEDED[list], o = floor[list].find((x) => x[key] === id);
        if (field === "node" ? false : [o[field || key]].flat().every(kept)) continue;
        waiting.push({ floor: floor.id, type, id });
        const was = field && saved?.[list]?.find((x) => x[key] === id);
        if (was) o[field] = clone(was[field]);
        else floor[list] = floor[list].filter((x) => x !== o);
      }
    }
    return { house, waiting };
  }

  // Everything stores by itself, after every change, undo included: the
  // draft as it stands when its turn comes, a drag under way left out. One
  // store waits at most, for it takes along all that changed until then.
  _autosave() {
    this._tries = 0;
    this._autosaveOnce();
  }

  _autosaveOnce() {
    if (this._keeping) return;
    this._keeping = true;
    clearTimeout(this._again);
    this._write(async () => {
      const slow = setTimeout(() => { this._slow = true; this._render(); }, SLOW_AFTER);
      try {
        await this._autosaveNow();
      } finally {
        clearTimeout(slow);
        this._slow = false;
      }
    });
  }

  async _autosaveNow() {

    // A floor still being settled is stored as settled.
    if (this._settling) await this._settling.catch(() => {});
    this._keeping = false;
    const draft = this._gesture?.house || this._draft || this._left;
    if (!draft) return;
    const { house } = this._storable(draft), sent = clone(house);
    try {
      if (this._unconfirmed || this._changesFrom(this._storedDraft || this._house, house).length) {
        // Changed elsewhere since, this plan would undo that.
        const there = this._unconfirmed ? null : await this._askStore({ type: `${this._domain}/get` });
        if (there && asStored(there) !== this._known) {
          this._takeOver(there);
          this._toast(this.tr("changed_elsewhere"));
          return;
        }
        await this._store(house);
        this._storedDraft = sent;
      }
      this._failed = false;
    } catch (err) {
      console.error(`${this._domain}: plan not stored`, err);
      this._tries += 1;
      const again = this._tries <= KEEP_TRIES;
      if (!this._failed || !again) this._toast(this.tr("save_failed", { reason: this._reason(err) }));
      this._failed = true;
      if (again) this._again = setTimeout(() => { if (this.isConnected) this._autosaveOnce(); }, KEEP_PAUSE);
    }
    if (this._left && !this._keeping && !this._unconfirmed && !this._open.length) this._left = null;
  }

  // Leave the editor. What is just being stored gets a moment, so that the
  // plan does not show what was before; what cannot be stored yet is told of
  // and is there again when editing goes on.
  async _leave() {
    this._autosave();
    await Promise.race([this._writing, new Promise((done) => setTimeout(done, LEAVE_WITHIN))]);
    if (!this._draft) return;
    // Sizes not settled by now are not: such an edit does not happen.
    if (this._settling) this._unsettled();
    this._left = this._draft;
    this._draft = null; this._chain = null; this._hover = null;
    this.__held = null;
    this._settled = null;
    this._selected = this._stillThere(this._floorOf(this._house), this._selected);
    const told = this._failed || this._storable(this._left).waiting.length, stuck = this._stuck;
    // A store under way may still bring what was taken back meanwhile.
    if (!stuck.length && !this._storing && !this._unconfirmed) this._left = null;
    if (told && stuck.length) {
      const what = [...new Set(stuck.map(({ type }) => this.tr(type === "floor" ? "plan" : type)))].join(", ");
      this._toast(this.tr("save_failed", { reason: what }), { text: this.tr("edit"), action: () => this._resume() });
    }
    this._render();
  }

  // Edit on where something is not stored yet, its field open.
  _resume() {
    if (this._editing) return;
    this._beginEdit();
    const at = this._stuck.find(({ type, floor, state }) => floor && KINDS[type] && state !== "gone");
    if (at) {
      this._floor = at.floor.id;
      this._selected = { type: at.type, id: at.o[KINDS[at.type].id] };
      this._tool = "select";
      this._showCard();
    }
    this._render();
    this._settle();
    if (at) this.shadowRoot.querySelector(".details select, .details input.choice")?.focus();
  }

  // Store a house and read it back: it counts as stored only when the
  // backend has everything that was sent. Throws otherwise.
  async _store(house) {
    // Whether it calculates is switched elsewhere, not by a drawing.
    house.enabled = this._result?.enabled ?? house.enabled;
    // Without an answer it may be stored there or not.
    this._unconfirmed = true;
    await this._askStore({ type: `${this._domain}/save`, house });
    const stored = await this._askStore({ type: `${this._domain}/get` });
    this._known = asStored(stored);
    if (!this._arrived(stored, house)) throw new Error(this.tr("not_confirmed"));
    this._unconfirmed = false;
    this._house = this._withHaFloors(stored);
    this._storedDraft = null;
  }

  // Ask the backend. An answer that never comes is a failure like any other:
  // what waits for it, such as leaving the editor, must not wait forever.
  _ask(msg) {
    let timer;
    const late = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(this.tr("no_answer"))), ANSWER_WITHIN); });
    return Promise.race([this._hass.callWS(msg), late]).finally(() => clearTimeout(timer));
  }

  // Ask the backend, again while it is just being set up - a new room does
  // that - or the connection is gone.
  async _askStore(msg) {
    for (let tries = 1; ; tries++) {
      try {
        return await this._ask(msg);
      } catch (err) {
        // A call under way when the connection goes wraps its error.
        const code = err?.error?.code ?? err?.code ?? err;
        if (![ERR_NOT_LOADED, ERR_CONNECTION_LOST].includes(code) || tries >= STORE_TRIES) throw err;
        await new Promise((done) => setTimeout(done, STORE_PAUSE));
      }
    }
  }

  // Has `stored` all that `sent` has, each with its room, device and
  // settings? Where things lie the backend tidies. Walls that go on in each
  // other become one there: such a wall is held by the one it lies in.
  _arrived(stored, sent) {
    return (stored.favorite_floor ?? null) === (sent.favorite_floor ?? null) && sent.floors.every((floor) => {
      const there = stored.floors.find((f) => f.id === floor.id);
      if (!there) return !isDrawn(floor);
      const within = (o) => there.walls.some((w) => o.line.every((q) => dist(q, project(q, ...w.line)) < planUnit(floor)));
      return Object.values(KINDS).every(({ list, id }) => (floor[list] || []).every((o) => {
        const got = (there[list] || []).find((x) => x[id] === o[id]);
        if (!got) return list === "walls" && within(o);
        return KEPT.every((field) => o[field] === undefined || JSON.stringify(o[field]) === JSON.stringify(got[field]));
      }));
    });
  }

  // Every store of the house, one after the other: each builds what it
  // sends when its turn comes, so none sends a house another has replaced.
  _write(job) {
    this._storing = (this._storing || 0) + 1;
    const run = () => Promise.resolve(job()).finally(() => { this._storing -= 1; this._render(); });
    this._writing = (this._writing || Promise.resolve()).then(run, run);
    this._render();
    return this._writing;
  }

  _point(e) {
    const ctm = this._svg.getScreenCTM();
    if (!ctm) return [0, 0];
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return [p.x, p.y];
  }

  // A wall's end near p, else the nearest spot on a wall, else the grid:
  // walls meet where they touch. `skip` is a corner being dragged, which
  // must not catch itself.
  // How near something has to come to catch onto a wall.
  get _snapReach() { return (SNAP / 100) * planUnit(this._model) * 10; }

  _snap(p, skip = null) {
    const model = this._model;
    const tol = this._snapReach;
    const skipped = new Set(skip ? [skip] : []);
    // The floor's own corners, then its walls, and the traced floor last.
    const corner = this._cornerNear(p, skipped, model, [0]);
    if (corner) return [...corner];
    let best = null, bestD = tol;
    // Onto a wall at the grid step nearest p: a straight wall gets round sizes.
    const grid = this._onGrid(p);
    for (const w of model.walls || []) {
      if (skip && w.line.some((v) => pointKey(v) === skip)) continue;
      const q = project(p, ...w.line);
      const d = dist(p, q);
      if (d < bestD) { best = project(grid, ...w.line); bestD = d; }
    }
    if (best) return [...best];
    const traced = this._cornerNear(p, skipped, model, [1]);
    return traced ? [...traced] : grid;
  }

  // Move wall corners (old corner key -> new point). Every wall ending at a
  // moved corner follows; doors, windows and radiators on a wall that moved
  // stay where they were on it: carried along when the whole wall moves, at
  // A point square to `from`: straight across or straight down from it,
  // whichever way the pointer went further. It catches onto the line of a
  // wall end within reach - so walls line up - else onto the grid. `skip` is
  // a corner being dragged, which must not catch itself.
  _orthoPoint(from, raw, skip = new Set(), model = this._model) {
    const ax = Math.abs(raw[0] - from[0]) >= Math.abs(raw[1] - from[1]) ? 0 : 1;
    const q = [...from], dir = ax ? [0, 1] : [1, 0];
    const t = this._catchAlong(from, dir, raw[ax] - from[ax], (v) => skip.has(pointKey(v)) || pointKey(v) === pointKey(from), model);
    q[ax] = t != null ? from[ax] + t : this._gridSnap(raw[ax]);
    return q;
  }

  // The wall corner within reach of `p`, nearest first; corners whose key is
  // in `skip` are none. The floor's own corners come first: a corner there is
  // what a wall joins, the traced floor only guides where there is none.
  _cornerNear(p, skip, model = this._model, tiers = [0, 1]) {
    const targets = this._cornerTargets(model);
    for (const corners of tiers.map((i) => targets[i])) {
      let best = null, bestD = this._snapReach;
      for (const v of corners) {
        const d = dist(p, v);
        if (d < bestD && !skip.has(pointKey(v))) { best = v; bestD = d; }
      }
      if (best) return best;
    }
    return null;
  }

  // The wall corners a line catches onto, in turn: the floor's own, then
  // the traced floor's.
  _cornerTargets(model = this._model) {
    return [(model.walls || []).flatMap((w) => w.line), this._traceCorners()];
  }

  // How far from `origin` along the unit direction `dir` the line of the
  // corner nearest to `want` lies, within reach; null when none is. A corner
  // for which `exclude(corner, offset)` holds is no target.
  _catchAlong(origin, dir, want, exclude = () => false, model = this._model) {
    for (const corners of this._cornerTargets(model)) {
      let best = null, bestD = this._snapReach;
      for (const v of corners) {
        const t = (v[0] - origin[0]) * dir[0] + (v[1] - origin[1]) * dir[1];
        const dd = Math.abs(t - want);
        if (dd < bestD && !exclude(v, t)) { best = t; bestD = dd; }
      }
      if (best != null) return best;
    }
    return null;
  }

  // Where a wall moved by `want` along the unit direction `dir` from `origin`
  // goes: onto the line of a corner within reach, as walls catch when drawn;
  // else, running along an axis, onto the grid as drawn walls do; else by
  // grid steps.
  _moveAlong(origin, dir, want, exclude, model) {
    const t = this._catchAlong(origin, dir, want, exclude, model);
    if (t != null) return t;
    const k = Math.abs(dir[0]) > 1 - 1e-9 ? 0 : Math.abs(dir[1]) > 1 - 1e-9 ? 1 : -1;
    if (k < 0) return this._gridSnap(want);
    return (this._gridSnap(origin[k] + dir[k] * want) - origin[k]) * dir[k];
  }

  // The next corner of a wall being drawn from `from`: square to it, and
  // short of a stair in the way.
  _wallPoint(from, raw) {
    return this._stairEnd(from, this._orthoPoint(from, raw), this._newThickness(this._model), this._model);
  }

  // Corner moves (old corner key -> new point), with what else has to move
  // so that every wall keeps its angle: a wall whose end moves across it
  // moves across with it, whole; one whose end moves along it only gets
  // longer or shorter. `orig` is the floor before the moves; corners in
  // `fixed` stay where they are.
  // With `ends`, the walls that end somewhere on a wall that goes, go with it.
  _squareMoves(orig, moves, fixed = new Set(), ends = false) {
    const out = new Map(moves);
    const at = new Map();
    for (const w of orig.walls || []) for (const v of w.line) at.set(pointKey(v), v);
    const eps = planUnit(this._model) * 0.01;
    const queue = [...out.keys()];
    const go = (q, to) => { out.set(pointKey(q), to); queue.push(pointKey(q)); };
    while (queue.length || this._takeAlong(orig, out, fixed, go) || (ends && this._takeEnds(orig, out, fixed, go))) {
      const key = queue.shift();
      const from = at.get(key), to = out.get(key);
      if (!from) continue;
      const d = [to[0] - from[0], to[1] - from[1]];
      for (const w of orig.walls || []) {
        const [a, b] = w.line;
        const far = pointKey(a) === key ? b : pointKey(b) === key ? a : null;
        if (!far || out.has(pointKey(far)) || fixed.has(pointKey(far))) continue;
        const len = dist(a, b) || 1, u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        const along = d[0] * u[0] + d[1] * u[1];
        const across = [d[0] - u[0] * along, d[1] - u[1] * along];
        if (Math.hypot(...across) < eps) continue;
        go(far, [far[0] + across[0], far[1] + across[1]]);
      }
    }
    return out;
  }

  // The ends of walls on one that goes stay on it: each goes across it as far
  // as that one does there. True when that moved another corner.
  _takeEnds(orig, out, fixed, go) {
    const eps = planUnit(this._model) * 0.01;
    let took = false;
    for (const w of (orig.walls || []).filter((x) => !this._isLoose(x.id))) {
      for (const q of w.line) {
        if (out.has(pointKey(q)) || fixed.has(pointKey(q))) continue;
        const on = this._endsOn(q, w, orig);
        if (!on || this._isLoose(on.id)) continue;
        const [a, b] = on.line, len = dist(a, b) || 1, u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        const t = ((q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1]) / len;
        const [da, db] = [a, b].map((v) => { const to = out.get(pointKey(v)) || v; return [to[0] - v[0], to[1] - v[1]]; });
        const d = [da[0] + (db[0] - da[0]) * t, da[1] + (db[1] - da[1]) * t], along = d[0] * u[0] + d[1] * u[1];
        const across = [d[0] - u[0] * along, d[1] - u[1] * along];
        if (Math.hypot(...across) < eps) continue;
        go(q, [q[0] + across[0], q[1] + across[1]]);
        took = true;
      }
    }
    return took;
  }

  // Walls that move together: where one goes across itself, whole, the others
  // go as far. True when that moved another corner.
  _takeAlong(orig, out, fixed, go) {
    const eps = planUnit(this._model) * 0.01;
    let took = false;
    for (const w of (orig.walls || []).filter((x) => x.moves_with)) {
      const by = this._acrossBy(w, w.line.map((q) => out.get(pointKey(q)) || q));
      if (!by || Math.hypot(...by) < eps) continue;
      for (const o of this._togetherWith(w, orig)) {
        for (const q of o.line) {
          if (out.has(pointKey(q)) || fixed.has(pointKey(q))) continue;
          go(q, [q[0] + by[0], q[1] + by[1]]);
          took = true;
        }
      }
    }
    return took;
  }

  // How far a wall goes across itself when its ends come to lie at `line`;
  // null when it does not go whole.
  _acrossBy(wall, line) {
    const n = normal(...wall.line), [s, t] = line.map((q, i) => (q[0] - wall.line[i][0]) * n[0] + (q[1] - wall.line[i][1]) * n[1]);
    return Math.abs(s - t) < planUnit(this._model) * 0.01 ? [n[0] * s, n[1] * s] : null;
  }

  // The walls that move with this one.
  _togetherWith(wall, model) {
    return wall?.moves_with ? (model.walls || []).filter((w) => w.id !== wall.id && w.moves_with === wall.moves_with) : [];
  }

  // Do walls that move together still lie as far apart as `before`?
  _togetherHolds(before, model) {
    const now = new Map((model.walls || []).map((w) => [w.id, w]));
    return (before.walls || []).filter((w) => w.moves_with).every((w) => this._togetherWith(w, before).every((o) => {
      const w1 = now.get(w.id), o1 = now.get(o.id);
      if (!w1 || !o1 || w1.moves_with !== o1.moves_with || !w1.moves_with || !parallel(w.line, o.line)) return true;
      const n = normal(...w.line), off = (p, q) => (q.line[0][0] - p.line[0][0]) * n[0] + (q.line[0][1] - p.line[0][1]) * n[1];
      return Math.abs(off(w1, o1) - off(w, o)) <= this._touch;
    }));
  }

  // The wall that `wall` ends on at `p`, between that wall's own ends.
  _endsOn(p, wall, model) {
    return model.walls.find((w) => w !== wall && w.id !== wall.id && !parallel(w.line, wall.line)
      && !w.line.some((q) => pointKey(q) === pointKey(p)) && dist(p, project(p, ...w.line)) <= this._touch) || null;
  }

  // The walls `ids` and those that move together with them.
  _goingWith(ids, model) {
    return model.walls.filter((w) => ids.includes(w.id)).flatMap((w) => [w, ...this._togetherWith(w, model)]);
  }

  // Move the corners of the walls `ids` and of those that move together with
  // them: each with the walls joined to it or, loose from them, alone.
  _moveWalls(model, orig, ids, moves, fixed = new Set(), ends = false) {
    const going = this._goingWith(ids, orig);
    const loose = new Set(going.map((w) => w.id).filter((id) => this._isLoose(id)));
    if (!loose.size) { this._moveCorners(model, orig, this._squareMoves(orig, moves, fixed, ends)); return; }
    const all = new Map(moves);
    this._takeAlong(orig, all, fixed, (q, to) => all.set(pointKey(q), to));
    const rest = { ...orig, walls: orig.walls.filter((w) => !loose.has(w.id)) };
    const joined = going.filter((w) => !loose.has(w.id)).flatMap((w) => w.line.map(pointKey)).filter((key) => all.has(key));
    this._moveCorners(model, orig, this._squareMoves(rest, new Map(joined.map((key) => [key, all.get(key)])), fixed, ends), new Set(rest.walls.map((w) => w.id)));
    this._moveCorners(model, orig, all, loose);
  }

  // Walls whose ends move alone, apart from the walls joined to them. Editor
  // state only: it is not saved.
  get _loose() { return (this.__loose ||= new Set()); }
  _isLoose(id) { return this._loose.has(id); }

  // their distance from the end that stayed when one end moves. With `only`,
  // a set of ids, those walls move and the walls joined to them stay.
  // `keepAlong`: what hangs on a wall moved to one side keeps its place
  // along it, as when a wall turns to its outer face.
  _moveCorners(model, orig, moves, only = null, keepAlong = false) {
    const tol = planUnit(model) * 0.8;
    for (const w of model.walls || []) {
      if (only && !only.has(w.id)) continue;
      const before = (orig.walls || []).find((x) => x.id === w.id);
      if (!before) continue;
      const [a0, b0] = before.line;
      const a1 = moves.get(pointKey(a0)) || a0, b1 = moves.get(pointKey(b0)) || b0;
      w.line = [[...a1], [...b1]];
      if (a1 === a0 && b1 === b0) continue;
      // Pulled past its other end a wall runs the other way, and its sides
      // change places: the ceiling goes on rising to the same side of the plan.
      if (before.slope) {
        const turned = (b0[0] - a0[0]) * (b1[0] - a1[0]) + (b0[1] - a0[1]) * (b1[1] - a1[1]) < 0;
        w.slope = { ...before.slope, side: turned ? -before.slope.side : before.slope.side };
      }
      const along0 = alongWall(a0, b0), along1 = alongWall(a1, b1);
      const bothMoved = a1 !== a0 && b1 !== b0;
      const fixed0 = b1 === b0 ? b0 : a0, fixed1 = b1 === b0 ? b1 : a1;
      const sign = b1 === b0 ? -1 : 1;
      for (const kind of ON_WALL) {
        for (const o of model[kind] || []) {
          const was = (orig[kind] || []).find((x) => x.id === o.id);
          if (!was?.line || !was.line.every((q) => along0.off(q) < tol && along0.at(q) > -tol && along0.at(q) < along0.len + tol)) continue;
          o.line = was.line.map((q) => {
            if (bothMoved && keepAlong && parallel([a0, b0], [a1, b1])) {
              const n1 = normal(a1, b1), k = (a1[0] - q[0]) * n1[0] + (a1[1] - q[1]) * n1[1];
              return [q[0] + n1[0] * k, q[1] + n1[1] * k];
            }
            if (bothMoved) return [q[0] + a1[0] - a0[0], q[1] + a1[1] - a0[1]];
            const t = dist(q, fixed0);
            const u = sign > 0 ? [(b1[0] - a1[0]) / along1.len, (b1[1] - a1[1]) / along1.len] : [(a1[0] - b1[0]) / along1.len, (a1[1] - b1[1]) / along1.len];
            return [fixed1[0] + u[0] * t, fixed1[1] + u[1] * t];
          });
        }
      }
    }
    this._derive(model);
  }

  // A stair's width in plan units; a plan without a scale draws a set size.
  _runUnits(stair) { return runWidths(stair).map((w) => this._stairUnits(w)); }

  _stairUnits(width) { return stairUnitsOn(this._model, width); }

  // A stair width as the house takes it: whole cm, within its limits; else null.
  _stairWidth(metres, round = Math.round) {
    if (metres == null) return null;
    const width = round(metres * 100 + 1e-6) / 100;
    const [narrowest, widest] = this._stairWidths;
    return width >= narrowest && width <= widest ? width : null;
  }

  // A stair's sizes: the width of each run, from the foot up, and its length.
  _stairSizes(stair) {
    const widths = runWidths(stair), [least, most] = this._stairWidths.map(metresToCm);
    const word = (i) => (widths.length < 2 ? "width_cm" : i === 0 ? "width_lower_cm" : i === widths.length - 1 ? "width_upper_cm" : "width_middle_cm");
    const count = (i) => (widths.length > 3 && i > 0 && i < widths.length - 1 ? ` ${i}` : "");
    const fields = widths.map((w, i) => `<label>${esc(this.tr(word(i)))}${count(i)}<input type="number" min="${least}" max="${most}" step="1" data-field="stair-width-${i}" value="${metresToCm(w)}"></label>`);
    if (this._hasScale()) fields.push(`<label>${esc(this.tr("length_cm"))}<input type="number" min="1" step="1" data-field="stair-length" value="${this._toCm(pathLength(stair.line))}"></label>`);
    return fields.map((f, i) => (i % 2 ? "" : `<div class="pair">${f}${fields[i + 1] || ""}</div>`)).join("");
  }

  // How wide a wall is drawn: at its thickness, never thinner than a line.
  // With real sizes a wall is as thick as it is; without, thick enough to see.
  _wallWidth(w) {
    const t = this._toUnits(w.thickness) || 0;
    return this._hasScale() && t > 0 ? t : Math.max(t, planUnit(this._model) * 0.3);
  }

  // A wall as it is drawn: beside its line as its side says, each end
  // reaching through the walls it meets to their far face.
  _wallBody(w, model = this._model) {
    const [a, b] = w.line, len = dist(a, b) || 1, u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], n = normal(a, b);
    const [lo, hi] = wallSides(w.ref, this._wallWidth(w));
    const e0 = this._endReach(w, a, [-u[0], -u[1]], model), e1 = this._endReach(w, b, u, model);
    const A = [a[0] - u[0] * e0, a[1] - u[1] * e0], B = [b[0] + u[0] * e1, b[1] + u[1] * e1];
    const at = (p, k) => [p[0] + n[0] * k, p[1] + n[1] * k];
    return [at(A, hi), at(B, hi), at(B, lo), at(A, lo)];
  }

  // The stretches of the walls that run along a room's outline, as drawn.
  _roomWalls(shape, model) {
    const tol = planUnit(model) * 0.2;
    return shape.flatMap((p, i) => {
      const edge = [p, shape[(i + 1) % shape.length]];
      return (model.walls || []).filter((w) => parallel(edge, w.line)).flatMap((w) => {
        const along = alongWall(...w.line);
        if (edge.some((e) => along.off(e) >= tol)) return [];
        const [from, to] = edge.map((e) => Math.max(0, Math.min(along.len, along.at(e)))).sort((x, y) => x - y);
        return to - from > tol ? [{ permeable: w.permeable, body: this._wallBody({ ...w, line: [along.point(from), along.point(to)] }, model) }] : [];
      });
    }).sort((a, b) => !!b.permeable - !!a.permeable);
  }

  // How far a wall's end at `p`, going `d`, reaches past it: to the far face
  // of the walls it meets there, so corners close; a free end by half its
  // width, a wall going on in line not at all.
  _endReach(w, p, d, model) {
    let met = false, reach = 0;
    for (const o of model.walls || []) {
      if (o.id === w.id || !this._meets(p, o, model)) continue;
      met = true;
      const n = normal(...o.line), k = d[0] * n[0] + d[1] * n[1];
      if (Math.abs(k) < 0.2) continue;
      const [lo, hi] = wallSides(o.ref, this._wallWidth(o));
      reach = Math.max(reach, lo / k, hi / k);
    }
    return met ? reach : this._wallWidth(w) / 2;
  }

  // Less than this counts as touching, not as going in.
  get _touch() { return planUnit(this._model) * 0.02; }

  // The walls a stair already goes into, and how deep: it may come out of
  // them, not go deeper.
  _wallsUnder(stair, model) {
    const under = new Map();
    for (const w of model.walls || []) {
      const depth = this._stairDepth(stair, w);
      if (depth > this._touch) under.set(w.id, depth);
    }
    // Walls joined at their corners are one body - a loose wall stands
    // apart: as deep as a stair is in one of them, it may be in the others.
    const walls = (model.walls || []).filter((w) => !this._isLoose(w.id));
    for (const [id, depth] of [...under]) {
      if (this._isLoose(id)) continue;
      const body = new Set([id]), queue = [id];
      while (queue.length) {
        const at = queue.shift();
        const ends = new Set(walls.find((w) => w.id === at).line.map(pointKey));
        for (const w of walls) {
          if (!body.has(w.id) && w.line.some((q) => ends.has(pointKey(q)))) { body.add(w.id); queue.push(w.id); }
        }
      }
      for (const wid of body) if ((under.get(wid) || 0) < depth) under.set(wid, depth);
    }
    // Nor may it get worse in itself than it is.
    under.set(ITSELF, this._stairFault(stair));
    return under;
  }

  // How deep a wall goes into the deepest run of a stair.
  _stairDepth(stair, wall) {
    const body = this._wallBody(wall);
    return Math.max(0, ...this._stairBlock(stair).map((o) => overlapDepth(o, body)));
  }

  // How short run i may get: clear of the landings at its ends, and a step.
  _leastRun(units, i) {
    const half = halfOf(units);
    return (i > 0 ? half(i - 1) : 0) + (i < units.length - 1 ? half(i + 1) : 0) + planUnit(this._model) * 0.5;
  }

  // How far a stair is from being one: a run too short for the landings at its
  // ends, or one that goes through another. 0 when it is sound.
  _stairFault(stair) {
    const line = cleanPath(stair.line), units = this._runUnits(stair), parts = stairParts(line, units);
    const short = units.length < 2 ? [] : units.map((_, i) => this._leastRun(units, i) - dist(line[i], line[i + 1]));
    return Math.max(0, ...short, ...parts.flatMap((o, i) => parts.slice(i + 2).map((q) => overlapDepth(o, q))));
  }

  // Does the stair stand clear of the walls, or no deeper in those `under` it?
  _stairFits(stair, model, under) {
    if (this._stairFault(stair) > (under.get(ITSELF) || 0) + this._touch) return false;
    return (model.walls || []).every((w) => this._stairDepth(stair, w) <= (under.get(w.id) || 0) + this._touch);
  }

  // Walls and stairs are solid to each other: a wall that moves stops at a
  // stair in its way and catches onto its edge within reach, as a stair does
  // at a wall. A stair a wall already stands in does not stop it.

  // The stairs a wall on this floor meets: its own and those coming up from
  // the floor below, which open the floor where they arrive.
  // What of a stair walls keep out of: the whole of it, unless a room lies
  // beneath it - then on its own floor only its part up to the cut, as
  // beyond it the flight runs over head height. On the floor above only its
  // part from the cut on: what comes before lies under that floor.
  _stairBlock(stair) {
    const line = cleanPath(stair.line), units = this._runUnits(stair), total = pathLength(line), cut = (stair.cut ?? 0.5) * total;
    if (!stair.below) return stairParts(stair.room_below ? pathBetween(line, 0, cut) : line, units);
    const path = cleanPath(pathBetween(line, cut, total));
    return path.length > 1 ? stairParts(path, units.slice(1 - path.length)) : [];
  }

  _solidStairs(model) {
    return [...(model.stairs || []), ...this._stairsFromBelow(model)];
  }

  // The stairs coming up from the floor below, in this floor's coordinates.
  _stairsFromBelow(model) {
    const below = model.id === this._model?.id ? this._floorNext(-1) : null;
    if (!below) return [];
    const to = this._mapFrom(below);
    return (below.stairs || []).map((t) => ({ ...t, line: t.line.map(to), below: true }));
  }

  // The stair from below with this id, in this floor's coordinates.
  _stairFromBelow(id, model = this._model) {
    return this._stairsFromBelow(model).find((t) => t.id === id) || null;
  }

  // A stair from below given a new walking line in this floor's
  // coordinates: written back onto its own floor in `house`.
  _setStairFromBelow(house, id, line) {
    const i = house.floors.findIndex((f) => f.id === this._model.id);
    const below = house.floors[i - 1], stair = (below?.stairs || []).find((t) => t.id === id);
    if (!stair) return;
    const { k, dx, dy } = this._traceMap(below);
    stair.line = line.map((p) => [(p[0] - dx) / k, (p[1] - dy) / k]);
  }

  // The walking line of a stair made `units` long: the foot stays, the last
  // run takes the change, as far as the walls of `model` let it. Null when
  // it does not fit.
  _stairOfLength(stair, units, model) {
    const path = cleanPath(stair.line), n = path.length, [S, H] = path.slice(-2), len = dist(S, H) || 1;
    const runs = len + units - pathLength(path);
    if (runs < (n > 2 ? this._leastRun(this._runUnits(stair), n - 2) : planUnit(model))) return null;
    const line = [...path.slice(0, -1), [S[0] + (H[0] - S[0]) / len * runs, S[1] + (H[1] - S[1]) / len * runs]];
    const fitted = this._stairTowards(between({ ...stair, line: path }, { ...stair, line }), model, "none", this._wallsUnder(stair, model));
    return fitted && pathLength(fitted.line) >= planUnit(model) ? fitted.line : null;
  }

  // How far a wall body moves along `dir` (a unit vector) when it is asked
  // to go `d`. `held` is the wall as it was: a stair it already stands in
  // lets it out, not further in.
  _stairStop(body, dir, d, model, held = body) {
    const span = spanAlong, across = [-dir[1], dir[0]];
    const [b0, b1] = span(body, dir), [c0, c1] = span(body, across);
    let ahead = Infinity, behind = -Infinity, out = [-Infinity, Infinity];
    for (const stair of this._solidStairs(model)) {
      for (const part of this._stairBlock(stair)) {
        if (overlapDepth(part, held) > this._touch) {
          const [p0, p1] = span(part, dir);
          if (p0 + p1 > b0 + b1) out[1] = 0; else out[0] = 0;
          continue;
        }
        const [q0, q1] = span(part, across);
        // Only a stair beside the way the wall goes is in it.
        if (Math.min(q1, c1) - Math.max(q0, c0) <= this._touch) continue;
        const [p0, p1] = span(part, dir);
        if (p0 - b1 >= -this._touch) ahead = Math.min(ahead, p0 - b1);
        else if (p1 - b0 <= this._touch) behind = Math.max(behind, p1 - b0);
      }
    }
    const reach = this._snapReach, toAhead = d > ahead - reach, toBehind = d < behind + reach;
    const caught = toAhead && toBehind ? (Math.abs(d - ahead) <= Math.abs(d - behind) ? ahead : behind)
      : toAhead ? ahead : toBehind ? behind : d;
    return Math.min(Math.max(caught, out[0]), out[1]);
  }

  // How far a wall body standing where it is has to go along `dir` to be
  // clear of a stair it is in, or to lie on the edge of one within `reach`:
  // 0 when neither.
  _stairCatch(body, dir, model, reach = this._snapReach) {
    const across = [-dir[1], dir[0]];
    const [b0, b1] = spanAlong(body, dir), [c0, c1] = spanAlong(body, across);
    let best = null;
    for (const stair of this._solidStairs(model)) {
      for (const part of this._stairBlock(stair)) {
        const [q0, q1] = spanAlong(part, across);
        if (Math.min(q1, c1) - Math.max(q0, c0) <= this._touch) continue;
        const [p0, p1] = spanAlong(part, dir);
        const into = Math.min(p1, b1) - Math.max(p0, b0) > this._touch;
        for (const c of [p0 - b1, p1 - b0]) {
          if ((into || Math.abs(c) < reach) && (best === null || Math.abs(c) < Math.abs(best))) best = c;
        }
      }
    }
    return best ?? 0;
  }

  // The corner a room rectangle is dragged to from `start`: its two walls
  // that move with the corner catch onto the edge of a stair they would go
  // into or come near.
  _roomCorner(start, end) {
    const h = this._wallWidth({ thickness: this._newThickness(this._model) }) / 2, q = [...end];
    for (const ax of [0, 1]) {
      const o = 1 - ax, lo = Math.min(start[o], q[o]) - h, hi = Math.max(start[o], q[o]) + h;
      const box = (a0, a1, o0, o1) => (ax === 0 ? [[a0, o0], [a1, o0], [a1, o1], [a0, o1]] : [[o0, a0], [o0, a1], [o1, a1], [o1, a0]]);
      q[ax] += this._stairCatch(box(q[ax] - h, q[ax] + h, lo, hi), ax === 0 ? [1, 0] : [0, 1], this._model);
    }
    return q;
  }

  // A wall's move by `shift`, stopped and caught by the stairs: across the
  // wall, and along it too when it moves alone.
  _stairShift(wall, shift, model, along = false) {
    const [a, b] = wall.line, len = dist(a, b) || 1;
    const n = normal(a, b), u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const held = this._wallBody(wall);
    const x = this._stairStop(held, n, shift[0] * n[0] + shift[1] * n[1], model, held);
    if (!along) return [n[0] * x, n[1] * x];
    const moved = held.map((p) => [p[0] + n[0] * x, p[1] + n[1] * x]);
    const y = this._stairStop(moved, u, shift[0] * u[0] + shift[1] * u[1], model, held);
    return [n[0] * x + u[0] * y, n[1] * x + u[1] * y];
  }

  // The far end of a wall that runs from `from` towards q: short of the
  // first stair in its way, or on its edge within reach. `held` is the wall
  // as it was, if it was.
  _stairEnd(from, q, thickness, model, held = null) {
    const len = dist(from, q);
    if (len < this._touch) return q;
    const u = [(q[0] - from[0]) / len, (q[1] - from[1]) / len], h = this._wallWidth({ thickness }) / 2;
    // The wall's square end, standing at `from`, pushed out towards q.
    const cap = band([[from[0] - u[0] * h, from[1] - u[1] * h], [from[0] + u[0] * h, from[1] + u[1] * h]], h * 2);
    const reach = this._stairStop(cap, u, len, model, held || cap);
    return reach > this._touch ? [from[0] + u[0] * reach, from[1] + u[1] * reach] : q;
  }

  // Does no wall go deeper into a stair than it did `before`? `split`: the
  // new part of a wall and the wall it was cut from.
  _stairsClear(before, model, split = null) {
    const walls0 = new Map((before.walls || []).map((w) => [w.id, w]));
    const stairs0 = new Map(this._solidStairs({ ...before, id: model.id }).map((t) => [t.id, t]));
    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    for (const w of model.walls || []) {
      const w0 = walls0.get(split?.part === w.id ? split.from : w.id);
      for (const t of this._solidStairs(model)) {
        const t0 = stairs0.get(t.id);
        // Unchanged, wall and stair alike - including what of the stair keeps walls out.
        if (w0 && t0 && same(w0, w) && same(t0, t)) continue;
        const was = w0 && t0 ? this._stairDepth(t0, w0) : 0;
        if (this._stairDepth(t, w) > was + this._touch) return false;
      }
    }
    return true;
  }

  // The stair with the edges that come near the face of a wall caught onto
  // it, if it then still fits. `free` says which edges may: "all" moves the
  // whole flight, "a" and "b" its ends, "l0" and "r0" the sides of its first run, "edges" each
  // edge for itself, "none" none.
  _fitStair(stair, model, free, under) {
    const walls = model.walls || [];
    const line = cleanPath(stair.line), last = line.length - 2;
    const parts = stairParts(line, this._runUnits(stair));
    // Each edge of each run, and the way out of the stair across it.
    const edges = parts.map((o, i) => {
      const [p, q] = [line[i], line[i + 1]], len = dist(p, q) || 1;
      const u = [(q[0] - p[0]) / len, (q[1] - p[1]) / len], n = normal(p, q);
      return { l: [o[0], o[1], n], b: [o[1], o[2], u], r: [o[2], o[3], [-n[0], -n[1]]], a: [o[3], o[0], [-u[0], -u[1]]] };
    });
    // The foot, the head, and the sides of each run.
    const sides = { a: edges[0].a, b: edges[last].b, ...Object.fromEntries(edges.flatMap((e, i) => [[`l${i}`, e.l], [`r${i}`, e.r]])) };
    const u = edges[0].b[2];
    const dot = (p, q) => p[0] * q[0] + p[1] * q[1];
    // How far an edge goes out to the nearest wall face it lies along: a
    // face that looks at the stair, within reach.
    const catchOf = ([p, q, d]) => {
      let best = null;
      for (const w of walls) {
        const f = this._wallBody(w);
        for (const [fp, fq] of [[f[0], f[1]], [f[3], f[2]]]) {
          if (Math.abs(dot(normal(fp, fq), d)) < 0.999) continue;
          const off = dot([fp[0] - p[0], fp[1] - p[1]], d);
          if (Math.abs(off) > this._snapReach || (best != null && Math.abs(off) >= Math.abs(best))) continue;
          // The wall lies beyond the face, and beside the edge.
          const c = mid(...w.line);
          if (dot([c[0] - fp[0], c[1] - fp[1]], d) <= 0) continue;
          const e = [q[0] - p[0], q[1] - p[1]];
          const ts = [fp, fq].map((v) => dot([v[0] - p[0], v[1] - p[1]], e) / dot(e, e));
          if (Math.max(...ts) <= 0 || Math.min(...ts) >= 1) continue;
          best = off;
        }
      }
      return best;
    };
    const moved = (k, off, st) => {
      const d = sides[k][2], end = k === "a" ? 0 : st.line.length - 1;
      if (k === "a" || k === "b") return { ...st, line: st.line.map((v, i) => (i === end ? [v[0] + d[0] * off, v[1] + d[1] * off] : v)) };
      // A side: in whole cm, not past the face.
      const i = Number(k.slice(1)), widths = runWidths(st), was = this._stairUnits(widths[i]);
      const width = this._stairWidth(this._toMetres(was + off), Math.floor);
      if (width == null) return st;
      const half = (this._stairUnits(width) - was) / 2;
      return { ...st, line: shiftRun(st.line, i, k[0] === "l" ? half : -half), widths: widths.map((w, x) => (x === i ? width : w)) };
    };
    let snapped = stair;
    if (free === "all") {
      // The whole flight moves by the nearest catch along its first run and
      // across it, over the edges of every run.
      const shift = [0, 0];
      for (const along of [true, false]) {
        const [d, off] = edges.flatMap((e) => Object.values(e))
          .filter(([, , dir]) => (Math.abs(dot(dir, u)) > 0.999) === along)
          .map((e) => [e[2], catchOf(e)]).filter(([, v]) => v != null)
          .sort((x, y) => Math.abs(x[1]) - Math.abs(y[1]))[0] || [];
        if (d) { shift[0] += d[0] * off; shift[1] += d[1] * off; }
      }
      snapped = { ...stair, line: stair.line.map((v) => [v[0] + shift[0], v[1] + shift[1]]) };
    } else {
      for (const k of { edges: ["a", "b", "l0", "r0"], none: [] }[free] || [free]) {
        const off = catchOf(sides[k]);
        if (off != null) snapped = moved(k, off, snapped);
      }
    }
    if (this._stairFits(snapped, model, under)) return snapped;
    return this._stairFits(stair, model, under) ? stair : null;
  }

  // Which way a stair goes on after its first run, walking up: "straight",
  // "left" or "right".
  _stairWay(stair) {
    const line = cleanPath(stair.line);
    if (line.length < 3) return "straight";
    const [a, b, c] = line, u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]];
    // Left of the way up, with y growing downwards.
    return v[0] * u[1] - v[1] * u[0] > 0 ? "left" : "right";
  }

  // The stair made straight, or turned once at its head: the landing takes
  // the place the head was, and the run beyond it goes off to that side,
  // twice as long as the stair is wide or as far as the walls let it.
  // Null when it does not fit.
  _stairTurn(stair, way, model) {
    if (way === this._stairWay(stair)) return stair;
    const line = cleanPath(stair.line).slice(0, 3), once = { ...stair, line, widths: runWidths(stair).slice(0, line.length - 1) };
    const [a, b, c] = line, len = dist(a, b) || 1, u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const [w0, w1 = w0] = this._runUnits(once);
    const corner = c ? b : [b[0] - u[0] * w0 / 2, b[1] - u[1] * w0 / 2];
    const side = way === "left" ? [u[1], -u[0]] : [-u[1], u[0]];
    // A turn the other way keeps its length.
    const reach = way === "straight" ? 0 : c ? Math.max(dist(b, c), Math.hypot(w0, w1) / 2 + planUnit(model)) : w0 * 2;
    const want = this._pulled(once, "b", [corner[0] + side[0] * reach, corner[1] + side[1] * reach], true);
    const turned = want && this._turnInto(once, want, "b", model, "none", this._wallsUnder(stair, model));
    // Stopped where it came out of the landing, there is no room for a run.
    const [p, q] = turned && way !== "straight" ? turned.line.slice(-2) : [];
    return p && dist(p, q) < this._leastRun(this._runUnits(turned), 1) + this._touch ? null : turned;
  }

  // The stair with its foot ("a") or head ("b") pulled to p. `turned`: it has
  // turned in this drag already, and stays so until p is back in the landing.
  _pulled(stair, end, p, turned = false) {
    const way = (list) => (end === "a" ? [...list].reverse() : [...list]);
    const widths = way(runWidths(stair));
    const line = this._turnTo(way(cleanPath(stair.line)), p, way(this._runUnits(stair)), turned);
    // A new run is as wide as the one it leaves.
    return line && { ...stair, line: way(line), widths: way(line.slice(1).map((_, i) => widths[i] ?? widths.at(-1))) };
  }

  // The walking line with its head pulled to p. Pulled off to a side, further
  // than along the flight, it turns: the landing takes the place the head was,
  // the run before it stays, and the new run follows p from the landing's edge
  // on. Else it only gets longer or shorter. Pulled back into the last landing,
  // the turn goes again. Null when too short to be a flight. `next` is the
  // width of a run that comes.
  _turnTo(path, p, widths, turned, next = widths.at(-1)) {
    const n = path.length, S = path[n - 2], H = path[n - 1], before = path.slice(0, n - 2);
    const h = widths[n - 2] / 2, h0 = n > 2 ? widths[n - 3] / 2 : 0;
    const len = dist(S, H) || 1, v = [(H[0] - S[0]) / len, (H[1] - S[1]) / len], m = [-v[1], v[0]];
    const along = (p[0] - S[0]) * v[0] + (p[1] - S[1]) * v[1];
    const across = (p[0] - S[0]) * m[0] + (p[1] - S[1]) * m[1];
    const on = (t) => [S[0] + v[0] * t, S[1] + v[1] * t];
    // Out of the last landing the run before it is asked, as long as it was
    // when it was straight.
    if (n > 2 && along < h0) {
      const R = before.at(-1), l = dist(R, S) || 1, full = [S[0] + (S[0] - R[0]) / l * h, S[1] + (S[1] - R[1]) / l * h];
      return dist(p, S) <= Math.hypot(h, h0) ? [...before, full] : this._turnTo([...before, full], p, widths.slice(0, -1), turned, widths.at(-1));
    }
    if (Math.abs(across) > h && (turned || Math.abs(across) > Math.abs(along - len))) {
      const C = on(Math.max(len - next / 2, h0 + next / 2));
      // The new run starts with a step.
      const out = Math.sign(across) * Math.max(Math.abs(across), this._leastRun([h * 2, next], 1));
      return [...before, S, C, [C[0] + m[0] * out, C[1] + m[1] * out]];
    }
    return along < planUnit(this._model) ? null : [...before, S, on(along)];
  }

  // The stair on its way from `now` to `want`, whose corners may be more or
  // fewer at that end: a turn that comes grows out of its landing, one that
  // goes leaves the flight ending where the landing did. As far as it fits;
  // null when not at all.
  _turnInto(now, want, end, model, free, under) {
    const cut = (stair, to) => {
      const line = [...stair.line], [e, c] = end === "a" ? [0, 1] : [line.length - 1, line.length - 2];
      const len = dist(line[c], line[e]) || 1;
      line[e] = [0, 1].map((i) => line[c][i] + (line[e][i] - line[c][i]) / len * Math.min(len, to(line, e, c)));
      return { ...stair, line };
    };
    const more = want.line.length - cleanPath(now.line).length, units = this._runUnits(want);
    let from = now;
    // Over to the other side of its landing, a run comes anew as well.
    const way = (line) => { const [e, c] = end === "a" ? line : [line.at(-1), line.at(-2)]; return [e[0] - c[0], e[1] - c[1]]; };
    const [v, w] = [way(cleanPath(now.line)), way(want.line)], over = !more && units.length > 1 && v[0] * w[0] + v[1] * w[1] < 0;
    if (more > 0 || over) from = cut(want, () => this._leastRun(units, end === "a" ? 0 : units.length - 1));
    if (more < 0) {
      const line = cleanPath(now.line), was = this._runUnits(now);
      const corner = end === "a" ? line[1] : line.at(-2), gone = end === "a" ? was[0] : was.at(-1);
      from = cut(want, (l, e, c) => dist(l[c], corner) + gone / 2);
    }
    if ((more || over) && !this._stairFits(from, model, under)) return more < 0 ? this._fitStair(want, model, free, under) : null;
    return this._stairTowards(between(from, want), model, free, under);
  }

  // The stair on its way from `build(0)`, where it stands, to `build(1)`, as
  // far as it fits: it stops at the first wall in its way, never jumping
  // through, and catches onto it. Null when it cannot move at all.
  _stairTowards(build, model, free, under) {
    return this._fitStair(build(this._furthest(build, model, under)), model, free, under);
  }

  // How far, from 0 to 1, a stair can go on the way `build` describes.
  _furthest(build, model, under) {
    const [s0, s1] = [build(0), build(1)];
    const far = Math.max(...s0.line.map((v, i) => dist(v, s1.line[i])), ...this._runUnits(s1).map((w, i) => Math.abs(w - this._runUnits(s0)[i])));
    const steps = Math.max(1, Math.ceil(far / (planUnit(model) * 0.25)));
    const fits = (t) => this._stairFits(build(t), model, under);
    let lo = 0;
    for (let i = 1; i <= steps; i++) {
      let hi = i / steps;
      if (fits(hi)) { lo = hi; continue; }
      for (let k = 0; k < 10; k++) {
        const t = (lo + hi) / 2;
        if (fits(t)) lo = t; else hi = t;
      }
      break;
    }
    return lo;
  }

  // A wall from a to b on the floor shown, where no wall runs yet: what was
  // added. `props`: what it is like, a new wall if nothing is said.
  _addWalls(m, a, b, props = { thickness: this._newThickness(m) }) {
    const added = uncoveredParts(a, b, (m.walls || []).map((w) => w.line), this._axisTol(m))
      .map((line) => ({ id: uid("wall"), line, ...props }));
    (m.walls ||= []).push(...added);
    return added;
  }

  // The wall a tap at p splits, and where: at a corner in reach, this
  // floor's before the traced one's. Null off the walls and at their ends.
  _splitAt(p) {
    let wall = null, bestD = this._wallReach;
    for (const w of this._model.walls || []) {
      const d = dist(p, project(p, ...w.line));
      if (d < bestD) { wall = w; bestD = d; }
    }
    if (!wall) return null;
    const [a, b] = wall.line, along = alongWall(a, b), tol = this._axisTol(), want = along.at(p);
    const dir = [(b[0] - a[0]) / along.len, (b[1] - a[1]) / along.len];
    let t = this._catchAlong(a, dir, want, (_, at) => at < tol || at > along.len - tol) ?? want;
    // Never through what hangs on the wall: beside it, on the nearer side.
    const spans = ON_WALL.flatMap((kind) => this._model[kind] || [])
      .filter((o) => o.line && overlapOnWall(wall.line, o.line, planUnit(this._model) * 0.8))
      .map((o) => o.line.map(along.at).sort((x, y) => x - y)).sort((x, y) => x[0] - y[0]);
    const taken = [];
    for (const [lo, hi] of spans) {
      if (taken.length && lo < taken.at(-1)[1]) taken.at(-1)[1] = Math.max(taken.at(-1)[1], hi);
      else taken.push([lo, hi]);
    }
    const on = taken.find(([lo, hi]) => t > lo && t < hi);
    if (on) t = t - on[0] < on[1] - t ? on[0] : on[1];
    return t < tol || t > along.len - tol ? null : { wall, at: along.point(t) };
  }

  // Split a wall in two. The longer part stays the wall it was; the shorter
  // is picked, to be removed or given sizes of its own.
  _splitWall({ wall, at }) {
    const id = uid("wall"), [a, b] = wall.line, first = dist(a, at) > dist(at, b);
    this._change((m) => {
      const was = this._objectOf(m, { type: "wall", id: wall.id });
      const part = { ...clone(was), id, line: first ? [at, b] : [a, at], apart: true };
      was.line = first ? [a, at] : [at, b];
      m.walls.push(part);
      this._splitKnees(m, was, part, at);
      // A measured size stays with the part its other wall lies across from.
      const along = alongWall(a, b), span = (line) => line.map(along.at).sort((x, y) => x - y);
      const shared = (p, q) => Math.min(p[1], q[1]) - Math.max(p[0], q[0]);
      for (const { faces } of m.dimensions || []) {
        faces.forEach((face, i) => {
          const other = m.walls.find((w) => w.id === faces[1 - i].wall);
          if (face.wall !== wall.id || !other) return;
          if (shared(span(part.line), span(other.line)) > shared(span(was.line), span(other.line))) face.wall = id;
        });
      }
    }, { split: { part: id, from: wall.id } });
    this._hover = null;
    this._selected = this._stillThere(this._model, { type: "wall", id });
    this._showCard();
    this._render();
  }

  // The wall of the floor showing through that is picked, if one is.
  _tracedWall() {
    const trace = this._selected?.type === "trace_wall" ? this._traceFloor() : null;
    const wall = (trace?.walls || []).find((w) => w.id === this._selected.id);
    return wall ? { trace, wall } : null;
  }

  // The same wall on the floor shown: its place, thickness and side, where no
  // wall runs yet. An end that met a wall there meets this floor's wall too,
  // though the two floors may lie a little apart.
  _takeOverWall() {
    const { trace, wall } = this._tracedWall() || {};
    if (!wall) return;
    const model = this._model, own = model.walls || [];
    const [a, b] = wall.line.map(this._mapFrom(trace));
    const reached = (from, end, was) => (this._joins(was, trace, wall) ? this._meetAhead(from, end, own) || end : end);
    const line = [reached(b, a, wall.line[0]), reached(a, b, wall.line[1])];
    if (!uncoveredParts(...line, own.map((w) => w.line), this._axisTol(model)).length) { this._toast(this.tr("wall_there")); return; }
    let added = [];
    this._change((m) => { added = this._addWalls(m, ...line, { thickness: wall.thickness, measured: !!wall.measured, ref: wall.ref || 0 }); });
    // Not taken where it may not stand: the change says why.
    this._selected = this._stillThere(this._model, { type: "wall", id: added[0].id });
    this._render();
  }

  // Where the line from `from` through `end` crosses the nearest of `walls`
  // within reach of `end`; null when it crosses none there.
  _meetAhead(from, end, walls) {
    const len = dist(from, end) || 1;
    let best = null, bestD = this._snapReach;
    for (const { line: [p, q] } of walls) {
      const x = crossing(from, end, p, q);
      if (!x) continue;  // runs along it
      const at = [from[0] + (end[0] - from[0]) * x.t, from[1] + (end[1] - from[1]) * x.t], d = Math.abs(x.t - 1) * len;
      if (d < bestD && dist(at, project(at, p, q)) <= this._axisTol()) { best = at; bestD = d; }
    }
    return best;
  }

  _onGrid(p) { return [this._gridSnap(p[0]), this._gridSnap(p[1])]; }

  get _gridStep() { return GRID * (planUnit(this._model) / 10); }

  _gridSnap(v) {
    const g = this._gridStep;
    return Math.round(v / g) * g;
  }

  // Doors and openings lie on a wall: snap the segment onto the nearest edge.
  // A measure from wall to wall: from the face of the wall pressed at `a`,
  // straight across it, to the face of the wall the pointer went to at `b`.
  // A plan without walls is measured where it is drawn. Null when no wall
  // is at either end.
  _measureBetween(a, b) { return this._spanBetween(a, b)?.line ?? null; }

  // From the face of the wall pressed at `a`, straight across to the face
  // looking back at it near `b`: the line, and the two faces with the way
  // out of each wall. A plan without walls is measured freely.
  _spanBetween(a, b) {
    const walls = this._model.walls || [];
    if (!walls.length) return { line: [a, b] };
    const dot = (p, q) => p[0] * q[0] + p[1] * q[1];
    // The faces of a wall: its two long sides, each with the way out of the wall.
    const faces = (w) => {
      const f = this._wallBody(w), c = mid(f[0], f[2]);
      return [[f[0], f[1]], [f[3], f[2]]].map(([p, q]) => {
        const n = normal(p, q), out = dot([p[0] - c[0], p[1] - c[1]], n) >= 0 ? n : [-n[0], -n[1]];
        return { p, q, out, wall: w };
      });
    };
    // Both sides of a wall lie equally near its middle, where the pointer
    // catches: the one that looks the way the measure is drawn begins it.
    const way = [b[0] - a[0], b[1] - a[1]], len = dist(a, b);
    let best = null;
    for (const w of walls) {
      for (const f of faces(w)) {
        const s = project(a, f.p, f.q), off = dist(s, a), n = f.out;
        if (off >= this._wallReach || dot(way, n) < len * 0.7) continue;
        const end = this._faceAcross(s, n, b, walls.filter((x) => x !== w).flatMap(faces));
        if (end && end.d < this._wallReach * 2 && (!best || off + end.d < best.d)) {
          best = { d: off + end.d, line: [s, end.hit], from: { wall: w, out: n }, to: { wall: end.face.wall, out: end.face.out } };
        }
      }
    }
    return best && { line: best.line, from: best.from, to: best.to };
  }

  // Of `faces`, the one looking back at `s` along `n` that is met nearest `b`.
  _faceAcross(s, n, b, faces) {
    const dot = (p, q) => p[0] * q[0] + p[1] * q[1];
    let end = null;
    for (const f of faces) {
      if (dot(f.out, n) > -0.999) continue;
      const t = dot([f.p[0] - s[0], f.p[1] - s[1]], f.out) / dot(n, f.out);
      if (!(t > this._touch)) continue;
      const hit = [s[0] + n[0] * t, s[1] + n[1] * t], e = [f.q[0] - f.p[0], f.q[1] - f.p[1]];
      const k = dot([hit[0] - f.p[0], hit[1] - f.p[1]], e) / dot(e, e);
      if (k < -0.001 || k > 1.001) continue;
      const d = dist(hit, b);
      if (!end || d < end.d) end = { hit, d, face: f };
    }
    return end;
  }

  _snapToEdge(a, b) {
    const wall = this._nearestWall(mid(a, b), this._wallReach);
    return wall ? [project(a, ...wall), project(b, ...wall)] : [a, b];
  }

  _areasBeside(a, b) {
    return this._probesBeside(a, b).map((p) => this._areaAt(p));
  }

  // The two sides of a door: the room on each, outside where the house ends,
  // "" where a space has no room yet.
  _doorSides(a, b, model = this._model) {
    return this._probesBeside(a, b, model).map((p) => this._sideAt(p, model));
  }

  // What lies at `p`: the room of the space around it, "" for a space
  // without a room, outside where no space is.
  _sideAt(p, model) {
    const around = this._derive(model)[LAYOUT].faces.filter((f) => inside(p, f.poly))
      .sort((x, y) => Math.abs(x.area) - Math.abs(y.area))[0];
    return around ? around.room || "" : this._outside;
  }

  // Outside is where no room is: a door to outside with a space drawn behind
  // it since leads there instead.
  // The order of a door's areas is its own, not that of its sides on the
  // plan: outside gives way only once neither side is outside any more, and
  // then to the side that is not the door's other room.
  _resideDoors(model) {
    const out = this._outside;
    for (const door of model.doors || []) {
      if (!door.line || !door.areas.includes(out)) continue;
      const sides = this._doorSides(...door.line, model);
      if (sides.includes(out)) continue;
      const other = door.areas.find((a) => a !== out);
      const behind = sides.find((s) => s !== other);
      if (behind !== undefined) door.areas = door.areas.map((a) => (a === out ? behind : a));
    }
  }

  // What lies beside doors and permeable walls, as the plan is now: after
  // every change, a drag and a settling too, and before anything is stored.
  _reside(house) {
    for (const floor of house.floors) {
      this._resideDoors(floor);
      this._resideWalls(floor);
      this._resideSkylights(floor);
    }
  }

  // Is that a door, on whichever floor, or a wall the cold passes?
  _isDoor(id) { return (this._draft || this._house).floors.some((f) => f.doors.some((d) => d.id === id)); }

  // What lies on either side of a permeable wall, stretch by stretch: from
  // each corner of a space on it to the next.
  _stretches(wall, model) {
    const along = alongWall(...wall.line), tol = planUnit(model) * 0.2;
    const cuts = this._derive(model)[LAYOUT].faces.flatMap((f) => f.poly).filter((p) => along.off(p) < tol).map(along.at)
      .filter((t) => t > tol && t < along.len - tol).sort((x, y) => x - y);
    const at = [0, ...cuts, along.len].filter((t, i, all) => i === 0 || t - all[i - 1] > tol);
    return at.slice(1).map((t, i) => {
      const line = [along.point(at[i]), along.point(t)];
      return { line, sides: this._doorSides(...line, model) };
    });
  }

  // The rooms a permeable wall lies between, as the plan says now.
  _resideWalls(model) {
    for (const wall of model.walls || []) {
      const pairs = wall.permeable ? this._stretches(wall, model).map(({ sides }) => sides).filter(([a, b]) => a && b && a !== b) : [];
      wall.between = [...new Map(pairs.map((pair) => [[...pair].sort().join("|"), pair])).values()];
    }
  }

  // A roof window is in the room it lies over. An imported plan has no walls
  // to tell by: there its room is chosen.
  _resideSkylights(model) {
    if (model.plan.svg) return;
    for (const o of model.openings || []) {
      const area = o.roof && this._sideAt(o.roof.point, model);
      if (area && area !== this._outside) o.area_id = area;
    }
  }

  // Where a permeable wall lies between two rooms: its longest stretch there.
  _between(wall, areas, model) {
    return this._stretches(wall, model).filter(({ sides }) => areas.every((a) => sides.includes(a)))
      .map(({ line }) => line).sort((p, q) => dist(...q) - dist(...p))[0] || null;
  }

  _probesBeside(a, b, model = this._model) {
    const unit = planUnit(model), m = mid(a, b), n = normal(a, b);
    return [1, -1].map((side) => [m[0] + n[0] * side * unit * (DOOR_PROBE / 10), m[1] + n[1] * side * unit * (DOOR_PROBE / 10)]);
  }

  _areaAt(p) {
    const ctm = this._svg.getScreenCTM();
    if (!ctm) return null;
    const s = new DOMPoint(p[0], p[1]).matrixTransform(ctm);
    for (const el of this.shadowRoot.elementsFromPoint(s.x, s.y)) {
      if (el.dataset?.area) return el.dataset.area;
    }
    return null;
  }

  // --- zoom and pan ---------------------------------------------------------
  // `_zoom` is the part of the shown plan on screen: `k` times closer than
  // the whole plan, from its corner `x`, `y`. Each plan starts whole.

  _zoomed() { return !!this._zoom && this._zoom.floor === this._model?.id && this._zoom.k > 1; }

  // The viewBox for the zoom, kept inside the plan.
  _applyViewBox() {
    const [fx, fy, fw, fh] = this._full;
    if (!this._zoomed()) { this._svg.setAttribute("viewBox", this._full.join(" ")); return; }
    const z = this._zoom, w = fw / z.k, h = fh / z.k;
    z.x = Math.min(fx + fw - w, Math.max(fx, z.x));
    z.y = Math.min(fy + fh - h, Math.max(fy, z.y));
    this._svg.setAttribute("viewBox", `${z.x} ${z.y} ${w} ${h}`);
  }

  // Zoom by `factor`, the plan point under the screen point `at` staying put.
  _zoomAt(factor, at) {
    if (!this._full) return;
    const k0 = this._zoomed() ? this._zoom.k : 1;
    const k = Math.min(ZOOM_MAX, Math.max(1, k0 * factor));
    const before = this._point(at);
    if (k <= 1.01) { this._zoom = null; this._renderPlan(this._model); return; }
    const [fx, fy] = this._full;
    this._zoom = { floor: this._model.id, k, x: this._zoomed() ? this._zoom.x : fx, y: this._zoomed() ? this._zoom.y : fy };
    this._applyViewBox();
    const after = this._point(at);
    this._zoom.x += before[0] - after[0];
    this._zoom.y += before[1] - after[1];
    this._renderPlan(this._model);
  }

  // Move the zoomed plan by a screen distance.
  _panBy(dx, dy) {
    if (!this._zoomed()) return;
    const scale = this._svg.getScreenCTM()?.a || 1;
    this._zoom.x -= dx / scale;
    this._zoom.y -= dy / scale;
    this._applyViewBox();
  }

  // Two fingers zoom and move the plan; one drags it while zoomed, where a
  // drag does nothing else. True when the pointer is taken for that.
  _navigateDown(e) {
    (this._pointers ||= new Map()).set(e.pointerId, [e.clientX, e.clientY]);
    if (this._pointers.size === 2) {
      // A drawing or a drag the first finger began is dropped, not half kept.
      if (this._gesture?.moved) this._draft = this._gesture.house;
      this._gesture = null;
      const [a, b] = [...this._pointers.values()];
      this._pinch = { d: dist(a, b), mid: mid(a, b) };
      this._pan = null;
      this._svg.setPointerCapture(e.pointerId);
      this._renderPlan(this._model);
      return true;
    }
    // While editing, a drag from something that does not move moves the plan.
    // Anything that does not move itself - a room, a space not yet a room - does.
    const hit = this._hitOf(e);
    const free = !this._editing || (this._tool === "select" && !e.target.closest?.("[data-handle]") && !KINDS[hit?.dataset.type]?.moves);
    if (e.button === 1 || (this._zoomed() && free && e.button === 0)) {
      // The pointer is taken only once it drags: a tap must still reach the room.
      this._pan = { at: [e.clientX, e.clientY], moved: false, middle: e.button === 1 };
      if (e.button === 1) this._svg.setPointerCapture(e.pointerId);
      // A tap there still selects; only a drag moves the plan.
      return e.button === 1;
    }
    return false;
  }

  _navigateMove(e) {
    if (!this._pointers?.has(e.pointerId)) return false;
    this._pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (this._pinch && this._pointers.size >= 2) {
      const [a, b] = [...this._pointers.values()];
      const d = dist(a, b), m = mid(a, b);
      this._panBy(m[0] - this._pinch.mid[0], m[1] - this._pinch.mid[1]);
      if (this._pinch.d > 0) this._zoomAt(d / this._pinch.d, { clientX: m[0], clientY: m[1] });
      this._pinch = { d, mid: m };
      return true;
    }
    if (this._pan) {
      const dx = e.clientX - this._pan.at[0], dy = e.clientY - this._pan.at[1];
      if (!this._pan.moved && Math.hypot(dx, dy) < 6) return false;
      if (!this._pan.moved) this._svg.setPointerCapture(e.pointerId);
      this._pan.moved = true;
      this._panBy(dx, dy);
      this._pan.at = [e.clientX, e.clientY];
      return true;
    }
    return false;
  }

  _navigateUp(e) {
    this._pointers?.delete(e.pointerId);
    const was = this._pinch || this._pan?.moved || this._pan?.middle;
    if (this._pointers?.size < 2 && this._pinch) this._pinch = null;
    if (this._pan && !this._pointers?.size) this._pan = null;
    // A pinch or a drag of the plan is not also a tap.
    if (was) { this._suppressClick = true; this._renderPlan(this._model); }
    return !!was;
  }

  _onPointerDown(e) {
    // A new press is a new tap: the click a drag left over, if the browser
    // never sent it, must not swallow this one.
    this._suppressClick = false;
    if (this._navigateDown(e)) return;
    // A press that may move the plan selects nothing yet: a tap selects on click.
    if (!this._editing || e.button !== 0 || this._pan) return;
    // Read before anything is drawn again: a selection redraws the page, and
    // until it has settled the plan is not where the pointer met it.
    const at = this._point(e);
    // A stair is drawn on the grid: it catches onto the faces of walls, not onto their middles.
    const p = KINDS[this._tool]?.onGrid ? this._onGrid(at) : this._snap(at);
    // A drawing tool draws, whatever lies under the pointer; moving is the
    // select tool's. Where nothing can be added, nothing is begun.
    if (OBJECT_TOOLS.includes(this._tool) && !this._canAdd(at)) { this._refuseInput(); return; }
    if (["room", "stair", "block", "door", "opening", "radiator", "measure", "dimension"].includes(this._tool)) {
      this._gesture = { start: p, end: p };
      this._svg.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (this._tool !== "select") return;
    if (this._tapStack(e)) { this._suppressClick = true; return; }
    // Select tool: a handle resizes, the object itself moves.
    const handle = e.target.closest?.("[data-handle]");
    const hit = handle ? null : this._hitOf(e);
    // A stair from below: a press selects it, its top end then stretches it.
    if (hit?.dataset.type === "stair_below" || (handle && this._selected?.type === "stair_below")) {
      if (hit && !this._isSelected("stair_below", hit.dataset.id)) {
        this._selected = { type: "stair_below", id: hit.dataset.id };
        this._suppressClick = true;
        this._render();
      } else if (handle) {
        this._gesture = { kind: "below", sel: this._selected, start: at, house: clone(this._draft), moved: false };
        this._svg.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
      return;
    }
    if (!handle && !KINDS[hit?.dataset.type]) return;
    this._grab(e, at, handle, hit);
  }

  // The grips of an object: the ends of a wall or of what sits on one, the
  // ends and sides of a stair. A room has none, its walls make it; a box of
  // fixed size has none; an end that would change a locked size has none.
  _gripsOf(sel, obj, model) {
    const kind = KINDS[sel?.type];
    if (sel?.type === "block" && obj?.corners) return this._blockGrips(obj);
    if (!obj?.line || kind?.fixed) return [];
    const stair = sel.type === "stair";
    if (!kind.wall && sel.type !== "wall" && !stair) return [];
    if (stair) return this._stairGrips(obj);
    const pts = obj.line;
    // Too short for grips, it would be nothing but grips: it is moved, and
    // stretched once zoomed in.
    if (kind.wall && dist(...pts) < this._handleRadius() * 4) return [];
    const free = kind.wall ? this._freeEnds(obj, model) : null;
    // The pointer over a grip says what dragging it does: stretch along the
    // wall for a wall object, move the corner for a wall; a stair's sides
    // stretch across its flight.
    const flat = Math.abs(pts[1][0] - pts[0][0]) >= Math.abs(pts[1][1] - pts[0][1]);
    const along = kind.wall || stair ? (flat ? "ew-resize" : "ns-resize") : "crosshair";
    const across = flat ? "ns-resize" : "ew-resize";
    return pts.map((at, i) => ({ name: ["a", "b", "l", "r"][i], at, cursor: i > 1 ? across : along }))
      .filter((_, i) => !free || free[i]);
  }

  // A solid area's grips: the middle of each side, which moves that side.
  _blockGrips(block) {
    const [x0, y0, x1, y1] = bbox(block.corners), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    return [
      { name: "n", at: [cx, y0], cursor: "ns-resize" }, { name: "s", at: [cx, y1], cursor: "ns-resize" },
      { name: "w", at: [x0, cy], cursor: "ew-resize" }, { name: "e", at: [x1, cy], cursor: "ew-resize" },
    ];
  }

  // A stair's grips: its foot and head, which lengthen or turn it, the sides
  // of its runs, its corners, and the line where it becomes the floor above's.
  _stairGrips(stair) {
    const line = cleanPath(stair.line), a = line[0], last = line[line.length - 1];
    const grips = [{ name: "a", at: a, cursor: "move" }, { name: "b", at: last, cursor: "move" }];
    if (this._hasScale()) {
      const widths = this._runUnits(stair), half = halfOf(widths);
      line.slice(1).forEach((q, i) => {
        // Beside the steps, clear of the landings.
        const run = alongWall(line[i], q), t0 = i > 0 ? half(i - 1) : 0, t1 = i < widths.length - 1 ? run.len - half(i + 1) : run.len;
        const flat = Math.abs(q[0] - line[i][0]) >= Math.abs(q[1] - line[i][1]), cursor = flat ? "ns-resize" : "ew-resize";
        const [l, r] = stairSides([run.point(t0), run.point(t1)], widths[i]);
        grips.push({ name: `l${i}`, at: l, cursor }, { name: `r${i}`, at: r, cursor });
      });
    }
    // Each corner: the run beyond it or before it gets longer, the other goes along.
    line.slice(1, -1).forEach((at, i) => grips.push({ name: `c${i + 1}`, at, cursor: "move" }));
    const { at, u } = alongPath(line, (stair.cut ?? 0.5) * pathLength(line));
    grips.push({ name: "cut", at, cursor: Math.abs(u[0]) >= Math.abs(u[1]) ? "ew-resize" : "ns-resize" });
    return grips;
  }

  // Can the drawing tool add something where it is pressed? A door, window
  // or radiator on a wall in reach, a box beside one, a stair off the walls.
  _canAdd(p) {
    // A solid area may lie anywhere, over walls too: an offset wall is one.
    if (this._tool === "block") return true;
    if (this._tool === "stair") return !(this._model.walls || []).some((w) => inside(p, this._wallBody(w)));
    if (this._tool === "room_thermostat") return !!this._thermostatAt(p);
    if (this._tool === "split") return !!this._splitAt(p);
    return !!this._nearestWall(p, this._wallReach);
  }

  // A door of the common width on the wall at p, its middle there or as near
  // as the walls across and the doors and windows beside it let it. Null
  // where it does not fit.
  _doorAt(p) {
    const model = this._model, side = this._nearestWall(p, this._wallReach);
    if (!side) return null;
    const along = alongWall(...side), at = along.at(p), length = this._toUnits(DOOR_WIDTH) || planUnit(model) * 6;
    // What is in the way: walls that meet or cross this one, holes in it.
    const near = this._drawnWall(side, model) / 2 + this._touch;
    const spans = (model.walls || []).filter((w) => !parallel(w.line, side)).map((w) => this._wallBody(w))
      .filter((body) => overlapDepth(body, band(side, near * 2)) > 0)
      .concat([...model.doors, ...model.openings].filter((o) => o.line && overlapOnWall(side, o.line, near)).map((o) => o.line))
      .map((pts) => pts.map(along.at)).map((t) => [Math.min(...t), Math.max(...t)]);
    let from = 0, to = along.len;
    for (const [lo, hi] of spans) {
      if (lo < at && hi > at) return null;
      if (hi <= at) from = Math.max(from, hi);
      else to = Math.min(to, lo);
    }
    if (to - from < length) return null;
    const start = Math.min(Math.max(at - length / 2, from), to - length);
    return [along.point(start), along.point(start + length)];
  }

  // How far from a wall a door, window or radiator may be drawn and still land on it.
  get _wallReach() { return planUnit(this._model) * 3; }

  // Where a tap at p puts a room thermostat: on a wall of the room tapped.
  _thermostatAt(p) {
    const scale = planScale(this._model.plan);
    const length = scale ? ROOM_THERMOSTAT_WIDTH * scale : planUnit(this._model) * 2;
    const tapped = this._areaAt(p);
    const placed = this._placeOnWall(p, length, tapped ? this._ownSides({ area_id: tapped }, this._model) : null);
    return placed ? { ...placed, tapped } : null;
  }

  // Where the pointer rests, after anything was drawn again: what is under it may have changed.
  _showCursor() {
    const at = this._hoverAt;
    if (!at) return;
    this._svg.style.cursor = this._cursorAt(this._point(at));
  }

  // The pointer says what pressing with a drawing tool does: add, or nothing.
  _cursorAt(p) {
    if (!this._editing || !OBJECT_TOOLS.includes(this._tool)) return "";
    return this._canAdd(p) ? "crosshair" : "not-allowed";
  }

  // What the pointer is on: what is drawn there. The strips and rings around
  // thin things only find what may be meant; they catch no more than _slack
  // beside the drawing, and everywhere else the room or stair there is hit.
  _hitOf(e) {
    const top = e.target.closest?.("[data-type]");
    if (!top || top.closest(".stack-list")) return top || null;
    const wide = ".hit, .radio-hit, .anchor-hit, .trace-wall";
    if (!e.target.matches(wide) && !top.matches(".label")) return top;
    const under = this.shadowRoot.elementsFromPoint(e.clientX, e.clientY).filter((el) => this._svg.contains(el));
    const p = this._point(e), near = under.filter((el) => el.matches(wide)).map((el) => ({ el, d: this._beside(el, e, p) }))
      // As near as each other, the upper one: what sits on a wall, not the wall.
      .sort((a, b) => Math.round((a.d - b.d) * 100));
    const owner = (el) => el.closest("[data-type]");
    // A sign lies over the plan; of several, the one whose middle is nearest.
    const middle = ({ el }) => { const b = el.getBoundingClientRect(); return Math.hypot(e.clientX - b.x - b.width / 2, e.clientY - b.y - b.height / 2); };
    const [sign] = near.filter(({ el, d }) => d <= 0 && el.matches(".radio-hit, .anchor-hit")).sort((a, b) => middle(a) - middle(b));
    if (sign) return owner(sign.el);
    // A room's name lies over what is in the room, and gives way to it.
    const drawn = under.map((el) => el.closest("[data-drawn]")).find((el) => el && !el.matches(".label"));
    if (drawn) return drawn;
    const area = under.filter((el) => !el.matches(wide)).map(owner).find(Boolean) || null;
    const meant = ({ d }) => d <= 0 || (!area?.matches(".label") && d <= this._reachPx && d <= this._slack(p));
    // A wall shining through from another floor comes after all of this one's.
    const ghost = ({ el }) => el.matches(".trace-wall");
    const best = near.find((x) => !ghost(x) && meant(x)) || (!area?.matches(".stair-hit") && near.find((x) => ghost(x) && meant(x)));
    return best ? owner(best.el) : area;
  }

  // How far beside the drawing of a strip's or ring's object the pointer is,
  // in screen pixels: 0 on it.
  _beside(el, e, p) {
    const model = this._model, { type, id } = el.closest("[data-type]").dataset;
    const boxes = (els) => Math.min(...[...els].map((x) => {
      const b = x.getBoundingClientRect();
      return Math.hypot(Math.max(b.left - e.clientX, 0, e.clientX - b.right), Math.max(b.top - e.clientY, 0, e.clientY - b.bottom));
    }));
    const shape = (poly) => (inside(p, poly) ? 0 : Math.min(...edges(poly).map(([a, b]) => dist(p, project(p, a, b)))) / this._px);
    const drawn = (x) => shape([...x.points].map((q) => [q.x, q.y]));
    if (type === "radio") return boxes(el.parentNode.querySelectorAll("path"));
    const disc = (x) => Math.max(0, dist(p, [x.cx.baseVal.value, x.cy.baseVal.value]) - x.r.baseVal.value) / this._px;
    if (type === "anchor") return Math.min(boxes(el.parentNode.querySelectorAll("line")), disc(el.parentNode.querySelector("circle:not(.anchor-hit)")));
    if (type === "trace_wall") return drawn(el);
    if (type === "dimension") return boxes(el.previousElementSibling.querySelectorAll("line, text"));
    const o = this._objectOf(model, { type, id });
    if (!o) return Infinity;
    if (type === "wall") return shape(this._wallBody(o, model));
    // A device stands beside its wall; a door or window fills it.
    const symbol = (part) => this._svg.querySelector(`.sym[data-type="${type}"][data-id="${CSS.escape(id)}"] > ${part}`);
    if (type === "radiator") return drawn(symbol(".radiator"));
    if (type === "room_thermostat") return disc(symbol(".room-thermostat"));
    const [a, b] = this._onBody(o.line, model);
    return Math.max(0, dist(p, project(p, a, b)) - this._drawnWall(o.line, model) / 2) / this._px;
  }

  // The most a thin thing catches beside its drawing, in screen pixels.
  get _reachPx() { return this._coarse ? 8 : 3; }

  // How many screen pixels beside a thin thing still mean it: a few, more for
  // a finger, and never more than a small part of the way between the walls
  // around `p`, so that the narrowest room can be hit.
  _slack(p) {
    const model = this._model, bodies = (model.walls || []).map((w) => edges(this._wallBody(w, model))), gap = [0, 1].map((k) => {
      let before = Infinity, after = Infinity;
      for (const body of bodies) {
        for (const [a, b] of body) {
          if ((a[1 - k] > p[1 - k]) === (b[1 - k] > p[1 - k])) continue;
          const at = a[k] + (b[k] - a[k]) * (p[1 - k] - a[1 - k]) / (b[1 - k] - a[1 - k]) - p[k];
          if (at < 0) before = Math.min(before, -at); else after = Math.min(after, at);
        }
      }
      return before + after;
    });
    return Math.min(this._reachPx, Math.min(...gap) / this._px * 0.1);
  }

  // Take hold of an object where the pointer pressed it: at one of its grips
  // it stretches, anywhere else it moves. Only a selected object moves: the
  // first press on another one selects it, so nothing moves by accident.
  _grab(e, at, handle, hit) {
    const pressed = hit && selOf(hit);
    if (hit && (!this._isSelected(pressed.type, pressed.id) || e.ctrlKey || e.metaKey || e.shiftKey)) {
      this._pick(pressed, e);
      this._suppressClick = true;
      this._render();
      return;
    }
    // Of several, the one pressed leads, and the walls among them go along.
    const sel = pressed || this._selected;
    const obj = this._objectOf(this._model, sel);
    // A room is moved by its walls; doors, windows, radiators and walls move themselves.
    if (!(obj?.line || obj?.corners || obj?.point || obj?.roof) || !KINDS[sel.type].moves) return;
    const name = handle?.dataset.handle;
    // One dragged out of a stack's list comes under the pointer.
    const listed = !name && !!e.target.closest?.(".stack-row");
    this._gesture = { kind: name ? "handle" : "move", handle: name, sel, start: at, listed, house: clone(this._draft), moved: false,
      along: this._picks.filter((s) => s.type === "wall" && s.id !== sel.id).map((s) => s.id) };
    // An answer still on its way was for the floor before this drag.
    this._settleSeq = (this._settleSeq || 0) + 1;
    this._gesture.orig = this._floorOf(this._gesture.house);
    this._svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  // Does `line` for the selected object lie over another it may not share
  // its wall with?
  _clashes(model, sel, line) {
    const group = KINDS[sel.type]?.clash;
    if (!group) return false;
    const tol = this._axisTol(model);
    return Object.entries(KINDS).some(([type, kind]) => kind.clash === group
      && (model[kind.list] || []).some((o) => !(type === sel.type && o[kind.id] === sel.id) && o.line && overlapInside(o.line, line, tol)));
  }

  // The room, door, opening or radiator a selection points at.
  _objectOf(model, sel) {
    const kind = KINDS[sel?.type];
    // Of a room the part tapped, else its first here.
    const part = sel?.type === "room" && sel.part != null && model.rooms.find((r) => r.area_id === sel.id && partKey(r) === sel.part);
    if (part) return part;
    return kind ? (model[kind.list] || []).find((o) => o[kind.id] === sel.id) || null : null;
  }

  // Move or resize the selected object, from the state at the start of the drag.
  _dragTo(g, raw) {
    const unit = planUnit(this._model);
    if (!g.moved) {
      if (dist(raw, g.start) < unit * 0.4) return;
      g.moved = true;
      this._openStack = null;
      this._undo.push(clone(g.house));
      this._redo = [];
    }
    const d = [this._gridSnap(raw[0] - g.start[0]), this._gridSnap(raw[1] - g.start[1])];
    const model = this._model;
    if (g.kind === "below") {
      // The top end goes along the last run; it stops at a wall of this floor.
      const was = this._stairFromBelow(g.sel.id, model);
      const i = g.house.floors.findIndex((f) => f.id === model.id);
      const origStair = (g.house.floors[i - 1]?.stairs || []).find((t) => t.id === g.sel.id);
      if (!was || !origStair) return;
      const to = this._mapFrom(g.house.floors[i - 1]), orig = { ...origStair, line: origStair.line.map(to), below: true };
      const path = cleanPath(orig.line), [S, H] = path.slice(-2), len = dist(S, H) || 1, u = [(H[0] - S[0]) / len, (H[1] - S[1]) / len];
      const t = this._gridSnap((raw[0] - S[0]) * u[0] + (raw[1] - S[1]) * u[1]);
      const line = this._stairOfLength(orig, pathLength(path) - len + t, model);
      if (line) this._setStairFromBelow(this._draft, g.sel.id, line);
      else if (!g.refused) { this._toast(this.tr("not_taken")); g.refused = true; }
      g.dims = this._dimsForStair(line || was.line);
      return;
    }
    const obj = this._objectOf(model, g.sel);
    const orig = this._objectOf(g.orig, g.sel);
    if (g.sel.type === "radio") {
      obj.point = this._radioPoint(g.listed ? raw : orig.point.map((v, i) => v + raw[i] - g.start[i]), model, obj.id);
      return;
    }
    if (obj.roof) {
      // It stays under the roof: outside it goes no further.
      const p = this._skylightPoint(orig.roof.point.map((v, i) => v + raw[i] - g.start[i]), model, obj.id);
      if ((model.plan.svg || this._sideAt(p, model) !== this._outside) && !this._overSkylight({ ...obj.roof, point: p }, model, obj.id)) obj.roof.point = p;
      return;
    }
    if (g.sel.type === "block") {
      let [x0, y0, x1, y1] = bbox(orig.corners);
      if (g.kind !== "handle") {
        [x0, x1, y0, y1] = [x0 + d[0], x1 + d[0], y0 + d[1], y1 + d[1]];
      } else {
        // A side follows the pointer; the opposite side stays, and the two never cross.
        const [px, py] = this._onGrid(raw), min = this._blockMin(model);
        if (g.handle === "n") y0 = Math.min(py, y1 - min);
        if (g.handle === "s") y1 = Math.max(py, y0 + min);
        if (g.handle === "w") x0 = Math.min(px, x1 - min);
        if (g.handle === "e") x1 = Math.max(px, x0 + min);
      }
      obj.corners = [[x0, y0], [x1, y1]];
      g.dims = this._dimsForBlock(obj.corners);
      return;
    }
    if (g.sel.type === "wall") {
      const [a0, b0] = orig.line;
      // Loose from its neighbours, with all that goes along.
      const lone = this._goingWith([orig.id, ...g.along], g.orig).every((w) => this._isLoose(w.id));
      // Each way the wall may go, in turn: the first that fits is taken.
      const ways = [];
      if (g.kind === "handle") {
        const [end, other] = g.handle === "a" ? [a0, b0] : [b0, a0];
        // Corners that go along with this end are no target: the walls
        // joined at it, its own other end included.
        const carried = new Set((g.orig.walls || []).filter((w) => w.line.some((v) => pointKey(v) === pointKey(end))).flatMap((w) => w.line.map(pointKey)));
        // The floor's own corners first; the traced floor's only where no
        // wall of its own is in reach, as when a corner is drawn.
        const ownWall = (g.orig.walls || []).some((w) => !w.line.some((v) => pointKey(v) === pointKey(end)) && dist(raw, project(raw, ...w.line)) < this._snapReach);
        const corner = this._cornerNear(raw, carried, g.orig, [0]) || (ownWall ? null : this._cornerNear(raw, carried, g.orig, [1]));
        if (corner) {
          // Onto a corner: the end lands on it, and the wall stays straight
          // by moving across, whole, for what it lacks there - unless a
          // stair is in the way, as for every other move.
          const len = dist(a0, b0) || 1, u = [(b0[0] - a0[0]) / len, (b0[1] - a0[1]) / len];
          const d = [corner[0] - end[0], corner[1] - end[1]], along = d[0] * u[0] + d[1] * u[1];
          const across = [d[0] - u[0] * along, d[1] - u[1] * along], from = [other[0] + across[0], other[1] + across[1]];
          const clear = dist(this._stairShift(orig, across, model), across) < this._touch
            && dist(this._stairEnd(from, corner, orig.thickness, model, this._wallBody(orig)), corner) < this._touch;
          if (clear) {
            const moves = new Map([[pointKey(end), [...corner]]]);
            // Joined, the square rule carries its other end across with it;
            // alone, that rule is not asked, so it goes here.
            if (lone) moves.set(pointKey(other), from);
            ways.push({ moves, fixed: new Set() });
          }
        }
        // Else the end stays square to the other one, which stays.
        ways.push({
          moves: new Map([[pointKey(end), this._stairEnd(other, this._orthoPoint(other, raw, carried, g.orig), orig.thickness, model, this._wallBody(orig))]]),
          fixed: new Set([pointKey(other)]),
        });
      } else {
        // A wall joined to others moves only across itself: along, it would bend them.
        // Each way it catches onto the line of a wall corner, as when drawn.
        const len = dist(a0, b0) || 1, u = [(b0[0] - a0[0]) / len, (b0[1] - a0[1]) / len], n = [-u[1], u[0]];
        const pull = [raw[0] - g.start[0], raw[1] - g.start[1]], dot = (a, b) => a[0] * b[0] + a[1] * b[1];
        // Corners on its own line move with it: they are no target.
        const across = this._moveAlong(a0, n, dot(pull, n), (v, t) => Math.abs(t) < 1e-6, g.orig);
        let along = 0;
        if (lone) {
          // Alone, either end may come to lie in line with a corner.
          const own = new Set([pointKey(a0), pointKey(b0)]), skip = (v, t) => own.has(pointKey(v)) || Math.abs(t) < 1e-6;
          const ends = [a0, b0].map((q) => this._catchAlong(q, u, dot(pull, u), skip, g.orig)).filter((t) => t != null);
          along = ends.length ? ends.sort((x, y) => Math.abs(x - dot(pull, u)) - Math.abs(y - dot(pull, u)))[0] : this._moveAlong(a0, u, dot(pull, u), () => true, g.orig);
        }
        const step = [n[0] * across + u[0] * along, n[1] * across + u[1] * along];
        const shift = this._stairShift(orig, step, model, lone);
        const going = g.orig.walls.filter((w) => w.id === orig.id || g.along.includes(w.id));
        ways.push({ moves: new Map(going.flatMap((w) => w.line).map((q) => [pointKey(q), [q[0] + shift[0], q[1] + shift[1]]])), fixed: new Set() });
      }
      let fail = null;
      for (const { moves, fixed } of ways) {
        // Restart from the state at the start of the drag every time.
        for (const kind of MOVED) model[kind] = clone(g.orig[kind] || []);
        this._moveWalls(model, g.orig, [orig.id, ...g.along], moves, fixed);
        // Locked sizes of the doors and windows on its walls hold, and no
        // wall goes into a stair.
        fail = !this._keepKnees(g.orig, model) ? "not_taken" : !this._togetherHolds(g.orig, model) ? "together_locked" : !this._keepLocks(g.orig, model) || !this._measuresHold(g.orig, model) ? "size_locked" : !this._stairsClear(g.orig, model) ? "stair_in_way" : null;
        if (!fail) break;
      }
      if (fail === "size_locked") {
        for (const kind of MOVED) model[kind] = clone(g.orig[kind] || []);
        this._derive(model);
        if (!g.refused) this._toast(this.tr("size_locked"));
        g.refused = true;
      } else if (fail) {
        // A wall joined to it would go into a stair: it stays where it last could be.
        for (const kind of MOVED) model[kind] = clone((g.good || g.orig)[kind] || []);
        this._derive(model);
        if (!g.refused) this._toast(this.tr(fail));
        g.refused = true;
      } else {
        g.good = { ...Object.fromEntries(MOVED.map((k) => [k, clone(model[k] || [])])) };
      }
      { const wall = this._objectOf(model, g.sel); g.dims = this._dimsForWall(wall.line, wall.ref); }
      return;
    }
    if (g.sel.type === "stair") {
      g.dims = "";
      const [a0, b0] = orig.line;
      g.under ||= this._wallsUnder(orig, g.orig);
      // It goes as far as it fits, and catches onto the wall it meets.
      const refuse = () => { if (!g.refused) this._toast(this.tr("not_taken")); g.refused = true; };
      const place = (want, free, end = null) => {
        const now = { ...orig, line: cleanPath(obj.line), widths: runWidths(obj) };
        const fitted = end ? this._turnInto(now, want, end, model, free, g.under) : this._stairTowards(between(now, want), model, free, g.under);
        if (!fitted) { refuse(); return; }
        obj.line = fitted.line;
        // Stopped on the way across, a width is still in whole cm.
        Object.assign(obj, storedWidths(runWidths(fitted).map((w, i) => this._stairWidth(w, Math.floor) ?? want.widths[i])));
      };
      const path = cleanPath(orig.line), widths = runWidths(orig), i = Number(g.handle?.slice(1));
      if (g.kind !== "handle") { place({ line: path.map((q) => [q[0] + d[0], q[1] + d[1]]), widths }, "all"); return; }
      if (g.handle === "cut") {
        // Where the stair becomes the floor above's, in whole percent.
        obj.cut = this._cutOf(orig, Math.round(pathPosition(orig.line, raw) / (pathLength(orig.line) || 1) * 100) / 100);
        return;
      }
      if (g.handle === "a" || g.handle === "b") {
        // An end lengthens the flight, or turns it; the other end stays.
        const want = this._pulled(orig, g.handle, this._onGrid(raw), cleanPath(obj.line).length > path.length);
        if (want) place(want, g.handle, g.handle); else refuse();
        return;
      }
      const units = this._runUnits(orig), half = halfOf(units);
      if (g.handle[0] === "c") {
        // A corner goes along one of its runs, which gets longer or shorter;
        // the runs on the other side go along, the far end stays.
        const p = this._onGrid(raw), dir = (k) => { const l = dist(path[k], path[k + 1]) || 1; return [0, 1].map((x) => (path[k + 1][x] - path[k][x]) / l); };
        const go = (v) => (p[0] - path[i][0]) * v[0] + (p[1] - path[i][1]) * v[1];
        const [u, v] = [dir(i - 1), dir(i)], beyond = Math.abs(go(v)) >= Math.abs(go(u));
        const run = beyond ? i : i - 1, least = this._leastRun(units, run);
        const room = Math.max(0, dist(path[run], path[run + 1]) - least);
        const t = beyond ? Math.min(go(v), room) : Math.max(go(u), -room), way = beyond ? v : u;
        place({ line: path.map((q, k) => ((beyond ? k <= i : k >= i) ? [q[0] + way[0] * t, q[1] + way[1] * t] : q)), widths }, "none");
        return;
      }
      // A side moves across its run; the other side stays, in whole cm.
      const n = normal(path[i], path[i + 1]), sign = g.handle[0] === "l" ? 1 : -1;
      const off = ((raw[0] - path[i][0]) * n[0] + (raw[1] - path[i][1]) * n[1]) * sign;
      const width = this._stairWidth(this._toMetres(off + half(i)));
      if (width == null) { refuse(); return; }
      const shift = (this._toUnits(width) - units[i]) / 2 * sign;
      place({ line: shiftRun(path, i, shift), widths: widths.map((w, k) => (k === i ? width : w)) }, g.handle);
      return;
    }
    const [a0, b0] = orig.line;
    // It stops where it last fit: not over what it may not lie on.
    const was = obj.line;
    const settle = () => { if (this._clashes(model, g.sel, obj.line) && !this._clashes(model, g.sel, was)) obj.line = was; };
    if (g.kind === "handle") {
      // One end follows the pointer along the wall, the other stays; the
      // wall's corners are the limit.
      const fixed = g.handle === "a" ? b0 : a0;
      const wall = this._ownWall(orig, g.orig);
      const moving = wall ? project(this._snap(raw), wall[0], wall[1]) : project(this._snap(raw), a0, b0, true);
      if (dist(fixed, moving) < unit) return;
      obj.line = g.handle === "a" ? [moving, fixed] : [fixed, moving];
      settle();
    } else {
      // An object moves only along the walls of its own room, and stays its room's.
      const c = mid(a0, b0);
      const own = this._ownSides(orig, g.orig);
      const placed = this._placeOnWall([c[0] + d[0], c[1] + d[1]], dist(a0, b0), own, own ? Infinity : undefined);
      if (!placed) return;
      // What is locked holds: it does not move off its sizes.
      if (!this._holds(orig, placed.line, g.orig)) {
        if (!g.refused) this._toast(this.tr("size_locked"));
        g.refused = true;
        return;
      }
      obj.line = sameWay(orig.line, placed.line);
      settle();
      // A room is not yet known: the rooms beside it are worked out.
      if (!this._ownSides(orig, g.orig) || orig.areas?.includes("")) {
        if (g.sel.type === "door") obj.areas = this._doorSides(...placed.line);
        else { const [left, right] = this._areasBeside(...placed.line); obj.area_id = left || right || ""; }
      }
    }
    g.dims = this._dimsForSegment(obj.line, model, obj);
  }

  _onPointerMove(e) {
    if (this._navigateMove(e)) return;
    this._hoverAt = { clientX: e.clientX, clientY: e.clientY };
    if (e.pointerType === "mouse" && !this._gesture) this._openStackAt(this._stackUnder(e));
    if (!this._gesture) this._showCursor();
    if (!this._gesture) {
      if (this._editing && this._tool === "wall") {
        // Before the first corner too: where it would start, and whether it docks.
        this._hover = this._chain?.length ? this._wallPoint(this._chain[this._chain.length - 1], this._point(e)) : this._snap(this._point(e));
        this._renderPlan(this._model);
      } else if (this._editing && this._tool === "split") {
        this._hover = this._splitAt(this._point(e));
        this._renderPlan(this._model);
      }
      return;
    }
    if (this._gesture.kind) {
      this._dragTo(this._gesture, this._point(e));
      this._renderPlan(this._model);
      // The typed sizes follow the drag.
      const obj = this._objectOf(this._model, this._gesture.sel);
      if (obj?.line && this._hasScale()) {
        for (const [name, cm] of Object.entries(this._segmentSizes(obj.line, this._model, obj.area_id))) {
          const field = this.shadowRoot.querySelector(`.details [data-field="${name}"]`);
          if (field && cm !== null) field.value = cm;
        }
      }
      return;
    }
    const raw = KINDS[this._tool]?.onGrid ? this._onGrid(this._point(e)) : this._snap(this._point(e));
    const p = this._tool === "room" ? this._roomCorner(this._gesture.start, raw) : raw;
    this._gesture.end = p;
    const [a, b] = [this._gesture.start, p];
    if (this._tool === "room" || this._tool === "stair" || this._tool === "block") {
      const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
      this._gesture.preview = `<rect class="preview" x="${x}" y="${y}" width="${Math.abs(a[0] - b[0])}" height="${Math.abs(a[1] - b[1])}"/>`;
      this._gesture.dims = this._tool === "block" ? this._dimsForBlock([a, b]) : this._dimsForRoom(rectShape([a, b]), this._model);
    } else if (this._tool === "measure" || this._tool === "dimension") {
      const between = this._measureBetween(a, b);
      this._gesture.preview = between ? `<line class="preview measure" x1="${between[0][0]}" y1="${between[0][1]}" x2="${between[1][0]}" y2="${between[1][1]}"/>` : "";
      this._gesture.dims = between ? this._dimChain(between, normal(...between)) : "";
    } else {
      const [s, t] = this._snapToEdge(a, b);
      this._gesture.preview = `<line class="preview ${this._tool}" x1="${s[0]}" y1="${s[1]}" x2="${t[0]}" y2="${t[1]}"/>`;
      this._gesture.dims = this._dimsForSegment([s, t], this._model);
    }
    this._renderPlan(this._model);
  }

  _onPointerUp(e) {
    if (this._navigateUp(e) && !this._gesture) return;
    const g = this._gesture;
    if (!g) return;
    this._gesture = null;
    this._svg.releasePointerCapture?.(e.pointerId);
    if (g.kind) {
      // A drag is not also a tap: the click that follows changes nothing.
      this._suppressClick = g.moved;
      // Several selected and one just tapped: that one alone.
      if (!g.moved && this._many) { this._selected = g.sel; this._suppressClick = true; }
      this._render();
      if (g.moved) { this._reside(this._draft); this._settle(); this._autosave(); }
      return;
    }
    const [a, b] = [g.start, g.end];
    const unit = planUnit(this._model);
    let drawn = null;
    if (dist(a, b) < unit) {
      // A tap draws a door of the common width, its middle where it was.
      if (this._tool !== "door") { this._render(); return; }
      this._suppressClick = true;
      drawn = this._doorAt(this._point(e));
      if (!drawn) { this._refuseInput(this.tr("door_no_room")); return; }
    }
    if (this._tool === "stair") {
      if (Math.abs(a[0] - b[0]) < unit || Math.abs(a[1] - b[1]) < unit) { this._render(); return; }
      // Up along the longer side, the way it was drawn; as wide as the other.
      const along = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : 1;
      // The flight in the rectangle from p to q.
      const flight = (p, q) => {
        const m = (p[1 - along] + q[1 - along]) / 2;
        return { line: [along ? [m, p[1]] : [p[0], m], along ? [m, q[1]] : [q[0], m]], width: this._toMetres(Math.abs(q[1 - along] - p[1 - along])) ?? 1 };
      };
      const drawn = flight(a, b);
      // In whole centimetres, as it is typed.
      const width = this._stairWidth(drawn.width);
      if (width == null) { this._refuseInput(); return; }
      // Its edges catch onto the walls they come near; over a wall, it ends
      // at the first one from where the drawing began, each way for itself.
      let fitted = this._fitStair({ ...drawn, width }, this._model, "edges", new Map());
      if (!fitted) {
        let c = a;
        for (const step of [(t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], (t, q) => [q[0] + (b[0] - q[0]) * t, q[1]], (t, q) => [q[0], q[1] + (b[1] - q[1]) * t]]) {
          const from = c, build = (t) => flight(a, step(t, from));
          c = step(this._furthest(build, this._model, new Map()), from);
        }
        fitted = this._fitStair(flight(a, c), this._model, "edges", new Map());
      }
      const kept = fitted && this._stairWidth(runWidths(fitted)[0], Math.floor);
      if (!kept || dist(...fitted.line) < unit) { this._refuseInput(); return; }
      const id = uid("stair");
      this._change((m) => (m.stairs ||= []).push({ id, line: fitted.line, width: kept }));
      this._selected = { type: "stair", id };
      this._render();
      return;
    }
    if (this._tool === "block") {
      const [x0, y0, x1, y1] = bbox([a, b]);
      if (x1 - x0 < this._blockMin() || y1 - y0 < this._blockMin()) { this._refuseInput(); this._render(); return; }
      const id = uid("block");
      this._change((m) => (m.blocks ||= []).push({ id, corners: [[x0, y0], [x1, y1]] }));
      this._selected = { type: "block", id };
      this._render();
      return;
    }
    if (this._tool === "room") {
      if (Math.abs(a[0] - b[0]) < unit || Math.abs(a[1] - b[1]) < unit) { this._render(); return; }
      const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
      const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
      const corners = rectShape([[x0, y0], [x1, y1]]);
      const pending = uid(NEW_ROOM);
      this._change((m) => {
        corners.forEach((q, i) => this._addWalls(m, q, corners[(i + 1) % 4]));
        m.rooms.push({ area_id: pending, point: [(x0 + x1) / 2, (y0 + y1) / 2], svg_id: null });
      });
      this._selected = { type: "room", id: pending };
      this._render();
      return;
    }
    if (this._tool === "dimension") {
      if (!planScale(this._model.plan)) { this._toast(this.tr("no_scale")); this._render(); return; }
      const span = this._spanBetween(a, b);
      if (!span?.from) { this._toast(this.tr("measure_no_wall")); this._render(); return; }
      const faces = [span.from, span.to].map(({ wall, out }) => ({ wall: wall.id, side: Math.sign(out[this._acrossAxis(wall)]) || 1 }));
      const metres = this._faceGap(faces, this._model);
      if (span.from.wall.id === span.to.wall.id || this._acrossAxis(span.from.wall) == null || this._acrossAxis(span.from.wall) !== this._acrossAxis(span.to.wall) || metres == null) {
        this._toast(this.tr("dimension_square"));
        this._render();
        return;
      }
      const id = uid("dim");
      this._change((m) => (m.dimensions ||= []).push({ id, faces, metres: Math.round(metres * 1000) / 1000 }));
      this._selected = { type: "dimension", id };
      this._showCard();
      this._render();
      this.shadowRoot.querySelector('.details [data-field="dimension-metres"]')?.focus();
      return;
    }
    if (this._tool === "measure") {
      const between = this._measureBetween(a, b);
      if (!between) { this._toast(this.tr("measure_no_wall")); this._render(); return; }
      this._measureLine = between;
      this._selected = { type: "measure", id: "measure" };
      this._showCard();
      this._render();
      this.shadowRoot.querySelector('.details [data-field="measure-length"]')?.focus();
      return;
    }
    if (!drawn && !this._canAdd(mid(a, b))) { this._refuseInput(); return; }
    const [s, t] = drawn || this._snapToEdge(a, b);
    // Drawing over a door, window or radiator of the same kind makes it
    // longer instead of adding a second one on top.
    const kind = KINDS[this._tool].list;
    const hit = (this._model[kind] || []).find((o) => o.line && overlapOnWall(o.line, [s, t], unit));
    if (hit) {
      const wall = this._ownWall(hit, this._model);
      const span = spanOnWall(hit.line, [s, t]);
      const longer = sameWay(hit.line, wall ? span.map((q) => project(q, ...wall)) : span);
      if (!this._holds(hit, longer, this._model)) this._toast(this.tr("size_locked"));
      else if (this._clashes(this._model, { type: this._tool, id: hit.id }, longer)) { this._refuseInput(); return; }
      else this._change((m) => { m[kind].find((o) => o.id === hit.id).line = longer; });
      this._selected = { type: this._tool, id: hit.id };
      this._render();
      return;
    }
    // Not over what it may not share its wall with: a door on a window.
    if (this._clashes(this._model, { type: this._tool, id: null }, [s, t])) { this._refuseInput(); return; }
    const [left, right] = this._areasBeside(s, t);
    if (this._tool === "door") {
      const id = uid("door"), areas = this._doorSides(s, t);
      this._change((m) => m.doors.push({ id, areas, entity_id: null, line: [s, t] }));
      this._selected = { type: "door", id };
    } else if (this._tool === "radiator") {
      const id = uid("radiator");
      this._change((m) => (m.radiators ||= []).push({ id, area_id: left || right || "", entity_id: null, line: [s, t] }));
      this._selected = { type: "radiator", id };
    } else {
      const id = uid("opening");
      this._change((m) => m.openings.push({ id, area_id: left || right || "", entity_id: null, ...this._delays, line: [s, t] }));
      this._selected = { type: "opening", id };
    }
    this._render();
  }

  _onPlanClick(e) {
    if (this._suppressClick) { this._suppressClick = false; return; }
    if (this._tapStack(e)) return;
    if (!this._editing) this._openStackAt(null);
    const target = this._hitOf(e);
    if (this._editing && this._tool === "wall") {
      const chain = this._chain || [];
      const last = chain[chain.length - 1];
      // Walls meet at right angles: each one runs across or down from the last corner.
      const p = last ? this._wallPoint(last, this._point(e)) : this._snap(this._point(e));
      // A tap on the last corner again ends the wall.
      if (last && dist(this._point(e), last) < this._handleRadius() * 1.5) { this._endChain(); return; }
      if (!last) { this._chain = [p]; this._hover = p; this._renderPlan(this._model); return; }
      const free = new Set(this._freeFaces(this._model).map((f) => f.key));
      // Back at the start or onto a wall there was: the wall is done, and a
      // space it closed is picked, to become a room.
      const closed = this._joins(p, this._model);
      const step = this._undo.at(-1);
      this._change((m) => this._addWalls(m, last, p));
      if (this._undo.at(-1) === step) return;  // refused: still at the last corner
      (this._chains ||= new WeakMap()).set(this._undo.at(-1), chain);
      this._chain = [...chain, p];
      if (closed) {
        const fresh = this._freeFaces(this._model).find((f) => !free.has(f.key));
        this._endChain(fresh ? { type: "face", id: fresh.key } : null);
      }
      return;
    }
    if (this._editing && this._tool === "split") {
      const split = this._splitAt(this._point(e));
      if (split) this._splitWall(split);
      return;
    }
    if (this._editing && this._tool === "anchor") {
      // The point this floor is laid on the others by; it catches on corners,
      // the traced floor's too.
      const p = this._snap(this._point(e));
      this._change((m) => { m.anchor = p; });
      this._selected = { type: "anchor", id: "anchor" };
      this._render();
      return;
    }
    if (this._editing && this._tool === "room_thermostat") {
      // A tap on or beside a wall puts the box there, in the room tapped.
      const placed = this._thermostatAt(this._point(e));
      if (!placed) return;
      const [left, right] = this._areasBeside(...placed.line);
      const area = placed.tapped || left || right || "";
      const id = uid("room_thermostat");
      this._change((m) => (m.room_thermostats ||= []).push({ id, area_id: area, entity_id: null, line: placed.line }));
      this._selected = { type: "room_thermostat", id };
      this._render();
      return;
    }
    if (this._editing && this._tool === "assign") {
      // Text drawn on top of a room must not swallow the tap.
      const shape = this.shadowRoot.elementsFromPoint(e.clientX, e.clientY)
        .find((el) => el instanceof SVGGeometryElement && el.id && el.closest("g.import"));
      if (shape) {
        const room = this._model.rooms.find((r) => r.svg_id === shape.id);
        this._selected = room ? selOfRoom(room) : { type: "shape", id: shape.id };
        this._render();
      }
      return;
    }
    if (this._editing && this._tool === "skylight") {
      const p = this._skylightPoint(this._point(e), this._model), area = this._model.plan.svg ? this._areaAt(p) : this._sideAt(p, this._model);
      if (area === this._outside) { this._refuseInput(); return; }
      const id = uid("opening"), last = (this._whole(this._draft).openings.filter((o) => o.roof).at(-1) || {}).roof;
      const { width, height } = last || SKYLIGHT_SIZE;
      if (this._overSkylight({ point: p, width, height }, this._model)) { this._refuseInput(); return; }
      this._change((m) => m.openings.push({ id, area_id: area || "", entity_id: null, ...this._delays, line: null, roof: { point: p, width, height } }));
      this._selected = { type: "opening", id };
      this._showCard();
      this._render();
      return;
    }
    if (this._editing && this._tool === "radio") {
      const id = uid("radio"), p = this._radioPoint(this._point(e), this._model);
      if (this._held) {
        this._placeHeld(p);
        this._selected = null;
        this._render();
        return;
      }
      this._change((m) => (m.radios ||= []).push({ id, node: "", point: p }));
      this._selected = { type: "radio", id };
      this._showCard();
      this._render();
      return;
    }
    if (this._editing && this._tool !== "select") return;
    if (target?.dataset?.type) {
      this._pick(selOf(target), e);
    } else {
      this._selected = null;
    }
    this._render();
  }

  // The wall being drawn is done; `select` what it closed.
  _endChain(select = null) {
    this._chain = null;
    this._hover = null;
    if (select) { this._selected = select; this._tool = "select"; }
    this._render();
  }

  // One of a few values that always all exist: all in sight, one of them on.
  // A change arrives like that of any other field. `colour`: what a value is
  // drawn in on the plan, as a dot before its name.
  _toggle(field, label, options, current) {
    return `<div class="toggle-field" role="radiogroup" aria-label="${esc(label)}"><span>${esc(label)}</span>
      <div class="halves">${options.map((o) => `<label><input type="radio" name="${field}" data-field="${field}" value="${esc(o.value)}" ${o.value === current ? "checked" : ""}><span>${o.colour ? `<i style="background:${o.colour}"></i>` : ""}${esc(optionText(o))}</span></label>`).join("")}</div></div>`;
  }

  // Up to five choices are a dropdown; more are typed with suggestions,
  // because a long list is faster to search than to scroll.
  // `makes`: the field also makes a new one of that kind, an area or a unit;
  // its name is typed, so it is never a dropdown. `hint`: what is typed in
  // it, where no label says it; `label`: its name where none is shown.
  _choice(field, options, current, { makes = null, hint = null, label = null } = {}) {
    if (makes) this._makes.set(field, makes); else this._makes.delete(field);
    const named = label || hint ? `aria-label="${esc(label || hint)}"` : "";
    if (options.length <= 5 && !makes) {
      return `<span class="select"><select data-field="${field}" ${named}>${options.map((o) => `<option value="${esc(o.value)}" ${o.value === current ? "selected" : ""}>${esc(optionText(o))}</option>`).join("")}</select></span>`;
    }
    this._choices.set(field, options);
    const now = options.find((o) => o.value === current);
    return `<div class="ac"><input type="text" class="choice" data-field="${field}" data-current="${esc(current ?? "")}" value="${esc(now ? optionText(now) : "")}"
      autocomplete="off" spellcheck="false" placeholder="${esc(hint || this.tr("search"))}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="ac-${field}" ${named}>
      <div class="ac-list" role="listbox" id="ac-${field}" hidden></div></div>`;
  }

  // The suggestion list under an autocomplete field: every choice whose
  // label contains what was typed, best (starts with it) first.
  _acShow(input, query) {
    const options = this._choices.get(input.dataset.field) || [];
    const q = query.trim().toLocaleLowerCase();
    const text = (o) => (o.note ? `${o.label} ${o.note}` : o.label).toLocaleLowerCase();
    const hits = !q ? options : [
      ...options.filter((o) => text(o).startsWith(q)),
      ...options.filter((o) => !text(o).startsWith(q) && text(o).includes(q)),
    ];
    const list = input.nextElementSibling;
    const items = hits.map((o) => ({ data: `data-value="${esc(o.value)}"`, html: `${o.icon ? `<ha-icon icon="${o.icon}"></ha-icon>` : ""}${esc(o.label)}${o.note ? ` <span class="unit-of">${esc(o.note)}</span>` : ""}` }));
    const makes = this._makes.get(input.dataset.field), taken = makes === "unit" ? this._unitNamed(query) : makes && this._areaNamed(query);
    if (makes) {
      const name = query.trim(), icon = `<ha-icon icon="${ICON.add}"></ha-icon>`;
      if (!q) items.unshift({ data: "data-new", html: `${icon}${esc(this.tr(`${makes}_new`))}` });
      // A label of that name is offered itself.
      else if (!taken && !hits.some((o) => o.label.trim().toLocaleLowerCase() === q)) items.push({ data: `data-create="${esc(name)}"`, html: `${icon}${esc(this.tr("area_create", { name }))}` });
    }
    this._acIndex = items.length ? 0 : -1;
    list.innerHTML = items.length
      ? items.map((o, i) => `<div class="ac-item ${i === 0 ? "active" : ""}" role="option" id="${list.id}-${i}" ${o.data}>${o.html}</div>`).join("")
      : `<div class="ac-none">${esc(taken ? this.tr(`${makes}_exists`, { name: query.trim() }) : this.tr("no_match"))}</div>`;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    this._acActive(input);
  }

  _acMove(input, step) {
    const items = [...input.nextElementSibling.querySelectorAll(".ac-item")];
    if (!items.length) return;
    this._acIndex = (this._acIndex + step + items.length) % items.length;
    items.forEach((el, i) => el.classList.toggle("active", i === this._acIndex));
    items[this._acIndex].scrollIntoView({ block: "nearest" });
    this._acActive(input);
  }

  // Tells a screen reader which suggestion the keys are on.
  _acActive(input) {
    const item = input.nextElementSibling.querySelector(".ac-item.active");
    if (item) input.setAttribute("aria-activedescendant", item.id); else input.removeAttribute("aria-activedescendant");
  }

  _acPick(input, item) {
    input.nextElementSibling.hidden = true;  // chosen: the card may be drawn anew
    input.nextElementSibling.hidden = true;
    if (item.dataset.new !== undefined) {
      // The field now takes the name of the new area.
      input.value = "";
      input.placeholder = this.tr(`${this._makes.get(input.dataset.field)}_name`);
      input.focus();
    } else if (item.dataset.create) {
      const field = input.dataset.field;
      if (this._makes.get(field) === "unit") this._createUnit(field, item.dataset.create); else this._createArea(field, item.dataset.create);
    }
    else this._applyField(input.dataset.field, item.dataset.value);
  }

  // A new area in Home Assistant, on the floor shown, given to what is
  // selected. It exists at once, as an area made in Home Assistant does,
  // whether or not the plan is saved.
  async _createArea(field, name) {
    const sel = this._selected, floor = this._model;
    if (this._creatingArea) return;  // a second press while the first is under way
    this._creatingArea = true;
    try {
      const area = await this._hass.callWS({ type: "config/area_registry/create", name, ...(floor.floor_id ? { floor_id: floor.floor_id } : {}) });
      // Home Assistant tells every page of it a moment later.
      if (!this._hass.areas?.[area.area_id]) this._hass = { ...this._hass, areas: { ...this._hass.areas, [area.area_id]: area } };
      // Something else was picked meanwhile: the area waits among those without a space.
      if (this._selected?.type === sel?.type && this._selected?.id === sel?.id) this._applyField(field, area.area_id);
      else this._render();
    } catch (err) {
      console.error(`${this._domain}: area not created`, err);
      this._toast(this.tr("area_failed", { reason: this._reason(err) }));
      this._render();
    } finally {
      this._creatingArea = false;
    }
  }

  // The labels of Home Assistant that are no unit yet, by name.
  get _freeLabels() {
    const units = new Set(this._units.map((u) => u.label_id));
    return [...(this._labels || new Map())].filter(([id]) => !units.has(id)).sort(([, a], [, b]) => a.localeCompare(b));
  }

  _unitNamed(name) {
    const n = name.trim().toLocaleLowerCase();
    return this._units.find((u) => u.name.trim().toLocaleLowerCase() === n) || null;
  }

  // A new unit: the label of that name, made in Home Assistant where there is
  // none. Named in a room's card, the room is in it at once.
  async _createUnit(field, name) {
    const sel = this._selected;
    if (this._creatingUnit) return;  // a second press while the first is under way
    this._creatingUnit = true;
    try {
      const there = this._freeLabels.find(([, label]) => label.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase());
      let id = there?.[0];
      if (!id) {
        ({ label_id: id } = await this._hass.callWS({ type: "config/label_registry/create", name }));
        // Home Assistant tells every page of it a moment later.
        (this._labels ||= new Map()).set(id, name);
      }
      if (!this._editing) throw new Error(this.tr("not_taken"));
      this._addUnit(id);
      if (field === "room-unit") await this._giveUnit(sel.id, id);
      // Something else was picked meanwhile: that stays picked.
      else if (JSON.stringify(this._selected) !== JSON.stringify(sel)) this._render();
      else { this._selected = { type: "unit", id }; this._render(); }
    } catch (err) {
      console.error(`${this._domain}: unit not created`, err);
      this._toast(this.tr("unit_failed", { reason: this._reason(err) }));
      this._render();
    } finally {
      this._creatingUnit = false;
    }
  }

  _addUnit(id) { this._change((m, h) => { (h.units ||= []).push({ label_id: id, cold: false }); }); }

  // Put an area into a unit, or into none: a unit is a label the area has in
  // Home Assistant, which holds at once there. Its other labels stay.
  async _giveUnit(areaId, labelId) {
    const units = new Set(this._units.map((u) => u.label_id));
    const labels = [...(this._hass.areas[areaId]?.labels || []).filter((l) => !units.has(l)), ...(labelId ? [labelId] : [])];
    try {
      const area = await this._hass.callWS({ type: "config/area_registry/update", area_id: areaId, labels });
      // Home Assistant tells every page of it a moment later.
      this._hass = { ...this._hass, areas: { ...this._hass.areas, [areaId]: { ...this._hass.areas[areaId], ...area } } };
    } catch (err) {
      console.error(`${this._domain}: unit not changed`, err);
      this._toast(this.tr("unit_failed", { reason: this._reason(err) }));
    }
    this._render();
  }

  // The area of that name, on any floor: Home Assistant has each name once.
  _areaNamed(name) {
    const n = name.trim().toLocaleLowerCase();
    return Object.values(this._hass.areas || {}).find((a) => a.name.trim().toLocaleLowerCase() === n) || null;
  }

  _onAcEvent(e) {
    const input = e.composedPath().find((el) => el.classList?.contains("choice"));
    if (e.type === "pointerdown") {
      const item = e.composedPath().find((el) => el.classList?.contains("ac-item"));
      if (!item) return;
      e.preventDefault();  // keep the focus, so blur does not close the list first
      this._acPick(item.closest(".ac").querySelector("input"), item);
      return;
    }
    if (!input) return;
    if (e.type === "focusin") { input.select(); this._acShow(input, ""); }
    else if (e.type === "input") this._acShow(input, input.value);
    else if (e.type === "focusout") {
      // Leaving without a pick keeps what was there.
      input.nextElementSibling.hidden = true;
      input.setAttribute("aria-expanded", "false");
      const now = (this._choices.get(input.dataset.field) || []).find((o) => o.value === input.dataset.current);
      input.value = now ? optionText(now) : input.defaultValue;
    } else if (e.type === "keydown") {
      e.stopPropagation();  // Escape and Delete belong to the field here, not the plan
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); this._acMove(input, e.key === "ArrowDown" ? 1 : -1); }
      else if (e.key === "Enter") {
        e.preventDefault();
        const item = input.nextElementSibling.querySelectorAll(".ac-item")[this._acIndex];
        if (item) this._acPick(input, item);
      } else if (e.key === "Escape") {
        // First the list, with what was there before; then the field.
        const list = input.nextElementSibling;
        if (list.hidden) { input.blur(); return; }
        list.hidden = true;
        input.setAttribute("aria-expanded", "false");
        const now = (this._choices.get(input.dataset.field) || []).find((o) => o.value === input.dataset.current);
        input.value = now ? optionText(now) : input.defaultValue;
      }
    }
  }

  _onChange(e) {
    const field = e.target.dataset?.field;
    if (!field || e.target.classList.contains("choice")) return;  // picked from its list instead
    if (this._replacing) return;  // the card is drawn anew, nobody left the field
    this._typing = false;
    this._changing = true;
    try { this._applyField(field, e.target.value); } finally { this._changing = false; }
  }

  // A typed value that cannot be taken: say so, and show the old one again.
  // `why`: the reason, where there is one to tell.
  _refuseInput(why = this.tr("not_taken")) {
    this._toast(why);
    this._render();
  }

  _applyField(field, value) {
    if (field.startsWith("many-")) { this._applyMany(field.slice(5), value); return; }
    if (field === "door-angle" && value !== "") {
      const deg = Number(value);
      if (!Number.isInteger(deg) || deg < 0 || deg > this._maxDoorAngle) { this._refuseInput(); return; }
    }
    if (COVERS.some((name) => field === `at-${name}`)) {
      const entity = this._objectOf(this._whole(this._house), this._selected)?.[field.slice(3)];
      if (entity) this._moveCover(entity, "set_cover_position", { position: Number(value) });
      return;
    }
    if (field === "mesh-net") this.__held = null;
    if (field === "mesh-net") { this._lookBack(this._heatDays, value); return; }
    if (field === "heat-days") { this._lookBack(Number(value)); return; }
    if (field === "heat-step") { this._heatStep = Number(value); this._render(); return; }
    if (field === "mesh-by") { this._meshBy = value; this._render(); return; }
    if (field === "floor") {
      this._floor = value;
      this._selected = null;
      this._chain = null; this._hover = null;
      this._measureLine = null;  // measured on the floor left behind
      this._render();
      this._settle();
      return;
    }
    if (!this._editing) return;
    const sel = this._selected;
    if (field === "room-unit") { this._giveUnit(sel.id, value); return; }
    if (field === "unit-add") {
      if (!value) return;
      this._addUnit(value);
      this._selected = { type: "unit", id: value };
      this._render();
      return;
    }
    if (field === "stair-corner") {
      this._change((m) => { this._objectOf(m, sel).winding = value === "steps"; });
      return;
    }
    if (field.startsWith("stair-width-")) {
      const cm = parseNumber(value);
      const [narrowest, widest] = this._stairWidths;
      if (!(cmToMetres(cm) >= narrowest) || cmToMetres(cm) > widest) { this._refuseInput(); return; }
      const stair = this._objectOf(this._model, sel);
      if (!stair) { this._refuseInput(); return; }
      // As wide as it fits: to both sides, then on to the side still free.
      const under = this._wallsUnder(stair, this._model), run = Number(field.slice(12));
      const grown = (from, side) => (t) => {
        const widths = runWidths(from), was = widths[run];
        widths[run] = was + (cmToMetres(cm) - was) * t;
        return { ...from, line: shiftRun(from.line, run, side * (this._stairUnits(widths[run]) - this._stairUnits(was)) / 2), widths };
      };
      let fitted = { ...stair, line: cleanPath(stair.line), widths: runWidths(stair) };
      for (const side of [0, 1, -1]) {
        const build = grown(fitted, side);
        fitted = build(this._furthest(build, this._model, under));
      }
      const widths = fitted.widths.map((w) => this._stairWidth(w, Math.floor));
      if (!widths[run]) { this._refuseInput(); return; }
      this._change((m) => Object.assign(this._objectOf(m, sel), { line: fitted.line }, storedWidths(widths)));
      return;
    }
    if (field === "stair-turn") {
      const stair = this._objectOf(this._model, sel);
      const turned = stair && this._stairTurn(stair, value, this._model);
      if (!turned) { this._refuseInput(); return; }
      this._change((m) => Object.assign(this._objectOf(m, sel), { line: turned.line }, storedWidths(runWidths(turned))));
      return;
    }
    if (field === "stair-length") {
      // The foot stays; the head moves along the flight.
      const cm = parseNumber(value);
      const units = cm > 0 ? this._toUnits(cmToMetres(cm)) : null;
      const below = sel.type === "stair_below";
      const stair = below ? this._stairFromBelow(sel.id) : this._objectOf(this._model, sel);
      const line = units && stair ? this._stairOfLength(stair, units, this._model) : null;
      if (!line) { this._refuseInput(); return; }
      this._change((m, h) => { if (below) this._setStairFromBelow(h, sel.id, line); else this._objectOf(m, sel).line = line; });
      return;
    }
    if (field === "skylight-width" || field === "skylight-height") {
      this._change((m) => this._setSkylight(this._objectOf(m, sel), field.slice("skylight-".length), parseNumber(value)));
      return;
    }
    if (field === "radio-node") {
      this._change((m) => { const radio = this._objectOf(m, sel); if (radio) radio.node = value; });
      return;
    }
    if (field === "block-width" || field === "block-depth") {
      const cm = parseNumber(value);
      const units = cm > 0 ? this._toUnits(cmToMetres(cm)) : null;
      if (!(units >= this._blockMin())) { this._refuseInput(); return; }
      // The top and left sides stay; the other one moves.
      const i = field === "block-width" ? 0 : 1;
      this._change((m) => {
        const block = this._objectOf(m, sel), [x0, y0, x1, y1] = bbox(block.corners);
        const far = [x1, y1];
        far[i] = [x0, y0][i] + units;
        block.corners = [[x0, y0], far];
      });
      return;
    }
    if (field === "dimension-metres") {
      const cm = parseNumber(value);
      if (!(cm > 0)) { this._refuseInput(); return; }
      const orig = clone(this._model);
      this._change((m) => { this._objectOf(m, sel).metres = cmToMetres(cm); }, { settle: orig });
      return;
    }
    if (field === "slope-knee" || field === "slope-angle" || field === "slope-side") {
      const given = parseNumber(value), knee = field === "slope-knee";
      const taken = field === "slope-side" ? Math.abs(given) === 1 : knee ? given !== null && given >= 0 && cmToMetres(given) <= this._maxKnee : given >= 1 && given <= this._maxSlope;
      if (!taken) { this._refuseInput(); return; }
      this._change((m) => { const { slope } = this._objectOf(m, sel); if (slope) slope[field.slice(6)] = knee ? cmToMetres(given) : given; });
      return;
    }
    if (field === "knee-height") {
      const cm = parseNumber(value);
      if (!(cm > 0) || cmToMetres(cm) > this._maxKnee) { this._refuseInput(); return; }
      const at = this._objectOf(this._model, sel);
      for (const knee of at.knee_of ? [at] : this._kneesOf(at, this._model)) {
        const slope = this._slopeOver(knee, this._model), least = Math.ceil(slope.height(this._leastBehind(knee)) * 100 - 1e-6);
        if (cm < least) { this._refuseInput(this.tr("knee_least", { knee: metresToCm(slope.wall.slope.knee), least })); return; }
      }
      this._change((m) => {
        const wall = this._objectOf(m, sel);
        return (wall.knee_of ? [wall] : this._kneesOf(wall, m)).every(({ id }) => this._placeKnee(m.walls.find((w) => w.id === id), cmToMetres(cm), m));
      });
      return;
    }
    if (field === "hand-in-cold") {
      this._change((m, h) => { (sel.type === "unit" ? h.units.find((u) => u.label_id === sel.id) : this._objectOf(m, sel)).hand_in_cold = value; });
      return;
    }
    if (field === "wall-thickness") { this._setThickness([sel.id], value); return; }
    if (field === "wall-length") {
      // The wall keeps its start and its direction; its end goes, and what
      // is joined there goes along.
      const cm = parseNumber(value);
      const units = cm > 0 ? this._toUnits(cmToMetres(cm)) : null;
      const wall = this._objectOf(this._model, sel);
      if (!units || !wall) { this._refuseInput(); return; }
      const [a, b] = wall.line, len = dist(a, b);
      const end = [a[0] + (b[0] - a[0]) / len * units, a[1] + (b[1] - a[1]) / len * units];
      const orig = clone(this._model);
      let kept = true;
      this._change((m) => {
        // Ending on another wall it is joined to, it takes that wall along.
        const met = this._isLoose(wall.id) ? null : this._endsOn(b, wall, orig), at = met && !this._isLoose(met.id) ? met : null;
        const by = [end[0] - b[0], end[1] - b[1]];
        const moves = new Map([b, ...(at ? at.line : [])].map((q) => [pointKey(q), [q[0] + by[0], q[1] + by[1]]]));
        this._moveWalls(m, orig, [at ? at.id : wall.id], moves, new Set([pointKey(a)]), !this._isLoose(wall.id));
        if (at && Math.abs(dist(...m.walls.find((w) => w.id === wall.id).line) - units) > this._touch) return false;
        kept = this._keepLocks(orig, m) && this._measuresHold(orig, m);
      });
      if (!kept) this._refuseInput();
      return;
    }
    if (field === "measure-length") {
      const metres = parseNumber(value);
      if (!(metres > 0) || !this._measureLine) { this._refuseInput(); return; }
      const units = dist(...this._measureLine);
      const knees = (this._model.walls || []).filter((w) => w.knee_of).map((w) => [w.id, this._kneeHeight(w, this._model)]);
      this._change((m) => {
        m.plan.scale = units / metres;
        // A knee wall is as high as it was, on any scale.
        return knees.every(([id, height]) => height === null || this._placeKnee(m.walls.find((w) => w.id === id), height, m));
      });
      return;
    }
    if (field === "seg-left" || field === "seg-right" || field === "seg-width") {
      // The typed size is locked; the other locked one holds, and what is
      // free follows.
      const cm = parseNumber(value);
      const name = field.slice(4);
      const obj = this._objectOf(this._model, sel);
      if (!(name === "width" ? cm > 0 : cm >= 0) || !obj?.line || !this._hasScale()) { this._refuseInput(); return; }
      this._change((m) => this._setSize(m, sel, name, cm));
      return;
    }
    let given = null;
    this._change((m, h) => {
      if (field === "room-area") {
        if (sel.type === "face") {
          // The space becomes the room of that area, around a point inside it.
          const face = this._freeFaces(m).find((f) => f.key === sel.id);
          if (face) m.rooms.push(given = { area_id: value, point: pointInside(face.poly), svg_id: null });
          return;
        }
        if (sel.type === "shape") {
          m.rooms.push(given = { area_id: value, point: null, svg_id: sel.id });
          return;
        }
        given = this._objectOf(m, sel);
        if (given) this._reassignRoom(m, given, value);
      }
      const stair = field === "stair-room" ? this._objectOf(m, sel) : null;
      if (stair) {
        const beneath = this._beneathRoom(m, stair);
        if (value && beneath) this._reassignRoom(m, beneath, value);
        else {
          stair.room_below = value || null;
          stair.cut = this._cutOf(stair, stair.cut ?? 0.5);
          // A room whose walls reach beneath the flight already has its place.
          if (value && this._roomUnder(stair, m)?.area_id !== value) m.rooms.push({ area_id: value, point: null, svg_id: null, stair: stair.id });
        }
      }
      const door = sel?.type === "door" ? this._objectOf(m, sel) : null;
      if (field === "door-a" && door) door.areas[0] = value;
      if (field === "door-b" && door) door.areas[1] = value;
      if ((field === "door-into" || field === "door-hinge") && door?.line) {
        const swing = this._doorSwing(door, m);
        // Into the other room: the leaf swings the other way, the hinge stays.
        if (field === "door-into" && Number(value) !== swing.into) door.swing_flipped = !door.swing_flipped;
        // The other hinge side: the hinge moves to the other end, the leaf
        // still swings into the same room.
        if (field === "door-hinge" && value !== swing.hinge) {
          door.line = [door.line[1], door.line[0]];
          door.swing_flipped = !door.swing_flipped;
        }
      }
      if (field === "door-sensor" && door) this._giveDevice(h, door, value);
      if (field === "door-angle" && door) door.angle = value === "" ? null : parseInt(value, 10);
      const opening = sel?.type === "opening" ? this._objectOf(m, sel) : null;
      if (field === "opening-area" && opening) opening.area_id = value;
      if (field === "opening-sensor" && opening) this._giveDevice(h, opening, value);
      const cover = COVERS.find((name) => field === `opening-${name}`);
      if (cover && opening) opening[cover] = value || null;
      const room = sel?.type === "room" ? this._objectOf(m, sel) : null;
      if (field === "room-temperature" && room) room.temperature_entity_id = value || null;
      const radiator = sel?.type === "radiator" ? this._objectOf(m, sel) : null;
      if (field === "radiator-area" && radiator) radiator.area_id = value;
      if (field === "radiator-entity" && radiator) this._giveDevice(h, radiator, value);
      const thermostat = sel?.type === "room_thermostat" ? this._objectOf(m, sel) : null;
      if (field === "room_thermostat-area" && thermostat) thermostat.area_id = value;
      if (field === "room_thermostat-entity" && thermostat) this._giveDevice(h, thermostat, value);
      if (field === "window-switch" && (radiator || thermostat)) (radiator || thermostat).window_entity_id = value || null;
      const delay = DELAYS.find((name) => field === `opening-${name}`);
      if (delay && opening) opening[delay] = this._delayOf(value);
    });
    if (field === "room-area") this._selected = given ? selOfRoom(given) : { type: "room", id: value };
    this._render();
  }

  async _onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    try {
      const { svg } = await this._hass.callWS({ type: `${this._domain}/clean_svg`, svg: text });
      const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
      const vb = (root.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
      const width = vb.length === 4 && vb[2] > 0 ? vb[2] : parseFloat(root.getAttribute("width")) || 1000;
      const height = vb.length === 4 && vb[3] > 0 ? vb[3] : parseFloat(root.getAttribute("height")) || 700;
      // Drawn rooms do not line up with someone else's drawing; the plan's
      // own shapes become the rooms.
      this._change((m) => {
        m.plan = { width, height, svg };
        // The imported plan takes the place of the drawn one, walls and all.
        m.rooms = m.rooms.filter((r) => !r.point);
        m.walls = [];
      });
      this._tool = "assign";
      this._render();
    } catch (err) {
      this._toast(this.tr("save_failed", { reason: this._reason(err) }));
    }
  }

  _toast(message, action) {
    this.dispatchEvent(new CustomEvent("hass-notification", {
      bubbles: true, composed: true,
      detail: { message, duration: 4000, ...(action ? { action } : {}) },
    }));
  }

  _onAction(e) {
    const el = e.target.closest?.("[data-action]");
    if (!el || el.disabled) return;
    const action = el.dataset.action;
    switch (action) {
      case "menu":
        this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true }));
        break;
      case "edit":
        if (!this._house) break;
        // What was selected stays selected: editing starts where you were.
        this._beginEdit();
        this._render();
        this._settle();
        break;
      case "done":
        this._leave();
        break;
      case "undo":
        this._step(this._undo, this._redo);
        break;
      case "redo":
        this._step(this._redo, this._undo);
        break;
      case "tool":
        this._tool = el.dataset.tool;
        // A device paired since is there to be placed.
        if (this._tool === "radio") { this._selected = null; this._loadMesh(false, true); }
        this.__held = null;
        if (this._tool === "radio" && this._mesh) this._holdNext(null, true);
        this._chain = null; this._hover = null;
        this._measureLine = null;
        if (this._selected?.type === "measure") this._selected = null;
        this._render();
        break;
      case "import":
        this.shadowRoot.querySelector('input[type="file"]').click();
        break;
      case "remove-import":
        this._change((m) => { m.plan.svg = null; m.rooms = m.rooms.filter((r) => !r.svg_id); });
        this._tool = "select";
        this._render();
        break;
      case "delete": {
        const sel = this._selected;
        // A wall showing through belongs to its own floor: nothing goes here.
        if (sel?.type === "trace_wall") return;
        // A stair from below is removed on its own floor.
        if (sel?.type === "stair_below") {
          this._change((m, h) => {
            const below = h.floors[h.floors.findIndex((f) => f.id === m.id) - 1];
            if (below) below.stairs = (below.stairs || []).filter((t) => t.id !== sel.id);
          });
          this._selected = null;
          this._render();
          break;
        }
        this._change((m, h) => {
          const parts = this._picks.filter((s) => s.type === "room").map((s) => this._objectOf(m, s));
          m.rooms = m.rooms.filter((r) => !parts.includes(r));
          for (const { type, id } of this._picks) {
            if (type === "wall") this._removeWall(m, id);
            // Everything else goes from its own list.
            const kind = KINDS[type];
            if (kind && type !== "room" && type !== "wall") m[kind.list] = (m[kind.list] || []).filter((o) => o[kind.id] !== id);
            if (type === "anchor") m.anchor = null;
            if (type === "unit") h.units = (h.units || []).filter((u) => u.label_id !== id);
          }
        });
        this._selected = null;
        this._render();
        break;
      }
      case "lock": {
        const sel = this._selected, name = el.dataset.lock;
        this._change((m) => {
          const o = this._objectOf(m, sel);
          if (!o) return;
          if ((o.locked || []).includes(name)) o.locked = o.locked.filter((n) => n !== name);
          else this._lockSize(o, name);
        });
        break;
      }
      case "select":
        this._selected = { type: el.dataset.type, id: el.dataset.id, ...(el.dataset.part === undefined ? {} : { part: el.dataset.part }) };
        if (el.dataset.floor) this._floor = el.dataset.floor;
        else this._showFloorOf(this._selected);
        this._render();
        break;
      case "delete-floor":
        this._change((m, house) => {
          house.floors = house.floors.filter((f) => f.id !== m.id);
          this._floor = this._firstFloor(house).id;
        });
        this._selected = null;
        this._render();
        break;
      case "thickness-measured": {
        const sel = this._selected;
        this._change((m) => { const w = this._objectOf(m, sel); if (w) w.measured = !w.measured; });
        break;
      }
      case "slope-help":
        this._slopeHelp = !this._slopeHelp;
        this._render();
        break;
      case "mesh":
        this._meshOn = !this._meshOn;
        if (this._meshOn) this._showCard();
        if (this._meshOn) this._loadMesh(false, true);
        this._problemsOpen = false;
        this._render();
        break;
      case "heat-whole":
        this._heatStep = null;
        this._render();
        break;
      case "mesh-all":
        this._meshAll = !this._meshAll;
        this._render();
        break;
      case "mesh-missing":
        this._missingOpen = !this._missingOpen;
        this._render();
        break;
      case "mesh-place":
        this._beginEdit();
        this._tool = "radio";
        this._hold(el.dataset.id);
        this._showCard();
        this._render();
        this._bringPlan();
        this._settle();
        break;
      case "mesh-hold":
        this._hold(el.dataset.id);
        this._render();
        if (this._held) this._bringPlan();
        break;
      case "mesh-refresh":
        this._loadMesh(true);
        break;
      case "mesh-rejoin": {
        const state = this._result?.rejoins?.[el.dataset.id];
        // Under way, only its window is opened again.
        if (state && state.step !== "done") { this._rejoinShown = el.dataset.id; this._render(); } else this._rejoin(el.dataset.id);
        break;
      }
      case "rejoin-again":
        this._rejoin(this._rejoinShown);
        break;
      case "rejoin-back":
        this._rejoinTell("go_on");
        break;
      case "rejoin-skip":
        this._rejoinTell("go_on", { skip: true });
        break;
      case "rejoin-stop":
        this._rejoinTell("stop", {}, this.tr("rejoin_stopped"));
        this._rejoinShown = null;
        this._render();
        break;
      case "rejoin-take":
        // What it found by itself is enough: it is followed no longer.
        this._rejoinTell("stop");
        this._rejoinShown = null;
        this._render();
        break;
      case "rejoin-shut":
      case "window-close":
        this._shutRejoin();
        break;
      case "mesh-measure":
        this._measure(el.dataset.id);
        break;
      case "side":
        this._sideHidden = !this._sideHidden;
        this._render();
        break;
      case "legend":
        this._legend = !this._legendShown;
        if (this._legend) this._showCard();
        if (this._legend) this._selected = null;
        this._render();
        break;
      case "problems":
        // From an object back to the list, from the list to the overview.
        this._problemsOpen = !this._problemsOpen || !!this._selected || !!this._legendShown;
        this._selected = null;
        this._legend = false;
        if (this._problemsOpen) this._showCard();
        this._bringCard = this._problemsOpen;
        this._render();
        break;
      case "deselect":
        this._selected = null;
        this._render();
        break;
      case "more-info":
        this.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId: el.dataset.entity } }));
        break;
      case "room-unfold": {
        const { unfolded } = this._room;
        if (!unfolded.delete(el.dataset.kind)) unfolded.add(el.dataset.kind);
        this._render();
        break;
      }
      case "device-switch":
        this._switchDevice(el.dataset.entity, el.getAttribute("aria-checked") !== "true");
        break;
      case "zoom-reset":
        this._zoom = null;
        this._renderPlan(this._model);
        break;
      case "stair-flip": {
        const sel = this._selected;
        this._change((m) => { const stair = this._objectOf(m, sel); if (stair) { Object.assign(stair, storedWidths(runWidths(stair).reverse())); stair.line = [...stair.line].reverse(); stair.cut = this._cutOf(stair, 1 - (stair.cut ?? 0.5)); } });
        break;
      }
      case "wall-permeable": {
        const sel = this._selected;
        this._change((m) => { const wall = this._objectOf(m, sel); if (wall) wall.permeable = !wall.permeable; });
        break;
      }
      case "wall-slope": {
        const sel = this._selected;
        this._change((m) => {
          const wall = this._objectOf(m, sel);
          if (!wall) return;
          // It rises into the house: away from the outer face, else to the
          // side where a space is.
          const side = wall.ref ? -wall.ref : this._doorSides(...wall.line, m)[0] === this._outside ? -1 : 1;
          wall.slope = wall.slope ? null : { knee: SLOPE_KNEE, angle: SLOPE_ANGLE, side };
        });
        break;
      }
      case "knee-wall": {
        const sel = this._selected;
        this._change((m) => {
          const wall = this._objectOf(m, sel), knees = this._kneesOf(wall, m);
          if (!knees.length) return this._addKnee(wall, m);
          knees.forEach((k) => this._removeWall(m, k.id));
          return true;
        });
        break;
      }
      case "opening-fixed": {
        // Nothing opens, so nothing reports it.
        const sel = this._selected;
        this._change((m) => {
          const opening = this._objectOf(m, sel);
          if (!opening) return;
          opening.fixed = !opening.fixed;
          if (opening.fixed) opening.entity_id = null;
        });
        break;
      }
      case "cover-open":
      case "cover-stop":
      case "cover-close":
        this._moveCover(el.dataset.entity, `${action.slice("cover-".length)}_cover`);
        break;
      case "door-passage": {
        // A way through has no door to swing and nothing to report it.
        const sel = this._selected;
        this._change((m) => {
          const door = this._objectOf(m, sel);
          if (!door) return;
          door.passage = !door.passage;
          if (door.passage) Object.assign(door, { entity_id: null, angle: null });
        });
        break;
      }
      case "floor-up":
      case "floor-down": {
        const next = this._floorNext(action === "floor-up" ? 1 : -1);
        if (next) this._applyField("floor", next.id);
        break;
      }
      case "take-over-wall":
        this._takeOverWall();
        break;
      case "walls-together": {
        const picked = this._picks.map((x) => x.id);
        this._change((m) => {
          const walls = m.walls.filter((w) => picked.includes(w.id)), same = walls[0]?.moves_with;
          if (same && walls.every((w) => w.moves_with === same)) {
            for (const w of walls) w.moves_with = null;
            return;
          }
          // On: with what each of them already moves with.
          const id = uid("together"), had = new Set(walls.map((w) => w.moves_with).filter(Boolean));
          for (const w of m.walls) if (walls.includes(w) || had.has(w.moves_with)) w.moves_with = id;
        });
        break;
      }
      case "wall-joined":
        // Editor state only: whether this wall's ends take its neighbours along.
        if (!this._loose.delete(this._selected?.id)) this._loose.add(this._selected?.id);
        this._render();
        break;
      case "floor-favorite":
        this._change((m, h) => { h.favorite_floor = h.favorite_floor === m.id ? null : m.id; });
        break;
      case "unit-cold": {
        const sel = this._selected;
        this._change((m, h) => { const unit = (h.units || []).find((u) => u.label_id === sel.id); if (unit) unit.cold = !unit.cold; });
        break;
      }
      case "room-cold": {
        const sel = this._selected;
        this._change((m) => { const room = this._objectOf(m, sel); if (room) room.cold = !room.cold; });
        break;
      }
      case "toggle-enabled": {
        // The result says what is in force; the subscription brings the change.
        this._hass.callWS({ type: `${this._domain}/set_enabled`, enabled: !this._result?.enabled })
          .catch((err) => this._toast(this.tr("save_failed", { reason: this._reason(err) })));
        break;
      }
      default:
        break;
    }
  }

  _onKey(e) {
    // The keys belong to the window while one is open.
    if (this.shadowRoot.querySelector("dialog.window")?.open) return;
    // The arrow keys move a zoomed plan, unless a field is being typed in.
    const arrow = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (arrow && this.isConnected && this._zoomed() && !e.ctrlKey && !e.metaKey && !e.altKey
      && !["INPUT", "SELECT", "TEXTAREA"].includes(e.composedPath()[0]?.tagName)) {
      e.preventDefault();
      this._panBy(arrow[0] * ARROW_STEP, arrow[1] * ARROW_STEP);
      return;
    }
    if (!this.isConnected) return;
    if (!this._editing) {
      // Outside the editor Escape closes what the card shows.
      if (e.key === "Escape" && (this._selected || this._legend || this._problemsOpen)) {
        if (!this._selected) this._problemsOpen = false;
        this._selected = null; this._legend = false; this._render();
      }
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      this._onAction({ target: { closest: () => ({ dataset: { action: e.shiftKey ? "redo" : "undo" } }) } });
    } else if (e.key === "Escape") {
      // One step back each time: what is being drawn, then the selection,
      // then the tool.
      if (this._chain || this._gesture) { this._chain = null; this._hover = null; this._gesture = null; }
      else if (this._selected) this._selected = null;
      else this._tool = "select";
      this._render();
    } else if ((e.key === "Delete" || e.key === "Backspace") && this._selected
      // On its way through the buttons the keyboard is not at the plan.
      && !e.composedPath()[0]?.matches?.("input, select, .toolbar *, :is(button, a):focus-visible")
      // Nor does it take what is picked while the keys are on something else.
      && !(this._byKeys && this._planFocus && !this._isSelected(this._planFocus.type, this._planFocus.id))) {
      this._onAction({ target: { closest: () => ({ dataset: { action: "delete" } }) } });
    }
  }
}

// Colours come from the theme; the fallbacks are Home Assistant's defaults.
// --tz-cold is the one accent of this panel: it marks where cold comes in and
// where it reaches. 3:1 against both the light and the dark card background.
const STYLE = `
:host {
  --tz-cold: var(--state-binary_sensor-cold-on-color, var(--blue-color, #2196f3));
  --tz-cold-soft: color-mix(in srgb, var(--tz-cold) 14%, transparent);
  --tz-warn: var(--warning-color, #ff9800);
  /* Of a sign or a line: 3:1 against a light card as against a dark one. */
  --tz-warn-ink: color-mix(in srgb, var(--tz-warn) 65%, var(--primary-text-color));
  --tz-heat: var(--state-climate-heat-color, var(--deep-orange-color, #ff6f22));
  --tz-floor: color-mix(in srgb, var(--primary-text-color) 5%, var(--card-background-color, #fff));
  --tz-room: var(--tz-floor);
  --tz-wall: color-mix(in srgb, var(--primary-text-color) 55%, var(--tz-floor));
  --tz-leaf: color-mix(in srgb, var(--primary-text-color) 90%, var(--tz-floor));
  --tz-cold-ink: color-mix(in srgb, var(--tz-cold) 75%, var(--primary-text-color));
  --tz-cold-floor: color-mix(in srgb, var(--tz-cold) 22%, var(--tz-floor));
  --tz-select: color-mix(in srgb, var(--primary-color) 70%, var(--primary-text-color));
  --tz-muted: var(--secondary-text-color);
  display: block;
  height: 100%;
  background: var(--primary-background-color);
  color: var(--primary-text-color);
  font-family: var(--ha-font-family-body, Roboto, sans-serif);
}
* { box-sizing: border-box; }
/* The bar stays at the top however far the page scrolls. */
:host { --bar: calc(var(--header-height, 56px) + var(--floor-row, 0px)); }
.toolbar {
  position: sticky; top: 0; z-index: 3;
  display: flex; align-items: center; gap: 4px;
  height: var(--header-height, 56px); padding: 0 12px;
  background: linear-gradient(var(--app-header-background-color, var(--primary-background-color)), var(--app-header-background-color, var(--primary-background-color))), var(--primary-background-color);
  color: var(--app-header-text-color, var(--primary-text-color));
  border-bottom: var(--app-header-border-bottom, 1px solid var(--divider-color));
}
.toolbar h1 { font-size: 20px; font-weight: 400; margin: 0 0 0 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 100 auto; }
.toolbar .floor { margin-left: 4px; flex: 0 1 auto; min-width: 6em; }
.toolbar .floor select, .toolbar .floor input { width: 100%; }
.floors { display: flex; align-items: center; gap: 4px; flex: 0 1 auto; min-width: 0; }
.floor-steps { display: flex; flex: none; }
.spacer { flex: 1; }
button { font: inherit; color: inherit; cursor: pointer; border: none; background: none; }
button:disabled { opacity: .38; cursor: default; }
button.icon.badged { position: relative; color: var(--tz-warn-ink); }
button.icon .count { position: absolute; top: 4px; right: 2px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px;
  background: var(--tz-warn); color: #1c1c1c; font-size: 11px; font-weight: 500; line-height: 16px; text-align: center; }
button.icon { width: 40px; height: 40px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; }
button.icon:hover:not(:disabled), button.text:hover, button.row:hover, button.tool:hover { background: color-mix(in srgb, var(--primary-text-color) 8%, transparent); }
svg.plan [role="button"]:focus { outline: none; }
svg.plan [role="button"]:focus-visible { outline: 3px solid var(--primary-color); outline-offset: 2px; }
.details:focus { outline: none; }
.add-unit { margin: 4px 0 12px; }
ha-icon.gone { --mdc-icon-size: 16px; display: inline-flex; margin-right: 4px; vertical-align: text-bottom; }
button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
button.primary {
  display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 16px; border-radius: 18px;
  background: var(--primary-color); color: var(--text-primary-color, #fff); font-weight: 500;
}
button.text { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 12px; border-radius: 18px; color: var(--primary-color); font-weight: 500; }
button.text.danger { color: var(--error-color, #db4437); }
.chip {
  display: inline-flex; align-items: center; gap: 4px; height: 32px; padding: 0 12px; border-radius: 8px;
  border: 1px solid var(--outline-color, var(--divider-color)); background: var(--card-background-color); font-size: 14px;
  --mdc-icon-size: 18px; white-space: nowrap;
}
.chip.warn { border-color: var(--tz-warn); color: var(--primary-text-color); }
.chip.warn ha-icon { color: var(--tz-warn-ink); }
.chip.on ha-icon { color: var(--primary-color); }
.chip.off { border-style: dashed; color: var(--tz-muted); }
.chip.cold { border-color: var(--tz-cold); }
.chip.cold ha-icon, .chip.cold-soft ha-icon { color: var(--tz-cold); }
.chip.cold-soft { border-color: var(--divider-color); }
.chip.dashed { border-style: dashed; color: var(--tz-muted); }
.body { display: flex; height: calc(100% - var(--bar)); }
/* The plan's card fills the screen below the header, whatever the plan's shape. */
.stage { position: relative; flex: 1; min-width: 0; display: flex; flex-direction: column; padding: 16px; gap: 12px; margin: 16px; align-self: flex-start;
  box-sizing: border-box; height: calc(100dvh - var(--bar) - 32px);
  background: var(--ha-card-background, var(--card-background-color)); border-radius: var(--ha-card-border-radius, 12px);
  border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--divider-color)); }
/* Stays in view while the page scrolls past a tall plan. */
.details { scroll-margin-top: 112px; width: 360px; flex: none; overflow-y: auto; padding: 16px; margin: 16px 16px 16px 0; align-self: flex-start;
  position: sticky; top: 16px; box-sizing: border-box; max-height: calc(100dvh - var(--bar) - 32px);
  background: var(--ha-card-background, var(--card-background-color)); border-radius: var(--ha-card-border-radius, 12px);
  border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--divider-color)); }
:host([narrow]) .body { flex-direction: column; height: auto; min-height: calc(100% - var(--bar)); }
:host([narrow]) .stage { padding: 8px; flex: none; margin: 8px; align-self: stretch; height: auto; }
/* As high as the plan needs, so that the card below begins on the screen. */
:host([narrow]) svg.plan { flex: none; height: clamp(38dvh, calc((100vw - 34px) * var(--plan-ratio, 1)), 62dvh); }
:host([narrow]) .details > :first-child { scroll-margin: 128px 0 160px; }
:host([narrow]) .details { width: auto; margin: 0 8px 8px; max-height: none; align-self: stretch; position: static; }
svg.plan { flex: 1; width: 100%; min-height: 0; touch-action: none; user-select: none; }
svg.plan.scrolls { touch-action: pan-y; }
svg.plan.scrolls.movable :is([data-handle], ${Object.keys(KINDS).filter((k) => KINDS[k].moves).map((k) => `[data-type="${k}"]`).join(", ")}) { touch-action: none; }
.stage .fit { position: absolute; bottom: 12px; right: 12px; background: linear-gradient(var(--ha-card-background, transparent) 0 0), var(--card-background-color, #fff); border-radius: 50%; box-shadow: var(--ha-card-box-shadow, 0 1px 3px rgba(0,0,0,.25)); }
.stage .fit[hidden] { display: none; }
.time-bar[hidden] { display: none; }
.time-bar { flex: none; padding: 0 8px; }
.stage:has(.time-bar:not([hidden])) .fit { bottom: 88px; }
/* The radio mesh over the plan. */
:host {
  --mesh-strong: var(--success-color, #43a047);
  --mesh-medium: var(--warning-color, #ffa000);
  --mesh-weak: var(--error-color, #db4437);
  --mesh-none: color-mix(in srgb, var(--mesh-weak) 50%, var(--primary-text-color));
  --mesh-unknown: var(--tz-muted);
  --mesh-silent: color-mix(in srgb, var(--tz-muted) 45%, transparent);
  /* The radio standards, apart from what says good or bad. */
  --net-thread: #0277bd;
  --net-zigbee: #c2257f;
  /* Weak to strong as every map of radio coverage has it: red, yellow, green. */
  --heat-1: #d73027; --heat-2: #f88d3c; --heat-3: #fdd835; --heat-4: #8cc63f; --heat-5: #1a9641;
  /* Red to blue, not to green: told apart with a red-green weakness too. */
  --signal-good: #2166ac;
  --signal-fair: #5aa5d6;
  --signal-weak: #ef9a3c;
  --signal-bad: #c4302b;
}
.mesh-link { fill: none; stroke-linecap: round; opacity: .9; pointer-events: none; }
.mesh-key { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; margin-bottom: 8px; font-size: 13px; color: var(--tz-muted); }
.mesh-key-item { display: inline-flex; align-items: center; gap: 6px; }
.mesh-swatch { width: 18px; height: 4px; border-radius: 2px; flex: none; }
.mesh-room { margin-bottom: 10px; }
.mesh-room .sub { display: block; }
.mesh-link.quiet { opacity: .3; }
.mesh-better { stroke: var(--primary-color); fill: none; pointer-events: none; }
.mesh-better-tip { fill: var(--primary-color); pointer-events: none; }
.mesh-aside { opacity: .25; }
.mesh-moved { fill: none; stroke: var(--primary-color); pointer-events: none; }
.mesh-step { padding: 6px 8px; align-items: flex-start; }
.mesh-step .sub { display: block; }
.mesh-step .mesh-swatch { margin-top: 8px; }
dialog.window {
  width: min(440px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow: auto; box-sizing: border-box; padding: 20px;
  border-radius: var(--ha-card-border-radius, 12px); color: var(--primary-text-color); border: 1px solid var(--divider-color); box-shadow: var(--dialog-box-shadow, 0 8px 32px rgba(0, 0, 0, .4));
  /* What floats over the plan covers it: a theme may make cards see-through. */
  background: linear-gradient(var(--ha-dialog-surface-background, transparent) 0 0), var(--card-background-color, #fff);
}
dialog.window::backdrop { background: rgba(0, 0, 0, .5); }
dialog.window > .sub { margin-bottom: 12px; }
.window-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.mesh-step.done ha-icon { color: var(--success-color, #43a047); }
.mesh-step.now ha-icon, .mesh-step.turning ha-icon { color: var(--primary-color); }
.mesh-step .failed { display: inline-flex; align-items: center; gap: 4px; color: var(--error-color, #db4437); --mdc-icon-size: 16px; }
.mesh-step.failed ha-icon, .mesh-step .failed ha-icon { color: var(--error-color, #db4437); }
.mesh-step:is(.to-come, .no-help) { color: var(--tz-muted); }
.mesh-better-to { display: flex; align-items: flex-start; gap: 4px; --mdc-icon-size: 16px; }
.mesh-better-to ha-icon { color: var(--primary-color); flex: none; }
.mesh-link.faded { opacity: .15; }
.mesh-heat { opacity: .9; pointer-events: none; }
.heat-key { margin: 4px 0 8px; font-size: 13px; color: var(--tz-muted); }
.heat-bar { height: 10px; border-radius: 5px; background: linear-gradient(to right, var(--heat-1), var(--heat-2), var(--heat-3), var(--heat-4), var(--heat-5)); opacity: .9; }
.heat-marks { display: flex; justify-content: space-between; margin: 2px 0 6px; font-variant-numeric: tabular-nums; }
.heat-square, .heat-dot { flex: none; width: 12px; height: 12px; border-radius: 2px; background: var(--heat-3); }
.heat-dot { border-radius: 50%; box-sizing: border-box; border: 2px solid; }
.mesh-number { flex: none; min-width: 28px; text-align: right; color: var(--tz-muted); font-variant-numeric: tabular-nums; }
.mesh-room .row[aria-pressed="true"] { background: color-mix(in srgb, var(--primary-color) 18%, transparent); }
.mesh-fold { margin-top: 12px; }
.cover { margin-top: 8px; }
.cover .grow { min-width: 0; overflow-wrap: anywhere; }
.cover-does { display: flex; align-items: center; gap: 4px; padding: 0 8px; }
.cover-does input[type="range"] { flex: 1; min-width: 0; margin-left: 8px; }
/* What is stored at once is open for a moment only: that does not flash up. */
.open { position: sticky; bottom: -16px; margin: 12px -16px -16px; padding: 4px 16px 12px; background: var(--card-background-color); border-top: 1px solid var(--divider-color); animation: open-in .2s .8s backwards; }
.open-rows { max-height: 208px; overflow-y: auto; }
.open .row { padding: 6px 8px; }
@keyframes open-in { from { opacity: 0; } }
.problem-kind { display: flex; align-items: center; gap: 8px; --mdc-icon-size: 20px; }
.problem-kind ha-icon { color: var(--tz-muted); }
.problem-kind.warn { color: var(--primary-text-color); }
.problem-kind.warn ha-icon { color: var(--tz-warn-ink); }
.timeline { position: relative; height: 28px; margin-top: 8px; }
.strip { position: absolute; inset: 2px 0; display: flex; border-radius: 3px; overflow: hidden; background: color-mix(in srgb, var(--tz-muted) 18%, transparent); }
.strip span { flex: 1 1 0; }
.timeline input { touch-action: pan-y; position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; background: none; appearance: none; -webkit-appearance: none; cursor: pointer; }
.timeline input::-webkit-slider-runnable-track { height: 28px; }
.timeline input::-moz-range-track { height: 28px; background: none; }
.timeline input::-webkit-slider-thumb { -webkit-appearance: none; box-sizing: border-box; width: 12px; height: 28px; border-radius: 6px; border: 2px solid var(--card-background-color); background: var(--primary-text-color); }
.timeline input::-moz-range-thumb { box-sizing: border-box; width: 12px; height: 28px; border-radius: 6px; border: 2px solid var(--card-background-color); background: var(--primary-text-color); }
.timeline input.whole::-webkit-slider-thumb { opacity: .35; }
.timeline input.whole::-moz-range-thumb { opacity: .35; }
.timeline input:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; border-radius: 4px; }
.heat-time { display: flex; align-items: center; min-height: 36px; font-size: 13px; color: var(--tz-muted); }
.mesh-nets { margin-top: 12px; }
.mesh-net { display: flex; align-items: center; gap: 8px; min-height: 24px; }
svg.mesh-on .hatch, svg.mesh-on .flow, svg.mesh-on .glow, svg.mesh-on .unit-band, svg.mesh-on .unit-tint { display: none; }
svg.mesh-on .room { fill: var(--tz-room); }
.mesh-node { fill: var(--primary-color); stroke: var(--card-background-color); cursor: pointer; }
/* A floor's name where a device of it stands; a halo keeps it legible. */
.heights { pointer-events: none; }
.heights line { stroke: var(--tz-muted); }
.heights text { fill: var(--tz-muted); paint-order: stroke; stroke: var(--tz-floor); stroke-linejoin: round; }
.mesh-far { pointer-events: none; fill: var(--secondary-text-color); font-weight: 500; paint-order: stroke; stroke: var(--card-background-color); stroke-linejoin: round; }
.radio-mark circle { cursor: move; }
.radio-hit { fill: transparent; }
.mesh-ring { pointer-events: none; }
.stack-list { display: none; }
.stack-list.open { display: inline; }
/* Still under the pointer where the list does not cover it. */
.stack.open { opacity: 0; }
.stack-card { fill: var(--card-background-color); stroke: var(--divider-color); }
.stack-row { cursor: pointer; }
.stack-row rect { fill: transparent; }
.stack-row.selected rect { fill: color-mix(in srgb, var(--primary-color) 14%, transparent); }
.stack-row:hover rect { fill: color-mix(in srgb, var(--primary-text-color) 8%, transparent); }
.stack-row text { fill: var(--primary-text-color); font-weight: 500; pointer-events: none; }
.stack-count { fill: var(--primary-text-color); pointer-events: none; }
.stack-number { fill: var(--card-background-color); font-weight: 700; pointer-events: none; }
.radio-mark.selected .radio-hit { fill: color-mix(in srgb, currentColor 25%, transparent); }
.radio-mark { color: var(--primary-color); }
.radio-mark.unset { color: var(--tz-warn); }
.radio-dot { fill: currentColor; }
.radio-mark path { fill: none; stroke: currentColor; stroke-linecap: round; pointer-events: none; }
.empty[hidden], .details[hidden] { display: none; }
.empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 32px; gap: 8px; --mdc-icon-size: 56px; color: var(--tz-muted); }
.empty h2 { color: var(--primary-text-color); font-weight: 400; margin: 8px 0 0; }
.tools { scroll-margin-top: 112px; display: flex; flex-direction: column; gap: 6px; }
.toolrow { display: flex; flex-wrap: wrap; gap: 4px; }
.details .tools { padding-bottom: 12px; margin-bottom: 12px; border-bottom: 1px solid var(--divider-color); }
.tool-name { font-size: 13px; color: var(--tz-muted); }
.names { display: flex; flex-wrap: wrap; gap: 4px 16px; }
.names button.link { all: unset; cursor: pointer; color: var(--primary-color); }
.names button.link:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
.details button.tool { width: 40px; height: 40px; padding: 0; justify-content: center; }
.details button.tool span { display: none; }
/* A unit is one line: its colour, its name, its floors. */
.row.unit-row { padding-top: 6px; padding-bottom: 6px; }
.row.unit-row .grow { display: flex; align-items: baseline; gap: 8px; }
button.tool { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 12px; border-radius: 18px; border: 1px solid var(--divider-color); background: var(--card-background-color); font-size: 14px; --mdc-icon-size: 20px; }
button.tool.active { background: color-mix(in srgb, var(--primary-color) 16%, var(--card-background-color)); border-color: var(--primary-color); }
:host([narrow]) button.tool span { display: none; }
:host([narrow]) button.done span { display: none; }
/* On a phone the edit bar holds every button: as narrow as the icon buttons. */
:host([narrow]) .toolbar { gap: 2px; padding: 0 8px; }
/* A phone's bar is full: the floors get a row of their own under it. */
:host([narrow][floors]) { --floor-row: 48px; }
:host([narrow][floors]) .toolbar { box-sizing: border-box; height: var(--bar); padding-bottom: var(--floor-row); }
:host([narrow]) .floors { position: absolute; left: 0; right: 0; bottom: 0; height: var(--floor-row); box-sizing: border-box; padding: 0 8px 6px; }
:host([narrow]) .toolbar .floor { margin-left: 0; flex: 1; }
:host([narrow]) .toolbar button.text, :host([narrow]) .toolbar button.primary { width: 36px; padding: 0; justify-content: center; }

/* --- plan --- */
.grid { fill: url(#gridpat); pointer-events: none; }
.grid-line { fill: none; stroke: var(--divider-color); }
.room { fill: color-mix(in srgb, var(--tz-heat) calc(var(--w, 0%) * var(--tz-tint, 1)), var(--tz-floor)); stroke: var(--tz-wall); stroke-width: calc(var(--u) * .6);
  stroke-linejoin: miter; cursor: pointer; transition: opacity .2s, filter .2s; }
.room.affected { fill: var(--tz-cold-floor); }
.glow { fill: none; stroke-linecap: square; stroke: var(--tz-heat); stroke-opacity: calc(var(--g) * var(--tz-glow, .35)); filter: blur(calc(var(--u) * .6px)); pointer-events: none; }
svg.focus .glow { opacity: .35; }
:host([dark]) { --net-thread: #29a3e8; --net-zigbee: #e05aa8; --signal-good: #2f74c4; --signal-fair: #62aede; --signal-weak: #dd8f33; --signal-bad: #d0453d; }
:host([dark]) { --tz-tint: .45; --tz-glow: .8; }
.room.source, .room.cold-room { fill: color-mix(in srgb, var(--tz-cold) 38%, var(--tz-floor)); }
.room-mark { fill: none; stroke: none; stroke-width: calc(var(--u) * .6); pointer-events: none; }
svg.true-walls .room:not(.problem) { stroke: none; }
svg:not(.true-walls) .room.selected, .room-mark.selected { stroke: var(--tz-select); stroke-width: calc(var(--u) * 1.2); }
.room.problem, .room-mark.problem { stroke-dasharray: calc(var(--u) * 1.4) calc(var(--u) * .9); stroke: var(--tz-warn); }
.room.imported { vector-effect: non-scaling-stroke; }
.hatch { fill: url(#hatch); stroke: none; pointer-events: none; }
.hatch.cold-room { fill: url(#hatch-cross); }
.hatch-line { stroke: var(--tz-cold-ink); }
g.import .assignable { cursor: pointer; }
g.import .assignable:hover { stroke: var(--primary-color); }
g.import .selected { stroke: var(--primary-color) !important; stroke-width: 3px; vector-effect: non-scaling-stroke; }
.sym { pointer-events: none; stroke-linecap: round; fill: none; }
.sym[data-drawn] { cursor: pointer; }
.sym[data-drawn] > :not(title), .badge[data-drawn] circle { pointer-events: visiblePainted; }
/* The floor a door swings over is the room's. */
.sym[data-drawn] > .swing { pointer-events: visibleStroke; }
/* A glow around a thing is not the thing. */
.sym[data-drawn] > :is(.radiator-warmth, .window-halo) { pointer-events: none; }
.sym .gap { stroke: var(--tz-floor); stroke-linecap: butt; }
.sym.opening .gap { stroke: var(--primary-background-color); }
.sym .jamb { stroke: var(--tz-wall); }
.sym .skylight { fill: color-mix(in srgb, var(--primary-text-color) 10%, var(--tz-floor)); stroke-linejoin: miter; }
svg.true-walls .sym .jamb { stroke-linecap: butt; }
.sym .leaf { stroke: var(--tz-leaf); }
.sym .swing { stroke: var(--tz-muted); fill: color-mix(in srgb, var(--primary-text-color) 6%, transparent); }
.sym .ghost { opacity: .7; }
.sym .glass { stroke: color-mix(in srgb, var(--primary-text-color) 10%, transparent); stroke-linecap: butt; }
.sym .window-halo { stroke: color-mix(in srgb, var(--tz-cold) 25%, transparent); }
.sym .nosensor { stroke: var(--tz-muted); stroke-linecap: round; }
.sym .leaf.unavailable, .sym .pane.unavailable { stroke: var(--tz-muted); }
.sym .leaf.missing, .sym .pane.missing { stroke: var(--tz-warn); }
.sym .pane { stroke: var(--tz-wall); }
.sym .pane.nosensor { stroke-linecap: round; }
.sym .window-open { stroke: var(--tz-cold); }
.sym .radiator { fill: var(--card-background-color); stroke: color-mix(in srgb, var(--tz-wall) 70%, transparent); stroke-linejoin: round; }
.radiator-warmth { fill: color-mix(in srgb, var(--tz-heat) 45%, transparent); stroke: none; }
.rad-tag { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.rad-tag > * { display: inline-flex; pointer-events: auto; cursor: pointer; }
/* While drawing, what lies under a name must stay in reach. */
svg:not(.editing) .label :is(.name, .temp) { pointer-events: auto; cursor: pointer; }
.rad-tag { gap: .2em; font-variant-numeric: tabular-nums; font-weight: 500; color: var(--primary-text-color); }
.rad-tag ha-icon { --mdc-icon-size: 1.15em; color: var(--tz-muted); }
.rad-tag.heating ha-icon { color: var(--tz-heat); }
.rad-tag.off { color: var(--tz-muted); }
.rad-lead { stroke: var(--tz-muted); stroke-dasharray: 2 2; pointer-events: none; }
.rad-tag span { padding: 0 .3em; border-radius: .25em; background: color-mix(in srgb, var(--tz-floor) 80%, transparent); }
.sym .radiator.heating { fill: color-mix(in srgb, var(--tz-heat) 30%, var(--card-background-color)); stroke: var(--tz-heat); }
.sym .rib { stroke: color-mix(in srgb, var(--tz-wall) 55%, transparent); stroke-linecap: round; }
.sym .rib.heating { stroke: var(--tz-heat); }
.sym.selected .radiator, .sym.selected .rib { stroke: var(--tz-select); }
.sym .room-thermostat { fill: var(--card-background-color, #fff); stroke: color-mix(in srgb, var(--tz-wall) 70%, transparent); }
.sym .dial { fill: none; stroke: color-mix(in srgb, var(--tz-wall) 45%, transparent); }
.sym .dial-pointer { stroke: var(--tz-wall); stroke-linecap: round; }
.sym.selected .room-thermostat, .sym.selected .dial, .sym.selected .dial-pointer { stroke: var(--tz-select); }
.legend-text { font-size: 15px; fill: var(--primary-text-color); }
/* No scale yet: the scale tool carries a dot until one is measured. */
button.tool.unset { position: relative; }
button.tool.unset::after { content: ""; position: absolute; top: 4px; right: 4px; width: 8px; height: 8px; border-radius: 50%; background: var(--tz-warn); }
.handle { fill: var(--card-background-color, #fff); stroke: var(--tz-select); }
button.icon[aria-pressed="true"] ha-icon { color: var(--primary-color); }
.handle:hover { fill: var(--tz-select); }
svg.editing .sym.selected, svg.editing .room.selected { cursor: move; }
.dim { fill: var(--primary-text-color); stroke: var(--card-background-color, #fff); paint-order: stroke; dominant-baseline: middle; pointer-events: none; font-weight: 500; }
svg.dimming .label-fo { opacity: .15; }
.wallbody { fill: var(--tz-wall); pointer-events: none; }
.block { fill: var(--tz-wall); stroke: none; }
svg.editing .block { cursor: pointer; }
.block.selected { stroke: var(--tz-select); }
/* Lighter than a wall: where a flight runs along one, its edge is no part of the wall. */
.stair-outline { fill: var(--tz-floor); stroke: color-mix(in srgb, var(--tz-wall) 55%, var(--tz-floor)); }
.stair-step { stroke: var(--tz-wall); }
.stair-run { fill: none; stroke: var(--tz-wall); stroke-linecap: round; stroke-linejoin: round; }
.stair { pointer-events: none; }
.stair-hit { fill: transparent; stroke: none; pointer-events: none; }
/* The part of a flight that belongs to the other floor, and where it changes. */
.stair-step.beyond, .stair-run.beyond { stroke-dasharray: calc(var(--u) * .8) calc(var(--u) * .6); opacity: .7; }
.stair-cut { fill: none; stroke: var(--tz-wall); stroke-linejoin: round; }
.stair.below { pointer-events: none; }
/* The floor shown through while editing, to trace. */
.trace-walls { opacity: .22; pointer-events: none; }
.trace-wall { fill: var(--tz-wall); }
/* Picked with the select tool, to be taken over onto this floor. */
svg.editing:not(.tool-draw) .trace-wall { pointer-events: auto; cursor: pointer; stroke: transparent; stroke-width: calc(var(--u) * 3); }
.trace-picked { opacity: .6; }
.trace-picked .trace-wall { fill: var(--tz-select); }
.trace-import { opacity: .22; pointer-events: none; }
/* A unit: one line round its rooms, and its name. */
${UNIT_PALETTE.map(([light, dark], i) => `.u${i} { --unit: ${light}; } :host([dark]) .u${i} { --unit: ${dark}; }`).join("\n")}
.unit-band { fill: none; stroke: var(--unit); stroke-linecap: square; opacity: .85; pointer-events: none; transition: opacity .12s; }
:host([dark]) .unit-band { opacity: .9; }
.unit-band.unit-pale { opacity: .15; }
.room.unit-pale, .hatch.unit-pale, .glow.unit-pale { opacity: .22; transition: opacity .12s; }
.label.unit-pale { opacity: .4; }
.unit-tint { fill: var(--unit); opacity: .16; pointer-events: none; }
.label .unit { color: var(--unit); font-size: .9em; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; white-space: nowrap;
  padding: 0 .3em; border-radius: .25em; background: color-mix(in srgb, var(--tz-floor) 80%, transparent); }
.unit-swatch { width: 18px; height: 6px; border-radius: 1px; background: var(--unit); flex: none; }
.unit-of { color: var(--secondary-text-color); font-weight: 400; font-size: .85em; }
.anchor-mark circle, .anchor-mark line { fill: none; stroke: var(--primary-text-color); pointer-events: none; }
.anchor-mark.selected circle, .anchor-mark.selected line { stroke: var(--tz-select); }
.anchor-mark.traced { opacity: .4; }
.anchor-mark .anchor-hit { fill: transparent; stroke: none; pointer-events: all; cursor: pointer; }
svg.editing .stair-hit { pointer-events: all; cursor: pointer; }
.stair.selected .stair-outline, .stair.selected .stair-step, .stair.selected .stair-run { stroke: var(--tz-select); }
.wallbody.selected { fill: var(--tz-select); }
.wallbody.together { fill: color-mix(in srgb, var(--tz-select) 60%, var(--tz-floor)); }
/* A space the walls close that is no room yet: the grid shows through it. */
.face { fill: transparent; cursor: pointer; }
svg:not(.tool-draw) .face:hover { fill: color-mix(in srgb, var(--primary-color) 6%, transparent); }
.face.selected { fill: color-mix(in srgb, var(--primary-color) 14%, transparent); }
.dimline { stroke: var(--primary-text-color); pointer-events: none; }
.measured .dimline { stroke: var(--primary-color); }
.measured text.dim { fill: var(--primary-color); }
.measured.conflict .dimline { stroke: var(--tz-warn); }
.wallbody.conflict { fill: var(--tz-warn); }
.measured.conflict text.dim { fill: var(--tz-warn); }
/* Selected wins over a contradiction: what is picked must show it. */
.measured.selected .dimline { stroke: var(--tz-select); }
.wallbody.conflict.selected { fill: var(--tz-select); }
/* A wall that shuts nothing off: its place and thickness, but no wall. The
   outer half of its outline is clipped away. */
.wallbody.permeable { fill: var(--tz-floor); stroke: var(--tz-wall); stroke-width: calc(var(--px) * 3px); stroke-dasharray: calc(var(--px) * 5px) calc(var(--px) * 3px); }
.wallbody.permeable.selected, .wallbody.permeable.together { fill: color-mix(in srgb, var(--tz-select) 22%, var(--tz-floor)); stroke: var(--tz-select); }
.wallbody.permeable.conflict { stroke: var(--tz-warn); }
.measured.selected text.dim { fill: var(--tz-select); }
.dimline.leader { stroke-dasharray: 1.5 1.5; stroke-opacity: .7; }
.measure { stroke: var(--tz-select); stroke-linecap: round; pointer-events: none; }
.with-help { display: flex; align-items: center; gap: 4px; }
.with-help > .row { flex: 1; min-width: 0; }
.slope-drawing { display: block; width: 100%; margin: 4px 0 12px; --knee: var(--deep-orange-color, #ff6f22); --low: var(--primary-color); --pitch: var(--purple-color, #926bc7); }
.slope-drawing .solid { fill: var(--tz-wall); }
.slope-drawing .solid.inner { fill: var(--low); }
.slope-drawing .room { fill: var(--tz-floor); }
.slope-drawing .crawl { fill: color-mix(in srgb, var(--tz-muted) 22%, transparent); }
.slope-drawing .roof { fill: none; stroke: var(--tz-wall); stroke-width: 6; stroke-linecap: round; }
.slope-drawing .man { fill: none; stroke: var(--tz-muted); stroke-width: 3; stroke-linecap: round; }
.slope-drawing .size, .slope-drawing .lead { fill: none; stroke-width: 2; }
.slope-drawing text { font-size: 12px; font-weight: 500; fill: var(--primary-text-color); }
.slope-drawing text.d { font-size: 10px; font-weight: 400; fill: var(--tz-muted); }
.slope-drawing path.a { stroke: var(--knee); }
.slope-drawing path.b { stroke: var(--low); }
.slope-drawing path.c { stroke: var(--pitch); }
.pair { display: flex; gap: 8px; }
.pair > label { flex: 1; min-width: 0; }
.pick { display: flex; align-items: center; gap: 8px; padding: 4px 0; }
.pick > ha-icon { color: var(--secondary-text-color); }
.sym.cold .leaf, .sym.cold .swing { stroke: var(--tz-cold-ink); }
.sym.cold .swing { fill: color-mix(in srgb, var(--tz-cold) 14%, transparent); }
.sym.selected .leaf, .sym.selected .pane, .sym.selected .jamb { stroke: var(--tz-select); }
.legend-wall { stroke: var(--tz-wall); }
.legend-warm { stroke: var(--tz-wall); stroke-width: 1; }
.legend-warm-0 { stop-color: var(--tz-floor); }
.legend-warm-1 { stop-color: color-mix(in srgb, var(--tz-heat) 30%, var(--tz-floor)); }
.hit { stroke: transparent; stroke-width: calc(var(--u) * 4); cursor: pointer; stroke-linecap: butt; }
/* A wall reaches through the walls it meets. */
.hit[data-type="wall"] { stroke-linecap: square; }
.flow { stroke: var(--tz-cold-ink); stroke-width: calc(var(--u) * .8); stroke-linecap: round; pointer-events: none;
  stroke-dasharray: calc(var(--u) * 1.4) calc(var(--u) * .9); animation: flow 1.2s linear infinite; }
.arrow-head { fill: var(--tz-cold-ink); }
@keyframes turn { to { transform: rotate(360deg); } }
.turning ha-icon { animation: turn 1.2s linear infinite; }
@media (prefers-reduced-motion: reduce) { .turning ha-icon { animation: none; } }
@keyframes flow { to { stroke-dashoffset: calc(var(--u) * -2.3); } }
@media (prefers-reduced-motion: reduce) { .flow { animation: none; stroke-dasharray: none; } }
.badge circle { fill: var(--card-background-color); stroke-width: calc(var(--s) * .08); }
.badge.cold circle { fill: var(--tz-cold); stroke: var(--tz-cold); }
.badge.cold ha-icon { color: #fff; }
.badge.cold-soft circle { stroke: var(--tz-cold); }
.badge.cold-soft ha-icon { color: var(--tz-cold); }
.badge.muted circle { stroke: var(--tz-muted); stroke-dasharray: calc(var(--s) * .16) calc(var(--s) * .1); }
.badge.muted ha-icon { color: var(--tz-muted); }
.badge.warn circle { stroke: var(--tz-warn); }
.badge.warn ha-icon { color: var(--tz-warn-ink); }
.label { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; line-height: 1.15; color: var(--primary-text-color); }
.label .name, .label .meta:not(:empty) { padding: 0 .3em; border-radius: .25em; background: color-mix(in srgb, var(--tz-floor) 80%, transparent); }
.label .name { font-size: .9em; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: clip; max-width: 100%; }
.label .meta { display: flex; align-items: center; gap: .25em; font-size: 1.2em; font-variant-numeric: tabular-nums; }
.label .i-cold { color: var(--tz-cold); }
.i-heat { color: var(--tz-heat); }
svg.focus .room:not(.on-chain), svg.focus .flow:not(.on-chain),
svg.focus .sym:not(.on-chain), svg.focus .hatch:not(.on-chain), svg.focus .label:not(.on-chain) { opacity: .35; }
svg.focus .room:not(.on-chain) { filter: saturate(.2); }
/* A unit in focus pales the other units further than the chain does. */
svg.focus .room.unit-pale, svg.focus .hatch.unit-pale, svg.focus .glow.unit-pale { opacity: .22; }
svg.focus .label.unit-pale { opacity: .4; }
.sym.unit-pale, svg.focus .sym.unit-pale { opacity: .3; }
svg.disabled .hatch, svg.disabled .flow { display: none; }
.preview { fill: color-mix(in srgb, var(--primary-color) 12%, transparent); stroke: var(--primary-color); stroke-width: calc(var(--u) * .5); stroke-dasharray: calc(var(--u) * 1) calc(var(--u) * .6); }
polyline.preview { fill: none; }
line.preview { stroke-width: calc(var(--u) * 1.2); }
line.preview.opening { stroke: var(--tz-cold); }
line.preview.wall { stroke: color-mix(in srgb, var(--tz-wall) 60%, transparent); stroke-dasharray: none; stroke-linecap: square; }
.preview-start { fill: var(--primary-color); }
/* A wall end that meets nothing; a corner that docks onto a wall. */
.corner-open { fill: var(--card-background-color); stroke: var(--tz-warn); pointer-events: none; }
.corner-docks { fill: var(--primary-color); stroke: var(--card-background-color); pointer-events: none; }
svg.tool-draw { cursor: crosshair; }
/* With a drawing tool, rooms and walls are not picked: the pointer is the tool's. */
svg.tool-draw .room, svg.tool-draw .room.selected, svg.tool-draw .face, svg.tool-draw .hit, svg.tool-draw .sym, svg.tool-draw .badge circle, svg.tool-draw .stair-hit, svg.tool-draw .block, svg.tool-draw .anchor-mark .anchor-hit, svg.tool-draw .radio-mark circle { cursor: inherit; }

/* --- details --- */
.details h2 { font-size: 22px; font-weight: 400; margin: 0; }
.details h3, dialog.window h3 { font-size: 14px; font-weight: 500; margin: 20px 0 8px; color: var(--tz-muted); text-transform: none; }
.details p.help { margin: 0 0 4px; font-size: 13px; line-height: 1.45; color: var(--tz-muted); }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.sub { display: block; font-size: 13px; color: var(--tz-muted); }
.strong { display: block; font-weight: 500; }
.row { display: flex; align-items: center; gap: 12px; width: 100%; padding: 10px 8px; border-radius: 12px; text-align: left; }
.row .grow { flex: 1; min-width: 0; }
.row.toggle { margin-bottom: 4px; }
.row.picked { background: color-mix(in srgb, var(--tz-select) 14%, transparent); }
.switch { width: 36px; height: 20px; border-radius: 10px; background: var(--disabled-color, #bdbdbd); position: relative; flex: none; transition: background .2s; }
.switch span { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: left .2s; box-shadow: 0 1px 2px rgba(0,0,0,.3); }
.switch.on { background: var(--primary-color); }
.switch.on span { left: 18px; }
.i-cold { color: var(--tz-cold); }
.i-warn { color: var(--tz-warn-ink); }
.muted { color: var(--tz-muted); }
.status { display: flex; align-items: center; gap: 10px; padding: 12px; border-radius: 12px; margin: 8px 0; background: color-mix(in srgb, var(--primary-text-color) 5%, transparent); }
.status.cold { background: var(--tz-cold-soft); }
.status.cold ha-icon { color: var(--tz-cold); }
.status.off, .status.muted { border: 1px dashed var(--divider-color); background: none; color: var(--tz-muted); }
.stats { display: flex; gap: 24px; margin: 12px 0; flex-wrap: wrap; }
button.status { width: 100%; text-align: left; }
.status .grow { flex: 1; min-width: 0; }
.status ha-icon.muted { color: var(--tz-muted); --mdc-icon-size: 20px; }
.status.way { flex-wrap: wrap; }
.status.way .chain { width: 100%; padding-left: 34px; box-sizing: border-box; }
.room-head { align-items: flex-start; margin-bottom: 0; }
.room-head .grow { flex: 1; min-width: 0; }
.room-head h2 { line-height: 28px; overflow-wrap: anywhere; }
.room-head button.icon { flex: none; margin: -4px -8px 0 0; }
.unit-link { display: inline-flex; align-items: center; min-height: 32px; margin: -6px 12px -2px 0; padding: 0; color: var(--unit); font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; --mdc-icon-size: 18px; }
.values { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 6px 0 12px; font-size: 18px; }
.values span { display: inline-flex; align-items: center; gap: 6px; --mdc-icon-size: 20px; }
.values ha-icon { color: var(--tz-muted); }
.in-room { margin: 8px -8px 0; font-size: 14px; }
.in-room .row { min-height: 44px; padding: 8px; }
.in-room .row .grow { font-size: 16px; overflow-wrap: anywhere; }
.in-room .row > ha-icon.muted:last-child { --mdc-icon-size: 20px; margin-left: -6px; }
.mesh-mark { flex: none; width: 24px; display: inline-flex; justify-content: center; color: var(--tz-muted); }
.mesh-value { flex: none; max-width: 50%; text-align: right; white-space: nowrap; color: var(--tz-muted); --mdc-icon-size: 20px; }
.mesh-weakness.medium { color: var(--tz-warn-ink); }
.mesh-weakness:is(.weak, .none) { color: var(--error-color, #db4437); }
.in-room .row.offered .mesh-mark, .in-room .row.offered:not(.act) .mesh-value { color: var(--primary-color); }
.in-room .row.running { background: color-mix(in srgb, var(--primary-color) 14%, transparent); }
.in-room .row.wrong :is(.mesh-mark, .sub) { color: var(--error-color, #db4437); }
.mesh-tools { flex: none; display: flex; margin: -4px -8px 0 0; }
.room-head .mesh-tools button.icon { margin: 0; }
.in-room .kids { margin-left: 36px; }
.in-room .row.switched { padding: 0; }
.row-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 8px 0 8px 8px; text-align: left; border-radius: 12px; }
.switch-hit { display: flex; align-items: center; justify-content: center; width: 52px; height: 44px; padding: 0; flex: none; }
.switch-hit:disabled { opacity: .5; }
.in-room .i-on { color: var(--state-light-active-color, #ffc107); }
.big { font-size: 28px; font-weight: 300; }
.pill { display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 10px; border-radius: 14px; border: 1px solid var(--divider-color); font-size: 13px; --mdc-icon-size: 16px; color: var(--tz-muted); }
.pill.heat { color: var(--primary-text-color); border-color: var(--tz-heat); }
.pill.heat ha-icon { color: var(--tz-heat); }
.chain { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.chain .sep { --mdc-icon-size: 18px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chips.reached { padding: 0 8px 8px 44px; }
.settings { margin-top: 20px; padding-top: 8px; border-top: 1px solid var(--divider-color); }
.legend-item svg { overflow: visible; }
.legend { display: grid; gap: 6px; margin-top: 20px; padding-top: 12px; border-top: 1px solid var(--divider-color); font-size: 13px; color: var(--tz-muted); --u: 1; }
.legend-item { display: flex; align-items: center; gap: 10px; }
.legend-item svg { width: 48px; height: 24px; flex: none; }
label { display: flex; flex-direction: column; gap: 4px; margin: 12px 0; font-size: 13px; color: var(--tz-muted); }
.toggle-field { display: flex; flex-direction: column; gap: 4px; margin: 12px 0; font-size: 13px; color: var(--tz-muted); }
.halves { display: flex; padding: 3px; gap: 3px; border: 1px solid var(--divider-color); border-radius: 8px; }
.halves label { flex: 1 1 0; min-width: 0; margin: 0; position: relative; cursor: pointer; }
.halves input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
.halves span { flex: 1; display: flex; align-items: center; justify-content: center; min-height: 36px; box-sizing: border-box; padding: 4px 8px;
  border-radius: 6px; font-size: 14px; text-align: center; overflow-wrap: anywhere; color: var(--primary-text-color); }
.halves i { flex: none; box-sizing: border-box; width: 14px; height: 14px; margin-right: 8px; border: 2px solid var(--card-background-color); border-radius: 50%; }
.halves input:checked + span { background: var(--primary-color); color: var(--text-primary-color, #fff); font-weight: 500; }
.halves input:focus-visible + span { outline: 2px solid var(--primary-color); outline-offset: 2px; }
.ac, .select { position: relative; display: block; }
.select select { width: 100%; box-sizing: border-box; appearance: none; padding-right: 34px; cursor: pointer; }
input.choice { width: 100%; box-sizing: border-box; cursor: pointer; }
/* The same arrow a dropdown has: this field is a choice. */
.ac::after, .select::after { content: ""; position: absolute; right: 14px; top: 15px; width: 7px; height: 7px; pointer-events: none;
  border-right: 2px solid var(--tz-muted); border-bottom: 2px solid var(--tz-muted); transform: rotate(45deg); }
.ac-list { margin-top: 2px; max-height: 240px; overflow-y: auto;
  background: var(--card-background-color); border: 1px solid var(--divider-color); border-radius: 8px;
  box-shadow: 0 4px 12px color-mix(in srgb, #000 25%, transparent); }
.ac-item, .ac-none { padding: 10px 12px; font-size: 14px; cursor: pointer; }
.ac-none { color: var(--tz-muted); cursor: default; }
.ac-item.active, .ac-item:hover { background: color-mix(in srgb, var(--primary-color) 14%, transparent); }
select, input[type="number"], input.choice {
  font: inherit; font-size: 15px; color: var(--primary-text-color); background: var(--ha-color-form-background, var(--secondary-background-color));
  border: 1px solid var(--divider-color); border-radius: 8px; padding: 8px 10px; min-height: 40px;
}
input[type="number"] { width: 100px; }
.pick.inherited { color: var(--tz-muted); }
.ac input.choice { padding-right: 34px; text-overflow: ellipsis; }
.inline { display: flex; align-items: center; gap: 8px; color: var(--primary-text-color); }
`;

// The name Home Assistant asks for: PANEL_ELEMENT in const.py. It is fixed
// here because the element is defined before the panel hands over any config.
// A page open since before an update has the old one, and keeps it until it is
// loaded again: a name can be taken only once.
if (!customElements.get("better-home-management-panel")) customElements.define("better-home-management-panel", BetterHomeManagementPanel);
