// battle-training-bot-starter-kit — annotated Armor controller template.
//
// A small, original controller you can actually read end to end. It is NOT the
// official starter and NOT a copy of the author's ranked bot (planet-forge);
// it is a teaching baseline that already does three things the official
// starter does not:
//
//   1. Flow-field movement. In hello() it runs a breadth-first search from
//      every objective over tiles the rules say a hull can enter
//      (rules.terrainSpeed[class] > 0), so units route around buildings,
//      water and rock instead of steering into them and fanning out.
//   2. Squad focus fire. Every gun aims at the same contact: the visible
//      enemy with the lowest hp fraction (ties broken by distance to the
//      squad centroid). Concentrated damage removes hulls; spread damage
//      just paints everyone yellow.
//   3. Range-band discipline. Tanks halt inside their gun's comfortable band
//      (halted = zero move dispersion in Season 3), scouts keep moving and
//      stay near the tanks instead of charging alone.
//
// Units of measure (from the controller API): positions are fixed-point
// tiles x 65536, angles are 0..4095 for a full turn (0 = east, clockwise),
// time is ticks at 20 Hz, and every number you send must be an integer.
//
// Try it locally with the official SDK before uploading:
//   curl -O https://api.battle.training/sdk/arena-sim.mjs
//   curl -O https://api.battle.training/sdk/local-test.mjs
//   node local-test.mjs controller-template.js --rules s3 --seeds 20
//
// Built as a sponsored integration via promotedby.ai; code and bot are real.
// Arena: https://battle.training — author's bot: https://battle.training/bots/planet-forge

const FP = 65536; // fixed-point scale: 1 tile = 65536
const FULL = 4096; // angle units per full turn

let rules = null;
let map = null;
let side = 0;
let fields = []; // one BFS distance field per objective, same order as hello objectives
let centre = [0, 0];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
const angleTo = (ax, ay, bx, by) =>
  Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1);
function angDiff(a, b) {
  const d = (b - a) & (FULL - 1);
  return d > FULL / 2 ? d - FULL : d;
}

// A tile is drivable when the rules give its terrain class a speed above 0.
// Never hard-code terrain classes: Season 3 added buildings (class 8), and
// the upload smoke test benches controllers that keep driving into them.
function passableTile(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  return (rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0) > 0;
}

// Breadth-first distance field from a goal point. Uniform cost keeps this
// tiny; swap in Dijkstra with terrain-speed weights when you want roads
// preferred over forest (that is the first upgrade most bots make).
function makeField(gx, gy) {
  const W = map.width, H = map.height;
  const d = new Int32Array(W * H).fill(-1);
  let sx = clamp(Math.floor(gx / FP), 0, W - 1);
  let sy = clamp(Math.floor(gy / FP), 0, H - 1);
  if (!passableTile(sx, sy)) {
    // Goal sits on an impassable tile (e.g. a plaza marker): spiral out to
    // the nearest drivable tile and seed the search there.
    outer: for (let r = 1; r < 10; r++)
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++)
          if (passableTile(sx + dx, sy + dy)) { sx += dx; sy += dy; break outer; }
  }
  const queue = [sy * W + sx];
  d[sy * W + sx] = 0;
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    const x = i % W, y = (i / W) | 0;
    const step = d[i] + 1;
    if (x > 0 && d[i - 1] < 0 && passableTile(x - 1, y)) { d[i - 1] = step; queue.push(i - 1); }
    if (x < W - 1 && d[i + 1] < 0 && passableTile(x + 1, y)) { d[i + 1] = step; queue.push(i + 1); }
    if (y > 0 && d[i - W] < 0 && passableTile(x, y - 1)) { d[i - W] = step; queue.push(i - W); }
    if (y < H - 1 && d[i + W] < 0 && passableTile(x, y + 1)) { d[i + W] = step; queue.push(i + W); }
  }
  return d;
}

// Steer downhill on a flow field: look at the 8 neighbouring tiles, pick
// the one with the lowest field value, and head for its centre. Returns a
// heading in angle units, or null when already at the goal / unreachable.
function fieldHeading(field, x, y) {
  const W = map.width;
  const tx = clamp(Math.floor(x / FP), 0, W - 1);
  const ty = clamp(Math.floor(y / FP), 0, map.height - 1);
  const here = field[ty * W + tx];
  if (here <= 0) return null; // at goal (0) or unreachable (-1)
  let best = here, bx = tx, by = ty;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = tx + dx, ny = ty + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= map.height) continue;
      const v = field[ny * W + nx];
      if (v >= 0 && v < best) { best = v; bx = nx; by = ny; }
    }
  if (bx === tx && by === ty) return null;
  return angleTo(x, y, bx * FP + FP / 2, by * FP + FP / 2);
}

