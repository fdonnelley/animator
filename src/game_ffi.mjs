// Cinder climbs copies of the drawing the user has open. Each copy sits a
// little higher than the last, with a sideways gap. Lines form from glowing
// dots, then burn away after the cinder lands. A golden copy every five
// drawings is a checkpoint. Physics, burns, and the pen all use elapsed time.

import {
  dropHeldDrawing,
  holdDrawing,
  setScene,
  showHeldDrawing,
  strokeSegment,
} from "./canvas.mjs";

const RADIUS = 14;
const GRAVITY = 1720;
const JUMP = 905;
const GROUND_ACCEL = 5700;
const AIR_ACCEL = 3400;
const GROUND_BRAKE = 8000;
const AIR_BRAKE = 2100;
const AIR_TURN = 5600;
const MAX_SPEED = 430;
const PHYSICS_DT = 1 / 120;
const TARGET = 144;
const LOOKAHEAD = 6;
const MAX_PLATFORMS = 14;
const MAX_PARTICLES = 240;
const SUPPORT_NORMAL = -0.42;
const SUPPORT_MARGIN = 0.45;
const FLOOR_SNAP = 3.2;
const EROSION_START = 0.60;
const WALL_GRACE = 0.11;
const WALL_KICK_SPEED = 270;

const BLUE = [125, 211, 252];
const ICE = [224, 242, 254];
const YELLOW = [255, 224, 133];
const ORANGE = [251, 146, 60];
const RED = [239, 68, 68];
const GOLD = [253, 230, 138];

const BANDS = [
  { a: [8, 15, 32], b: [22, 43, 72], star: [190, 205, 230] },
  { a: [16, 21, 47], b: [48, 32, 76], star: [200, 190, 235] },
  { a: [24, 15, 41], b: [66, 33, 63], star: [230, 190, 220] },
  { a: [34, 18, 26], b: [80, 40, 36], star: [255, 210, 170] },
  { a: [7, 12, 24], b: [16, 42, 64], star: [170, 230, 240] },
  { a: [5, 6, 12], b: [10, 20, 33], star: [230, 236, 255] },
];

let template = null;
let hasLevel = false;
let phase = "off";
let lastTs = 0;
let seed = 1;
let layoutHistory = [];
let accumulator = 0;

let platforms = [];
let lastPlaced = null;
let solids = [];
let particles = [];
let glows = [];
let trail = [];
let stars = [];
let ring = null;
let impact = null;
let debris = [];
let lossAge = 0;
let progressId = -1;

let x = 0;
let y = 0;
let vx = 0;
let vy = 0;
let grounded = false;
let coyote = 0;
let wallGrace = 0;
let wallSide = 0;
let wallKickLock = 0;
let wallKickUsed = false;
let left = false;
let right = false;
let latestDirection = 0;
let upEdge = false;
let jumpBuf = 0;
let lastGlow = 0;
let landFlash = 0;

let score = 0;
let best = 0;
let counted = new Set();
let checkpoint = null;
let lastLanded = -1;
let maxElev = 0;
let runOrigin = 0;
let elevArmed = false;
let moodElev = 0;

let time = 0;
let playHintUntil = 0;
let cpTextUntil = 0;
let veil = 0;
let camX = 0;
let camY = 0;



function mulberry32(start) {
  let a = start >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function freshSeed() {
  return (Math.floor(Math.random() * 0x7ffffffe) + 1) >>> 0;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mix(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function rgba(rgb, a) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

function followsGameInput(target) {
  return target?.id === "animation-canvas" ||
    target?.tagName === "BODY" || target?.classList?.contains("stage");
}

function setHorizontal(direction, pressed) {
  const wasPressed = direction < 0 ? left : right;
  if (pressed && !wasPressed) latestDirection = direction;
  if (direction < 0) left = pressed;
  else right = pressed;
}

function onKeyDown(event) {
  const active = phase === "reveal" || phase === "play" || phase === "lost";
  const onCanvas = event.target?.id === "animation-canvas";
  if (event.metaKey || event.ctrlKey || event.altKey ||
      (!onCanvas && !(active && followsGameInput(event.target)))) return;
  if (event.code === "Space" && hasLevel) {
    event.preventDefault();
    if (!event.repeat) pressSpace();
    return;
  }
  if (!active) return;
  if (event.code === "KeyR") {
    event.preventDefault();
    if (!event.repeat) pressRestart();
    return;
  }
  if (event.code === "Escape") {
    event.preventDefault();
    endToIdle();
    clearOverlay();
    showHeldDrawing();
    return;
  }
  if (phase === "lost") return;
  if (event.code === "ArrowLeft" || event.code === "ArrowRight" || event.code === "ArrowUp") {
    event.preventDefault();
  }
  if (event.code === "ArrowLeft") setHorizontal(-1, true);
  else if (event.code === "ArrowRight") setHorizontal(1, true);
  else if (event.code === "ArrowUp" && !event.repeat) upEdge = true;
}

function onKeyUp(event) {
  if (event.code === "ArrowLeft") setHorizontal(-1, false);
  if (event.code === "ArrowRight") setHorizontal(1, false);
}

function pressSpace() {
  if (!hasLevel) return;
  if (checkpoint) respawn();
  else beginRun(freshSeed());
}

function pressRestart() {
  if (!hasLevel) return;
  if (phase === "off" || phase === "idle") return;
  beginRun(freshSeed());
}

function releaseControls() {
  left = false;
  right = false;
  latestDirection = 0;
  upEdge = false;
  jumpBuf = 0;
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", releaseControls);
  window.addEventListener("focusout", (event) => {
    if (event.target?.id === "animation-canvas") releaseControls();
  });
  window.addEventListener("pointerdown", (event) => {
    const target = event.target;
    if (target?.id === "animation-canvas") target.focus({ preventScroll: true });
    else if (target?.classList?.contains("stage")) {
      target.querySelector("#animation-canvas")?.focus({ preventScroll: true });
    }
  });
}

function bboxOf(lines) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of lines) {
    minX = Math.min(minX, s.x1, s.x2);
    maxX = Math.max(maxX, s.x1, s.x2);
    minY = Math.min(minY, s.y1, s.y2);
    maxY = Math.max(maxY, s.y1, s.y2);
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0, w: 1, h: 1 };
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    w: Math.max(maxX - minX, 0),
    h: Math.max(maxY - minY, 0),
  };
}



function pointKey(x, y) {
  return Math.round(x * 8) + "," + Math.round(y * 8);
}

function dedupeEndpoints(segs) {
  const seen = new Set();
  const out = [];
  for (const s of segs) {
    push(s.x1, s.y1);
    push(s.x2, s.y2);
  }
  return out;
  function push(px, py) {
    const key = pointKey(px, py);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ x: px, y: py });
  }
}

function prepareTemplate(lines) {
  let source = lines.filter((s) => s &&
    [s.x1, s.y1, s.x2, s.y2].every(Number.isFinite));
  if (!source.length) {
    source = [{ x1: -80, y1: 0, x2: 80, y2: 0, thickness: 5 }];
  }
  const box = bboxOf(source);
  const scale = TARGET / Math.max(box.w, box.h, 1);
  const midX = box.minX + box.w / 2;
  const midY = box.minY + box.h / 2;
  let start = Infinity;
  let end = -Infinity;
  for (const line of source) {
    start = Math.min(start, line.start ?? 0);
    end = Math.max(end, line.start ?? 0, line.end ?? 0);
  }
  const duration = end - start;
  const segs = source.map((s, i) => {
    const a = duration > 0 ? clamp(((s.start ?? start) - start) / duration, 0, 1) : i / source.length;
    const b = duration > 0 ? clamp(((s.end ?? end) - start) / duration, 0, 1) : (i + 1) / source.length;
    return {
      x1: (s.x1 - midX) * scale,
      y1: (s.y1 - midY) * scale,
      x2: (s.x2 - midX) * scale,
      y2: (s.y2 - midY) * scale,
      thickness: clamp((s.thickness || 2) * scale, 2.2, 6),
      penStart: a * 0.72,
      penEnd: Math.max(a * 0.72 + 0.19, b),
    };
  });
  const local = bboxOf(segs);
  // A point on the top envelope can be approached from above, including
  // the rounded tip of a short or vertical stroke.
  let anchor = null;
  for (const s of segs) {
    const tip = s.y1 <= s.y2 ? { x: s.x1, y: s.y1 } : { x: s.x2, y: s.y2 };
    const flat = s.y1 === s.y2 && Math.abs(s.x2 - s.x1) >= RADIUS * 2;
    const point = { x: flat ? (s.x1 + s.x2) / 2 : tip.x, y: tip.y,
      thickness: s.thickness, flat };
    if (!anchor || point.y < anchor.y ||
        (point.y === anchor.y && (point.flat && !anchor.flat ||
          point.flat === anchor.flat && point.thickness > anchor.thickness))) anchor = point;
  }
  template = { segs, anchor, width: local.w, height: local.h };
}

