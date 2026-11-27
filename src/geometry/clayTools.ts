// Free-form sculpting: what a touch does to the clay. Pure TS, no Three.js.
//
// Contacts live on the plane through the spin axis that faces the camera (x = distance from
// the axis, signed; y = height), because a webcam can't see depth. The tools act in the
// clay's own rotating frame: a finger held still against a spinning form sweeps a full ring
// over one turn, and against a stopped form it shapes one spot.
//
//   push   an extended fingertip: the clay in front of it moves away, like real clay. A thin
//          wall bends in as a whole instead of being cut; what a solid lump can't absorb
//          bulges up around the dent. Never cuts holes.
//   scoop  a curled hand: the clay inside it is removed, but never so close to the other
//          side that the wall would end up thinner than the minimum
//   grab   a pinch: the clay near it follows it, a little at a time
//   palm   an open hand: a big, soft push that also smooths
//
// Changes are gentle: one pass of the wheel moves the surface part of the way, and repeated
// passes build it up. A contact first seen inside the clay, one that is far inside it, or one
// moving fast (a hand passing in front of the form) does nothing.

import { ISO, commitDense, denseView, densityAt, fixBed, gridI, gridJ, gridK, type Clay, type DenseClay, type SampleBox } from './clay';

export type ToolKind = 'push' | 'scoop' | 'grab' | 'palm';

export type ClayContact = {
  /** stable across frames, e.g. "left-8", "right-pinch", "mouse" */
  id: string;
  kind: ToolKind;
  /** axis plane, mm */
  x: number;
  y: number;
  /** radius override, mm */
  radiusMm?: number;
  /** acts from the first frame even if it starts inside the clay (the mouse) */
  trusted?: boolean;
};

export type ClayParams = {
  /** per second: how fast the clay gives way to a touch (a push closes this fraction of the
   *  gap to the finger per second, exponentially; at most MAX_PUSH_MM_S). A pinch's clay
   *  follows it at up to 4 x strength mm per second. */
  strength: number;
  /** radius of a pushing fingertip, mm */
  fingerMm: number;
  /** radius of a scooping (curled) finger, mm */
  scoopMm: number;
  /** radius of the open palm, mm */
  palmMm: number;
  /** radius of clay a pinch carries with it, mm */
  grabMm: number;
  /** 0..1: how much of the clay a push displaces comes back up as a bulge around it. While
   *  throwing (wheel spinning) all of it rises, unless this is 0. */
  volume: number;
  /** per second: smoothing where a finger pushes */
  smooth: number;
  /** thinnest wall a scoop leaves, mm (default two cells, the least the grid holds well) */
  wallMinMm?: number;
};

export type ContactState = 'idle' | 'free' | 'grab';
type Memory = {
  state: ContactState; kind: ToolKind; seenMs: number; x: number; y: number;
  /** a pinch: where the clay it holds has got to (it follows the pinch at a limited speed) */
  ax: number; ay: number;
  /** a push: the direction it pressed in when it first touched, on the axis plane (out from
   *  the axis, up). A finger that has gone through a thin wall would find the clay behind it
   *  and push the wall back the other way: it must not. */
  dir: [number, number] | null;
  /** a push: where it first touched, on the axis plane (mm), to measure how deep it has
   *  pressed since (null with dir) */
  touchAt: [number, number] | null;
  /** it changed the clay in the previous frame */
  touching: boolean;
  /** when it moved to where it is now, ms. Hand contacts move only when a tracking sample
   *  arrives, so its speed is measured over the time between samples, not one frame. */
  movedMs: number;
  /** it moved fast (passing by) and counts as passing until then, ms: for as long as the move
   *  took, so a hand sweeping past at a low tracking rate stays passing between samples */
  passUntilMs: number;
};
export type ClayMemory = Map<string, Memory>;

/** A contact unseen this long starts fresh, ms. Bridges short tracking dropouts. */
export const CLAY_FORGET_MS = 250;
const MAX_SUBSTEPS = 16;
/** A contact whose center arrives deeper inside the clay than its own radius (but at least 6
 *  and at most 10 mm) is not touching it: it is a hand in front of the form. It does nothing
 *  until it has been outside again. A finger that is already pushing may go twice as deep
 *  before it counts as gone through (the clay gives way slower than a hand can press). */
export const maxInsideMm = (r: number) => Math.min(10, Math.max(6, r));
/** A contact moving faster than this (mm/s) is passing by, not shaping: it skips the frame. */
export const PASSING_MM_S = 200;
/** How far past a pushing fingertip the clay is moved, mm: the pad of the finger. The tip is
 *  where the clay ends, as with real clay, not a sphere of finger size around it. */
export const PUSH_REACH_MM = 1.5;
/** A finger that is already pushing may be this far inside the surface before it counts as
 *  gone through (a hand in front of the form): the clay is still catching up with it. */
export const TOUCHING_DEEP_MM = 25;
/** The fastest the clay moves under a push, mm/s: fast enough to keep up with a hand pressing
 *  in, slow enough that one wild tracking sample can't gouge the form. */
export const MAX_PUSH_MM_S = 150;
/** An open palm gives at this fraction of the strength: it pushes over its whole radius (no
 *  fingertip to end at), so at full strength it would bulldoze a dent ahead of the hand. */
export const PALM_RATE = 1 / 3;
/** Above this spin (rad/s, about 10 rpm) the wheel is throwing: a push shapes the whole ring at
 *  once, as on a real wheel turning fast under a slow hand, and the clay it displaces rises
 *  (squeezing cones the form up; pushing a wall in lifts the rim). Slower, a touch sweeps
 *  the arc the clay turns through; stopped, it shapes one spot. */
export const THROW_MIN_RAD_S = 1;
/** How far out from a downward press the displaced clay rises, as a rim around it, mm. */
const RIM_REACH_MM = 30;
/** How deep behind a pushed surface the clay moves as a whole (so a wall bends instead of
 *  thinning), and over how much more the motion fades out, mm. */
const PUSH_DEPTH_MM = 10;
const PUSH_FADE_MM = 10;