// Which objective should this unit work on? Scouts take the nearest flank,
// tanks take the heaviest objective we do not already hold. The centre
// objective only scores after rules.centreOpensAt, so before that everyone
// plays the flanks. Objective state comes fresh each tick; the fields were
// built once in hello() in the same order.
function pickField(o, u) {
  let best = -1, bestScore = -Infinity;
  for (let i = 0; i < o.objectives.length; i++) {
    const ob = o.objectives[i];
    if (ob.owner === side && ob.state === "held") continue;
    const locked = ob.weight >= 3 && o.tick < (rules.centreOpensAt ?? 0);
    if (locked && u.kind !== "scout") continue;
    const d = fields[i] ? fields[i][clamp(Math.floor(u.y / FP), 0, map.height - 1) * map.width + clamp(Math.floor(u.x / FP), 0, map.width - 1)] : -1;
    if (d < 0) continue; // unreachable from here
    const score = u.kind === "scout" ? -d : ob.weight * 1000 - d;
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return best;
}

globalThis.controller = {
  // Draft two main battle tanks and two scouts (12 points) when the rules
  // offer a draft. Scouts spot and take flanks; tanks do the killing.
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ["mbt", "mbt", "scout", "scout"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every((k) => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    rules = h.rules;
    map = h.map;
    side = h.side;
    centre = [Math.floor(map.width / 2) * FP + FP / 2, Math.floor(map.height / 2) * FP + FP / 2];
    fields = (h.objectives || []).map((ob) => makeField(ob.x, ob.y));
  },

  tick(o) {
    const alive = o.units.filter((u) => u.alive);
    // Squad centroid, used to break focus-fire ties toward the main fight.
    let cx = 0, cy = 0;
    for (const u of alive) { cx += u.x; cy += u.y; }
    if (alive.length) { cx /= alive.length; cy /= alive.length; }

    // Focus target: weakest visible enemy first. hpFrac is 0..65536.
    let focus = null, focusKey = Infinity;
    for (const c of o.contacts) {
      const key = c.hpFrac * 4 + dist(cx, cy, c.x, c.y) / FP;
      if (key < focusKey) { focusKey = key; focus = c; }
    }

    const orders = [];
    for (const u of alive) {
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const gun = spec.gun;
      const focusDist = focus ? dist(u.x, u.y, focus.x, focus.y) : Infinity;

      // --- movement -----------------------------------------------------
      // Tanks: close to 70% of gun range, then halt (zero dispersion).
      // Scouts: keep rolling toward their objective; never duel alone.
      let heading = null;
      let throttle = FP;
      const inBand = focus && gun.mode === "direct" && focusDist <= gun.maxRange * 0.8 && focusDist >= (gun.minRange || 0);
      if (u.kind !== "scout" && inBand) {
        heading = null; // halt and shoot
        throttle = 0;
        // Face the focus target while halted: front armor is the thickest,
        // and a steady hull keeps move dispersion at zero.
        const diff = angDiff(u.heading, angleTo(u.x, u.y, focus.x, focus.y));
        order.steer = clamp(Math.round((diff / spec.turnRate) * FP), -FP, FP);
      } else if (o.canMove) {
        const fi = pickField(o, u);
        if (fi >= 0) heading = fieldHeading(fields[fi], u.x, u.y);
        if (heading === null && focus && u.kind !== "scout") {
          // No objective reachable: advance on the focus target instead.
          heading = angleTo(u.x, u.y, focus.x, focus.y);
        }
        if (heading === null && !focus) heading = angleTo(u.x, u.y, centre[0], centre[1]);
      }
      if (heading !== null && o.canMove) {
        const diff = angDiff(u.heading, heading);
        order.steer = clamp(Math.round((diff / spec.turnRate) * FP), -FP, FP);
        order.throttle = Math.abs(diff) > 512 ? Math.round(FP * 0.25) : throttle;
        if (u.blocked) { order.throttle = -FP; order.steer = FP; } // back out and turn
      } else if (throttle === 0) {
        order.throttle = 0;
      }

      // --- weapons ------------------------------------------------------
      if (focus) {
        if (gun.mode === "direct") {
          order.aimAt = [Math.round(focus.x), Math.round(focus.y)];
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, focus.x, focus.y))) <= gun.aimTolerance;
          if (u.reload === 0 && aimed && focusDist <= gun.maxRange && focusDist >= (gun.minRange || 0)) {
            order.fire = true;
          }
        } else if (gun.mode === "indirect") {
          if (u.reload === 0 && focusDist >= gun.minRange && focusDist <= gun.maxRange) {
            order.fire = [Math.round(focus.x), Math.round(focus.y)];
          }
        } else if (spec.secondary && u.reload2 === 0 && focusDist <= spec.secondary.maxRange) {
          order.fire = true; // secondary MG (also anti-air)
        }
      }
      orders.push(order);
    }
    return { units: orders };
  },
};