function burnDuration(index) {
  return lerp(1.42, 1.14, smooth(clamp(index / 28, 0, 1)));
}

function jumpTime(rise) {
  const launch = JUMP - GRAVITY * PHYSICS_DT / 2;
  const discriminant = launch * launch - 2 * GRAVITY * rise;
  return discriminant > 0 ? (launch + Math.sqrt(discriminant)) / GRAVITY : 0;
}

function maxHoriz(rise) {
  // Leave enough flight time for both acceleration and braking.
  return Math.max(0, MAX_SPEED * (jumpTime(rise) - MAX_SPEED / AIR_ACCEL - 0.045));
}

function reachable(prev, cx, cy) {
  return Math.abs(cx - prev.cx) <= maxHoriz(prev.cy - cy) + 1e-6;
}

function heavyOverlap(prev, cx, cy) {
  const width = template.width + 13;
  const height = template.height + 20;
  const across = Math.max(0, width - Math.abs(cx - prev.cx));
  const down = Math.max(0, height - Math.abs(cy - prev.cy));
  return across * down > width * height * 0.09;
}

function makePlatform(id, cx, cy, direction = 1) {
  const segs = template.segs.map((s) => ({
    ...s,
    x1: s.x1 + cx,
    y1: s.y1 + cy,
    x2: s.x2 + cx,
    y2: s.y2 + cy,
  }));
  return {
    id, cx, cy, direction, segs,
    ...bboxOf(segs),
    endpoints: dedupeEndpoints(segs),
    checkpoint: id % 5 === 4,
    form: "wait",
    formT: 0,
    dotsDur: 0.2,
    drawDur: 0.42,
    u: 0,
    burnT: -1,
    burnDur: burnDuration(id),
    contactX: cx,
    contactY: cy,
    emberAcc: 0,
    fragments: null,
  };
}

function recordPlacement(platform) {
  const { id, cx, cy, direction } = platform;
  layoutHistory.push({ id, cx, cy, direction });
  if (layoutHistory.length > LOOKAHEAD) layoutHistory.shift();
}

// A rest-to-rest jump gives the generator a route through the actual strokes
// and leaves the ember able to turn around immediately on landing.
function traceJump(from, to) {
  const airborne = jumpTime(from.cy - to.cy);
  const travel = Math.abs(to.cx - from.cx);
  const direction = Math.sign(to.cx - from.cx);
  const speed = 2 * travel / (airborne +
    Math.sqrt(Math.max(0, airborne ** 2 - 4 * travel / AIR_ACCEL)));
  const accelerationTime = speed / AIR_ACCEL;
  const start = standSpot(from);
  const end = standSpot(to);
  const launch = JUMP - GRAVITY * PHYSICS_DT / 2;
  const steps = Math.ceil(airborne * 65);
  const samples = [];
  for (let i = 0; i <= steps; i++) {
    const t = airborne * i / steps;
    let distance;
    if (t < accelerationTime) distance = AIR_ACCEL * t ** 2 / 2;
    else if (airborne - t < accelerationTime) {
      distance = travel - AIR_ACCEL * (airborne - t) ** 2 / 2;
    } else distance = speed * (t - accelerationTime / 2);
    samples.push({
      x: start.x + direction * distance,
      y: start.y - launch * t + GRAVITY * t * t / 2,
    });
  }
  return { samples, end };
}

function jumpHitsCopy(jump, copy, landing = false) {
  const { cx, cy } = copy;
  const clearance = 4;
  const horizontal = template.width / 2 + RADIUS + 3 + clearance;
  const vertical = template.height / 2 + RADIUS + 3 + clearance;
  for (const sample of jump.samples) {
    const px = sample.x - cx;
    const py = sample.y - cy;
    if (Math.abs(px) > horizontal || Math.abs(py) > vertical) continue;
    if (landing && Math.abs(sample.x - jump.end.x) < RADIUS * 0.7 &&
        sample.y <= jump.end.y + 0.5) continue;
    if (template.segs.some((s) => contactAt(s, px, py, clearance))) return true;
  }
  return false;
}

function fitsRoute(prev, next, previousJumps) {
  if (layoutHistory.some((p) => heavyOverlap(p, next.cx, next.cy))) return false;
  if (previousJumps.some((jump) => jumpHitsCopy(jump, next))) return false;

  const jump = traceJump(prev, next);
  return !jumpHitsCopy(jump, next, true) &&
    !layoutHistory.some((p) => p.id !== prev.id && jumpHitsCopy(jump, p));
}

function placeNext(prev) {
  const id = prev.id + 1;
  // Per-copy random state lets a checkpoint rebuild its future in constant time.
  const roll = mulberry32(seed ^ Math.imul(id, 0x9e3779b1));
  const progress = smooth(clamp(id / 32, 0, 1));
  const profiles = [
    { low: 63, high: 103, reach: 0.91 },
    { low: 115, high: 155, reach: 0.76 },
    { low: 171, high: 201, reach: 0.88 },
  ];
  const profile = profiles[(id + seed % profiles.length) % profiles.length];
  const rise = lerp(profile.low, profile.high, roll()) + 9 * progress;
  const reach = clamp(profile.reach + (roll() - 0.5) * 0.19 + 0.03 * progress, 0.65, 0.99);
  let straight = 0;
  for (let i = layoutHistory.length - 1; i >= 0; i--) {
    const p = layoutHistory[i];
    if (p.id === 0 || p.direction !== prev.direction) break;
    straight++;
  }
  const limit = roll() < 0.55 ? 2 : 3;
  const preferred = id === 1 ? (roll() < 0.5 ? -1 : 1) :
    straight >= limit ? -prev.direction : prev.direction;
  const previousJumps = layoutHistory.slice(1).map((to, i) => traceJump(layoutHistory[i], to));
  const offsets = [0, 12, -12, 22, -22, 36, -36, 52, -52];
  for (const direction of [preferred, -preferred]) {
    const turning = id > 1 && direction !== prev.direction;
    const heights = offsets.map((offset) => clamp(rise + offset, 63, 212));
    if (turning) heights.push(210, 195, 175, 152, 126, 105, 85, 63);
    for (const height of heights) {
      const range = maxHoriz(height);
      const wanted = range * reach;
      const distances = [wanted, range, wanted + 24, wanted - 27, wanted - 52];
      if (turning) distances.push(range * 0.6, range * 0.41, range * 0.32);
      for (const distance of distances) {
        if (distance < 85 || distance > range) continue;
        const next = { cx: prev.cx + direction * distance, cy: prev.cy - height };
        if (fitsRoute(prev, next, previousJumps)) return makePlatform(id, next.cx, next.cy, direction);
      }
    }
  }

  // A wide, solid drawing still has a clear outside edge on this route.
  const height = 62;
  return makePlatform(id, prev.cx + prev.direction * maxHoriz(height), prev.cy - height, prev.direction);
}

