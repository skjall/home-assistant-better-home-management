// Better Home Heating panel: the floor plan, live, and the editor for it.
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
// Screen pixels between two dimension chains along the same wall.
const DIM_ROW_PX = 34;
const CONTACT_CLASSES = new Set(["door", "window", "opening", "garage_door"]);

const ICON = {
  menu: "mdi:menu",
  edit: "mdi:pencil",
  done: "mdi:check",
  undo: "mdi:undo",
  redo: "mdi:redo",
  discard: "mdi:close",
  select: "mdi:cursor-default-outline",
  room: "mdi:vector-square",
  polygon: "mdi:vector-polygon",
  door: "mdi:door",
  opening: "mdi:window-open-variant",
  radiator: "mdi:radiator",
  measure: "mdi:ruler",
  locked: "mdi:lock",
  unlocked: "mdi:lock-open-variant-outline",
  import: "mdi:file-upload-outline",
  assign: "mdi:gesture-tap",
  cold: "mdi:snowflake",
  source: "mdi:window-open-variant",
  pending: "mdi:timer-sand",
  unavailable: "mdi:help-circle-outline",
  problem: "mdi:alert-outline",
  heat: "mdi:fire",
  delete: "mdi:delete-outline",
  power: "mdi:home-thermometer",
  off: "mdi:home-off-outline",
  chevron: "mdi:chevron-right",
  addFloor: "mdi:layers-plus",
};

// --- geometry ---------------------------------------------------------------

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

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

// `wall` is the thickness of the wall it sits in, when walls are drawn thick.
function frame(a, b, unit, wall = 0) {
  const n = normal(a, b);
  const j = Math.max(unit * 0.9, wall / 2 + unit * 0.3);
  const jamb = (p) => line([p[0] + n[0] * j, p[1] + n[1] * j], [p[0] - n[0] * j, p[1] - n[1] * j], "jamb", unit * 0.45);
  return line(a, b, "gap", Math.max(unit * 0.8, wall + unit * 0.3)) + jamb(a) + jamb(b);
}

// The hinge is at a; the leaf swings to normal(a, b), or the other side when `flipped`.
// The leaf swung open by 90 degrees from the hinge at a, with its arc.
// `ghost` draws it faint: where it would go, while it is shut.
function doorSwing(a, b, n, unit, ghost = false) {
  const width = dist(a, b);
  const tip = [a[0] + n[0] * width, a[1] + n[1] * width];
  const cls = ghost ? " ghost" : "";
  return line(a, tip, `leaf${cls}`, unit * 0.5, ghost ? `stroke-dasharray="${unit * 0.8} ${unit * 0.6}"` : "")
    + `<path class="swing${cls}" d="M${tip[0]},${tip[1]} A${width},${width} 0 0 ${n[0] * (b[1] - a[1]) - n[1] * (b[0] - a[0]) > 0 ? 1 : 0} ${b[0]},${b[1]} L${a[0]},${a[1]} Z" style="stroke-width:${unit * 0.25}"/>`;
}

// `showSwing`: also draw where a shut leaf would swing, for editing.
function doorSymbol(state, a, b, unit, wall = 0, flipped = false, showSwing = false) {
  const n = normal(a, b).map((v) => (flipped ? -v : v));
  let out = frame(a, b, unit, wall);
  if (state === "open") return out + doorSwing(a, b, n, unit);
  if (showSwing && state !== "no_sensor") out += doorSwing(a, b, n, unit, true);
  if (state === "closed") {
    // Closed: the leaf lies in the gap, as thin as when it stands open.
    out += line(a, b, "leaf", unit * 0.5);
  } else if (state === "no_sensor") {
    // Dotted like a window without a sensor: drawn where it is, nothing reports it.
    out += line(a, b, "nosensor", unit * 0.5, `stroke-dasharray="0 ${unit * 1.3}"`);
  } else {
    out += line(a, b, `leaf ${state}`, unit * 0.45, `stroke-dasharray="${unit * 1.2} ${unit * 0.8}"`);
  }
  return out;
}

function windowSymbol(look, a, b, unit, wall = 0) {
  const n = normal(a, b);
  const o = unit * 0.35;
  const shift = (p, k) => [p[0] + n[0] * o * k, p[1] + n[1] * o * k];
  let out = frame(a, b, unit, wall);
  if (look === "closed") {
    out += line(a, b, "glass", unit * 0.7);
    out += line(shift(a, 1), shift(b, 1), "pane", unit * 0.25) + line(shift(a, -1), shift(b, -1), "pane", unit * 0.25);
  } else if (look === "no_sensor") {
    // Dotted like a door without a sensor: drawn where it is, nothing reports it.
    const dots = `stroke-dasharray="0 ${unit * 1.3}"`;
    out += line(shift(a, 1), shift(b, 1), "pane nosensor", unit * 0.4, dots) + line(shift(a, -1), shift(b, -1), "pane nosensor", unit * 0.4, dots);
  } else if (look === "source") {
    out += line(a, b, "window-halo", unit * 2.4) + line(a, b, "window-open source", unit * 1.6);
  } else if (look === "open" || look === "pending") {
    out += line(a, b, `window-open ${look}`, unit * 0.9, look === "pending" ? `stroke-dasharray="${unit * 1.2} ${unit * 0.8}"` : "");
  } else {
    out += line(a, b, `pane ${look}`, unit * 0.45, `stroke-dasharray="${unit * 1.2} ${unit * 0.8}"`);
  }
  return out;
}

// A radiator: a ribbed panel on the inner side of the wall, glowing while it
// heats. `side` (1 or -1) points into its room.
// `wall` is the thickness of the wall drawn behind it: the panel stands in front of its face.
// Where a radiator stands in front of its wall: `inset` from the wall line to
// its back, `depth` from back to front.
const radiatorBody = (unit, wall) => ({ inset: Math.max(unit * 0.5, wall / 2 + unit * 0.3), depth: unit * 1.6 });

function radiatorSymbol(heating, a, b, unit, side, wall = 0) {
  const n = normal(a, b);
  const { depth, inset } = radiatorBody(unit, wall);
  const at = (p, k) => [p[0] + n[0] * side * k, p[1] + n[1] * side * k];
  const [a0, b0, b1, a1] = [at(a, inset), at(b, inset), at(b, inset + depth), at(a, inset + depth)];
  const len = dist(a, b);
  const ribs = Math.max(2, Math.round(len / (unit * 1.6)));
  // While it heats, warmth spreads into the room in front of it.
  let out = heating ? `<polygon class="radiator-warmth" filter="url(#warmth)" points="${[a0, b0, at(b, inset + depth * 3), at(a, inset + depth * 3)].map((q) => q.join(",")).join(" ")}"/>` : "";
  out += `<polygon class="radiator ${heating ? "heating" : ""}" points="${[a0, b0, b1, a1].map((q) => q.join(",")).join(" ")}" style="stroke-width:${unit * 0.3}"/>`;
  for (let i = 1; i < ribs; i++) {
    const t = i / ribs;
    const p = [a0[0] + (b0[0] - a0[0]) * t, a0[1] + (b0[1] - a0[1]) * t];
    out += line(p, at(p, depth), "rib", unit * 0.2);
  }
  return out;
}