export type SculptFrame = {
  changed: boolean;
  /** the samples that changed this frame, or null */
  dirty: SampleBox | null;
  /** the bricks of the clay that changed this frame (indices into clay.bricks) */
  bricks: number[];
  /** each contact's state after this frame */
  states: Map<string, ContactState>;
  /** ids of the contacts that changed the clay this frame */
  acting: Set<string>;
  /** clay removed (+) or added (-) this frame, mm^3 */
  removedMm3: number;
  /** a squash in progress: the form as it should be shown, scaled about the axis and the bed
   *  (the clay itself is resampled once, when the hands let go). null otherwise. */
  squash: SquashScale | null;
  /** a squash ended this frame and the whole clay was resampled by this much */
  baked: SquashScale | null;
};

/** A squash as a scaling of the form: `y` along the axis from the bed, `xz` out from the axis. */
export type SquashScale = { y: number; xz: number };

export type SculptOptions = {
  dt: number;
  nowMs: number;
  /** spin angle now and at the previous frame, radians (Three.js rotation.y of the form) */
  angle: number;
  prevAngle: number;
  params: ClayParams;
  /** called once, just before the first sample changes (take the undo snapshot here) */
  beforeChange?: () => void;
};

/** One frame of sculpting. Changes `clay` in place. */
export function sculpt(target: Clay, contacts: ClayContact[], memory: ClayMemory, opts: SculptOptions): SculptFrame {
  const { dt, nowMs, angle, params } = opts;
  const frame: SculptFrame = { changed: false, dirty: null, bricks: [], states: new Map(), acting: new Set(), removedMm3: 0, squash: null, baked: null };
  // the tools work on the dense copy; what they change goes back into the bricks at the end
  const clay = denseView(target);
  const ed = new Editor(clay, frame, opts.beforeChange);
  // shortest way round from the previous angle
  const turn = ((((angle - opts.prevAngle + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  const cos = Math.cos(angle), sin = Math.sin(angle);

  const wallMin = params.wallMinMm ?? 2 * clay.cell;
  const throwing = dt > 0 && Math.abs(turn) / dt > THROW_MIN_RAD_S;
  /** clay displaced while throwing, put back on the up-facing surface after all contacts */
  const rise = { yMin: Infinity, rhoMin: Infinity, rhoMax: 0, density: 0 };
  /** throwing: this frame's ring pushes, done together in one pass after all contacts */
  const rings: RingOp[] = [];
  for (const c of contacts) {
    const m = memory.get(c.id);
    // a finger that curls or straightens (push <-> scoop) is still the same touch; a pinch is not
    const same = !!m && (m.kind === c.kind || (m.kind !== 'grab' && c.kind !== 'grab'));
    const prev = m && same && nowMs - m.seenMs <= CLAY_FORGET_MS ? m : null;
    const lx = c.x * cos, lz = c.x * sin; // the contact in the clay's frame
    const r = c.radiusMm ?? (c.kind === 'scoop' ? params.scoopMm : c.kind === 'palm' ? params.palmMm : c.kind === 'grab' ? params.grabMm : params.fingerMm);
    // speed over the time since the previous position: a contact that holds between tracking
    // samples and then jumps has moved at jump / sample interval, not jump / frame
    const moved = !!prev && (c.x !== prev.x || c.y !== prev.y);
    let passUntilMs = prev?.passUntilMs ?? -Infinity;
    if (prev && moved) {
      const took = Math.max(dt * 1000, nowMs - prev.movedMs);
      passUntilMs = Math.hypot(c.x - prev.x, c.y - prev.y) / (took / 1000) > PASSING_MM_S ? nowMs + took : -Infinity;
    }
    const passing = nowMs < passUntilMs;
    const movedMs = !prev || moved ? nowMs : prev.movedMs;
    let state: ContactState;
    let ax = c.x, ay = c.y;
    let dir = prev?.dir ?? null;
    let touchAt = prev?.touchAt ?? null;
    let touching = prev?.touching ?? false;
    if (c.kind === 'grab') {
      // a pinch grabs if it starts on or near clay; otherwise it waits until it is released
      state = prev ? prev.state : ed.anyClayNear(lx, c.y, lz, r) ? 'grab' : 'idle';
      if (prev) { ax = prev.ax; ay = prev.ay; }
    } else {
      const deepAt = prev?.touching ? Math.max(TOUCHING_DEEP_MM, maxInsideMm(r)) : maxInsideMm(r);
      const lr = Math.hypot(lx, lz) || 1;
      const p = probe(clay, lx, c.y, lz, r, deepAt, dir ? [(dir[0] * lx) / lr, dir[1], (dir[0] * lz) / lr] : undefined);
      if (p.sd === null && !p.inside) { dir = null; touchAt = null; touching = false; } // clear of the clay: the next touch may come from anywhere
      if (p.deep) touching = false;
      const wasFree = prev?.state === 'free';
      // free: it has been clear of the clay (not inside it, and not within its own radius of
      // the surface) since it appeared, or is the mouse; and it is not deep inside it now.
      // A hand that appears over the form, fingertips on the outline, does nothing yet.
      const clear = !p.inside && p.sd === null;
      state = p.deep ? 'idle' : wasFree || c.trusted || clear ? 'free' : 'idle';
    }
    frame.states.set(c.id, state);
    const mem: Memory = { state, kind: c.kind, seenMs: nowMs, x: c.x, y: c.y, ax, ay, dir, touchAt, touching, movedMs, passUntilMs };
    memory.set(c.id, mem);
    if (state === 'idle' || dt <= 0 || passing) continue;

    const before = ed.writes;
    if (state === 'grab') {
      if (!prev) continue;
      // the held clay follows the pinch, at most 4 x strength mm per second
      let dx = c.x - ax, dy = c.y - ay;
      const len = Math.hypot(dx, dy), max = 4 * params.strength * dt;
      if (len < 1e-3) continue;
      if (len > max) { dx *= max / len; dy *= max / len; }
      // the anchor is on the axis plane at the angle the clay is at now
      ed.drag(ax * cos, ay, ax * sin, r, dx * cos, dy, dx * sin);
      mem.ax = ax + dx;
      mem.ay = ay + dy;
    } else if (throwing && c.kind !== 'scoop') {
      // throwing: the whole ring at this height answers at once
      const rr = Math.hypot(lx, lz) || 1;
      const fixed: [number, number, number] | undefined = mem.dir
        ? [(mem.dir[0] * lx) / rr, mem.dir[1], (mem.dir[0] * lz) / rr] : undefined;
      const p = probe(clay, lx, c.y, lz, r, prev?.touching ? Math.max(TOUCHING_DEEP_MM, maxInsideMm(r)) : maxInsideMm(r), fixed);
      const reach = c.kind === 'push' && c.radiusMm === undefined ? PUSH_REACH_MM : r;
      if (p.sd !== null && !p.deep && reach - p.sd > 0) {
        if (!mem.dir) { mem.dir = [(p.n[0] * lx + p.n[2] * lz) / rr, p.n[1]]; mem.touchAt = [c.x, c.y]; }
        const pen = reach - p.sd;
        const k = c.kind === 'palm' ? params.strength * PALM_RATE : params.strength;
        const move = Math.min(pen * (1 - Math.exp(-k * dt)), MAX_PUSH_MM_S * dt);
        const nl = Math.hypot(mem.dir[0], mem.dir[1]) || 1;
        const nr = mem.dir[0] / nl, ny = mem.dir[1] / nl;
        const base = c.kind === 'palm' ? r * 1.2 : r * 1.6;
        const sx0 = lx + p.n[0] * p.sd, sy0 = c.y + p.n[1] * p.sd, sz0 = lz + p.n[2] * p.sd;
        const thin = clayThickness(clay, sx0, sy0, sz0, p.n, THIN_WALL_MM) < THIN_WALL_MM;
        const lateral = thin ? Math.max(base, 3 * (pressedMm(c, mem) + reach)) : base;
        // the clay goes up. Squeezed in from the side: the clay inside the ring rises, onto
        // the top of the form above the press. Pressed down from above (opening,
        // flattening): onto the surface around the press, which rises into a rim.
        const down = ny < -0.7, rc = Math.abs(c.x);
        rings.push({
          id: c.id, mem, rc, yc: c.y, nr, ny, sd: p.sd, move, lateral,
          smoothR: r + 2 * clay.cell, smooth: 1 - Math.exp(-params.smooth * (c.kind === 'palm' ? 3 : 1) * dt),
          sharpR: r * 2.2 + PUSH_DEPTH_MM,
          yMin: down ? c.y - lateral : c.y + lateral * 0.6,
          rhoMin: down ? rc + lateral : 0,
          rhoMax: down ? rc + lateral + RIM_REACH_MM : rc + lateral,
        });
      }
    } else {
      // sweep the arc the clay turned through under the finger, so a fast wheel leaves no gaps
      const steps = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil((Math.abs(c.x) * Math.abs(turn)) / (r / 2))));
      const sub = dt / steps;
      for (let s = 1; s <= steps; s++) {
        const a = angle - turn * (1 - s / steps);
        const px = c.x * Math.cos(a), pz = c.x * Math.sin(a);
        // once a finger touches, it keeps pushing the way it first pressed: inside a thin wall
        // the density can't tell which side it came from
        const rr = Math.hypot(px, pz) || 1;
        const fixed: [number, number, number] | undefined = mem.dir
          ? [(mem.dir[0] * px) / rr, mem.dir[1], (mem.dir[0] * pz) / rr] : undefined;
        const p = probe(clay, px, c.y, pz, r, prev?.touching ? Math.max(TOUCHING_DEEP_MM, maxInsideMm(r)) : maxInsideMm(r), fixed);
        if (p.sd === null || p.deep) continue;
        // how far the finger reaches past the surface: a fingertip (or the mouse) just past its
        // tip; a palm, or a contact given a radius, over its whole radius
        const reach = c.kind === 'push' && c.radiusMm === undefined ? PUSH_REACH_MM : r;
        const pen = reach - p.sd;
        if (pen <= 0) continue;
        // the push direction on the axis plane: out from the axis (radial) and up
        if (!mem.dir) { mem.dir = [(p.n[0] * px + p.n[2] * pz) / rr, p.n[1]]; mem.touchAt = [c.x, c.y]; }
        if (c.kind === 'scoop') {
          ed.carve(px, c.y, pz, r, 1 - Math.exp(-params.strength * sub), p.n, wallMin);
        } else {
          const k = c.kind === 'palm' ? params.strength * PALM_RATE : params.strength;
          const move = Math.min(pen * (1 - Math.exp(-k * sub)), MAX_PUSH_MM_S * sub);
          // pressing deep into a thin wall spreads the push wider, so the dent's sides stay
          // under about 30 degrees and the wall bends as a whole instead of stretching into a
          // finger-shaped pocket and tearing. Solid clay takes a finger-sized dent.
          const base = c.kind === 'palm' ? r * 1.2 : r * 1.6;
          const sx0 = px + p.n[0] * p.sd, sy0 = c.y + p.n[1] * p.sd, sz0 = pz + p.n[2] * p.sd;
          const thin = clayThickness(clay, sx0, sy0, sz0, p.n, THIN_WALL_MM) < THIN_WALL_MM;
          const lateral = thin ? Math.max(base, 3 * (pressedMm(c, mem) + reach)) : base;
          const lost = ed.push(px, c.y, pz, p.n, p.sd, move, lateral);
          // what the clay could not absorb comes back up as a bulge around the dent
          if (params.volume > 0 && lost > 0) {
            const sx = px + p.n[0] * p.sd, sy2 = c.y + p.n[1] * p.sd, sz2 = pz + p.n[2] * p.sd;
            ed.deposit(sx, sy2, sz2, r * 1.2, lost * params.volume);
          }
        }
      }
      const s = 1 - Math.exp(-params.smooth * (c.kind === 'palm' ? 3 : 1) * dt);
      if (c.kind !== 'scoop' && s > 0 && ed.writes > before) ed.smooth(lx, c.y, lz, r + 2 * clay.cell, s);
    }
    if (ed.writes > before) {
      frame.acting.add(c.id);
      mem.touching = true;
      // moving clay (push, palm, pinch) resamples it, which blurs; a scoop only removes clay
      if (c.kind !== 'scoop') ed.sharpen(lx, c.y, lz, r * 2.2 + PUSH_DEPTH_MM);
    }
  }
  if (rings.length) {
    // all of this frame's throwing pushes in one pass (a hand on the wheel is up to six
    // contacts; one pass each cost ~95 ms on the frame two hands arrived)
    const removed0 = ed.removed, writes0 = ed.writes;
    ed.ringPushes(mergeRings(rings));
    if (ed.writes > writes0) for (const op of rings) { frame.acting.add(op.id); op.mem.touching = true; }
    // what they displaced, net of smoothing and sharpening, rises: on the wheel none of it is
    // lost, the form gets taller
    const lostNet = ed.removed - removed0;
    if (params.volume > 0 && lostNet > 0) {
      for (const op of rings) {
        rise.yMin = Math.min(rise.yMin, op.yMin);
        rise.rhoMin = Math.min(rise.rhoMin, op.rhoMin);
        rise.rhoMax = Math.max(rise.rhoMax, op.rhoMax);
      }
      rise.density += lostNet;
    }
  }
  if (rise.density > 0) ed.raise(rise.yMin, rise.rhoMin, rise.rhoMax, rise.density);
  const d = frame.dirty;
  if (d && d.j0 === 0) fixBed(clay, d.i0 - 1, d.i1 + 1, d.k0 - 1, d.k1 + 1);
  if (d) frame.bricks = commitDense(target, { i0: d.i0 - 1, j0: d.j0, k0: d.k0 - 1, i1: d.i1 + 1, j1: d.j1, k1: d.k1 + 1 });
  for (const [id, m] of memory) if (nowMs - m.seenMs > CLAY_FORGET_MS) memory.delete(id);
  frame.removedMm3 = (ed.removed / 255) * clay.cell ** 3;
  return frame;
}

/** Clay this thin behind a pushed surface is a wall, which must bend rather than be poked, mm. */
const THIN_WALL_MM = 8;

/** How much clay there is behind a surface point along n, mm, up to `max`. */
function clayThickness(c: DenseClay, x: number, y: number, z: number, n: [number, number, number], max: number): number {
  const step = c.cell / 2;
  for (let t = step; t <= max; t += step) {
    if (densityAt(c, x + n[0] * t, y + n[1] * t, z + n[2] * t) <= ISO) return t;
  }
  return max;
}

/** How far a push has pressed in along its direction since it first touched, mm (>= 0). */
function pressedMm(c: ClayContact, m: Memory): number {
  if (!m.dir || !m.touchAt) return 0;
  const out = Math.sign(c.x) || 1; // the radial direction on the axis plane
  const d = (c.x - m.touchAt[0]) * out * m.dir[0] + (c.y - m.touchAt[1]) * m.dir[1];
  return Math.max(0, d);
}

/** One throwing push (sculpt() collects them and applies them together). */
type RingOp = {
  id: string; mem: Memory;
  /** the contact's distance from the axis and height, mm; the push direction on the axis
   *  plane (out, up), unit; its distance to the surface and how far it moves the clay */
  rc: number; yc: number; nr: number; ny: number; sd: number; move: number; lateral: number;
  /** smoothing (radius, amount) and sharpening radius around the ring */
  smoothR: number; smooth: number; sharpR: number;
  /** where the clay it displaces rises to */
  yMin: number; rhoMin: number; rhoMax: number;
};

/** Throwing pushes on the same ring do the same thing (two hands on opposite sides at one
 *  height), and an open hand's fingertips overlap on it: pushes in about the same direction
 *  on nearby rings become one push spanning them, like a flat hand or a rib. */
function mergeRings(ops: RingOp[]): RingOp[] {
  const out: RingOp[] = [];
  for (const op of ops) {
    const m = out.find(o => o.nr * op.nr + o.ny * op.ny > 0.8
      && Math.abs(o.rc - op.rc) < Math.min(o.lateral, op.lateral) / 2
      && Math.abs(o.yc - op.yc) < Math.max(o.lateral, op.lateral));
    if (!m) { out.push({ ...op }); continue; }
    // the push along their (shared) direction moves the furthest of them; across it, it spans both
    const lo = Math.min(m.yc - m.lateral, op.yc - op.lateral), hi = Math.max(m.yc + m.lateral, op.yc + op.lateral);
    if (op.move > m.move) { m.move = op.move; m.sd = op.sd; m.rc = op.rc; }
    m.yc = (lo + hi) / 2;
    m.lateral = (hi - lo) / 2;
    m.smooth = Math.max(m.smooth, op.smooth);
  }
  return out;
}

type Probe = {
  /** the contact's center is inside the clay */
  inside: boolean;
  /** so far inside that it can't be touching the surface (a hand in front of the form) */
  deep: boolean;
  /** direction into the clay (unit) */
  n: [number, number, number];
  /** distance from the contact's center to the surface along n, mm: + outside, - inside.
   *  null when there is no clay within reach. */
  sd: number | null;
};

/** Where the clay is relative to a contact of radius r at (x, y, z), clay frame. */
function probe(c: DenseClay, x: number, y: number, z: number, r: number, maxInside: number, fixed?: [number, number, number]): Probe {
  const d0 = densityAt(c, x, y, z);
  if (fixed) return march(c, x, y, z, r, maxInside, fixed, d0);
  // into the clay: the density gradient at about the finger's size
  const h = Math.max(c.cell, r / 2);
  let gx = densityAt(c, x + h, y, z) - densityAt(c, x - h, y, z);
  let gy = densityAt(c, x, y + h, z) - densityAt(c, x, y - h, z);
  let gz = densityAt(c, x, y, z + h) - densityAt(c, x, y, z - h);
  let len = Math.hypot(gx, gy, gz);
  if (len < 4) {
    // flat density all round (deep inside, or far away): assume the touch comes from the side
    const rr = Math.hypot(x, z);
    if (rr > 1e-6) { gx = -x; gy = 0; gz = -z; len = rr; } else { gx = 0; gy = -1; gz = 0; len = 1; }
  }
  return march(c, x, y, z, r, maxInside, [gx / len, gy / len, gz / len], d0);
}

/** Distance from a contact to the surface along n (into the clay). */
function march(c: DenseClay, x: number, y: number, z: number, r: number, maxInside: number, n: [number, number, number], d0: number): Probe {
  const inside = d0 > ISO;
  const step = c.cell / 4;
  const at = (t: number) => densityAt(c, x + n[0] * t, y + n[1] * t, z + n[2] * t);
  if (!inside) {
    // march into the clay until the surface
    let prev = d0;
    for (let t = step; t <= r + c.cell; t += step) {
      const d = at(t);
      if (d > ISO) return { inside, deep: false, n, sd: t - step + (step * (ISO - prev)) / (d - prev) };
      prev = d;
    }
    return { inside, deep: false, n, sd: null };
  }
  // inside: march back out of the clay
  let prev = d0;
  for (let t = step; t <= maxInside; t += step) {
    const d = at(-t);
    if (d <= ISO) return { inside, deep: false, n, sd: -(t - step + (step * (prev - ISO)) / (prev - d)) };
    prev = d;
  }
  return { inside, deep: true, n, sd: null };
}

let scratch = new Uint8Array(0);
/** columns of a ring (annulus()): grid i, k and distance from the axis */
let colI = new Int32Array(0), colK = new Int32Array(0), colRho = new Float64Array(0);
/** raise(): the top surface samples found, as column * (ny + 1) + j */
let skin = new Int32Array(0);
/** ringPushes(): per-sample move out and up (mm), smoothing, and the samples that moved */
let dispR = new Float32Array(0), dispY = new Float32Array(0), dispS = new Float32Array(0), moved = new Int32Array(0);
let movedI = new Int16Array(0), movedJ = new Int16Array(0), movedK = new Int16Array(0);

/** The operations on the grid. Never writes the outermost samples (they stay air, which keeps
 *  the surface closed) and tracks what changed. */
class Editor {
  writes = 0;
  /** density removed minus density added, summed over samples */
  removed = 0;
  private readonly D: Uint8Array;
  private readonly sy: number;
  private readonly sz: number;

  constructor(private readonly clay: DenseClay, private readonly frame: SculptFrame, private readonly beforeChange?: () => void) {
    this.D = clay.data;
    this.sy = clay.nx;
    this.sz = clay.nx * clay.ny;
  }

  private set(i: number, j: number, k: number, value: number): void {
    const o = i + this.sy * j + this.sz * k, old = this.D[o];
    const v = value < 0 ? 0 : value > 255 ? 255 : value;
    if (v === old) return;
    if (!this.frame.changed) { this.beforeChange?.(); this.frame.changed = true; }
    this.D[o] = v;
    this.removed += old - v;
    this.writes++;
    const jlo = j === 1 ? 0 : j; // the layer under the bed is redone with it (fixBed)
    const d = this.frame.dirty;
    if (!d) this.frame.dirty = { i0: i, j0: jlo, k0: k, i1: i, j1: j, k1: k };
    else {
      if (i < d.i0) d.i0 = i; if (i > d.i1) d.i1 = i;
      if (jlo < d.j0) d.j0 = jlo; if (j > d.j1) d.j1 = j;
      if (k < d.k0) d.k0 = k; if (k > d.k1) d.k1 = k;
    }
  }

  /** the writable samples within `reach` mm of a point: [i0, i1, j0, j1, k0, k1] inclusive */
  private box(x: number, y: number, z: number, reach: number): [number, number, number, number, number, number] {
    const c = this.clay, g = reach / c.cell;
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    return [
      Math.max(1, Math.floor(fi - g)), Math.min(c.nx - 2, Math.ceil(fi + g)),
      Math.max(1, Math.floor(fj - g)), Math.min(c.ny - 2, Math.ceil(fj + g)),
      Math.max(1, Math.floor(fk - g)), Math.min(c.nz - 2, Math.ceil(fk + g)),
    ];
  }

  /** distance in mm from sample (i, j, k) to a point given in grid coordinates */
  private dist(i: number, j: number, k: number, fi: number, fj: number, fk: number): number {
    const a = i - fi, b = j - fj, c = k - fk;
    return Math.sqrt(a * a + b * b + c * c) * this.clay.cell; // not Math.hypot: this runs per sample
  }

  anyClayNear(x: number, y: number, z: number, reach: number): boolean {
    const c = this.clay, [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, reach);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (this.D[i + this.sy * j + this.sz * k] > ISO && this.dist(i, j, k, fi, fj, fk) <= reach) return true;
    }
    return false;
  }

  /** Ease the clay out of a sphere, except where less than `wallMin` mm of clay would be left
   *  behind it (looking along n, into the clay): a scoop never digs through a wall or the
   *  floor. Returns the density removed (summed over samples). */
  carve(x: number, y: number, z: number, r: number, amount: number, n: [number, number, number], wallMin: number): number {
    const c = this.clay, [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r + c.cell);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    const ox = -((c.nx - 1) / 2) * c.cell, oy = -0.5 * c.cell, oz = -((c.nz - 1) / 2) * c.cell;
    let removed = 0;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const old = this.D[i + this.sy * j + this.sz * k];
      if (old === 0) continue;
      // what the clay may be here: air inside the sphere, ramping up over one cell at its edge
      const allowed = Math.round(ISO - ISO * Math.min(1, Math.max(-1, (r - this.dist(i, j, k, fi, fj, fk)) / c.cell)));
      if (old <= allowed) continue;
      const px = ox + i * c.cell, py = oy + j * c.cell, pz = oz + k * c.cell;
      const behind = wallMin + c.cell; // a sample at the surface carries half a cell of the wall
      if (densityAt(c, px + n[0] * behind, py + n[1] * behind, pz + n[2] * behind) <= ISO) continue; // too thin behind
      const v = Math.max(allowed, Math.floor(old - (old - allowed) * amount));
      removed += old - v;
      this.set(i, j, k, v);
    }
    return removed;
  }

  /** Push: move the clay in front of a contact along n (into the clay) by `move` mm. The clay
   *  moves as a whole from the surface (at `sd` along n) to PUSH_DEPTH_MM behind it, then the
   *  motion fades out; across n it fades out at `lateral` mm. Returns the density lost where
   *  clay was squeezed together (summed over samples), to give back as a bulge. */
  push(x: number, y: number, z: number, n: [number, number, number], sd: number, move: number, lateral: number): number {
    const c = this.clay, D = this.D, sy = this.sy, sz = this.sz;
    // from up to PUSH_DEPTH_MM in front of the finger: at the sides of a dent the wall's outer
    // surface lies on the finger's side of it, and must move with the inner one (or the wall
    // thickens there)
    const a0 = Math.min(0, sd) - Math.min(lateral, PUSH_DEPTH_MM), a1 = Math.max(0, sd) + PUSH_DEPTH_MM, a2 = a1 + PUSH_FADE_MM;
    // the region: a cylinder along n; take the box around its bounding sphere
    const mid = (a0 + a2) / 2, half = Math.hypot(lateral, (a2 - a0) / 2);
    const mx = x + n[0] * mid, my = y + n[1] * mid, mz = z + n[2] * mid;
    const [i0, i1, j0, j1, k0, k1] = this.box(mx, my, mz, half);
    const src = this.snapshot(i0, i1, j0, j1, k0, k1, Math.ceil(move / c.cell) + 2);
    const ox = -((c.nx - 1) / 2) * c.cell, oy = -0.5 * c.cell, oz = -((c.nz - 1) / 2) * c.cell;
    const g = move / c.cell; // the move in grid steps
    let sumBefore = 0, sumAfter = 0;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = ox + i * c.cell - x, dy = oy + j * c.cell - y, dz = oz + k * c.cell - z;
      const a = dx * n[0] + dy * n[1] + dz * n[2];
      if (a < a0 - c.cell || a > a2) continue;
      const rx = dx - a * n[0], ry = dy - a * n[1], rz = dz - a * n[2];
      const rho2 = (rx * rx + ry * ry + rz * rz) / (lateral * lateral);
      if (rho2 >= 1) continue;
      const lat = (1 - rho2) * (1 - rho2);
      const ax = a < a0 ? (a - (a0 - c.cell)) / c.cell : a <= a1 ? 1 : 1 - smooth01((a - a1) / (a2 - a1));
      const w = lat * ax;
      if (w <= 0) continue;
      const o = i + sy * j + sz * k;
      const v = Math.round(this.sample(src, i - n[0] * g * w, j - n[1] * g * w, k - n[2] * g * w));
      sumBefore += src[o];
      sumAfter += v;
      if (v !== D[o]) this.set(i, j, k, v);
    }
    return Math.max(0, sumBefore - sumAfter);
  }

  /** The grid columns whose axis distance is rho0..rho1 (mm), into the shared scratch arrays.
   *  Returns how many. Only the columns of the ring are visited, not the square around it. */
  private annulus(rho0: number, rho1: number): number {
    const c = this.clay, ci = (c.nx - 1) / 2, ck = (c.nz - 1) / 2;
    if (colI.length < c.nx * c.nz) { colI = new Int32Array(c.nx * c.nz); colK = new Int32Array(c.nx * c.nz); colRho = new Float64Array(c.nx * c.nz); }
    const lo2 = Math.max(0, rho0) ** 2, hi = Math.max(0, rho1), hi2 = hi * hi, g = hi / c.cell;
    const k0 = Math.max(1, Math.floor(ck - g)), k1 = Math.min(c.nz - 2, Math.ceil(ck + g));
    let n = 0;
    for (let k = k0; k <= k1; k++) {
      const z = (k - ck) * c.cell, rest = hi2 - z * z;
      if (rest < 0) continue;
      const w = Math.sqrt(rest) / c.cell;
      const i0 = Math.max(1, Math.floor(ci - w)), i1 = Math.min(c.nx - 2, Math.ceil(ci + w));
      for (let i = i0; i <= i1; i++) {
        const x = (i - ci) * c.cell, r2 = x * x + z * z;
        if (r2 < lo2 || r2 > hi2) continue;
        colI[n] = i; colK[n] = k; colRho[n] = Math.sqrt(r2); n++;
      }
    }
    return n;
  }

  /** push() for whole rings at once (throwing), for several contacts together: each moves
   *  the clay along its (nr, ny) on the axis plane, at every angle around the axis; where
   *  their regions overlap the moves add up. Then only the samples that moved are resampled,
   *  smoothed (in proportion to how far they were pushed) and sharpened, so the cost follows
   *  how much clay moves, not how big the hands are. */
  ringPushes(ops: RingOp[]): void {
    const c = this.clay, D = this.D, sy = this.sy, sz = this.sz, cell = c.cell, size = D.length;
    if (dispR.length !== size) {
      dispR = new Float32Array(size); dispY = new Float32Array(size); dispS = new Float32Array(size);
      moved = new Int32Array(size); movedI = new Int16Array(size); movedJ = new Int16Array(size); movedK = new Int16Array(size);
    }
    const ci = (c.nx - 1) / 2, ck = (c.nz - 1) / 2;
    let count = 0, maxMove = 0;
    let bi0 = c.nx, bi1 = 0, bj0 = c.ny, bj1 = 0, bk0 = c.nz, bk1 = 0;
    for (const op of ops) {
      const a0 = Math.min(0, op.sd) - Math.min(op.lateral, PUSH_DEPTH_MM), a1 = Math.max(0, op.sd) + PUSH_DEPTH_MM, a2 = a1 + PUSH_FADE_MM; // as in push()
      const ra = op.rc + op.nr * (a0 - cell), rb = op.rc + op.nr * a2, ya = op.yc + op.ny * (a0 - cell), yb = op.yc + op.ny * a2;
      const y0 = Math.min(ya, yb) - op.lateral, y1 = Math.max(ya, yb) + op.lateral;
      const cols = this.annulus(Math.min(ra, rb) - op.lateral - cell, Math.max(ra, rb) + op.lateral);
      const j0 = Math.max(1, Math.floor(gridJ(c, y0))), j1 = Math.min(c.ny - 2, Math.ceil(gridJ(c, y1)));
      const inv = 1 / (op.lateral * op.lateral);
      maxMove = Math.max(maxMove, op.move);
      for (let m = 0; m < cols; m++) {
        const i = colI[m], k = colK[m], dr = colRho[m] - op.rc;
        for (let j = j0; j <= j1; j++) {
          const dy = (j - 0.5) * cell - op.yc;
          const a = dr * op.nr + dy * op.ny;
          if (a < a0 - cell || a > a2) continue;
          const rx = dr - a * op.nr, ry = dy - a * op.ny;
          const rho2 = (rx * rx + ry * ry) * inv;
          if (rho2 >= 1) continue;
          const ax = a < a0 ? (a - (a0 - cell)) / cell : a <= a1 ? 1 : 1 - smooth01((a - a1) / (a2 - a1));
          const w = (1 - rho2) * (1 - rho2) * ax;
          if (w <= 0) continue;
          const o = i + sy * j + sz * k;
          if (dispR[o] === 0 && dispY[o] === 0 && dispS[o] === 0) {
            moved[count] = o; movedI[count] = i; movedJ[count] = j; movedK[count] = k; count++;
            if (i < bi0) bi0 = i; if (i > bi1) bi1 = i; if (j < bj0) bj0 = j; if (j > bj1) bj1 = j; if (k < bk0) bk0 = k; if (k > bk1) bk1 = k;
          }
          dispR[o] += op.nr * op.move * w;
          dispY[o] += op.ny * op.move * w;
          dispS[o] = Math.max(dispS[o], op.smooth * w + 1e-9);
        }
      }
    }
    if (!count) return;
    // resample the moved samples from a copy of the clay as it was
    let src = this.snapshot(bi0, bi1, bj0, bj1, bk0, bk1, Math.ceil(maxMove / cell) + 2);
    for (let q = 0; q < count; q++) {
      const o = moved[q], i = movedI[q], j = movedJ[q], k = movedK[q];
      const x = (i - ci) * cell, z = (k - ck) * cell, rho = Math.sqrt(x * x + z * z);
      const sc = rho > 1e-6 ? (rho - dispR[o]) / rho : 0; // the source at the same angle
      const v = Math.round(this.sample(src, (x * sc) / cell + ci, j - dispY[o] / cell, (z * sc) / cell + ck));
      if (v !== D[o]) this.set(i, j, k, v);
    }
    // smooth them where pushed, then restore a clean ramp (moving blurs), each from a copy
    src = this.snapshot(bi0, bi1, bj0, bj1, bk0, bk1, 1);
    for (let q = 0; q < count; q++) {
      const o = moved[q], amount = dispS[o];
      if (amount <= 1e-6) continue;
      const avg = (src[o] * 2 + src[o - 1] + src[o + 1] + src[o - sy] + src[o + sy] + src[o - sz] + src[o + sz]) / 8;
      this.set(movedI[q], movedJ[q], movedK[q], Math.round(src[o] + (avg - src[o]) * amount));
    }
    src = this.snapshot(bi0, bi1, bj0, bj1, bk0, bk1, 1);
    for (let q = 0; q < count; q++) {
      const o = moved[q], v = src[o];
      dispR[o] = dispY[o] = dispS[o] = 0;
      if (v < 16 || v > 239 || movedJ[q] < 2) continue;
      const gx = (src[o + 1] - src[o - 1]) / 2, gy = (src[o + sy] - src[o - sy]) / 2, gz = (src[o + sz] - src[o - sz]) / 2;
      const slope = Math.sqrt(gx * gx + gy * gy + gz * gz), G = cleanSlope(v);
      if (slope >= G) continue;
      this.set(movedI[q], movedJ[q], movedK[q], Math.round(ISO + (v - ISO) * Math.min(1.5, G / Math.max(slope, 1))));
    }
  }

  /** Throwing: put `density` (summed over samples) back on the top surface of the columns
   *  rhoMin..rhoMax from the axis, at or above height yMin, evenly, so the form grows taller
   *  there. Each column is read from the top down to its first clay, so mostly a few samples. */
  raise(yMin: number, rhoMin: number, rhoMax: number, density: number): void {
    const c = this.clay, D = this.D, sy = this.sy, sz = this.sz;
    const n = this.annulus(rhoMin, rhoMax);
    const j0 = Math.max(2, Math.ceil(gridJ(c, yMin))), j1 = c.ny - 2;
    if (skin.length < n) skin = new Int32Array(c.nx * c.nz);
    let count = 0;
    for (let m = 0; m < n; m++) {
      const col = colI[m] + sz * colK[m];
      for (let j = j1 - 1; j >= j0 - 1; j--) {
        if (D[col + sy * j] <= ISO) continue;
        // the first clay from the top: the sample over it carries the surface
        if (j + 1 >= j0 && j + 1 <= j1) skin[count++] = m * (c.ny + 1) + j + 1;
        break;
      }
    }
    if (!count) return;
    const per = density / count;
    let acc = 0;
    for (let q = 0; q < count; q++) {
      acc += per;
      const add = Math.floor(acc);
      if (add <= 0) continue;
      acc -= add;
      const m = Math.floor(skin[q] / (c.ny + 1)), j = skin[q] - m * (c.ny + 1);
      const i = colI[m], k = colK[m];
      this.set(i, j, k, D[i + sy * j + sz * k] + add);
    }
  }

  /** Put `density` (summed over samples) back as a bulge on the surface just around a sphere. */
  deposit(x: number, y: number, z: number, r: number, density: number): void {
    const c = this.clay, D = this.D, sy = this.sy, sz = this.sz;
    const width = 3 * c.cell, inner = r + c.cell / 2;
    const [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r + width);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    const at: number[] = [], weight: number[] = [];
    let total = 0;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const o = i + sy * j + sz * k;
      if (D[o] === 255) continue;
      const d = this.dist(i, j, k, fi, fj, fk);
      if (d < inner || d > r + width) continue;
      // only on or right next to the surface: clay grows outward from where it already is
      if (D[o] === 0 && !(D[o - 1] > ISO || D[o + 1] > ISO || D[o - sy] > ISO || D[o + sy] > ISO || D[o - sz] > ISO || D[o + sz] > ISO)) continue;
      const w = 1 - (d - r) / width;
      at.push(i, j, k);
      weight.push(w);
      total += w;
    }
    if (total <= 0) return;
    for (let n = 0; n < weight.length; n++) {
      const i = at[n * 3], j = at[n * 3 + 1], k = at[n * 3 + 2];
      this.set(i, j, k, D[i + sy * j + sz * k] + Math.round((density * weight[n]) / total));
    }
  }

  /** Move the clay near a point by (dx, dy, dz) mm, fully at the center and fading to nothing
   *  at radius r, so what a pinch holds follows it and the rest stretches. */
  drag(x: number, y: number, z: number, r: number, dx: number, dy: number, dz: number): void {
    const c = this.clay;
    const [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r);
    const src = this.snapshot(i0, i1, j0, j1, k0, k1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / c.cell) + 1);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    const gx = dx / c.cell, gy = dy / c.cell, gz = dz / c.cell;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = this.dist(i, j, k, fi, fj, fk);
      if (d >= r) continue;
      const w = (1 - (d / r) ** 2) ** 2;
      this.set(i, j, k, Math.round(this.sample(src, i - gx * w, j - gy * w, k - gz * w)));
    }
  }

  /** Blend the clay near a point toward the average of its neighbors. */
  smooth(x: number, y: number, z: number, r: number, amount: number): void {
    const c = this.clay, sy = this.sy, sz = this.sz;
    const [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r);
    const src = this.snapshot(i0, i1, j0, j1, k0, k1, 1);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = this.dist(i, j, k, fi, fj, fk);
      if (d >= r) continue;
      const o = i + sy * j + sz * k;
      const avg = (src[o] * 2 + src[o - 1] + src[o + 1] + src[o - sy] + src[o + sy] + src[o - sz] + src[o + sz]) / 8;
      this.set(i, j, k, Math.round(src[o] + (avg - src[o]) * amount * (1 - d / r)));
    }
  }

  /** Undo the blur that moving clay leaves: where the density ramps across the surface over
   *  more than a cell, steepen it (up to 1.5x a frame), so the surface stays crisp and a thin
   *  wall keeps its clay even when pushed far. Leaves a clean ramp (and the surface position)
   *  alone. */
  sharpen(x: number, y: number, z: number, r: number): void {
    const sy = this.sy, sz = this.sz;
    const [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r);
    const src = this.snapshot(i0, i1, j0, j1, k0, k1, 1);
    // anything shallower than a clean ramp is blur from moving the clay, which would smear a
    // wall two cells thick away within a few frames of a deep press
    for (let k = k0; k <= k1; k++) for (let j = Math.max(2, j0); j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const o = i + sy * j + sz * k, v = src[o];
      if (v < 16 || v > 239) continue;
      const gx = (src[o + 1] - src[o - 1]) / 2, gy = (src[o + sy] - src[o - sy]) / 2, gz = (src[o + sz] - src[o - sz]) / 2;
      const slope = Math.sqrt(gx * gx + gy * gy + gz * gz), G = cleanSlope(v);
      if (slope >= G) continue;
      const f = Math.min(1.5, G / Math.max(slope, 1));
      this.set(i, j, k, Math.round(ISO + (v - ISO) * f));
    }
  }

  /** a copy of a box of samples (plus a margin) as they are now, to read from while writing.
   *  Same indexing as the grid; samples outside the copied box are stale. */
  private snapshot(i0: number, i1: number, j0: number, j1: number, k0: number, k1: number, margin: number): Uint8Array {
    const c = this.clay;
    if (scratch.length !== this.D.length) scratch = new Uint8Array(this.D.length);
    const a = Math.max(0, i0 - margin), b = Math.min(c.nx - 1, i1 + margin);
    for (let k = Math.max(0, k0 - margin); k <= Math.min(c.nz - 1, k1 + margin); k++) {
      for (let j = Math.max(0, j0 - margin); j <= Math.min(c.ny - 1, j1 + margin); j++) {
        const o = this.sy * j + this.sz * k;
        scratch.set(this.D.subarray(o + a, o + b + 1), o + a);
      }
    }
    return scratch;
  }

  /** trilinear sample of a copy at fractional grid coordinates; air outside the grid */
  private sample(src: Uint8Array, fi: number, fj: number, fk: number): number {
    const c = this.clay;
    if (!(fi >= 0 && fj >= 0 && fk >= 0 && fi <= c.nx - 1 && fj <= c.ny - 1 && fk <= c.nz - 1)) return 0;
    const i = Math.min(c.nx - 2, Math.floor(fi)), j = Math.min(c.ny - 2, Math.floor(fj)), k = Math.min(c.nz - 2, Math.floor(fk));
    const u = fi - i, v = fj - j, w = fk - k, sy = this.sy, sz = this.sz;
    const o = i + sy * j + sz * k;
    const a = src[o] * (1 - u) + src[o + 1] * u, b = src[o + sy] * (1 - u) + src[o + sy + 1] * u;
    const e = src[o + sz] * (1 - u) + src[o + sz + 1] * u, f = src[o + sz + sy] * (1 - u) + src[o + sz + sy + 1] * u;
    return (a * (1 - v) + b * v) * (1 - w) + (e * (1 - v) + f * v) * w;
  }
}

/** The slope a clean ramp has at a sample of density v, measured as the tools measure it
 *  (half the difference of the neighbors one cell either way): the ramp rises ISO per cell
 *  but ends at 0 and 255, so the measure is less than ISO away from the surface. Steepening
 *  past this would square the ramp off, and the surface would show the grid as steps. */
function cleanSlope(v: number): number {
  return (ISO + Math.min(v, 255 - v)) / 2;
}

function smooth01(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}