function findPlatform(id) {
  for (const p of platforms) if (p.id === id) return p;
  return null;
}

function standSpot(p) {
  const a = template.anchor;
  return { x: p.cx + a.x, y: p.cy + a.y - RADIUS - a.thickness / 2 - 0.1 };
}

function spawnAbove(p) {
  const spot = standSpot(p);
  x = spot.x;
  y = spot.y - 66;
  runOrigin = spot.y;
  vx = 0;
  vy = 0;
  grounded = false;
  coyote = 0;
  elevArmed = false;
}

function clearEffects() {
  particles = [];
  glows = [];
  trail = [];
  debris = [];
  stars = [];
  ring = null;
  impact = null;
  landFlash = 0;
  lastGlow = 0;
  lossAge = 0;
  accumulator = 0;
  wallGrace = 0;
  wallSide = 0;
  wallKickLock = 0;
  wallKickUsed = false;
  releaseControls();
}

function solidify(p) {
  p.form = "solid";
  p.u = 1;
}

function beginFormation(p, immediate) {
  if (p.form !== "wait") return;
  p.dotsDur = immediate ? 0.12 : 0.24;
  p.drawDur = immediate ? 0.22 : clamp(0.4 + Math.sqrt(p.segs.length) * 0.018, 0.4, 0.69);
  p.form = "dots";
  p.formT = 0;
  p.u = 0;
}

function ensureAhead() {
  while (lastPlaced && lastPlaced.id < Math.max(0, progressId) + LOOKAHEAD
      && platforms.length < MAX_PLATFORMS) {
    lastPlaced = placeNext(lastPlaced);
    platforms.push(lastPlaced);
    recordPlacement(lastPlaced);
  }
}

function cullPlatforms() {
  platforms = platforms.filter((p) => {
    const keep = p.id >= progressId - 6 || p.maxY >= y - 200 && p.minY < y + 660;
    if (!keep) counted.delete(p.id);
    return keep;
  });
  // Preserve the six upcoming copies even in a long low-rise section.
  while (platforms.length >= MAX_PLATFORMS && platforms[0].id < progressId - 2) {
    counted.delete(platforms.shift().id);
  }
}

function camSnap() {
  const look = desiredLook();
  camX = look.x;
  camY = look.y;
}

function desiredLook() {
  const next = platforms.find((p) => p.id > progressId && p.id >= 1);
  const heading = next ? clamp((next.cx - x) * 0.38, -85, 164) : 100;
  return { x: x + heading + 22, y: y - (phase === "reveal" ? 116 : 138) };
}

function aim(dt) {
  const look = desiredLook();
  const dx = look.x - camX;
  const dy = look.y - camY;
  camX += (dx - clamp(dx, -18, 18)) * (1 - Math.exp(-4.8 * dt));
  camY += (dy - clamp(dy, -67, 67)) * (1 - Math.exp(-(dy < 0 ? 3.7 : 2.35) * dt));
}

function updateFormation(dt) {
  for (const p of platforms) {
    if (p.form === "solid" || p.form === "gone") continue;
    if (p.form === "wait") {
      const nearestX = clamp(x, p.minX, p.maxX);
      const nearestY = clamp(y, p.minY, p.maxY);
      const distance = Math.hypot(x - nearestX, y - nearestY);
      const soon = p.id <= progressId + 3;
      const visible = p.minX < camX + 510 && p.maxX > camX - 510 &&
        p.minY < camY + 510 && p.maxY > camY - 510;
      if (!soon && !visible && distance > 730) continue;
      beginFormation(p, soon || distance < 455);
    }
    p.formT += dt;
    if (p.formT < p.dotsDur) continue;
    p.form = "draw";
    p.u = clamp((p.formT - p.dotsDur) / p.drawDur, 0, 1);
    if (p.u >= 1) solidify(p);
  }
}

function segmentPart(s, from, to) {
  return {
    x1: lerp(s.x1, s.x2, from), y1: lerp(s.y1, s.y2, from),
    x2: lerp(s.x1, s.x2, to), y2: lerp(s.y1, s.y2, to),
    thickness: s.thickness,
  };
}

function makeFragments(p) {
  return p.segs.map((s, index) => {
    const count = Math.max(1, Math.ceil(Math.hypot(s.x2 - s.x1, s.y2 - s.y1) / 16));
    return Array.from({ length: count }, (_, i) => {
      const part = segmentPart(s, i / count, (i + 1) / count);
      const px = (part.x1 + part.x2) / 2;
      const py = (part.y1 + part.y2) / 2;
      const distance = Math.hypot(px - p.contactX, py - p.contactY);
      const noise = (Math.sin(index * 23.1 + i * 67.7 + p.id) + 1) * 0.5;
      const deadline = EROSION_START + 0.2 * clamp(distance / TARGET, 0, 1) + 0.08 * noise;
      return { ...part, px, py, deadline, shed: false };
    });
  });
}

function shedFragment(part) {
  part.shed = true;
  const { px, py } = part;
  if (!inView(px, py, px, py, 90)) return;
  if (debris.length < 80) {
    debris.push({
      x: px, y: py, vx: (Math.random() - 0.5) * 65, vy: -12 + Math.random() * 24,
      angle: Math.atan2(part.y2 - part.y1, part.x2 - part.x1),
      spin: (Math.random() - 0.5) * 7,
      length: Math.hypot(part.x2 - part.x1, part.y2 - part.y1),
      thickness: part.thickness,
      life: 0.4 + Math.random() * 0.48,
    });
  }
  spawnParticle(px, py, (Math.random() - 0.5) * 95, -20 - Math.random() * 55,
    0.55, "#ff713d", 2.2);
}

function burnProgress(p) {
  return p.burnT < 0 ? 0 : clamp((time - p.burnT) / p.burnDur, 0, 1);
}

function updateBurns() {
  for (const p of platforms) {
    if (p.burnT < 0 || p.form === "gone") continue;
    const heat = burnProgress(p);
    if (heat < EROSION_START) continue;
    let hasPieces = false;
    for (const line of p.fragments) {
      for (const part of line) {
        if (part.shed) continue;
        if (heat >= part.deadline) shedFragment(part);
        else hasPieces = true;
      }
    }
    if (!hasPieces && p.form === "solid") {
      p.form = "gone";
      p.u = 0;
    }
  }
}

function burnEmbers(dt) {
  for (const p of platforms) {
    if (p.checkpoint || p.burnT < 0 || p.form === "gone") continue;
    const u = clamp((time - p.burnT) / p.burnDur, 0, 1);
    p.emberAcc += (1 + u * u * 16) * dt;
    let spins = 0;
    while (p.emberAcc > 1 && spins < 4) {
      p.emberAcc -= 1;
      spins += 1;
      const s = p.segs[Math.floor(Math.random() * p.segs.length)];
      const along = Math.random();
      const near = Math.random() > u;
      const px = near
        ? p.contactX + (Math.random() - 0.5) * 28
        : s.x1 + (s.x2 - s.x1) * along;
      const py = near
        ? p.contactY + (Math.random() - 0.5) * 14
        : s.y1 + (s.y2 - s.y1) * along;
      spawnParticle(
        px,
        py,
        (Math.random() - 0.5) * 36,
        -16 - Math.random() * 48,
        0.45 + Math.random() * 0.35,
        u > 0.62 ? "#ff4a2a" : "#ffb04a",
        2,
      );
    }
  }
}

function spawnParticle(px, py, pvx, pvy, life, color, size) {
  if (particles.length >= MAX_PARTICLES) particles.shift();
  particles.push({
    x: px,
    y: py,
    vx: pvx,
    vy: pvy,
    life,
    max: life,
    color,
    size,
  });
}