// How each look of a door or opening reads in the details: icon, tone of
// the status line, and its label key. The look itself comes from the backend.
const CONTACT_LOOK = {
  open: { icon: { door: ICON.door, opening: ICON.opening }, tone: { door: "calm", opening: "cold" }, label: "open" },
  closed: { icon: { door: ICON.door, opening: ICON.opening }, tone: { door: "calm", opening: "calm" }, label: "closed" },
  no_sensor: { icon: { door: ICON.door, opening: ICON.opening }, tone: { door: "muted", opening: "muted" }, label: "no_sensor" },
  unavailable: { icon: { door: ICON.unavailable, opening: ICON.unavailable }, tone: { door: "muted", opening: "muted" }, label: "problem_unavailable" },
  missing: { icon: { door: ICON.problem, opening: ICON.problem }, tone: { door: "warn", opening: "warn" }, label: "problem_missing_entity" },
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

// [x0, y0, x1, y1] of a room that is an axis-aligned rectangle, else null.
function rectOf(shape) {
  if (!shape || shape.length !== 4) return null;
  const box = bbox(shape);
  return shape.every((q) => (q[0] === box[0] || q[0] === box[2]) && (q[1] === box[1] || q[1] === box[3])) ? box : null;
}

// [x0, y0, x1, y1] around a shape.
function bbox(shape) {
  const xs = shape.map((q) => q[0]), ys = shape.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// Positions along the wall p-q: `at(x)` how far along x lies, `off(x)` how far
// beside it, `point(t)` the spot t along.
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

// Do two segments lie on the same wall and overlap or touch?
function overlapOnWall(p, q, tol) {
  if (!dist(p[0], p[1])) return false;
  const w = alongWall(p[0], p[1]);
  if (w.off(q[0]) > tol || w.off(q[1]) > tol) return false;
  const lo = Math.min(w.at(q[0]), w.at(q[1])), hi = Math.max(w.at(q[0]), w.at(q[1]));
  return hi >= -tol && lo <= w.len + tol;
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

// What can be selected and edited, and where each kind lives in the house.
const KINDS = {
  room: { list: "rooms", id: "area_id", wall: false },
  door: { list: "doors", id: "id", wall: true },
  opening: { list: "openings", id: "id", wall: true },
  radiator: { list: "radiators", id: "id", wall: true },
};

const edges = (shape) => shape.map((p, i) => [p, shape[(i + 1) % shape.length]]);

const planUnit = (model) => Math.max(model.plan.width, model.plan.height) / 100;

const uid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const clone = (v) => JSON.parse(JSON.stringify(v));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// --- the element ------------------------------------------------------------

class BetterHomeHeatingPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._house = null;
    this._draft = null;
    // The floor shown, by id; unset or gone, the first one.
    this._floor = null;
    this._result = null;
    this._t = {};
    this._selected = null;
    this._tool = "select";
    this._undo = [];
    this._redo = [];
    this._gesture = null;
    this._polygon = null;
    this._signature = "";
    this._built = false;
  }

  // Home Assistant sets these. hass changes on every state change anywhere,
  // so rendering waits until something the plan shows has changed.
  _choices = new Map();

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    this.toggleAttribute("dark", !!hass.themes?.darkMode);
    if (first) this._init();
    else this._maybeRender();
  }
  get hass() { return this._hass; }
  set narrow(v) { this._narrow = v; this.toggleAttribute("narrow", !!v); if (this._built) this._render(); }
  set panel(p) { this._panel = p; }

  connectedCallback() {
    if (this._hass && !this._unsubscribe && this._house) this._subscribe();
  }

  disconnectedCallback() {
    if (this._unsubscribe) {
      this._unsubscribe.then((unsub) => unsub()).catch(() => {});
      this._unsubscribe = null;
    }
  }

  async _init() {
    const lang = (this._hass.locale?.language || this._hass.language || "en").split("-")[0];
    const base = this._panel?.config?.static || "/better_home_heating_static";
    const version = this._panel?.config?.version || "";
    for (const candidate of [lang, "en"]) {
      try {
        const res = await fetch(`${base}/i18n/${candidate}.json?v=${version}`);
        if (res.ok) { this._t = await res.json(); break; }
      } catch (_) { /* try the next language */ }
    }
    this._build();
    try {
      this._house = await this._hass.callWS({ type: "better_home_heating/get" });
    } catch (err) {
      this._fatal = err.message || String(err);
    }
    this._subscribe();
    this._render();
  }

  _subscribe() {
    this._unsubscribe = this._hass.connection.subscribeMessage(
      (result) => { this._result = result; this._render(); },
      { type: "better_home_heating/subscribe" },
    );
    this._unsubscribe.catch((err) => { this._fatal = err.message || String(err); this._render(); });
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

  get _maxDelay() { return this._panel?.config?.max_delay ?? 0; }
  get _maxWall() { return this._panel?.config?.max_wall ?? 0; }
  get _maxLocks() { return this._panel?.config?.max_locks ?? 2; }

  get _isAdmin() { return !!this._hass?.user?.is_admin; }
  get _editing() { return this._draft !== null; }
  // The floor shown, of the draft while editing: everything drawn is on it.
  get _model() { return this._floorOf(this._draft || this._house); }

  _floorOf(house) {
    if (!house) return null;
    return house.floors.find((f) => f.id === this._floor) || house.floors[0];
  }

  // The whole house as one model, for what spans floors: lists, chains, labels.
  _whole(house) {
    const all = Object.fromEntries(Object.values(KINDS).map((k) => [k.list, house.floors.flatMap((f) => f[k.list] || [])]));
    return { ...this._floorOf(house), ...all };
  }

  // Show the floor the object `sel` is drawn on.
  _showFloorOf(sel) {
    const floor = (this._draft || this._house)?.floors.find((f) => this._objectOf(f, sel));
    if (floor) this._floor = floor.id;
  }

  _floorName(floor, index) {
    return this._hass.floors?.[floor.floor_id]?.name || this.tr("floor_n", { n: index + 1 });
  }

  // A house with one floor shows nothing of floors: it looks as it always did.
  get _hasFloors() { return ((this._draft || this._house)?.floors.length || 0) > 1; }

  _floorChoice() {
    if (!this._hasFloors) return "";
    const floors = (this._draft || this._house).floors;
    return `<div class="floor">${this._choice("floor", floors.map((f, i) => ({ value: f.id, label: this._floorName(f, i) })), this._model.id)}</div>`;
  }

  // --- Home Assistant lookups ---------------------------------------------

  _areaName(areaId) {
    return this._hass.areas?.[areaId]?.name || areaId;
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
    return opening.entity_id ? this._entityName(opening.entity_id) : `${this._areaName(opening.area_id)} – ${this.tr("no_sensor")}`;
  }

  // Rooms joined by open doors form one zone: area id -> zone id.
  _zones(model) {
    const parent = new Map(model.rooms.map((r) => [r.area_id, r.area_id]));
    const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
    for (const door of model.doors) {
      const look = this._look(door.id, door.entity_id);
      if (look === "open" && door.areas.every((a) => parent.has(a))) {
        parent.set(find(door.areas[0]), find(door.areas[1]));
      }
    }
    return new Map([...parent.keys()].map((a) => [a, find(a)]));
  }

  // The selection, if its object exists in `model`; else nothing.
  _stillThere(model, sel) {
    return model && this._objectOf(model, sel) ? sel : null;
  }

  _objectType(model, id) {
    if (model.rooms.some((r) => r.area_id === id)) return "room";
    if (model.doors.some((d) => d.id === id)) return "door";
    return (model.radiators || []).some((h) => h.id === id) ? "radiator" : "opening";
  }

  _reason(err) {
    return err?.message || String(err);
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
          <div class="empty" hidden></div>
        </section>
        <aside class="details"></aside>
      </div>
      <input type="file" accept=".svg,image/svg+xml" hidden>
    `;
    const root = this.shadowRoot;
    this._svg = root.querySelector("svg.plan");
    this._svg.addEventListener("pointerdown", (e) => this._onPointerDown(e));
    this._svg.addEventListener("pointermove", (e) => this._onPointerMove(e));
    this._svg.addEventListener("pointerup", (e) => this._onPointerUp(e));
    this._svg.addEventListener("click", (e) => this._onPlanClick(e));
    root.addEventListener("click", (e) => this._onAction(e));
    root.addEventListener("change", (e) => this._onChange(e));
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
    const root = this.shadowRoot;
    root.querySelector(".toolbar").innerHTML = this._renderToolbar();
    const tools = root.querySelector(".tools");
    tools.hidden = !this._editing;
    tools.innerHTML = this._editing ? this._renderTools() : "";
    const model = this._model;
    const empty = root.querySelector(".empty");
    const hasPlan = model && (model.rooms.length || model.plan.svg);
    empty.hidden = !!hasPlan || this._editing;
    empty.innerHTML = this._fatal
      ? `<p>${esc(this._fatal)}</p>`
      : `<ha-icon icon="${ICON.room}"></ha-icon><h2>${esc(this.tr("empty_title"))}</h2>
         ${this._isAdmin ? `<button class="primary" data-action="edit">${esc(this.tr("edit"))}</button>` : ""}`;
    this._svg.style.display = hasPlan || this._editing ? "" : "none";
    if (model) this._renderPlan(model);
    // Without a plan there is nothing to explain or switch yet.
    const details = root.querySelector(".details");
    details.hidden = !hasPlan && !this._editing;
    details.innerHTML = model && !details.hidden ? this._renderDetails(model) : "";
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
        <button class="text" data-action="discard">${esc(this.tr("discard"))}</button>
        <button class="primary" data-action="save"><ha-icon icon="${ICON.done}"></ha-icon>${esc(this.tr("save"))}</button>`;
    } else {
      right = `
        ${problems ? `<button class="icon badged" data-action="next-problem" title="${esc(this.tr("problems"))}"><ha-icon icon="${ICON.problem}"></ha-icon><span class="count">${problems}</span></button>` : ""}
        ${this._isAdmin ? `<button class="icon" data-action="edit" title="${esc(this.tr("edit"))}"><ha-icon icon="${ICON.edit}"></ha-icon></button>` : ""}`;
    }
    return `${left}<h1>${esc(this.tr("title"))}</h1>${this._floorChoice()}<div class="spacer"></div>${right}`;
  }

  _renderTools() {
    const tool = (name, icon, label) =>
      `<button class="tool ${this._tool === name ? "active" : ""}" data-action="tool" data-tool="${name}" title="${esc(label)}" aria-pressed="${this._tool === name}">
         <ha-icon icon="${icon}"></ha-icon><span>${esc(label)}</span></button>`;
    const imported = !!this._model.plan.svg;
    return `
      <div class="toolrow">
        ${tool("select", ICON.select, this.tr("tool_select"))}
        ${imported ? tool("assign", ICON.assign, this.tr("tool_assign")) : tool("room", ICON.room, this.tr("tool_room")) + tool("polygon", ICON.polygon, this.tr("tool_polygon"))}
        ${tool("door", ICON.door, this.tr("tool_door"))}
        ${tool("opening", ICON.opening, this.tr("tool_opening"))}
        ${tool("radiator", ICON.radiator, this.tr("tool_radiator"))}
        ${tool("measure", ICON.measure, this.tr("tool_measure")).replace('class="tool', `class="tool${this._model.plan.scale ? "" : " unset"}`)}
        <button class="tool" data-action="import" title="${esc(this.tr("tool_import"))}"><ha-icon icon="${ICON.import}"></ha-icon><span>${esc(this.tr("tool_import"))}</span></button>
      </div>
`;
  }

  // What each object looks like right now, derived once per render.
  _states(model) {
    const result = this._editing ? null : this._result;
    const affected = result?.affected || {};
    const problems = new Map();
    for (const p of result?.problems || []) problems.set(p.object_id, p.kind);
    const chain = { rooms: new Set(), doors: new Set(), sources: new Set() };
    const focus = this._selected?.type === "room" ? affected[this._selected.id] : null;
    if (focus) {
      focus.areas.forEach((a) => chain.rooms.add(a));
      focus.doors.forEach((d) => chain.doors.add(d));
      chain.sources.add(focus.source);
    }
    const sources = new Set(Object.values(affected).map((c) => c.source));
    const flowDoors = new Set(Object.values(affected).flatMap((c) => c.doors));
    return { result, affected, problems, chain, focus, sources, flowDoors, pending: result?.pending || {} };
  }

  _renderPlan(model) {
    const svg = this._svg;
    const { width, height } = model.plan;
    const unit = planUnit(model);
    // A margin, so symbols on the outer walls are not cut off.
    const pad = unit * 3;
    svg.setAttribute("viewBox", `${-pad} ${-pad} ${width + 2 * pad} ${height + 2 * pad}`);
    svg.style.setProperty("--u", unit);
    svg.style.aspectRatio = `${width + 2 * pad} / ${height + 2 * pad}`;
    // Plan units per screen pixel: labels keep a readable size on a phone.
    const shown = svg.getBoundingClientRect().width || width;
    this._px = Math.max(width / shown, height / (svg.getBoundingClientRect().height || height));
    this._coarse = matchMedia("(pointer: coarse)").matches;
    const st = this._states(model);
    svg.classList.toggle("editing", this._editing);
    svg.classList.toggle("focus", !!st.focus);
    svg.classList.toggle("disabled", !!st.result && !st.result.enabled);
    svg.classList.toggle("tool-draw", this._editing && this._tool !== "select");

    const parts = [];
    parts.push(`<defs>
      <pattern id="hatch" width="${unit * 1.6}" height="${unit * 1.6}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="${unit * 1.6}" class="hatch-line" style="stroke-width:${unit * 0.35}"/>
      </pattern>
      <pattern id="gridpat" width="${GRID * unit / 10 * 5}" height="${GRID * unit / 10 * 5}" patternUnits="userSpaceOnUse">
        <path d="M ${GRID * unit / 10 * 5} 0 L 0 0 0 ${GRID * unit / 10 * 5}" class="grid-line" style="stroke-width:${unit * 0.15}"/>
      </pattern>
      <filter id="warmth" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${unit * 1.4}"/></filter>
      <filter id="lift" x="-10%" y="-10%" width="120%" height="125%">
        <feGaussianBlur in="SourceAlpha" stdDeviation="${unit * 1.2}"/>
        <feOffset dy="${unit * 0.5}" result="b"/>
        <feFlood class="lift-flood"/>
        <feComposite in2="b" operator="in"/>
      </filter>
      <marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="${3.2}" markerHeight="${3.2}" orient="auto-start-reverse">
        <path d="M0,0 L10,5 L0,10 z" class="arrow-head"/>
      </marker>
    </defs>`);

    if (this._editing) {
      parts.push(`<rect class="grid" x="0" y="0" width="${width}" height="${height}"/>`);
    }
    if (model.plan.svg) parts.push(`<g class="import">${this._importedInner(model.plan.svg)}</g>`);

    // Rooms, on a soft shadow of the whole flat.
    const shaped = model.rooms.filter((r) => r.shape);
    if (shaped.length) parts.push(`<g filter="url(#lift)">${shaped.map((r) => `<polygon class="footprint" points="${r.shape.map((p) => p.join(",")).join(" ")}"/>`).join("")}</g>`);
    const dark = !!this._hass.themes?.darkMode;
    const zone = this._zones(model);
    for (const room of model.rooms) {
      if (!room.shape) continue;
      const affected = !!st.affected[room.area_id];
      const climate = this._roomClimate(room.area_id);
      const warm = affected ? 0 : roomWarmth(climate.current, dark);
      // The room with the open window itself: cold comes in here first.
      const isSource = affected && st.affected[room.area_id].areas.length === 1;
      const cls = ["room", affected ? "affected" : "", isSource ? "source" : "", st.chain.rooms.has(room.area_id) ? "on-chain" : "",
        this._isSelected("room", room.area_id) ? "selected" : "", st.problems.has(room.area_id) ? "problem" : ""].join(" ");
      parts.push(`<polygon class="${cls}" data-type="room" data-id="${esc(room.area_id)}" data-area="${esc(room.area_id)}" style="--w:${warm}%" points="${room.shape.map((p) => p.join(",")).join(" ")}"/>`);
      if (warm) {
        // A warm glow along the inside of the walls: reads as warmth on a
        // dark floor, where a flat orange tint turns brown.
        // Along the walls of its zone only: where an open door joins two
        // rooms, the wall between them has no glow.
        const pts = room.shape.map((p) => p.join(",")).join(" ");
        const clip = `clip-${room.area_id}`;
        const mates = model.rooms.filter((o) => o !== room && o.shape && zone.get(o.area_id) === zone.get(room.area_id)).flatMap((o) => edges(o.shape));
        const d = edges(room.shape).flatMap(([a, b]) => uncoveredParts(a, b, mates, unit * 0.8))
          .map(([a, b]) => `M${a[0]},${a[1]}L${b[0]},${b[1]}`).join("");
        if (d) parts.push(`<clipPath id="${esc(clip)}"><polygon points="${pts}"/></clipPath><path class="glow" clip-path="url(#${esc(clip)})" style="--g:${warm / 30};stroke-width:${unit * 2.4}" d="${d}"/>`);
      }
      if (affected) parts.push(`<polygon class="hatch ${st.chain.rooms.has(room.area_id) ? "on-chain" : ""}" points="${room.shape.map((p) => p.join(",")).join(" ")}"/>`);
    }

    // While editing, walls at their real thickness: sizes end at their faces,
    // so the faces have to be visible. Doors and windows cut their gap through.
    if (this._wallsDrawn()) {
      for (const room of shaped) {
        for (const edge of edges(room.shape)) {
          // A wall can be shared along part of it only: each part at its own thickness.
          const outer = this._outerParts(edge, room, model);
          const inner = this._toUnits(model.plan.inner_wall), out = this._toUnits(model.plan.outer_wall);
          const body = ([a, b], w) => (w ? `<line class="wallbody" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" style="stroke-width:${w}"/>` : "");
          parts.push(body(edge, inner) + outer.map((part) => body(part, out)).join(""));
        }
      }
    }

    // Flow arrows: from each room on a cold path, across the door, into the next.
    const flows = new Set();
    for (const cause of Object.values(st.affected)) {
      for (let i = 0; i < cause.doors.length; i++) {
        const key = `${cause.areas[i]}>${cause.doors[i]}>${cause.areas[i + 1]}`;
        if (flows.has(key)) continue;
        flows.add(key);
        const door = model.doors.find((d) => d.id === cause.doors[i]);
        if (!door?.line) continue;
        const from = this._roomCenter(model, cause.areas[i]);
        const m = mid(door.line[0], door.line[1]);
        const n = normal(door.line[0], door.line[1]);
        const side = from ? Math.sign((from[0] - m[0]) * n[0] + (from[1] - m[1]) * n[1]) || 1 : 1;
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
        this._isSelected("door", door.id) ? "selected" : "", st.flowDoors.has(door.id) ? "cold" : ""].join(" ");
      const [a, b] = door.line;
      parts.push(`<g class="sym ${extra}"><title>${esc(this._doorTitle(door, state))}</title>${doorSymbol(state, a, b, unit, this._drawnWall(door.line, model), door.swing_flipped, this._editing && this._isSelected("door", door.id))}</g>`);
      parts.push(`<line class="hit" data-type="door" data-id="${esc(door.id)}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`);
      if (state === "unavailable" || state === "missing") parts.push(this._badge(mid(a, b), state === "missing" ? ICON.problem : ICON.unavailable, `badge ${state === "missing" ? "warn" : "muted"}`, unit));
    }

    for (const opening of model.openings) {
      if (!opening.line) continue;
      const state = this._look(opening.id, opening.entity_id);
      const pending = st.pending[opening.id];
      const counting = st.sources.has(opening.id);
      const look = state === "open" ? (counting ? "source" : pending ? "pending" : "open") : state;
      const extra = [st.chain.sources.has(opening.id) ? "on-chain" : "", this._isSelected("opening", opening.id) ? "selected" : ""].join(" ");
      const [a, b] = opening.line;
      parts.push(`<g class="sym opening ${extra}"><title>${esc(this._openingName(opening))}</title>${windowSymbol(look, a, b, unit, this._drawnWall(opening.line, model))}</g>`);
      parts.push(`<line class="hit" data-type="opening" data-id="${esc(opening.id)}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`);
      const m = mid(a, b);
      if (look === "source") parts.push(this._badge(m, ICON.source, "badge cold", unit));
      else if (look === "pending") parts.push(this._badge(m, ICON.pending, "badge cold-soft", unit));
      else if (state === "unavailable") parts.push(this._badge(m, ICON.unavailable, "badge muted", unit));
      else if (state === "missing") parts.push(this._badge(m, ICON.problem, "badge warn", unit));
    }

    const radiatorTags = [];
    for (const radiator of model.radiators || []) {
      if (!radiator.line) continue;
      const [a, b] = radiator.line;
      // How it is set and whether it heats, as the backend read it.
      const driver = this._result?.radiators?.[radiator.id];
      const thermostat = driver ? this._result?.thermostats?.[driver] : null;
      const side = this._insideSide(a, b, radiator.area_id, model);
      const missing = st.problems.has(radiator.id);
      const extra = this._isSelected("radiator", radiator.id) ? "selected" : "";
      const wall = this._drawnWall(radiator.line, model);
      parts.push(`<g class="sym ${extra}"><title>${esc(radiator.entity_id ? this._entityName(radiator.entity_id) : this.tr("radiator"))}</title>${radiatorSymbol(!!thermostat?.heating, a, b, unit, side, wall)}</g>`);
      const room = model.rooms.find((x) => x.area_id === radiator.area_id && x.shape);
      if (thermostat) radiatorTags.push({ thermostat, line: [a, b], side, wall, shape: room?.shape });
      parts.push(`<line class="hit" data-type="radiator" data-id="${esc(radiator.id)}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`);
      if (missing) parts.push(this._badge(mid(a, b), ICON.problem, "badge warn", unit));
    }

    // Labels last, so nothing covers them; radiator tags keep clear of room labels.
    const labelBoxes = [];
    for (const room of model.rooms) {
      const center = this._roomCenter(model, room.area_id);
      if (!center || !room.shape) continue;
      parts.push(this._label(room, center, st, unit));
      labelBoxes.push(this._labelBox(room, center));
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

    // Handles of the selected object while editing: ends of a wall object,
    // corners of a drawn room.
    if (this._editing && this._tool === "select" && !this._gesture?.preview) {
      const obj = this._objectOf(model, this._selected);
      const onWall = KINDS[this._selected?.type]?.wall;
      // Only ends that can move without changing a locked size have a grip.
      const pts = onWall ? obj?.line : obj?.shape;
      const names = onWall ? ["a", "b"] : pts?.map((_, i) => `v${i}`);
      const free = onWall && pts ? this._freeEnds(obj, model) : null;
      // The pointer over a grip says what dragging it does: stretch along the
      // wall for a wall object, move the corner for a room.
      const along = onWall && pts ? (Math.abs(pts[1][0] - pts[0][0]) >= Math.abs(pts[1][1] - pts[0][1]) ? "ew-resize" : "ns-resize") : "crosshair";
      (pts || []).forEach((q, i) => (free && !free[i]) || parts.push(`<circle class="handle" data-handle="${names[i]}" cx="${q[0]}" cy="${q[1]}" r="${this._handleRadius()}" style="stroke-width:${this._screen(1.5)};cursor:${along}"/>`));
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
    else if (this._editing && this._tool === "select" && this._selected) {
      const obj = this._objectOf(model, this._selected);
      if (obj?.line) parts.push(this._dimsForSegment(obj.line, model, this._selected.type === "door" ? obj : null));
      else if (obj?.shape) {
        // All chains of the room share one set of placed numbers.
        const taken = [];
        parts.push(this._dimsForRoom(obj.shape, model, taken) + this._dimsForRoomWalls(obj, model, taken));
      }
    }
    if (this._polygon?.length) {
      const pts = this._polygon.map((p) => p.join(",")).join(" ");
      parts.push(`<polyline class="preview" points="${pts}"/>`);
      parts.push(`<circle class="preview-start" cx="${this._polygon[0][0]}" cy="${this._polygon[0][1]}" r="${this._handleRadius()}"/>`);
    }

    svg.innerHTML = parts.join("");
    // While dimensions show, room labels step back so the numbers stay readable.
    svg.classList.toggle("dimming", !!svg.querySelector(".dimline"));
    if (model.plan.svg) this._decorateImported(model, st);
  }

  _badge(point, icon, cls, unit) {
    const size = unit * 4.4;
    return `<g class="${cls}" transform="translate(${point[0] - size / 2},${point[1] - size / 2})" pointer-events="none">
      <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/>
      <foreignObject x="${size * 0.18}" y="${size * 0.18}" width="${size * 0.64}" height="${size * 0.64}">
        <ha-icon xmlns="http://www.w3.org/1999/xhtml" icon="${icon}" style="--mdc-icon-size:100%;width:100%;height:100%;display:flex"></ha-icon>
      </foreignObject></g>`;
  }

  // Beside a radiator, in its room: what it is set to, and a flame while it heats.
  // Beside a radiator: what it is set to, and a flame while it heats. Placed
  // clear of `taken` boxes; returns its markup and the box it takes, or null.
  _radiatorTag({ thermostat, line: [a, b], side, wall, shape }, unit, taken, outlines) {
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
      <div xmlns="http://www.w3.org/1999/xhtml" class="rad-tag ${state}" style="font-size:${font}px">
        ${thermostat.heating ? `<ha-icon icon="${ICON.heat}"></ha-icon>` : ""}<span>${esc(target)}</span>
      </div></foreignObject>`,
    };
  }

  // Where a room label sits and how big it is: [x, y, width, height].
  _labelBox(room, center) {
    const font = this._screen(12.5);
    const climate = this._roomClimate(room.area_id);
    const temp = climate.current !== null ? 6 : 0;
    const width = Math.max(this._areaName(room.area_id).length * 0.9 * 0.58, temp * 1.2 * 0.6) * font + font * 0.6;
    return [center[0], center[1], width, font * (temp ? 2.6 : 1.3)];
  }

  _label(room, center, st, unit) {
    const climate = this._roomClimate(room.area_id);
    const affected = !!st.affected[room.area_id];
    const name = this._areaName(room.area_id);
    const font = this._screen(12.5);
    const w = font * 11, h = font * 4.2;
    const temp = climate.current !== null ? `${climate.estimated ? "≈ " : ""}${this._num(climate.current)}°` : "";
    // Name and temperature only: the hatching already says "cold coming in",
    // and an icon next to a number reads as a verdict on that number.
    return `<foreignObject class="label-fo" x="${center[0] - w / 2}" y="${center[1] - h / 2}" width="${w}" height="${h}" pointer-events="none">
      <div xmlns="http://www.w3.org/1999/xhtml" class="label ${affected ? "affected" : ""} ${st.chain.rooms.has(room.area_id) ? "on-chain" : ""}" style="font-size:${font}px">
        <div class="name">${esc(name)}</div>
        <div class="meta">${temp ? `<span class="temp">${esc(temp)}</span>` : ""}</div>
      </div></foreignObject>`;
  }

  _doorTitle(door, state) {
    const between = door.areas.map((a) => this._areaName(a)).join(" – ");
    const what = this.tr(CONTACT_LOOK[state].label);
    return `${between}: ${what}`;
  }

  _isSelected(type, id) {
    return this._selected?.type === type && this._selected.id === id;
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
      el.classList.toggle("selected", this._isSelected("room", room.area_id));
      if (st.affected[room.area_id]) {
        // A copy of the shape next to it carries the hatching; next to it, it
        // shares the shape's transforms. (<use> does not resolve ids inside a
        // shadow root in every browser.)
        const hatch = el.cloneNode(false);
        hatch.removeAttribute("id");
        hatch.removeAttribute("style");
        hatch.setAttribute("class", `hatch ${st.chain.rooms.has(room.area_id) ? "on-chain" : ""}`);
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
      const center = this._roomCenter(model, room.area_id);
      if (center) extra.push(this._label(room, center, st, unit));
    }
    if (extra.length) this._svg.insertAdjacentHTML("beforeend", extra.join(""));
  }

  _roomCenter(model, areaId) {
    const room = model.rooms.find((r) => r.area_id === areaId);
    if (!room) return null;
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
    // Editing: the card stores what is drawn so far and stays in the editor.
    if (this._editing) {
      return `${this._renderEditDetails(model)}
        <div class="card-actions"><button class="primary" data-action="apply"><ha-icon icon="${ICON.done}"></ha-icon>${esc(this.tr("apply"))}</button></div>`;
    }
    // Lists and chains span every floor.
    model = this._whole(this._house);
    const sel = this._selected;
    if (sel?.type === "room") return this._renderRoomDetails(model, sel.id);
    if (sel?.type === "door" || sel?.type === "opening") return this._renderContactDetails(model, sel);
    if (sel?.type === "radiator") {
      const radiator = this._objectOf(model, sel);
      if (radiator) return this._renderRoomDetails(model, radiator.area_id);
    }
    return this._renderOverview(model);
  }

  _renderOverview(model) {
    const st = this._states(model);
    // One block per open window: where it lets cold in, and which rooms it reaches.
    const bySource = new Map();
    for (const [area, cause] of Object.entries(st.affected)) {
      if (!bySource.has(cause.source)) bySource.set(cause.source, []);
      bySource.get(cause.source).push(area);
    }
    const sources = [...bySource.entries()].map(([sourceId, areas]) => {
      const source = model.openings.find((o) => o.id === sourceId);
      return `<button class="row" data-action="select" data-type="opening" data-id="${esc(sourceId)}">
          <ha-icon icon="${ICON.source}" class="i-cold"></ha-icon>
          <span class="grow"><span class="strong">${esc(source ? this._entityName(source.entity_id) : sourceId)}</span>
          <span class="sub">${esc(this.tr("is_open"))}</span></span></button>
        <div class="chips reached">${areas.map((a) => `<button class="chip cold-soft" data-action="select" data-type="room" data-id="${esc(a)}"><ha-icon icon="${ICON.cold}"></ha-icon>${esc(this._areaName(a))}</button>`).join("")}</div>`;
    });
    const problems = (st.result?.problems || []).map((p) => `<button class="row" data-action="select-object" data-id="${esc(p.object_id)}">
        <ha-icon icon="${p.kind === "unavailable" ? ICON.unavailable : ICON.problem}" class="${p.kind === "unavailable" ? "muted" : "i-warn"}"></ha-icon>
        <span class="grow"><span class="strong">${esc(this._objectLabel(model, p.object_id))}</span>
        <span class="sub">${esc(this.tr(`problem_${p.kind}`))}</span></span></button>`);
    const enabled = st.result ? st.result.enabled : this._house?.enabled;
    const toggle = `<button class="row toggle" data-action="toggle-enabled" role="switch" aria-checked="${!!enabled}" ${this._isAdmin ? "" : "disabled"}>
        <ha-icon icon="${enabled ? ICON.power : ICON.off}" class="${enabled ? "" : "muted"}"></ha-icon>
        <span class="grow strong">${esc(this.tr("active"))}</span>
        <span class="switch ${enabled ? "on" : ""}"><span></span></span></button>`;
    const pending = Object.entries(st.pending).map(([id, when]) => {
      const opening = model.openings.find((o) => o.id === id);
      const seconds = Math.max(0, Math.round((new Date(when) - Date.now()) / 1000));
      return `<button class="row" data-action="select" data-type="opening" data-id="${esc(id)}">
          <ha-icon icon="${ICON.pending}" class="i-cold"></ha-icon>
          <span class="grow"><span class="strong">${esc(opening ? this._openingName(opening) : id)}</span>
          <span class="sub">${esc(this.tr("counts_in", { s: seconds }))}</span></span></button>`;
    });
    let summary;
    if (st.result && !st.result.enabled) summary = `<div class="status off"><ha-icon icon="${ICON.off}"></ha-icon>${esc(this.tr("inactive"))}</div>`;
    else if (sources.length || pending.length) summary = `<h3>${esc(this.tr("affected_title"))}</h3>${sources.join("")}${pending.join("")}`;
    else summary = `<div class="status calm"><ha-icon icon="${ICON.power}"></ha-icon>${esc(this.tr("all_closed"))}</div>`;
    return `${summary}
      ${problems.length ? `<h3>${esc(this.tr("problems"))}</h3>${problems.join("")}` : ""}
      ${this._renderLegend()}
      <div class="settings">${toggle}</div>`;
  }

  _renderLegend() {
    const u = 2.4;
    const item = (svg, label) => `<div class="legend-item"><svg viewBox="0 0 48 26">${svg}</svg><span>${esc(label)}</span></div>`;
    const wall = (inner) => `<line class="legend-wall" x1="0" y1="18" x2="48" y2="18" style="stroke-width:${u}"/><g class="sym">${inner}</g>`;
    const badge = (icon, cls) => this._badge([24, 18], icon, `badge ${cls}`, u * 1.9);
    return `<div class="legend">
      ${item(wall(windowSymbol("source", [8, 18], [40, 18], u)) + badge(ICON.source, "cold"), this.tr("legend_source"))}
      ${item(`<defs><pattern id="legend-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" class="hatch-line" style="stroke-width:1.6"/></pattern></defs>
        <rect class="room affected" x="2" y="3" width="44" height="20" style="stroke-width:1"/><rect x="2" y="3" width="44" height="20" fill="url(#legend-hatch)"/>`, this.tr("legend_affected"))}
      ${item(`<defs><linearGradient id="legend-warm"><stop offset="0" class="legend-warm-0"/><stop offset="1" class="legend-warm-1"/></linearGradient></defs>
        <rect x="2" y="3" width="44" height="20" fill="url(#legend-warm)" class="legend-warm"/>`, this.tr("legend_warm", { from: WARM_FROM, to: WARM_TO }))}
      ${item(wall(doorSymbol("open", [32, 18], [14, 18], u)), this.tr("legend_door_open"))}
      ${item(wall(doorSymbol("closed", [14, 18], [32, 18], u)), this.tr("legend_door_closed"))}
      ${item(wall(doorSymbol("unavailable", [12, 18], [36, 18], u)) + badge(ICON.unavailable, "muted"), this.tr("legend_unavailable"))}
      ${item(wall(doorSymbol("no_sensor", [12, 18], [36, 18], u)), this.tr("legend_door_no_sensor"))}
      ${item(wall(windowSymbol("no_sensor", [8, 18], [40, 18], u)), this.tr("legend_no_sensor"))}
      ${item(wall(radiatorSymbol(false, [10, 18], [38, 18], u, -1)), this.tr("legend_radiator"))}
      ${item(wall(radiatorSymbol(true, [10, 18], [38, 18], u, -1)), this.tr("legend_radiator_heating"))}
      ${item(`<text x="24" y="19" text-anchor="middle" class="legend-text">≈ 21°</text>`, this.tr("legend_estimated"))}
    </div>`;
  }

  _objectLabel(model, objectId) {
    const room = model.rooms.find((r) => r.area_id === objectId);
    if (room) return this._areaName(room.area_id);
    const door = model.doors.find((d) => d.id === objectId);
    if (door) return door.entity_id ? this._entityName(door.entity_id) : door.areas.map((a) => this._areaName(a)).join(" – ");
    const opening = model.openings.find((o) => o.id === objectId);
    if (opening) return this._openingName(opening);
    return objectId;
  }

  // Remove names what goes, so it is not taken for one of the fields above it.
  _deleteButton(type) {
    return `<button class="text danger" data-action="delete"><ha-icon icon="${ICON.delete}"></ha-icon>${esc(this.tr(`delete_${type}`))}</button>`;
  }

  _renderRoomDetails(model, areaId) {
    const climate = this._roomClimate(areaId);
    const cause = this._result?.affected?.[areaId];
    let chain = "";
    if (cause) {
      const chips = [];
      const source = model.openings.find((o) => o.id === cause.source);
      chips.push(`<button class="chip cold" data-action="select" data-type="opening" data-id="${esc(cause.source)}"><ha-icon icon="${ICON.source}"></ha-icon>${esc(source ? this._entityName(source.entity_id) : cause.source)}</button>`);
      cause.doors.forEach((doorId, i) => {
        const door = model.doors.find((d) => d.id === doorId);
        const label = door?.entity_id ? this._entityName(door.entity_id) : doorId;
        chips.push(`<ha-icon icon="${ICON.chevron}" class="muted sep"></ha-icon>`);
        chips.push(`<button class="chip" data-action="select" data-type="door" data-id="${esc(doorId)}"><ha-icon icon="${ICON.door}"></ha-icon>${esc(label)}</button>`);
        chips.push(`<ha-icon icon="${ICON.chevron}" class="muted sep"></ha-icon>`);
        chips.push(`<span class="chip ${i === cause.doors.length - 1 ? "cold-soft" : ""}">${esc(this._areaName(cause.areas[i + 1]))}</span>`);
      });
      chain = `<h3>${esc(this.tr("cause"))}</h3><div class="chain">${chips.join("")}</div>`;
    }
    const unit = climate.unit;
    return `
      <div class="head"><h2>${esc(this._areaName(areaId))}</h2>
        <button class="icon" data-action="deselect"><ha-icon icon="${ICON.discard}"></ha-icon></button></div>
      <div class="status ${cause ? "cold" : "calm"}"><ha-icon icon="${cause ? ICON.cold : ICON.power}"></ha-icon>
        <span>${esc(this.tr(cause ? (cause.doors.length ? "room_reached" : "room_source") : "not_affected"))}</span></div>
      <div class="stats">
        ${climate.current !== null ? `<div><span class="sub">${esc(this.tr(climate.estimated ? "estimated" : "current"))}</span><span class="big">${climate.estimated ? "≈ " : ""}${this._num(climate.current)} ${esc(unit)}</span></div>` : ""}
      </div>
      ${climate.entityId?.startsWith("climate.") ? `<button class="row" data-action="more-info" data-entity="${esc(climate.entityId)}">
          <ha-icon icon="${ICON.heat}" class="${climate.heating ? "i-heat" : "muted"}"></ha-icon>
          <span class="grow"><span class="strong">${esc(this.tr("heating_title"))}</span>
          <span class="sub">${esc(this.tr(climate.heating ? "heating" : "idle"))}${climate.target !== null ? ` · ${esc(this.tr("target_heating"))} ${this._num(Number(climate.target))} ${esc(unit)}` : ""}</span></span>
          <ha-icon icon="${ICON.chevron}" class="muted"></ha-icon></button>`
        : climate.entityId ? `<button class="text" data-action="more-info" data-entity="${esc(climate.entityId)}">${esc(this._entityName(climate.entityId))}</button>` : ""}
      ${chain}`;
  }

  _renderContactDetails(model, sel) {
    const obj = this._objectOf(model, sel);
    if (!obj) return this._renderOverview(model);
    const state = this._look(obj.id, obj.entity_id);
    const look = CONTACT_LOOK[state];
    const title = sel.type === "door" ? obj.areas.map((a) => this._areaName(a)).join(" – ") : this._areaName(obj.area_id);
    return `
      <div class="head"><h2>${esc(title)}</h2>
        <button class="icon" data-action="deselect"><ha-icon icon="${ICON.discard}"></ha-icon></button></div>
      <div class="sub">${esc(this.tr(sel.type))}</div>
      <div class="status ${look.tone[sel.type]}"><ha-icon icon="${look.icon[sel.type]}"></ha-icon>${esc(this.tr(look.label))}</div>
      ${obj.entity_id && state !== "missing" ? `<button class="text" data-action="more-info" data-entity="${esc(obj.entity_id)}">${esc(this._entityName(obj.entity_id))}</button>` : ""}`;
  }

  // Width of a wall object in cm, to type; only once the plan has a scale.
  // The wall a segment sits on as seen from inside its room, looking out:
  // `left` is the left corner, `w` measures from it, `n` points into the room.
  _wallFrame(line, model) {
    const wall = this._wallOf(line, model);
    const room = model.rooms.find((r) => r.shape && wall && edges(r.shape).some(([p, q]) => p === wall[0] && q === wall[1]));
    const n = normal(line[0], line[1]).map((v) => v * (room ? this._insideSide(line[0], line[1], room.area_id, model) : 1));
    if (!wall) return { wall: null, n };
    const leftward = [-n[1], n[0]];
    const score = (q) => q[0] * leftward[0] + q[1] * leftward[1];
    const [left, right] = score(wall[0]) >= score(wall[1]) ? wall : [wall[1], wall[0]];
    const [before, after] = this._cornerInsets(room, wall, model);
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


  // The parts of a room's wall no other room shares: outer wall there,
  // inner wall elsewhere.
  _outerParts(edge, room, model) {
    const others = model.rooms.filter((o) => o !== room && o.shape).flatMap((o) => edges(o.shape));
    return uncoveredParts(edge[0], edge[1], others, planUnit(model) * 0.8);
  }

  // Half the thickness of a room's wall near `point`, in plan units:
  // outlines run along the middle of the walls.
  _wallHalf(edge, room, model, point = mid(...edge)) {
    const outer = this._outerParts(edge, room, model).some(([a, b]) => {
      const w = alongWall(a, b);
      return w.off(point) < 0.01 && w.at(point) >= -0.01 && w.at(point) <= w.len + 0.01;
    });
    const metres = outer ? model.plan.outer_wall : model.plan.inner_wall;
    return metres ? this._toUnits(metres / 2) || 0 : 0;
  }

  // Walls are drawn at their thickness while editing, once sizes are real.
  _wallsDrawn() {
    return this._editing && this._hasScale();
  }

  // The thickness of the wall a door or window sits in, as drawn.
  _drawnWall(segment, model) {
    if (!this._wallsDrawn() || !segment) return 0;
    const wall = this._wallOf(segment, model);
    const room = wall && model.rooms.find((r) => r.shape && edges(r.shape).some(([p, q]) => p === wall[0] && q === wall[1]));
    return room ? this._wallHalf(wall, room, model, mid(...segment)) * 2 : 0;
  }

  // How far each side of a rectangle's outline lies inside its walls:
  // [left, top, right, bottom] in plan units.
  _roomInsets(shape, model) {
    const room = model.rooms.find((r) => r.shape === shape) || { shape };
    const [x0, y0, x1, y1] = bbox(shape);
    const side = (test) => edges(shape).find(([p, q]) => test(p) && test(q));
    const half = (edge) => (edge ? this._wallHalf(edge, room, model) : 0);  // its middle decides
    return [half(side((q) => q[0] === x0)), half(side((q) => q[1] === y0)), half(side((q) => q[0] === x1)), half(side((q) => q[1] === y1))];
  }

  // Which room a door opens into, and its hinge side seen from that room,
  // as floor plans state it (DIN left/right).
  _doorSwing(door, model) {
    const [a, b] = door.line, m = mid(a, b);
    const ns = normal(a, b).map((v) => (door.swing_flipped ? -v : v));
    const facing = (areaId) => { const c = this._roomCenter(model, areaId); return c ? (c[0] - m[0]) * ns[0] + (c[1] - m[1]) * ns[1] : 0; };
    const into = facing(door.areas[1]) > facing(door.areas[0]) ? door.areas[1] : door.areas[0];
    // Standing in that room, facing the door: its left.
    const left = [-ns[1], ns[0]];
    return { into, hinge: (a[0] - m[0]) * left[0] + (a[1] - m[1]) * left[1] > 0 ? "left" : "right" };
  }

  _swingFields(door, model, choice) {
    if (!door.line) return "";
    const swing = this._doorSwing(door, model);
    const rooms = door.areas.map((id) => ({ value: id, label: this._areaName(id) }));
    const sides = ["left", "right"].map((v) => ({ value: v, label: this.tr(`hinge_${v}`) }));
    return `<div class="pair"><label>${esc(this.tr("opens_into"))}${choice("door-into", rooms, swing.into)}</label>
      <label>${esc(this.tr("hinge"))}${choice("door-hinge", sides, swing.hinge)}</label></div>`;
  }

  // Left gap, width and right gap in cm, each with its lock. A typed size
  // is locked; at most two hold, the third follows.
  _segmentFields(obj, model) {
    if (!obj.line || !this._hasScale()) return "";
    const size = this._segmentSizes(obj.line, model);
    const field = (name, label, min) => {
      const lock = (obj.locked || []).includes(name);
      return `<label>${esc(this.tr(label))}<span class="inline"><input type="number" min="${min}" step="1" data-field="seg-${name}" value="${size[`seg-${name}`]}">
        <button class="icon" data-action="lock" data-lock="${name}" aria-pressed="${lock}" title="${esc(this.tr(`${name}_${lock ? "locked" : "free"}`))}"><ha-icon icon="${lock ? ICON.locked : ICON.unlocked}"></ha-icon></button></span></label>`;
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
  _placeBySizes(line, sizes, locked, model) {
    const { wall, w, inset } = this._wallFrame(line, model);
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
    for (const kind of ["doors", "openings", "radiators"]) {
      for (const o of model[kind] || []) {
        const was = (before[kind] || []).find((x) => x.id === o.id);
        if (!o.locked?.length || !o.line || !was?.line || JSON.stringify(was.line) !== JSON.stringify(o.line)) continue;
        const sizes = this._sizesByName(was.line, before);
        if (o.locked.some((n) => sizes[n] === null)) continue;
        // Off its wall now, nothing can be measured: the lock cannot hold.
        if (!this._wallFrame(o.line, model).wall) return false;
        const line = this._placeBySizes(o.line, sizes, o.locked, model);
        if (!line) return false;
        o.line = line;
      }
    }
    return true;
  }

  // Whether `line` keeps every size `obj` has locked.
  _holds(obj, line, model) {
    const locked = obj.locked || [];
    if (!locked.length) return true;
    const before = this._sizesByName(obj.line, model), after = this._sizesByName(line, model);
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



  // Width and depth of a rectangular room in cm.
  _roomSizeFields(room, model) {
    const box = rectOf(room.shape);
    if (!box || !model.plan.scale) return "";
    // Inside, from wall face to wall face.
    const [l, t, r, b] = this._roomInsets(room.shape, model);
    return `<div class="pair"><label>${esc(this.tr("width_cm"))}<input type="number" min="1" step="1" data-field="room-width" value="${this._toCm(box[2] - box[0] - l - r)}"></label>
      <label>${esc(this.tr("depth_cm"))}<input type="number" min="1" step="1" data-field="room-depth" value="${this._toCm(box[3] - box[1] - t - b)}"></label></div>`;
  }

  // Only what sits in one of `areas`: a contact between two rooms is in one
  // of them, a window's contact and a thermostat in their room. The current
  // value stays offered even when it sits elsewhere.
  _entityOptions(ids, current, areas, empty) {
    const near = ids.filter((id) => areas.includes(this._entityArea(id)));
    const kept = current && !near.includes(current)
      ? [{ value: current, label: this._entityName(current) }] : [];
    return [...(empty ? [{ value: "", label: empty }] : []), ...kept,
      ...near.map((id) => ({ value: id, label: this._entityName(id) }))];
  }

  _thermostats() {
    return Object.keys(this._hass.states).filter((id) => id.startsWith("climate."));
  }

  // What a room measures and heats with. Left empty, Home Assistant's
  // assignment of the area applies; it is shown as the placeholder.
  _roomEntityFields(room, choice) {
    const areaSensor = this._hass.areas?.[room.area_id]?.temperature_entity_id;
    const sensors = Object.values(this._hass.states)
      .filter((st) => st.entity_id.startsWith("sensor.") && st.attributes.device_class === "temperature")
      .map((st) => st.entity_id);
    const tempOptions = this._entityOptions(sensors, room.temperature_entity_id, [room.area_id],
      areaSensor ? `${this.tr("from_area")}: ${this._entityName(areaSensor)}` : this.tr("from_area"));
    const chosen = room.heating_entity_ids || [];
    const rows = chosen.map((id) => `<div class="pick"><ha-icon icon="${ICON.radiator}"></ha-icon><span class="grow">${esc(this._entityName(id))}</span>
      <button class="icon" data-action="heater-remove" data-entity="${esc(id)}" title="${esc(this.tr("remove_named", { name: this._entityName(id) }))}"><ha-icon icon="${ICON.discard}"></ha-icon></button></div>`).join("");
    const addable = this._entityOptions(this._thermostats(), null, [room.area_id], null).filter((o) => !chosen.includes(o.value));
    // Whatever else heats the room, as the backend read it (the area's
    // thermostats without an own list, and placed radiators): shown, not removable here.
    const inherited = (this._result?.temperatures?.[room.area_id]?.heaters || []).filter((id) => !chosen.includes(id));
    const inheritedRows = inherited.map((id) => `<div class="pick inherited"><ha-icon icon="${ICON.radiator}"></ha-icon><span class="grow">${esc(this._entityName(id))}</span></div>`).join("");
    // Without a sensor in the room there is nothing to choose: the field is left out.
    const offerSensor = tempOptions.length > 1;
    return `${offerSensor ? `<label>${esc(this.tr("temperature_sensor"))}${choice("room-temperature", tempOptions, room.temperature_entity_id || "")}</label>` : ""}
      ${rows || inheritedRows || addable.length ? `<label>${esc(this.tr("heating_title"))}</label>${rows}${inheritedRows}
      ${addable.length ? choice("room-heating-add", [{ value: "", label: this.tr(chosen.length ? "add" : "choose_other") }, ...addable], "") : ""}` : ""}`;
  }

  // A length in plan units as people read it, once the plan has a scale.
  _len(units) {
    const m = this._toMetres(units);
    if (m === null) return null;
    const lang = this._hass.locale?.language || this._hass.language || "en";
    const unit = (u, digits) => new Intl.NumberFormat(lang, { style: "unit", unit: u, minimumFractionDigits: digits, maximumFractionDigits: digits });
    return m < 1 ? unit("centimeter", 0).format(m * 100) : unit("meter", 2).format(m);
  }

  // Plan units and metres, through the plan's scale; null without one.
  _toMetres(units) {
    const scale = this._model?.plan.scale;
    return scale ? units / scale : null;
  }

  _toCm(units) {
    return Math.round(metresToCm(this._toMetres(units)));
  }

  // Width and the gaps to the left and right corner of its wall, in cm;
  // gaps are null off a wall.
  _segmentSizes(line, model) {
    const { wall, w, inset } = this._wallFrame(line, model);
    const ts = wall ? line.map((q) => w.at(q)) : [];
    return {
      "seg-width": this._toCm(dist(...line)),
      "seg-left": wall ? this._toCm(Math.min(...ts) - inset[0]) : null,
      "seg-right": wall ? this._toCm(w.len - inset[1] - Math.max(...ts)) : null,
    };
  }

  // The same sizes by lock name: left, width, right.
  _sizesByName(line, model) {
    const s = this._segmentSizes(line, model);
    return { left: s["seg-left"], width: s["seg-width"], right: s["seg-right"] };
  }

  _toUnits(metres) {
    const scale = this._model?.plan.scale;
    return scale ? metres * scale : null;
  }

  // The room wall a segment lies on, as its two corners.
  _wallOf(line, model) {
    const tol = planUnit(model) * 0.8;
    for (const room of model.rooms) {
      for (const [p, q] of edges(room.shape || [])) {
        const w = alongWall(p, q);
        if (overlapOnWall([p, q], line, tol) && line.every((x) => w.at(x) >= -tol && w.at(x) <= w.len + tol)) return [p, q];
      }
    }
    return null;
  }

  // The wall nearest `point` within `reach`, at least `minLength` long.
  _nearestWall(point, reach, minLength = 0) {
    let best = null, bestD = reach;
    for (const room of this._model.rooms) {
      for (const [p, q] of edges(room.shape || [])) {
        const d = dist(point, project(point, p, q));
        if (d < bestD && dist(p, q) >= minLength) { bestD = d; best = [p, q]; }
      }
    }
    return best;
  }

  // A segment of `length` on the wall nearest `center`, kept inside that wall.
  _placeOnWall(center, length) {
    const wall = this._nearestWall(center, planUnit(this._model) * 6, length);
    return wall ? { line: segmentOnWall(wall, center, length), wall } : null;
  }

  // Screen pixels in plan units: what is drawn for the eye (text, handles,
  // dimension lines) keeps its size however far the plan is zoomed.
  _screen(px) {
    return px * (this._px || 1);
  }

  // Grip size of everything that is dragged or tapped: smaller for a mouse than for a finger.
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

  // Own length and the gaps to both corners of its wall, as one chain inside the room.
  // `door`: a door's chain clears the arc its leaf sweeps.
  _dimsForSegment(line, model, door = null) {
    if (!this._hasScale()) return "";
    const { wall, n, w, inset } = this._wallFrame(line, model);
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
  _dimsForRoom(shape, model, taken = []) {
    if (!this._hasScale()) return "";
    const [x0, y0, x1, y1] = bbox(shape);
    const [l, t, rt, b] = this._roomInsets(shape, model);
    return this._dimChain([[x0 + l, y0], [x1 - rt, y0]], [0, -1], 14, taken) + this._dimChain([[x1, y0 + t], [x1, y1 - b]], [1, 0], 14, taken);
  }

  // Which side of wall a-b faces into the room, as 1 or -1 along normal().
  _insideSide(a, b, areaId, model) {
    const c = this._roomCenter(model, areaId);
    if (!c) return 1;
    const m = mid(a, b), n = normal(a, b);
    return (c[0] - m[0]) * n[0] + (c[1] - m[1]) * n[1] >= 0 ? 1 : -1;
  }

  _renderEditDetails(model) {
    const sel = this._selected;
    // Choices as data; choice() decides how they are offered.
    // Rooms take the areas of their floor; doors, windows and radiators any
    // area, so a stair door can join rooms on two floors.
    const areaOptions = (current, exclude = [], areas = Object.values(this._hass.areas || {})) => [{ value: "", label: this.tr("no_area") },
      ...areas.sort((a, b) => a.name.localeCompare(b.name))
        .filter((a) => a.area_id === current || !exclude.includes(a.area_id))
        .map((a) => ({ value: a.area_id, label: a.name }))];
    const sensorOptions = (current, areas) => this._entityOptions(
      this._contacts().map((st) => st.entity_id), current, areas, this.tr("no_sensor"));
    const choice = (field, options, current) => this._choice(field, options, current);

    if (sel?.type === "room" || sel?.type === "shape") {
      const room = this._objectOf(model, sel);
      const used = this._whole(this._draft).rooms.map((r) => r.area_id);
      return `<div class="head"><h2>${esc(this.tr("room"))}</h2></div>
        <label>${esc(this.tr("area"))}${choice("room-area", areaOptions(room?.area_id || "", used, this._floorAreas(model)), room?.area_id || "")}</label>
        ${room ? this._roomSizeFields(room, model) : ""}
        ${room ? this._roomEntityFields(room, choice) : ""}
        ${room ? `${this._deleteButton(sel.type)}` : ""}`;
    }
    if (sel?.type === "door") {
      const door = this._objectOf(model, sel);
      if (door) {
        return `<div class="head"><h2>${esc(this.tr("door"))}</h2></div>
          <label>${esc(this.tr("between"))}${choice("door-a", areaOptions(door.areas[0]), door.areas[0])}</label>
          <label>&nbsp;${choice("door-b", areaOptions(door.areas[1]), door.areas[1])}</label>
          ${this._segmentFields(door, model)}
          ${this._swingFields(door, model, choice)}
          <label>${esc(this.tr("sensor"))}${choice("door-sensor", sensorOptions(door.entity_id, door.areas), door.entity_id || "")}</label>
          ${this._deleteButton(sel.type)}`;
      }
    }
    if (sel?.type === "opening") {
      const opening = this._objectOf(model, sel);
      if (opening) {
        return `<div class="head"><h2>${esc(this.tr("opening"))}</h2></div>
          <label>${esc(this.tr("area"))}${choice("opening-area", areaOptions(opening.area_id), opening.area_id)}</label>
          ${this._segmentFields(opening, model)}
          <label>${esc(this.tr("sensor"))}${choice("opening-sensor", sensorOptions(opening.entity_id, [opening.area_id]), opening.entity_id || "")}</label>
          <label>${esc(this.tr("delay"))}<span class="inline"><input type="number" min="0" max="${this._maxDelay}" step="5" data-field="opening-delay" value="${opening.delay}"> ${esc(this.tr("seconds"))}</span></label>
          ${this._deleteButton(sel.type)}`;
      }
    }
    if (this._tool === "measure") {
      const metres = this._measureLine ? this._toMetres(dist(...this._measureLine)) : null;
      const wallCm = (v) => metresToCm(v || 0);
      return `<div class="head"><h2>${esc(this.tr("tool_measure"))}</h2></div>
        ${this._measureLine ? `<label>${esc(this.tr("measure_length"))}<input type="number" min="0.01" step="0.01" data-field="measure-length" value="${metres === null ? "" : metres.toFixed(2)}"></label>` : ""}
        <div class="pair"><label>${esc(this.tr("inner_wall_cm"))}<input type="number" min="0" step="0.5" data-field="inner-wall" value="${wallCm(model.plan.inner_wall)}"></label>
        <label>${esc(this.tr("outer_wall_cm"))}<input type="number" min="0" step="0.5" data-field="outer-wall" value="${wallCm(model.plan.outer_wall)}"></label></div>`;
    }
    if (sel?.type === "radiator") {
      const radiator = this._objectOf(model, sel);
      if (radiator) {
        return `<div class="head"><h2>${esc(this.tr("radiator"))}</h2></div>
          <label>${esc(this.tr("area"))}${choice("radiator-area", areaOptions(radiator.area_id), radiator.area_id)}</label>
          ${this._segmentFields(radiator, model)}
          <label>${esc(this.tr("thermostat"))}${choice("radiator-entity", this._entityOptions(this._thermostats(), radiator.entity_id, [radiator.area_id], this.tr("no_thermostat")), radiator.entity_id || "")}</label>
          ${this._deleteButton(sel.type)}`;
      }
    }
    const placed = new Set(this._whole(this._draft).rooms.map((r) => r.area_id));
    const unplaced = this._floorAreas(model).filter((a) => !placed.has(a.area_id));
    return `${this._floorFields(model, choice)}<button class="text" data-action="add-floor"><ha-icon icon="${ICON.addFloor}"></ha-icon>${esc(this.tr("add_floor"))}</button>${unplaced.length ? `<h3>${esc(this.tr("unplaced"))}</h3><div class="chips">${unplaced.map((a) => `<span class="chip dashed">${esc(a.name)}</span>`).join("")}</div>` : ""}
      ${model.plan.svg ? `<button class="text danger" data-action="remove-import"><ha-icon icon="${ICON.delete}"></ha-icon>${esc(this.tr("remove_import"))}</button>` : ""}`;
  }

  // The areas a floor offers: those of its Home Assistant floor and those on
  // no floor; every area while it is bound to none.
  _floorAreas(floor) {
    const areas = Object.values(this._hass.areas || {});
    return floor.floor_id ? areas.filter((a) => !a.floor_id || a.floor_id === floor.floor_id) : areas;
  }

  _floorFields(floor, choice) {
    if (!this._hasFloors) return "";
    const index = this._draft.floors.indexOf(floor);
    const haFloors = [{ value: "", label: this.tr("no_ha_floor") },
      ...Object.values(this._hass.floors || {}).sort((a, b) => (a.level ?? 0) - (b.level ?? 0) || a.name.localeCompare(b.name))
        .map((f) => ({ value: f.floor_id, label: f.name }))];
    return `<div class="head"><h2>${esc(this._floorName(floor, index))}</h2></div>
      <label>${esc(this.tr("ha_floor"))}${choice("floor-ha", haFloors, floor.floor_id || "")}</label>
      <button class="text danger" data-action="delete-floor"><ha-icon icon="${ICON.delete}"></ha-icon>${esc(this.tr("delete_floor"))}</button>`;
  }

  // --- editing --------------------------------------------------------------

  // `mutate` gets the floor shown and the whole draft house.
  _change(mutate) {
    const before = clone(this._draft);
    const floorBefore = this._floorOf(before);
    mutate(this._model, this._draft);
    // Locked sizes hold through every change; one that cannot keep them
    // does not happen.
    if (this._model.id === floorBefore.id && !this._keepLocks(floorBefore, this._model)) {
      this._draft = before;
      this._toast(this.tr("size_locked"));
      this._render();
      return;
    }
    this._undo.push(before);
    if (this._undo.length > 100) this._undo.shift();
    this._redo = [];
    this._render();
  }

  _point(e) {
    const ctm = this._svg.getScreenCTM();
    if (!ctm) return [0, 0];
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return [p.x, p.y];
  }

  _snap(p) {
    const model = this._model;
    const unit = planUnit(model);
    const tol = (SNAP / 100) * unit * 10;
    let best = null, bestD = tol;
    for (const room of model.rooms) {
      for (const v of room.shape || []) {
        const d = dist(p, v);
        if (d < bestD) { best = v; bestD = d; }
      }
    }
    if (best) return [...best];
    return [this._gridSnap(p[0]), this._gridSnap(p[1])];
  }

  _gridSnap(v) {
    const g = GRID * (planUnit(this._model) / 10);
    return Math.round(v / g) * g;
  }

  // Doors and openings lie on a wall: snap the segment onto the nearest edge.
  _snapToEdge(a, b) {
    const wall = this._nearestWall(mid(a, b), planUnit(this._model) * 3);
    return wall ? [project(a, ...wall), project(b, ...wall)] : [a, b];
  }

  _areasBeside(a, b) {
    const unit = planUnit(this._model);
    const m = mid(a, b);
    const n = normal(a, b);
    const found = [];
    for (const side of [1, -1]) {
      const probe = [m[0] + n[0] * side * unit * (DOOR_PROBE / 10), m[1] + n[1] * side * unit * (DOOR_PROBE / 10)];
      found.push(this._areaAt(probe));
    }
    return found;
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

  _onPointerDown(e) {
    if (!this._editing || e.button !== 0) return;
    const p = this._snap(this._point(e));
    if (["room", "door", "opening", "radiator", "measure"].includes(this._tool)) {
      this._gesture = { start: p, end: p };
      this._svg.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (this._tool !== "select") return;
    // Select tool: a handle resizes, the object itself moves.
    const handle = e.target.closest?.("[data-handle]");
    const hit = handle ? null : e.target.closest?.("[data-type]");
    if (!handle && !KINDS[hit?.dataset.type]) return;
    if (hit && !this._isSelected(hit.dataset.type, hit.dataset.id)) {
      this._selected = { type: hit.dataset.type, id: hit.dataset.id };
      this._render();
    }
    const sel = this._selected;
    const obj = this._objectOf(this._model, sel);
    if (!obj || !(KINDS[sel.type].wall ? obj.line : obj.shape)) return;
    this._gesture = { kind: handle ? "handle" : "move", handle: handle?.dataset.handle, sel, start: this._point(e),
      house: clone(this._draft), moved: false };
    this._gesture.orig = this._floorOf(this._gesture.house);
    this._svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  // The room, door, opening or radiator a selection points at.
  _objectOf(model, sel) {
    const kind = KINDS[sel?.type];
    return kind ? (model[kind.list] || []).find((o) => o[kind.id] === sel.id) || null : null;
  }

  // Move or resize the selected object, from the state at the start of the drag.
  _dragTo(g, raw) {
    const unit = planUnit(this._model);
    if (!g.moved) {
      if (dist(raw, g.start) < unit * 0.4) return;
      g.moved = true;
      this._undo.push(clone(g.house));
      this._redo = [];
    }
    const d = [this._gridSnap(raw[0] - g.start[0]), this._gridSnap(raw[1] - g.start[1])];
    const model = this._model;
    const obj = this._objectOf(model, g.sel);
    const orig = this._objectOf(g.orig, g.sel);
    if (!KINDS[g.sel.type].wall) {
      if (g.kind === "handle") {
        const i = Number(g.handle.slice(1));
        obj.shape[i] = this._snap(raw);
      } else {
        // The room takes its windows and radiators along.
        obj.shape = orig.shape.map((q) => [q[0] + d[0], q[1] + d[1]]);
        for (const kind of ["openings", "radiators"]) {
          for (const o of model[kind] || []) {
            const before = (g.orig[kind] || []).find((x) => x.id === o.id);
            if (o.area_id === obj.area_id && before?.line) o.line = before.line.map((q) => [q[0] + d[0], q[1] + d[1]]);
          }
        }
      }
      // Locked sizes of the wall objects on its walls hold, or it stays.
      if (!this._keepLocks(g.orig, model)) {
        Object.assign(model, clone(g.orig));
        if (!g.refused) this._toast(this.tr("size_locked"));
        g.refused = true;
      }
      g.dims = this._dimsForRoom(this._objectOf(model, g.sel).shape, model);
      return;
    }
    const [a0, b0] = orig.line;
    if (g.kind === "handle") {
      // One end follows the pointer along the wall, the other stays; the
      // wall's corners are the limit.
      const fixed = g.handle === "a" ? b0 : a0;
      const wall = this._wallOf(orig.line, g.orig);
      const moving = wall ? project(this._snap(raw), wall[0], wall[1]) : project(this._snap(raw), a0, b0, true);
      if (dist(fixed, moving) < unit) return;
      obj.line = g.handle === "a" ? [moving, fixed] : [fixed, moving];
    } else {
      const c = mid(a0, b0);
      const placed = this._placeOnWall([c[0] + d[0], c[1] + d[1]], dist(a0, b0));
      if (!placed) return;
      // What is locked holds: it does not move off its sizes.
      if (!this._holds(orig, placed.line, g.orig)) {
        if (!g.refused) this._toast(this.tr("size_locked"));
        g.refused = true;
        return;
      }
      obj.line = sameWay(orig.line, placed.line);
      // Onto another wall: the rooms beside it are worked out again.
      const before = this._wallOf(orig.line, g.orig);
      if (!before || before.join() !== placed.wall.join()) {
        const [left, right] = this._areasBeside(...placed.line);
        if (g.sel.type === "door") obj.areas = [left || "", right || ""];
        else obj.area_id = left || right || "";
      }
    }
    g.dims = this._dimsForSegment(obj.line, model, g.sel.type === "door" ? obj : null);
  }

  _onPointerMove(e) {
    if (!this._gesture) return;
    if (this._gesture.kind) {
      this._dragTo(this._gesture, this._point(e));
      this._renderPlan(this._model);
      // The typed sizes follow the drag.
      const obj = this._objectOf(this._model, this._gesture.sel);
      if (obj?.line && this._hasScale()) {
        for (const [name, cm] of Object.entries(this._segmentSizes(obj.line, this._model))) {
          const field = this.shadowRoot.querySelector(`.details [data-field="${name}"]`);
          if (field && cm !== null) field.value = cm;
        }
      }
      return;
    }
    const p = this._snap(this._point(e));
    this._gesture.end = p;
    const [a, b] = [this._gesture.start, p];
    if (this._tool === "room") {
      const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
      this._gesture.preview = `<rect class="preview" x="${x}" y="${y}" width="${Math.abs(a[0] - b[0])}" height="${Math.abs(a[1] - b[1])}"/>`;
      this._gesture.dims = this._dimsForRoom([[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]], this._model);
    } else {
      const [s, t] = this._snapToEdge(a, b);
      this._gesture.preview = `<line class="preview ${this._tool}" x1="${s[0]}" y1="${s[1]}" x2="${t[0]}" y2="${t[1]}"/>`;
      this._gesture.dims = this._dimsForSegment([s, t], this._model);
    }
    this._renderPlan(this._model);
  }

  _onPointerUp(e) {
    const g = this._gesture;
    if (!g) return;
    this._gesture = null;
    this._svg.releasePointerCapture?.(e.pointerId);
    if (g.kind) {
      // A drag is not also a tap: the click that follows changes nothing.
      this._suppressClick = g.moved;
      this._render();
      return;
    }
    const [a, b] = [g.start, g.end];
    const unit = planUnit(this._model);
    if (dist(a, b) < unit) { this._render(); return; }
    if (this._tool === "room") {
      if (Math.abs(a[0] - b[0]) < unit || Math.abs(a[1] - b[1]) < unit) { this._render(); return; }
      const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
      const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
      const pending = uid("new");
      this._change((m) => m.rooms.push({ area_id: pending, shape: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], svg_id: null }));
      this._selected = { type: "room", id: pending };
      this._render();
      return;
    }
    const [s, t] = this._snapToEdge(a, b);
    if (this._tool === "measure") {
      this._measureLine = [s, t];
      this._selected = { type: "measure", id: "measure" };
      this._render();
      this.shadowRoot.querySelector('.details [data-field="measure-length"]')?.focus();
      return;
    }
    // Drawing over a door, window or radiator of the same kind makes it
    // longer instead of adding a second one on top.
    const kind = KINDS[this._tool].list;
    const hit = (this._model[kind] || []).find((o) => o.line && overlapOnWall(o.line, [s, t], unit));
    if (hit) {
      const longer = sameWay(hit.line, spanOnWall(hit.line, [s, t]));
      if (!this._holds(hit, longer, this._model)) this._toast(this.tr("size_locked"));
      else this._change((m) => { m[kind].find((o) => o.id === hit.id).line = longer; });
      this._selected = { type: this._tool, id: hit.id };
      this._render();
      return;
    }
    const [left, right] = this._areasBeside(s, t);
    if (this._tool === "door") {
      const id = uid("door");
      this._change((m) => m.doors.push({ id, areas: [left || "", right || ""], entity_id: null, line: [s, t] }));
      this._selected = { type: "door", id };
    } else if (this._tool === "radiator") {
      const id = uid("radiator");
      this._change((m) => (m.radiators ||= []).push({ id, area_id: left || right || "", entity_id: null, line: [s, t] }));
      this._selected = { type: "radiator", id };
    } else {
      const id = uid("opening");
      this._change((m) => m.openings.push({ id, area_id: left || right || "", entity_id: "", delay: 0, line: [s, t] }));
      this._selected = { type: "opening", id };
    }
    this._render();
  }

  _onPlanClick(e) {
    if (this._suppressClick) { this._suppressClick = false; return; }
    const target = e.target.closest?.("[data-type]") || e.target;
    if (this._editing && this._tool === "polygon") {
      const p = this._snap(this._point(e));
      const unit = planUnit(this._model);
      if (this._polygon?.length >= 3 && dist(p, this._polygon[0]) < this._handleRadius() * 1.5) {
        const shape = this._polygon;
        this._polygon = null;
        const pending = uid("new");
        this._change((m) => m.rooms.push({ area_id: pending, shape, svg_id: null }));
        this._selected = { type: "room", id: pending };
        this._render();
        return;
      }
      this._polygon = [...(this._polygon || []), p];
      this._renderPlan(this._model);
      return;
    }
    if (this._editing && this._tool === "assign") {
      // Text drawn on top of a room must not swallow the tap.
      const shape = this.shadowRoot.elementsFromPoint(e.clientX, e.clientY)
        .find((el) => el instanceof SVGGeometryElement && el.id && el.closest("g.import"));
      if (shape) {
        const room = this._model.rooms.find((r) => r.svg_id === shape.id);
        this._selected = room ? { type: "room", id: room.area_id } : { type: "shape", id: shape.id };
        this._render();
      }
      return;
    }
    if (this._editing && this._tool !== "select") return;
    if (target?.dataset?.type) {
      this._selected = { type: target.dataset.type, id: target.dataset.id };
    } else {
      this._selected = null;
    }
    this._render();
  }

  // Up to five choices are a dropdown; more are typed with suggestions,
  // because a long list is faster to search than to scroll.
  _choice(field, options, current) {
    if (options.length <= 5) {
      return `<select data-field="${field}">${options.map((o) => `<option value="${esc(o.value)}" ${o.value === current ? "selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`;
    }
    this._choices.set(field, options);
    const now = options.find((o) => o.value === current);
    return `<div class="ac"><input type="text" class="choice" data-field="${field}" data-current="${esc(current ?? "")}" value="${esc(now?.label ?? "")}"
      autocomplete="off" spellcheck="false" placeholder="${esc(this.tr("search"))}" role="combobox" aria-expanded="false">
      <div class="ac-list" role="listbox" hidden></div></div>`;
  }

  // The suggestion list under an autocomplete field: every choice whose
  // label contains what was typed, best (starts with it) first.
  _acShow(input, query) {
    const options = this._choices.get(input.dataset.field) || [];
    const q = query.trim().toLocaleLowerCase();
    const hits = !q ? options : [
      ...options.filter((o) => o.label.toLocaleLowerCase().startsWith(q)),
      ...options.filter((o) => !o.label.toLocaleLowerCase().startsWith(q) && o.label.toLocaleLowerCase().includes(q)),
    ];
    const list = input.nextElementSibling;
    this._acIndex = hits.length ? 0 : -1;
    list.innerHTML = hits.length
      ? hits.map((o, i) => `<div class="ac-item ${i === 0 ? "active" : ""}" role="option" data-value="${esc(o.value)}">${esc(o.label)}</div>`).join("")
      : `<div class="ac-none">${esc(this.tr("no_match"))}</div>`;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  _acMove(input, step) {
    const items = [...input.nextElementSibling.querySelectorAll(".ac-item")];
    if (!items.length) return;
    this._acIndex = (this._acIndex + step + items.length) % items.length;
    items.forEach((el, i) => el.classList.toggle("active", i === this._acIndex));
    items[this._acIndex].scrollIntoView({ block: "nearest" });
  }

  _acPick(input, value) {
    input.nextElementSibling.hidden = true;
    this._applyField(input.dataset.field, value);
  }

  _onAcEvent(e) {
    const input = e.composedPath().find((el) => el.classList?.contains("choice"));
    if (e.type === "pointerdown") {
      const item = e.composedPath().find((el) => el.classList?.contains("ac-item"));
      if (!item) return;
      e.preventDefault();  // keep the focus, so blur does not close the list first
      this._acPick(item.closest(".ac").querySelector("input"), item.dataset.value);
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
      if (now) input.value = now.label;
    } else if (e.type === "keydown") {
      e.stopPropagation();  // Escape and Delete belong to the field here, not the plan
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); this._acMove(input, e.key === "ArrowDown" ? 1 : -1); }
      else if (e.key === "Enter") {
        e.preventDefault();
        const item = input.nextElementSibling.querySelectorAll(".ac-item")[this._acIndex];
        if (item) this._acPick(input, item.dataset.value);
      } else if (e.key === "Escape") input.blur();
    }
  }

  _onChange(e) {
    const field = e.target.dataset?.field;
    if (!field || e.target.classList.contains("choice")) return;  // picked from its list instead
    this._applyField(field, e.target.value);
  }

  // A typed value that cannot be taken: say so, and show the old one again.
  _refuseInput() {
    this._toast(this.tr("not_taken"));
    this._render();
  }

  _applyField(field, value) {
    if (field === "floor") {
      this._floor = value;
      this._selected = null;
      this._polygon = null;
      this._render();
      return;
    }
    if (!this._editing) return;
    if (field === "floor-ha") {
      this._change((m) => { m.floor_id = value || null; });
      return;
    }
    const sel = this._selected;
    if (field === "inner-wall" || field === "outer-wall") {
      const cm = parseNumber(value);
      if (!(cm >= 0) || cmToMetres(cm) > this._maxWall) { this._refuseInput(); return; }
      this._change((m) => { m.plan[field === "inner-wall" ? "inner_wall" : "outer_wall"] = cmToMetres(cm); });
      return;
    }
    if (field === "measure-length") {
      const metres = parseNumber(value);
      if (!(metres > 0) || !this._measureLine) { this._refuseInput(); return; }
      const units = dist(...this._measureLine);
      this._change((m) => { m.plan.scale = units / metres; });
      return;
    }
    if (field === "seg-left" || field === "seg-right" || field === "seg-width") {
      // The typed size is locked; the other locked one holds, and what is
      // free follows.
      const cm = parseNumber(value);
      const name = field.slice(4);
      const obj = this._objectOf(this._model, sel);
      if (cm === null || (name === "width" ? cm <= 0 : cm < 0) || !obj?.line || !this._hasScale()) { this._refuseInput(); return; }
      const locked = [...(obj.locked || []).filter((n) => n !== name), name].slice(-this._maxLocks);
      const sizes = this._sizesByName(obj.line, this._model);
      sizes[name] = cm;
      const line = this._placeBySizes(obj.line, sizes, locked, this._model);
      if (!line) { this._refuseInput(); return; }
      this._change((m) => {
        const o = this._objectOf(m, sel);
        o.line = line;
        this._lockSize(o, name);
      });
      return;
    }
    if (field === "room-width" || field === "room-depth") {
      const cm = parseNumber(value);
      const units = cm > 0 ? this._toUnits(cmToMetres(cm)) : null;
      if (!units) { this._refuseInput(); return; }
      this._change((m) => {
        const obj = this._objectOf(m, sel);
        if (!obj) return;
        const [x0, y0, x1, y1] = rectOf(obj.shape);
        const [l, t, rt, b] = this._roomInsets(obj.shape, m);
        const axis = field === "room-width" ? 0 : 1, far = field === "room-width" ? x1 : y1;
        const near = field === "room-width" ? x0 : y0;
        // The typed size is inside the walls; the outline runs along their middle.
        const span = units + (axis ? t + b : l + rt);
        obj.shape = obj.shape.map((q) => (q[axis] === far ? (axis ? [q[0], near + span] : [near + span, q[1]]) : q));
      });
      return;
    }
    this._change((m) => {
      if (field === "room-area") {
        if (sel.type === "shape") {
          const existing = m.rooms.find((r) => r.area_id === value);
          if (existing) existing.svg_id = sel.id;
          else m.rooms.push({ area_id: value, shape: null, svg_id: sel.id });
          return;
        }
        const room = m.rooms.find((r) => r.area_id === sel.id);
        if (room) {
          const old = room.area_id;
          room.area_id = value;
          for (const d of m.doors) d.areas = d.areas.map((a) => (a === old ? value : a));
          for (const o of m.openings) if (o.area_id === old) o.area_id = value;
          for (const h of m.radiators || []) if (h.area_id === old) h.area_id = value;
        }
      }
      const door = sel?.type === "door" ? this._objectOf(m, sel) : null;
      if (field === "door-a" && door) door.areas[0] = value;
      if (field === "door-b" && door) door.areas[1] = value;
      if ((field === "door-into" || field === "door-hinge") && door?.line) {
        const swing = this._doorSwing(door, m);
        // Into the other room: the leaf swings the other way, the hinge stays.
        if (field === "door-into" && value !== swing.into) door.swing_flipped = !door.swing_flipped;
        // The other hinge side: the hinge moves to the other end, the leaf
        // still swings into the same room.
        if (field === "door-hinge" && value !== swing.hinge) {
          door.line = [door.line[1], door.line[0]];
          door.swing_flipped = !door.swing_flipped;
        }
      }
      if (field === "door-sensor" && door) door.entity_id = value || null;
      const opening = sel?.type === "opening" ? this._objectOf(m, sel) : null;
      if (field === "opening-area" && opening) opening.area_id = value;
      if (field === "opening-sensor" && opening) opening.entity_id = value;
      const room = sel?.type === "room" ? this._objectOf(m, sel) : null;
      if (field === "room-temperature" && room) room.temperature_entity_id = value || null;
      if (field === "room-heating-add" && room && value) room.heating_entity_ids = [...(room.heating_entity_ids || []), value];
      const radiator = sel?.type === "radiator" ? this._objectOf(m, sel) : null;
      if (field === "radiator-area" && radiator) radiator.area_id = value;
      if (field === "radiator-entity" && radiator) radiator.entity_id = value || null;
      if (field === "opening-delay" && opening) opening.delay = Math.max(0, Math.min(this._maxDelay, parseInt(value, 10) || 0));
    });
    if (field === "room-area") this._selected = { type: "room", id: value };
    this._render();
  }

  async _onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    try {
      const { svg } = await this._hass.callWS({ type: "better_home_heating/clean_svg", svg: text });
      const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
      const vb = (root.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
      const width = vb.length === 4 && vb[2] > 0 ? vb[2] : parseFloat(root.getAttribute("width")) || 1000;
      const height = vb.length === 4 && vb[3] > 0 ? vb[3] : parseFloat(root.getAttribute("height")) || 700;
      // Drawn rooms do not line up with someone else's drawing; the plan's
      // own shapes become the rooms.
      this._change((m) => {
        m.plan = { width, height, svg };
        m.rooms = m.rooms.filter((r) => !r.shape);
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

  // `stay`: store and keep editing what was stored.
  async _save(stay = false) {
    const draft = this._draft;
    // Rooms still waiting for an area cannot be stored; they stay in the
    // editor with their field marked rather than vanishing.
    const missing = (floor) => floor.rooms.find((r) => !this._hass.areas?.[r.area_id])
      || floor.doors.find((d) => d.areas.some((a) => !a))
      || floor.openings.find((o) => !o.area_id)
      || (floor.radiators || []).find((h) => !h.area_id);
    const floor = draft.floors.find(missing);
    if (floor) {
      const incomplete = missing(floor);
      this._floor = floor.id;
      this._selected = incomplete.area_id !== undefined && floor.rooms.includes(incomplete)
        ? { type: "room", id: incomplete.area_id }
        : { type: this._objectType(floor, incomplete.id), id: incomplete.id };
      this._tool = "select";
      this._render();
      this.shadowRoot.querySelector(".details select")?.focus();
      return;
    }
    try {
      this._house = await this._hass.callWS({ type: "better_home_heating/save", house: draft });
      if (stay) {
        this._draft = clone(this._house);
      } else {
        this._draft = null;
        this._undo = [];
        this._redo = [];
        this._tool = "select";
      }
      this._selected = this._stillThere(this._floorOf(this._house), this._selected);
      this._toast(this.tr("saved"));
    } catch (err) {
      this._toast(this.tr("save_failed", { reason: this._reason(err) }));
    }
    this._render();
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
        this._draft = clone(this._house);
        // What was selected stays selected: editing starts where you were.
        this._tool = this._model.rooms.length || this._model.plan.svg ? "select" : "room";
        this._render();
        break;
      case "save":
        this._save();
        break;
      case "apply":
        this._save(true);
        break;
      case "discard": {
        const lost = this._draft;
        const undo = this._undo, redo = this._redo;
        this._draft = null; this._undo = []; this._redo = []; this._polygon = null;
        this._selected = this._stillThere(this._floorOf(this._house), this._selected);
        this._render();
        this._toast(this.tr("discarded"), {
          text: this.tr("undo"),
          action: () => { this._draft = lost; this._undo = undo; this._redo = redo; this._render(); },
        });
        break;
      }
      case "undo":
        if (this._undo.length) { this._redo.push(clone(this._draft)); this._draft = this._undo.pop(); this._render(); }
        break;
      case "redo":
        if (this._redo.length) { this._undo.push(clone(this._draft)); this._draft = this._redo.pop(); this._render(); }
        break;
      case "tool":
        this._tool = el.dataset.tool;
        this._polygon = null;
        this._measureLine = null;
        if (this._selected?.type === "measure") this._selected = null;
        this._render();
        break;
      case "import":
        this.shadowRoot.querySelector('input[type="file"]').click();
        break;
      case "remove-import":
        this._change((m) => { m.plan.svg = null; m.rooms = m.rooms.filter((r) => r.shape); });
        this._tool = "select";
        this._render();
        break;
      case "delete": {
        const sel = this._selected;
        this._change((m) => {
          if (sel.type === "room") {
            m.rooms = m.rooms.filter((r) => r.area_id !== sel.id);
          }
          m.doors = m.doors.filter((d) => d.id !== sel.id);
          m.openings = m.openings.filter((o) => o.id !== sel.id);
          m.radiators = (m.radiators || []).filter((h) => h.id !== sel.id);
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
      case "heater-remove": {
        const sel = this._selected;
        this._change((m) => {
          const room = this._objectOf(m, sel);
          if (room) room.heating_entity_ids = (room.heating_entity_ids || []).filter((id) => id !== el.dataset.entity);
        });
        break;
      }
      case "select":
        this._selected = { type: el.dataset.type, id: el.dataset.id };
        this._showFloorOf(this._selected);
        this._render();
        break;
      case "select-object": {
        const id = el.dataset.id;
        this._selected = { type: this._objectType(this._whole(this._draft || this._house), id), id };
        this._showFloorOf(this._selected);
        this._render();
        break;
      }
      case "add-floor":
        this._change((m, house) => {
          const id = uid("floor");
          // The same house: the new floor keeps the scale and the walls.
          house.floors.push({ id, floor_id: null, plan: { ...m.plan, svg: null }, rooms: [], doors: [], openings: [], radiators: [] });
          this._floor = id;
        });
        this._selected = null;
        this._tool = "room";
        this._render();
        break;
      case "delete-floor":
        this._change((m, house) => {
          house.floors = house.floors.filter((f) => f.id !== m.id);
          this._floor = house.floors[0].id;
        });
        this._selected = null;
        this._render();
        break;
      case "next-problem": {
        const problems = this._result?.problems || [];
        if (!problems.length) break;
        const ids = problems.map((p) => p.object_id);
        const at = ids.indexOf(this._selected?.id);
        const id = ids[(at + 1) % ids.length];
        this._selected = { type: this._objectType(this._whole(this._house), id), id };
        this._showFloorOf(this._selected);
        this._render();
        break;
      }
      case "deselect":
        this._selected = null;
        this._render();
        break;
      case "more-info":
        this.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId: el.dataset.entity } }));
        break;
      case "toggle-enabled": {
        // The result says what is in force; the subscription brings the change.
        this._hass.callWS({ type: "better_home_heating/set_enabled", enabled: !this._result?.enabled })
          .catch((err) => this._toast(this.tr("save_failed", { reason: this._reason(err) })));
        break;
      }
      default:
        break;
    }
  }

  _onKey(e) {
    if (!this._editing || !this.isConnected) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      this._onAction({ target: { closest: () => ({ dataset: { action: e.shiftKey ? "redo" : "undo" } }) } });
    } else if (e.key === "Escape") {
      this._polygon = null;
      this._gesture = null;
      this._selected = null;
      this._render();
    } else if ((e.key === "Delete" || e.key === "Backspace") && this._selected && !["INPUT", "SELECT"].includes(e.composedPath()[0]?.tagName)) {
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
.toolbar {
  display: flex; align-items: center; gap: 4px;
  height: var(--header-height, 56px); padding: 0 12px;
  background: var(--app-header-background-color, var(--primary-background-color));
  color: var(--app-header-text-color, var(--primary-text-color));
  border-bottom: var(--app-header-border-bottom, 1px solid var(--divider-color));
}
.toolbar h1 { font-size: 20px; font-weight: 400; margin: 0 0 0 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.toolbar .floor { margin-left: 4px; flex: 0 1 auto; min-width: 6em; }
.toolbar .floor select, .toolbar .floor input { width: 100%; }
.spacer { flex: 1; }
button { font: inherit; color: inherit; cursor: pointer; border: none; background: none; }
button:disabled { opacity: .38; cursor: default; }
button.icon.badged { position: relative; color: var(--tz-warn); }
button.icon .count { position: absolute; top: 4px; right: 2px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px;
  background: var(--tz-warn); color: var(--text-primary-color, #fff); font-size: 11px; font-weight: 500; line-height: 16px; text-align: center; }
button.icon { width: 40px; height: 40px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; }
button.icon:hover:not(:disabled), button.text:hover, button.row:hover, button.tool:hover { background: color-mix(in srgb, var(--primary-text-color) 8%, transparent); }
button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
button.primary {
  display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 16px; border-radius: 18px;
  background: var(--primary-color); color: var(--text-primary-color, #fff); font-weight: 500;
}
button.text { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 12px; border-radius: 18px; color: var(--primary-color); font-weight: 500; }
button.text.danger { color: var(--error-color, #db4437); }
.card-actions { display: flex; justify-content: flex-end; margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--divider-color); }
.chip {
  display: inline-flex; align-items: center; gap: 4px; height: 32px; padding: 0 12px; border-radius: 8px;
  border: 1px solid var(--outline-color, var(--divider-color)); background: var(--card-background-color); font-size: 14px;
  --mdc-icon-size: 18px; white-space: nowrap;
}
.chip.warn { border-color: var(--tz-warn); color: var(--primary-text-color); }
.chip.warn ha-icon { color: var(--tz-warn); }
.chip.on ha-icon { color: var(--primary-color); }
.chip.off { border-style: dashed; color: var(--tz-muted); }
.chip.cold { border-color: var(--tz-cold); }
.chip.cold ha-icon, .chip.cold-soft ha-icon { color: var(--tz-cold); }
.chip.cold-soft { border-color: var(--divider-color); }
.chip.dashed { border-style: dashed; color: var(--tz-muted); }
.body { display: flex; height: calc(100% - var(--header-height, 56px)); }
.stage { position: relative; flex: 1; min-width: 0; display: flex; flex-direction: column; padding: 16px; gap: 12px; margin: 16px; align-self: flex-start; max-height: calc(100% - 32px);
  background: var(--ha-card-background, var(--card-background-color)); border-radius: var(--ha-card-border-radius, 12px);
  border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--divider-color)); }
/* Stays in view while the page scrolls past a tall plan. */
.details { width: 360px; flex: none; overflow-y: auto; padding: 16px; margin: 16px 16px 16px 0; align-self: flex-start;
  position: sticky; top: 16px; max-height: min(calc(100% - 32px), calc(100vh - 32px));
  background: var(--ha-card-background, var(--card-background-color)); border-radius: var(--ha-card-border-radius, 12px);
  border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--divider-color)); }
:host([narrow]) .body { flex-direction: column; height: auto; min-height: calc(100% - var(--header-height, 56px)); }
:host([narrow]) .stage { padding: 8px; flex: none; margin: 8px; align-self: stretch; }
:host([narrow]) .details { width: auto; margin: 0 8px 8px; max-height: none; align-self: stretch; position: static; }
:host([narrow]) svg.plan { flex: none; height: auto; }
svg.plan { flex: 1; width: 100%; min-height: 0; touch-action: none; user-select: none; }
.empty[hidden], .details[hidden] { display: none; }
.empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 32px; gap: 8px; --mdc-icon-size: 56px; color: var(--tz-muted); }
.empty h2 { color: var(--primary-text-color); font-weight: 400; margin: 8px 0 0; }
.tools { display: flex; flex-direction: column; gap: 6px; }
.toolrow { display: flex; flex-wrap: wrap; gap: 4px; }
button.tool { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 12px; border-radius: 18px; border: 1px solid var(--divider-color); background: var(--card-background-color); font-size: 14px; --mdc-icon-size: 20px; }
button.tool.active { background: color-mix(in srgb, var(--primary-color) 16%, var(--card-background-color)); border-color: var(--primary-color); }
:host([narrow]) button.tool span { display: none; }

/* --- plan --- */
.grid { fill: url(#gridpat); pointer-events: none; }
.grid-line { fill: none; stroke: var(--divider-color); }
.room { fill: color-mix(in srgb, var(--tz-heat) calc(var(--w, 0%) * var(--tz-tint, 1)), var(--tz-floor)); stroke: var(--tz-wall); stroke-width: calc(var(--u) * .6);
  stroke-linejoin: miter; cursor: pointer; transition: opacity .2s, filter .2s; }
.room.affected { fill: var(--tz-cold-floor); }
.glow { fill: none; stroke-linecap: square; stroke: var(--tz-heat); stroke-opacity: calc(var(--g) * var(--tz-glow, .35)); filter: blur(calc(var(--u) * .6px)); pointer-events: none; }
svg.focus .glow { opacity: .35; }
:host([dark]) { --tz-tint: .45; --tz-glow: .8; }
.room.source { fill: color-mix(in srgb, var(--tz-cold) 38%, var(--tz-floor)); }
.room.selected { stroke: var(--tz-select); stroke-width: calc(var(--u) * 1.2); }
.footprint { fill: #000; stroke: #000; stroke-width: calc(var(--u) * .6); pointer-events: none; }
.lift-flood { flood-color: color-mix(in srgb, #000 22%, transparent); }
.room.problem { stroke-dasharray: calc(var(--u) * 1.4) calc(var(--u) * .9); stroke: var(--tz-warn); }
.room.imported { vector-effect: non-scaling-stroke; }
.hatch { fill: url(#hatch); stroke: none; pointer-events: none; }
.hatch-line { stroke: var(--tz-cold-ink); }
g.import .assignable { cursor: pointer; }
g.import .assignable:hover { stroke: var(--primary-color); }
g.import .selected { stroke: var(--primary-color) !important; stroke-width: 3px; vector-effect: non-scaling-stroke; }
.sym { pointer-events: none; stroke-linecap: round; fill: none; }
.sym .gap { stroke: var(--tz-floor); stroke-linecap: butt; }
.sym.opening .gap { stroke: var(--primary-background-color); }
.sym .jamb { stroke: var(--tz-wall); }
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
.sym .radiator { fill: color-mix(in srgb, var(--primary-text-color) 8%, var(--card-background-color)); stroke: var(--tz-wall); }
.radiator-warmth { fill: color-mix(in srgb, var(--tz-heat) 45%, transparent); stroke: none; }
.rad-tag { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.rad-tag > * { display: inline-flex; }
.rad-tag { gap: .2em; font-variant-numeric: tabular-nums; font-weight: 500; color: var(--primary-text-color); }
.rad-tag ha-icon { --mdc-icon-size: 1.15em; color: var(--tz-muted); }
.rad-tag.heating ha-icon { color: var(--tz-heat); }
.rad-tag.off { color: var(--tz-muted); }
.rad-lead { stroke: var(--tz-muted); stroke-dasharray: 2 2; pointer-events: none; }
.rad-tag span { padding: 0 .3em; border-radius: .25em; background: color-mix(in srgb, var(--tz-floor) 80%, transparent); }
.sym .radiator.heating { fill: color-mix(in srgb, var(--tz-heat) 55%, var(--card-background-color)); stroke: var(--tz-heat); }
.sym .rib { stroke: var(--tz-wall); stroke-linecap: butt; }
.sym.selected .radiator, .sym.selected .rib { stroke: var(--tz-select); }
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
.wallbody { stroke: var(--tz-wall); stroke-linecap: square; pointer-events: none; }
.dimline { stroke: var(--primary-text-color); pointer-events: none; }
.dimline.leader { stroke-dasharray: 1.5 1.5; stroke-opacity: .7; }
.measure { stroke: var(--tz-select); stroke-linecap: round; pointer-events: none; }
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
.hit { stroke: transparent; stroke-width: calc(var(--u) * 4); cursor: pointer; stroke-linecap: round; }
.flow { stroke: var(--tz-cold-ink); stroke-width: calc(var(--u) * .8); stroke-linecap: round; pointer-events: none;
  stroke-dasharray: calc(var(--u) * 1.4) calc(var(--u) * .9); animation: flow 1.2s linear infinite; }
.arrow-head { fill: var(--tz-cold-ink); }
@keyframes flow { to { stroke-dashoffset: calc(var(--u) * -2.3); } }
@media (prefers-reduced-motion: reduce) { .flow { animation: none; stroke-dasharray: none; } }
.badge circle { fill: var(--card-background-color); stroke-width: calc(var(--u) * .45); }
.badge.cold circle { fill: var(--tz-cold); stroke: var(--tz-cold); }
.badge.cold ha-icon { color: #fff; }
.badge.cold-soft circle { stroke: var(--tz-cold); }
.badge.cold-soft ha-icon { color: var(--tz-cold); }
.badge.muted circle { stroke: var(--tz-muted); stroke-dasharray: calc(var(--u) * .8) calc(var(--u) * .5); }
.badge.muted ha-icon { color: var(--tz-muted); }
.badge.warn circle { stroke: var(--tz-warn); }
.badge.warn ha-icon { color: var(--tz-warn); }
.label { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; line-height: 1.15; color: var(--primary-text-color); }
.label .name, .label .meta:not(:empty) { padding: 0 .3em; border-radius: .25em; background: color-mix(in srgb, var(--tz-floor) 80%, transparent); }
.label .name { font-size: .9em; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: clip; max-width: 100%; }
.label .meta { display: flex; align-items: center; gap: .25em; font-size: 1.2em; font-variant-numeric: tabular-nums; }
.label .i-cold { color: var(--tz-cold); }
.i-heat { color: var(--tz-heat); }
svg.focus .room:not(.on-chain), svg.focus .flow:not(.on-chain),
svg.focus .sym:not(.on-chain), svg.focus .hatch:not(.on-chain), svg.focus .label:not(.on-chain) { opacity: .35; }
svg.focus .room:not(.on-chain) { filter: saturate(.2); }
svg.disabled .hatch, svg.disabled .flow { display: none; }
.preview { fill: color-mix(in srgb, var(--primary-color) 12%, transparent); stroke: var(--primary-color); stroke-width: calc(var(--u) * .5); stroke-dasharray: calc(var(--u) * 1) calc(var(--u) * .6); }
polyline.preview { fill: none; }
line.preview { stroke-width: calc(var(--u) * 1.2); }
line.preview.opening { stroke: var(--tz-cold); }
.preview-start { fill: var(--primary-color); }
svg.tool-draw { cursor: crosshair; }

/* --- details --- */
.details h2 { font-size: 22px; font-weight: 400; margin: 0; }
.details h3 { font-size: 14px; font-weight: 500; margin: 20px 0 8px; color: var(--tz-muted); text-transform: none; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.sub { display: block; font-size: 13px; color: var(--tz-muted); }
.strong { display: block; font-weight: 500; }
.row { display: flex; align-items: center; gap: 12px; width: 100%; padding: 10px 8px; border-radius: 12px; text-align: left; }
.row .grow { flex: 1; min-width: 0; }
.row.toggle { margin-bottom: 4px; }
.switch { width: 36px; height: 20px; border-radius: 10px; background: var(--disabled-color, #bdbdbd); position: relative; flex: none; transition: background .2s; }
.switch span { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: left .2s; box-shadow: 0 1px 2px rgba(0,0,0,.3); }
.switch.on { background: var(--primary-color); }
.switch.on span { left: 18px; }
.i-cold { color: var(--tz-cold); }
.i-warn { color: var(--tz-warn); }
.muted { color: var(--tz-muted); }
.status { display: flex; align-items: center; gap: 10px; padding: 12px; border-radius: 12px; margin: 8px 0; background: color-mix(in srgb, var(--primary-text-color) 5%, transparent); }
.status.cold { background: var(--tz-cold-soft); }
.status.cold ha-icon { color: var(--tz-cold); }
.status.warn ha-icon { color: var(--tz-warn); }
.status.off, .status.muted { border: 1px dashed var(--divider-color); background: none; color: var(--tz-muted); }
.status.calm ha-icon { color: var(--success-color, #4caf50); }
.stats { display: flex; gap: 24px; margin: 12px 0; flex-wrap: wrap; }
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
.ac { position: relative; }
input.choice { width: 100%; box-sizing: border-box; cursor: pointer; }
/* The same arrow a dropdown has: this field is a choice. */
.ac::after { content: ""; position: absolute; right: 14px; top: 15px; width: 7px; height: 7px; pointer-events: none;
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

customElements.define("better-home-heating-panel", BetterHomeHeatingPanel);