function updateParticles(dt) {
  const next = [];
  for (const p of particles) {
    p.life -= dt;
    if (p.life <= 0) continue;
    p.vy += 155 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    next.push(p);
  }
  particles = next;
  debris = debris.filter((p) => {
    p.life -= dt;
    p.vy += 225 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.angle += p.spin * dt;
    return p.life > 0;
  });
}

function updateGlows(dt) {
  const next = [];
  for (const g of glows) {
    g.life -= dt;
    if (g.life > 0) next.push(g);
  }
  glows = next;
  if (glows.length > 40) glows.splice(0, glows.length - 40);
}

function updateMood(dt) {
  const target = maxElev;
  moodElev += (target - moodElev) * Math.min(1, dt * 0.7);
}

function currentElev() {
  if (!elevArmed) return 0;
  return Math.max(0, runOrigin - y);
}

function revealedPart(seg, u) {
  const shown = seg.penStart === undefined ? u :
    clamp((u - seg.penStart) / (seg.penEnd - seg.penStart), 0, 1);
  return shown > 0 ? segmentPart(seg, 0, shown) : null;
}

// The same drawable spans are consumed by the renderer and the collider.
function visiblePieces(p, emit) {
  if (p.form === "draw") {
    for (const s of p.segs) {
      const part = revealedPart(s, p.u);
      if (part) emit(part, part.x2 !== s.x2 || part.y2 !== s.y2);
    }
  } else if (p.form === "solid" && p.fragments && burnProgress(p) >= EROSION_START) {
    for (const line of p.fragments) {
      // Merge adjacent attached fragments so their round caps cannot snag.
      let start = null;
      let end = null;
      const flush = () => {
        if (start) emit({ ...start, x2: end.x2, y2: end.y2 });
        start = null;
      };
      for (const part of line) {
        if (part.shed) flush();
        else { start ??= part; end = part; }
      }
      flush();
    }
  } else if (p.form === "solid") {
    for (const s of p.segs) emit(s);
  }
}

function refreshSolids() {
  solids = [];
  for (const p of platforms) {
    // A short, swept neighborhood is enough for all substeps this frame.
    if (x < p.minX - 82 || x > p.maxX + 82 || y < p.minY - 115 || y > p.maxY + 115) continue;
    visiblePieces(p, (s) => {
      if (x < Math.min(s.x1, s.x2) - 82 || x > Math.max(s.x1, s.x2) + 82 ||
          y < Math.min(s.y1, s.y2) - 115 || y > Math.max(s.y1, s.y2) + 115) return;
      solids.push({ ...s, copy: p.id });
    });
  }
}

function closestPoint(px, py, seg) {
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  const lengthSquared = dx * dx + dy * dy;
  const u = lengthSquared > 0 ?
    clamp(((px - seg.x1) * dx + (py - seg.y1) * dy) / lengthSquared, 0, 1) : 0;
  return { x: seg.x1 + u * dx, y: seg.y1 + u * dy };
}

function contactAt(seg, px, py, margin = 0, priorX = px, priorY = py) {
  const reach = RADIUS + seg.thickness / 2;
  const bounds = reach + margin;
  if (px < Math.min(seg.x1, seg.x2) - bounds || px > Math.max(seg.x1, seg.x2) + bounds ||
      py < Math.min(seg.y1, seg.y2) - bounds || py > Math.max(seg.y1, seg.y2) + bounds) return null;
  const c = closestPoint(px, py, seg);
  let dx = px - c.x;
  let dy = py - c.y;
  const distanceSquared = dx * dx + dy * dy;
  if (distanceSquared > bounds * bounds) return null;
  const distance = Math.sqrt(distanceSquared);
  if (distance < 1e-6) {
    const prior = closestPoint(priorX, priorY, seg);
    dx = priorX - prior.x;
    dy = priorY - prior.y;
    if (Math.abs(dx) + Math.abs(dy) < 1e-6) dy = -1;
  }
  const length = distance < 1e-6 ? Math.hypot(dx, dy) : distance;
  return { x: c.x, y: c.y, nx: dx / length, ny: dy / length,
    depth: reach - distance, seg };
}

function deepestContact(previousX, previousY) {
  let hit = null;
  for (const seg of solids) {
    const contact = contactAt(seg, x, y, 0, previousX, previousY);
    if (contact && contact.depth > (hit?.depth ?? 0)) hit = contact;
  }
  return hit;
}

function findSupport(px, py, direction) {
  let floor = null;
  let best = -Infinity;
  let leftFace = null;
  let rightFace = null;
  for (const seg of solids) {
    const contact = contactAt(seg, px, py, SUPPORT_MARGIN);
    if (!contact || contact.ny > -0.13) continue;
    if (contact.ny <= SUPPORT_NORMAL) {
      // In a corner, follow the face the ember is moving up.
      const rank = -contact.ny - direction * contact.nx * 0.8 + contact.depth * 0.1;
      if (rank > best) {
        floor = contact;
        best = rank;
      }
    } else if (contact.nx > 0 && (!leftFace || contact.depth > leftFace.depth)) {
      leftFace = contact;
    } else if (contact.nx < 0 && (!rightFace || contact.depth > rightFace.depth)) {
      rightFace = contact;
    }
  }
  if (floor) return floor;
  // Two opposing faces can support the ember even when neither is walkable.
  if (leftFace && rightFace) {
    const contact = leftFace.depth > rightFace.depth ? leftFace : rightFace;
    return { ...contact, nx: 0, ny: -1 };
  }
  return null;
}

function resolveMotion(previousX, previousY) {
  for (let i = 0; i < 6; i++) {
    const hit = deepestContact(previousX, previousY);
    if (!hit) break;
    const { nx, ny, depth } = hit;
    x += nx * (depth + 0.002);
    y += ny * (depth + 0.002);
    const into = vx * nx + vy * ny;
    if (Math.abs(nx) > 0.65 && ny > SUPPORT_NORMAL && ny < 0.5) {
      wallSide = Math.sign(nx);
      wallGrace = WALL_GRACE;
      ignite(findPlatform(hit.seg.copy), hit.x, hit.y);
    }
    if (ny <= SUPPORT_NORMAL && vy >= 0) {
      vy = 0;
    } else if (into < 0) {
      if (into < -45) addFootstep(hit);
      vx -= into * nx;
      vy -= into * ny;
    }
  }
}

function followFloor(direction) {
  let low = y;
  let high = y + FLOOR_SNAP;
  const floor = findSupport(x, high, direction);
  if (!floor) return null;
  for (let i = 0; i < 6; i++) {
    const height = (low + high) / 2;
    if (findSupport(x, height, direction)) high = height;
    else low = height;
  }
  y = high;
  return findSupport(x, y, direction);
}

function ignite(platform, contactX, contactY) {
  if (!platform || platform.checkpoint || platform.burnT >= 0) return;
  platform.burnT = time;
  platform.contactX = contactX;
  platform.contactY = contactY;
  platform.fragments = makeFragments(platform);
}

function noteLanding(id, at, contactX = x) {
  const p = findPlatform(id);
  if (!p) return;
  lastLanded = id;
  progressId = Math.max(progressId, id);
  elevArmed = true;
  ignite(p, contactX, at);
  if (counted.has(id)) return;
  counted.add(id);
  score++;
  best = Math.max(score, best);
  if (!p.checkpoint || (checkpoint && checkpoint.id >= id)) return;
  checkpoint = {
    id, score, cx: p.cx, cy: p.cy, direction: p.direction,
    history: platforms.filter((q) => q.id <= id).slice(-LOOKAHEAD)
      .map(({ id, cx, cy, direction }) => ({ id, cx, cy, direction })),
  };
  cpTextUntil = time + 2.3;
  ring = { x: contactX, y: at, t: time };
  for (let i = 0; i < 14; i++) {
    const a = i / 14 * Math.PI * 2;
    spawnParticle(contactX, at, Math.cos(a) * 90, Math.sin(a) * 50 - 20,
      0.7, "#fde68a", 2.4);
  }
}

function landingBurst(px, py) {
  landFlash = 0.22;
  impact = { x: px, y: py, t: time };
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI;
    spawnParticle(
      px,
      py,
      Math.cos(a) * 80,
      -Math.abs(Math.sin(a)) * 50 - 16,
      0.42,
      "#ffc15a",
      2.3,
    );
  }
}

function deathY() {
  let low = -Infinity;
  for (const p of platforms) {
    if (p.form === "gone") continue;
    if (p.maxY > low) low = p.maxY;
  }
  if (low === -Infinity) return y - 1;
  return low + 170;
}

function die() {
  if (phase !== "play") return;
  phase = "lost";
  lossAge = 0;
  releaseControls();
  for (let i = 0; i < 20; i++) {
    const a = i * 2.4;
    const speed = 25 + Math.random() * 160;
    spawnParticle(x, y, vx * 0.2 + Math.cos(a) * speed, Math.sin(a) * speed,
      0.28 + Math.random() * 0.54, i % 3 ? "#ff8a35" : "#fff4d6", 2.3);
  }
  vx = 0;
  vy = 0;
}

function addFootstep(contact) {
  if (time - lastGlow < 0.045) return;
  lastGlow = time;
  const { seg, x: px, y: py } = contact;
  const length = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
  const u = length > 0 ? Math.hypot(px - seg.x1, py - seg.y1) / length : 0;
  const spread = 11 / Math.max(1, length);
  const mark = segmentPart(seg, clamp(u - spread, 0, 1), clamp(u + spread, 0, 1));
  glows.push({ ...mark, copy: seg.copy, life: 0.48, max: 0.48 });
  if (Math.random() < 0.24) spawnParticle(px, py, -vx * 0.18, -40, 0.38, "#ffad52", 1.8);
}

function approachSpeed(speed, target, amount) {
  return speed + clamp(target - speed, -amount, amount);
}

function step(dt) {
  if (phase !== "play") return;
  const wasGrounded = grounded;
  const direction = left && right ? latestDirection : Number(right) - Number(left);
  const turning = vx * direction < 0;
  const speedRate = wasGrounded
    ? (direction && !turning ? GROUND_ACCEL : GROUND_BRAKE)
    : !direction ? AIR_BRAKE : turning ? AIR_TURN : AIR_ACCEL;
  if (wallKickLock <= 0) vx = approachSpeed(vx, direction * MAX_SPEED, speedRate * dt);
  wallKickLock = Math.max(0, wallKickLock - dt);
  if (upEdge) jumpBuf = 0.14;
  upEdge = false;
  const groundJump = jumpBuf > 0 && (wasGrounded || coyote > 0);
  const sideJump = jumpBuf > 0 && !groundJump && wallGrace > 0 && !wallKickUsed;
  const jumped = groundJump || sideJump;
  wallGrace = Math.max(0, wallGrace - dt);
  if (jumped) {
    vy = sideJump ? -JUMP * 0.76 : -JUMP;
    if (sideJump) {
      // Move clear of the stroke before a held direction can steer back into it.
      vx = wallSide * WALL_KICK_SPEED;
      wallKickLock = 0.11;
      wallKickUsed = true;
    }
    grounded = false;
    coyote = 0;
    jumpBuf = 0;
  }
  jumpBuf = Math.max(0, jumpBuf - dt);

  const surface = wasGrounded && !jumped ? findSupport(x, y, direction) : null;
  vy = Math.min(vy + GRAVITY * dt, 1250);
  const hops = Math.max(1, Math.ceil(Math.hypot(vx, vy) * dt / 5));
  for (let i = 0; i < hops; i++) {
    const oldX = x;
    const oldY = y;
    // The ground motor travels tangent to the stroke, including uphill.
    x += vx * (surface ? -surface.ny : 1) * dt / hops;
    y += (vy + (surface ? vx * surface.nx : 0)) * dt / hops;
    resolveMotion(oldX, oldY);
  }

  let floor = !jumped && vy >= -1 ? findSupport(x, y, direction) : null;
  if (!floor && surface && vy >= 0) floor = followFloor(direction);
  grounded = floor !== null;
  if (floor) {
    vy = 0;
    coyote = 0.095;
    wallKickUsed = false;
    wallKickLock = 0;
    noteLanding(floor.seg.copy, floor.y, floor.x);
    if (!wasGrounded) landingBurst(floor.x, floor.y);
    addFootstep(floor);
  } else {
    coyote = Math.max(0, coyote - dt);
  }
  if (y > deathY()) die();
}

function pointHeat(p, px, py) {
  const elapsed = burnProgress(p);
  if (elapsed === 0) return 0;
  const spread = Math.hypot(px - p.contactX, py - p.contactY) / TARGET;
  const front = clamp((elapsed - spread * 0.44) / 0.13, 0, 1) * 0.37;
  const ambient = smooth(clamp((elapsed - 0.09) / 0.54, 0, 1));
  return Math.max(front, ambient);
}

function heatRgb(heat) {
  if (heat < 0.34) return mix(BLUE, YELLOW, heat / 0.34);
  if (heat < 0.67) return mix(YELLOW, ORANGE, (heat - 0.34) / 0.33);
  return mix(ORANGE, RED, clamp((heat - 0.67) / 0.33, 0, 1));
}

function inView(minX, minY, maxX, maxY, margin = 30) {
  return minX < camX + 500 + margin && maxX > camX - 500 - margin &&
    minY < camY + 500 + margin && maxY > camY - 500 - margin;
}

function drawLines(ctx) {
  ctx.lineCap = "round";
  const penTips = [];
  for (const p of platforms) {
    if (!inView(p.minX, p.minY, p.maxX, p.maxY)) continue;
    const heat = burnProgress(p);
    const flicker = clamp((heat - 0.47) * 3, 0, 1) *
      (0.5 + 0.5 * Math.sin(time * 43 + p.id * 4.1));
    const dense = p.segs.length >= 180;
    const batches = new Map();
    visiblePieces(p, (part, drawing) => {
      const { x1, y1, x2, y2, thickness } = part;
      if (!inView(Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2))) return;
      if (dense && (x1 !== x2 || y1 !== y2)) {
        const tint = Math.round(pointHeat(p, (x1 + x2) / 2, (y1 + y2) / 2) * 16);
        const key = `${thickness}:${tint}`;
        if (!batches.has(key)) batches.set(key, { thickness, tint, spans: [] });
        batches.get(key).spans.push(part);
        if (drawing && penTips.length < 48) penTips.push([x2, y2, p.checkpoint ? GOLD : ICE]);
        return;
      }
      let rgb = p.checkpoint ? GOLD : BLUE;
      let color = rgba(rgb, 0.95);
      if (heat > 0) {
        const from = heatRgb(pointHeat(p, x1, y1));
        const to = heatRgb(pointHeat(p, x2, y2));
        rgb = heatRgb(pointHeat(p, (x1 + x2) / 2, (y1 + y2) / 2));
        if (x1 === x2 && y1 === y2) color = rgba(from, 0.95);
        else {
          color = ctx.createLinearGradient(x1, y1, x2, y2);
          color.addColorStop(0, rgba(from, 0.95 - 0.12 * flicker));
          color.addColorStop(0.5, rgba(rgb, 0.98));
          color.addColorStop(1, rgba(to, 0.95 - 0.12 * flicker));
        }
      }
      if (!dense) {
        strokeSegment(ctx, part, thickness + (p.checkpoint ? 10 : 8) + 7 * flicker,
          rgba(rgb, 0.055 + 0.11 * heat));
        strokeSegment(ctx, part, thickness + 3.3, rgba(rgb, 0.12 + 0.15 * heat));
      }
      strokeSegment(ctx, part, thickness, color);
      if (drawing && penTips.length < 48) penTips.push([x2, y2, p.checkpoint ? GOLD : ICE]);
    });
    for (const { thickness, tint, spans } of batches.values()) {
      ctx.beginPath();
      for (const s of spans) {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
      }
      ctx.strokeStyle = rgba(p.checkpoint ? GOLD : heatRgb(tint / 16), 0.95 - 0.12 * flicker);
      ctx.lineWidth = thickness;
      ctx.stroke();
    }
  }
  for (const [px, py, rgb] of penTips) {
    dot(ctx, px, py, 8.2, rgba(rgb, 0.13));
    dot(ctx, px, py, 3.4, rgba(rgb, 0.92));
  }
}

function palette(elev) {
  const span = 850;
  const maxI = BANDS.length - 1;
  const u = Math.max(0, elev) / span;
  const i = Math.min(maxI, Math.floor(u));
  const f = i >= maxI ? 0 : smooth(u - i);
  const A = BANDS[i];
  const B = BANDS[Math.min(maxI, i + 1)];
  return {
    top: rgbCss(mix(A.a, B.a, f)),
    bottom: rgbCss(mix(A.b, B.b, f)),
    star: mix(A.star, B.star, f).join(","),
    bright: lerp(0.63, 1.02, smooth(clamp((u - 2) / 3, 0, 1))),
  };
}

function rgbCss(rgb) {
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

function ensureStars(viewX, viewY) {
  stars = stars.filter(
    (s) => Math.abs(s.x - viewX) < 1700 && Math.abs(s.y - viewY) < 1700,
  );
  let guard = 0;
  while (stars.length < 90 && guard < 90) {
    guard += 1;
    const edge = stars.length > 20;
    let sx;
    let sy;
    if (!edge) {
      sx = viewX + (Math.random() - 0.5) * 2600;
      sy = viewY + (Math.random() - 0.5) * 2600;
    } else {
      const ang = Math.random() * Math.PI * 2;
      const dist = 900 + Math.random() * 700;
      sx = viewX + Math.cos(ang) * dist;
      sy = viewY + Math.sin(ang) * dist;
    }
    stars.push({
      x: sx,
      y: sy,
      par: 0.2 + Math.random() * 0.4,
      r: 0.7 + Math.random() * 1.4,
      phase: Math.random() * Math.PI * 2,
      tw: 0.5 + Math.random() * 2.2,
      bright: 0.28 + Math.random() * 0.62,
    });
  }
}

function paintBackdrop(ctx, w, h, viewX, viewY) {
  const sky = palette(moodElev);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, sky.top);
  g.addColorStop(1, sky.bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const haze = ctx.createRadialGradient(w * 0.72, h * 0.61, 0,
    w * 0.72, h * 0.61, Math.max(w, h) * 0.7);
  haze.addColorStop(0, `rgba(${sky.star},0.08)`);
  haze.addColorStop(1, `rgba(${sky.star},0)`);
  ctx.fillStyle = haze;
  ctx.fillRect(0, 0, w, h);
  ensureStars(viewX, viewY);
  const dpr = w > 0 && typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  for (const s of stars) {
    const sx = w / 2 + (s.x - viewX) * (w / 1000) * s.par;
    const sy = h / 2 + (s.y - viewY) * (h / 1000) * s.par;
    if (sx < -8 || sy < -8 || sx > w + 8 || sy > h + 8) continue;
    const tw = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(time * s.tw + s.phase));
    ctx.beginPath();
    ctx.fillStyle = `rgba(${sky.star},${s.bright * tw * sky.bright})`;
    ctx.arc(sx, sy, s.r * dpr, 0, Math.PI * 2);
    ctx.fill();
  }
}

function endToIdle() {
  phase = "idle";
  platforms = [];
  layoutHistory = [];
  lastPlaced = null;
  solids = [];
  clearEffects();
  grounded = false;
  checkpoint = null;
  counted = new Set();
  score = 0;
  lastLanded = -1;
  progressId = -1;
  maxElev = 0;
  elevArmed = false;
  moodElev = 0;
  veil = 0;
  setScene(null);
}

function beginRun(nextSeed) {
  endToIdle();
  seed = nextSeed >>> 0;
  time = 0;
  playHintUntil = 0;
  cpTextUntil = 0;
  const first = makePlatform(0, 0, 0);
  beginFormation(first, false);
  platforms.push(first);
  recordPlacement(first);
  lastPlaced = first;
  spawnAbove(first);
  ensureAhead();
  phase = "reveal";
  veil = 0.82;
  camSnap();
  ensureLoop();
}

function respawn() {
  const saved = checkpoint;
  clearEffects();
  const spot = makePlatform(saved.id, saved.cx, saved.cy, saved.direction);
  solidify(spot);
  platforms = [spot];
  solids = [];
  lastPlaced = spot;
  layoutHistory = saved.history.slice();
  score = saved.score;
  counted = new Set([saved.id]);
  lastLanded = saved.id;
  progressId = saved.id;
  const standing = standSpot(spot);
  x = standing.x;
  y = standing.y;
  vx = 0;
  vy = 0;
  grounded = true;
  coyote = 0.095;
  phase = "play";
  playHintUntil = 0;
  cpTextUntil = 0;
  veil = 0.9;
  ensureAhead();
  camSnap();
}

function tick(dt) {
  if (!hasLevel || phase === "off" || phase === "idle") return;
  if (phase === "lost") {
    lossAge += dt;
    time += dt;
    updateParticles(dt);
    updateGlows(dt);
    const target = checkpoint ? 0.48 : 0.4;
    veil += (target - veil) * (1 - Math.exp(-4 * dt));
    if (!checkpoint && lossAge >= 0.45 && lossAge - dt < 0.45) {
      showHeldDrawing();
    }
    return;
  }

  time += dt;
  updateFormation(dt);
  if (phase === "reveal" && platforms[0]?.form === "solid") {
    phase = "play";
    playHintUntil = time + 3.5;
  }
  if (phase === "play") {
    updateBurns();
    refreshSolids();
    // Use a fixed simulation step, even when the display refresh rate varies.
    accumulator += dt;
    while (accumulator + 1e-9 >= PHYSICS_DT && phase === "play") {
      accumulator = Math.max(0, accumulator - PHYSICS_DT);
      step(PHYSICS_DT);
      maxElev = Math.max(maxElev, currentElev());
    }
    burnEmbers(dt);
    if (!grounded && phase === "play") {
      if (Math.random() < dt * 12) {
        spawnParticle(x, y + 6, -vx * 0.13 + (Math.random() - 0.5) * 25, 7,
          0.3, "#ff9a3c", 1.75);
      }
      const last = trail.at(-1);
      if (!last || time - last.t > 0.018) trail.push({ x, y, t: time });
    }
    cullPlatforms();
    ensureAhead();
  }
  while (trail.length && time - trail[0].t > 0.26) trail.shift();
  updateMood(dt);
  updateParticles(dt);
  updateGlows(dt);
  aim(dt);
  if (phase !== "lost") veil *= Math.exp(-5.5 * dt);
  landFlash = Math.max(0, landFlash - dt);
}

function overlay() {
  if (typeof document === "undefined") return null;
  return document.getElementById("cinder-canvas");
}

function clearOverlay() {
  const canvas = overlay();
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function worldTransform(ctx, w, h) {
  ctx.setTransform(w / 1000, 0, 0, h / 1000, w / 2, h / 2);
  ctx.translate(-camX, -camY);
}

function dot(ctx, px, py, radius, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(px, py, radius, 0, Math.PI * 2);
  ctx.fill();
}

function drawDots(ctx) {
  for (const p of platforms) {
    if (p.form === "gone" || p.form === "wait" ||
        !inView(p.minX, p.minY, p.maxX, p.maxY)) continue;
    const fade = p.form === "dots" ? smooth(clamp(p.formT / p.dotsDur, 0, 1)) : 1;
    const burn = burnProgress(p);
    const attached = burn >= EROSION_START ? new Set() : null;
    if (attached) visiblePieces(p, (s) => {
      attached.add(pointKey(s.x1, s.y1));
      attached.add(pointKey(s.x2, s.y2));
    });
    const limit = Math.max(1, Math.ceil(p.endpoints.length / 420));
    for (let i = 0; i < p.endpoints.length; i += limit) {
      const e = p.endpoints[i];
      if (attached && !attached.has(pointKey(e.x, e.y))) continue;
      const pulse = 0.85 + 0.15 * Math.sin(time * 3.5 + i * 2.3);
      const rgb = p.checkpoint ? GOLD : burn > 0 ? heatRgb(pointHeat(p, e.x, e.y)) : ICE;
      dot(ctx, e.x, e.y, 8.5 + pulse * 1.5, rgba(rgb, fade * 0.11));
      dot(ctx, e.x, e.y, 2.9 + pulse * 0.7, rgba(rgb, fade * pulse));
    }
  }
}

function drawMarkers(ctx) {
  for (const p of platforms) {
    if (!p.checkpoint || p.form === "gone" || p.form === "wait") continue;
    const mx = p.cx;
    const my = p.minY - 22;
    ctx.beginPath();
    ctx.moveTo(mx, my - 11);
    ctx.lineTo(mx + 8, my);
    ctx.lineTo(mx, my + 11);
    ctx.lineTo(mx - 8, my);
    ctx.closePath();
    ctx.fillStyle = "rgba(255, 211, 106, 0.95)";
    ctx.fill();
  }
  if (ring) {
    const age = time - ring.t;
    if (age > 0.8) ring = null;
    else {
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, 12 + age * 90, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 211, 106, ${1 - age / 0.8})`;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }
}

function drawGlows(ctx) {
  for (const g of glows) {
    // The heat trace fades with its supporting stroke if it has disintegrated.
    const p = findPlatform(g.copy);
    if (!p || p.form === "gone") continue;
    if (burnProgress(p) >= EROSION_START) {
      const midpointX = (g.x1 + g.x2) / 2;
      const midpointY = (g.y1 + g.y2) / 2;
      let attached = false;
      visiblePieces(p, (span) => {
        if (attached) return;
        const at = closestPoint(midpointX, midpointY, span);
        attached = Math.hypot(midpointX - at.x, midpointY - at.y) < 1;
      });
      if (!attached) continue;
    }
    const a = (g.life / g.max) ** 2;
    strokeSegment(ctx, g, g.thickness + 7, rgba(ORANGE, 0.18 * a));
    strokeSegment(ctx, g, g.thickness + 1.5, rgba(YELLOW, 0.75 * a));
  }
}

function drawParticles(ctx) {
  for (const p of particles) {
    const a = clamp(p.life / p.max, 0, 1);
    dot(ctx, p.x, p.y, p.size * (0.45 + a * 0.55), hexAlpha(p.color, a * 0.82));
  }
  for (const p of debris) {
    const a = clamp(p.life / 0.68, 0, 1);
    const length = p.length * (0.28 + 0.38 * a);
    const dx = Math.cos(p.angle) * length / 2;
    const dy = Math.sin(p.angle) * length / 2;
    strokeSegment(ctx, { x1: p.x - dx, y1: p.y - dy, x2: p.x + dx, y2: p.y + dy },
      Math.max(0.8, p.thickness * 0.5 * a), rgba(mix(RED, ORANGE, a), a * 0.65));
  }
}

function hexAlpha(color, a) {
  if (color.startsWith("rgba") || color.startsWith("rgb")) return color;
  const h = color.replace("#", "");
  const n = parseInt(h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${a})`;
}

function drawPlayer(ctx) {
  for (let i = 1; i < trail.length; i++) {
    const from = trail[i - 1];
    const to = trail[i];
    const a = clamp(1 - (time - to.t) / 0.26, 0, 1);
    const part = { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
    strokeSegment(ctx, part, 19 * a + 0.1, rgba(ORANGE, 0.11 * a));
    strokeSegment(ctx, part, 6 * a + 0.1, rgba(YELLOW, 0.34 * a));
  }
  const pulse = 0.92 + 0.08 * Math.sin(time * 8.3);
  const flash = landFlash / 0.22;
  const stretch = clamp(-vy / 3500, -0.09, 0.22);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1 + 0.23 * flash - stretch, 1 - 0.23 * flash + stretch);
  const reach = RADIUS * (2.36 + flash * 0.7) * pulse;
  const g = ctx.createRadialGradient(0, -1, 1, 0, 0, reach);
  g.addColorStop(0, "#fff9e9");
  g.addColorStop(0.23, "#fff4d6");
  g.addColorStop(0.37, "rgba(255,138,53,0.94)");
  g.addColorStop(0.67, "rgba(247,96,32,0.18)");
  g.addColorStop(1, "rgba(247,96,32,0)");
  dot(ctx, 0, 0, reach, g);
  dot(ctx, -1.5, -2.2, 4.5 * pulse, "#fffbed");
  ctx.restore();
  if (impact && time - impact.t < 0.29) {
    const u = (time - impact.t) / 0.29;
    ctx.beginPath();
    ctx.ellipse(impact.x, impact.y, 5 + 31 * u, 2 + 10 * u, 0, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(YELLOW, 0.55 * (1 - u) ** 2);
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
}

function drawHud(ctx, w, dpr) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const compact = w / dpr < 350;
  const metrics = [
    ["Score", score], ["Best", best], ["Max height", Math.round(maxElev)],
  ];
  if (checkpoint) metrics.push(["Checkpoint", checkpoint.id + 1]);
  const gap = compact ? 67 : 89;
  for (let i = 0; i < metrics.length; i++) {
    const [label, value] = metrics[i];
    const left = (compact ? 12 : 20) + gap * i;
    ctx.fillStyle = i === 3 ? "#fde68a" : "#a8c0d9";
    ctx.font = "500 10px ui-sans-serif, system-ui, sans-serif";
    ctx.letterSpacing = "0.11em";
    ctx.fillText(label.toUpperCase(), left, 17);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "500 21px ui-sans-serif, system-ui, sans-serif";
    ctx.letterSpacing = "0";
    ctx.fillText(String(value), left, 33);
  }
}

function messageAlpha(until) {
  const left = until - time;
  if (left <= 0) return 0;
  if (left > 0.45) return 1;
  return left / 0.45;
}

function drawCenterText(ctx, w, h, dpr, text, alpha, color, yFrac) {
  if (alpha <= 0) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "500 13px ui-sans-serif, system-ui, sans-serif";
  ctx.letterSpacing = "0.055em";
  ctx.fillStyle = color;
  ctx.fillText(text, w / dpr / 2, h * yFrac / dpr, w / dpr - 20);
  ctx.globalAlpha = 1;
  ctx.letterSpacing = "0";
  ctx.textAlign = "left";
}

function drawFall(ctx, w, h, dpr) {
  const alpha = smooth(clamp((lossAge - 0.24) / 0.35, 0, 1));
  if (!alpha) return;
  const cx = w / dpr / 2;
  const cy = h / dpr / 2;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const shade = ctx.createLinearGradient(0, cy - 112, 0, cy + 112);
  shade.addColorStop(0, "rgba(6,10,24,0)");
  shade.addColorStop(0.34, "rgba(6,10,24,0.7)");
  shade.addColorStop(0.66, "rgba(6,10,24,0.7)");
  shade.addColorStop(1, "rgba(6,10,24,0)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, cy - 112, w / dpr, 224);
  ctx.fillStyle = "#fff4d6";
  ctx.font = "500 34px ui-sans-serif, system-ui, sans-serif";
  ctx.fillText("You fell", cx, cy - 39);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "500 13px ui-sans-serif, system-ui, sans-serif";
  ctx.fillText(`Score ${score}   ·   Best ${best}   ·   Max height ${Math.round(maxElev)}`,
    cx, cy + 3, w / dpr - 20);
  ctx.fillStyle = checkpoint ? "#fde68a" : "#cbeafe";
  ctx.fillText(checkpoint ? `Space  Continue from checkpoint ${checkpoint.id + 1}` :
    "Space  New run", cx, cy + 41, w / dpr - 20);
  if (checkpoint) {
    ctx.fillStyle = "#bdcde0";
    ctx.fillText("R  New run", cx, cy + 65);
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = "left";
}

function draw(ctx, w, h, ts) {
  const dt = Math.min(Math.max((ts - lastTs) / 1000, 0), 0.05);
  lastTs = ts;
  tick(dt);
  const dpr = window.devicePixelRatio || 1;
  const replay = phase === "lost" && !checkpoint && lossAge >= 0.45;
  const layer = overlay();
  if (replay && layer) {
    if (layer.width !== w || layer.height !== h) {
      layer.width = w;
      layer.height = h;
    }
    ctx = layer.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
  } else {
    paintBackdrop(ctx, w, h, camX, camY);
    worldTransform(ctx, w, h);
    drawLines(ctx);
    drawDots(ctx);
    drawGlows(ctx);
    drawParticles(ctx);
    drawMarkers(ctx);
    if (phase === "reveal" || phase === "play") drawPlayer(ctx);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (veil > 0.015) {
    ctx.fillStyle = `rgba(4, 8, 20, ${veil})`;
    ctx.fillRect(0, 0, w, h);
  }
  if (phase === "reveal" || phase === "play") drawHud(ctx, w, dpr);
  if (phase === "play") {
    ctx.textAlign = "left";
    drawCenterText(ctx, w, h, dpr, "← →  Move   ·   ↑  Jump",
      messageAlpha(playHintUntil), "#d3e3f5", 0.15);
    drawCenterText(ctx, w, h, dpr, "Checkpoint reached",
      messageAlpha(cpTextUntil), "#fde68a", 0.22);
  }
  if (phase === "lost") drawFall(ctx, w, h, dpr);
  return !replay;
}

function ensureLoop() {
  clearOverlay();
  lastTs = performance.now();
  setScene(draw);
}

function debugState() {
  const round = (n) => Math.round(n);
  return {
    phase,
    score,
    best,
    elev: round(currentElev()),
    maxElev: round(maxElev),
    x: round(x),
    y: round(y),
    vx: round(vx),
    vy: round(vy),
    grounded,
    lastLanded,
    progressId,
    checkpoint: checkpoint ? checkpoint.id : null,
    seed,
    particles: particles.length,
    platforms: platforms.length,
    camX: round(camX),
    camY: round(camY),
    look: Math.round((0.5 + (x - camX) / 1000) * 100) / 100,
    copies: platforms.map((p) => ({
      id: p.id,
      cx: round(p.cx),
      cy: round(p.cy),
      form: p.form,
      u: Math.round(p.u * 100) / 100,
      burn: p.burnT < 0 ? null : Math.round((time - p.burnT) * 10) / 10,
      burnDur: Math.round(p.burnDur * 10) / 10,
      checkpoint: p.checkpoint,
      anchorX: round(standSpot(p).x),
      anchorY: round(standSpot(p).y),
      minX: round(p.minX),
      maxX: round(p.maxX),
      minY: round(p.minY),
      maxY: round(p.maxY),
    })),
  };
}

if (typeof window !== "undefined") {
  window.__cinder = { debugState };
}

export function setLevel(pathList) {
  prepareTemplate([...pathList]);
  hasLevel = true;
  endToIdle();
  holdDrawing();
  camX = 0;
  camY = 0;
  clearOverlay();
}

export function clearLevel() {
  hasLevel = false;
  endToIdle();
  phase = "off";
  template = null;
  dropHeldDrawing();
  camX = 0;
  camY = 0;
  clearOverlay();
}

export function testingReset(lines, nextSeed) {
  prepareTemplate(lines);
  hasLevel = true;
  beginRun((nextSeed ?? 1) >>> 0);
  return debugState();
}

export function testingTick(dt, control) {
  if (control && (phase === "play" || phase === "reveal")) {
    const c = control(debugState()) || {};
    setHorizontal(-1, !!c.left);
    setHorizontal(1, !!c.right);
    if (c.jump) upEdge = true;
  }
  tick(dt);
  return debugState();
}

export function testingPress(which) {
  if (which === "space") pressSpace();
  else if (which === "restart") pressRestart();
  return debugState();
}

export function testingPreview(lines, nextSeed, count) {
  prepareTemplate(lines);
  seed = (nextSeed ?? 1) >>> 0;
  layoutHistory = [];
  platforms = [];
  const first = makePlatform(0, 0, 0);
  platforms.push(first);
  recordPlacement(first);
  const rows = [rowOf(first, null)];
  let prev = first;
  for (let i = 1; i < count; i++) {
    const next = placeNext(prev);
    platforms.push(next);
    recordPlacement(next);
    rows.push(rowOf(next, prev));
    prev = next;
  }
  return rows;
}

function rowOf(p, prev) {
  return {
    id: p.id,
    cx: Math.round(p.cx),
    cy: Math.round(p.cy),
    rise: prev ? Math.round(prev.cy - p.cy) : 0,
    checkpoint: p.checkpoint,
    ok: prev ? reachable(prev, p.cx, p.cy) : true,
    crowd: prev ? heavyOverlap(prev, p.cx, p.cy) : false,
    burnDur: Math.round(p.burnDur * 100) / 100,
  };
}

export function testingCollision() {
  hasLevel = true;
  phase = "play";
  platforms = [
    {
      id: 0,
      cx: 100,
      cy: 0,
      segs: [
        { x1: 0, y1: 0, x2: 200, y2: 0, thickness: 6 },
        { x1: 120, y1: -90, x2: 120, y2: 40, thickness: 6 },
        { x1: 30, y1: -8, x2: 38, y2: -48, thickness: 5 },
      ],
      samples: [],
      endpoints: [],
      minX: 0,
      maxX: 200,
      minY: -90,
      maxY: 8000,
      checkpoint: false,
      form: "draw",
      u: 0.5,
      burnT: -1,
      burnDur: 8,
      contactX: 0,
      contactY: 0,
      emberAcc: 0,
    },
  ];
  lastPlaced = platforms[0];
  counted = new Set();
  score = 0;
  checkpoint = null;
  lastLanded = -1;
  x = 40;
  y = -80;
  vx = 0;
  vy = 0;
  grounded = false;
  coyote = 0;
  left = false;
  right = false;
  latestDirection = 0;
  upEdge = false;
  jumpBuf = 0;
  refreshSolids();
  // The line runs 0..200. At u = 0.5 only 0..100 exists, so x=40 lands and
  // x=150 does not.
  for (let i = 0; i < 90; i++) step(1 / 60);
  const onPartial = { grounded, y: Math.round(y), score, x: Math.round(x) };
  x = 150;
  y = -80;
  refreshSolids();
  vy = 0;
  vx = 0;
  grounded = false;
  for (let i = 0; i < 90; i++) step(1 / 60);
  const missed = { grounded, y: Math.round(y) };
  platforms[0].form = "solid";
  platforms[0].u = 1;
  x = 70;
  y = -40;
  refreshSolids();
  vy = 400;
  vx = 0;
  grounded = false;
  for (let i = 0; i < 40; i++) step(1 / 60);
  const landed = { grounded, y: Math.round(y), x: Math.round(x) };
  refreshSolids();
  right = true;
  left = false;
  for (let i = 0; i < 180; i++) step(1 / 60);
  const walled = { x: Math.round(x), y: Math.round(y), grounded };
  right = false;
  // A short steep stub should still offer a top.
  x = 36;
  y = -120;
  refreshSolids();
  vy = 0;
  vx = 0;
  grounded = false;
  for (let i = 0; i < 80; i++) step(1 / 60);
  const steep = { grounded, x: Math.round(x), y: Math.round(y) };
  return { onPartial, missed, landed, walled, steep };
}
