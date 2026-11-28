// Free-form sculpting: what a touch does to the clay. Pure TS, no Three.js.
//
// Contacts live on the plane through the spin axis that faces the camera (x = distance from
// the axis, signed; y = height), because a webcam can't see depth. The tools act in the
// clay's own rotating frame: a finger held still against a spinning form shapes a full ring,
// and against a stopped form it shapes one spot.
//
//   push   an extended fingertip moves the clay in front of it, like real clay: what is
//          pushed in comes out around it (a Kelvinlet brush, kelvinlet.ts)
//   grab   a pinch: the clay near it follows it
//   palm   an open hand: a big, soft push
//   scoop  a curled hand: the clay inside it is removed, but never so close to the other
//          side that the wall would end up thinner than the minimum
//   smooth a finger lying flat on the surface (its pad, not its tip), a flat hand, or any
//          contact while F is held: evens out bumps under it. It never shrinks the form (the
//          field is blended, then shifted to give back the volume) and never takes clay off
//          a wall that is at the minimum thickness.
//   squash an open palm pressed down onto the top makes the whole form shorter and wider;
//          two palms pressed in from the sides make it narrower and taller.
//
// On the spinning wheel (throwing) a push shapes the whole ring at its height, and the clay it
// moves goes up, as on a real wheel: the groove is made without a sideways bulge, and the clay
// above the touch rises by just as much as was pushed in, so the form gets taller as it is
// squeezed (by the "keep volume" share). Stopped, a push dents one spot and what it pushes in
// bulges out around the dent.
//
// Moving clay (push, grab, palm) never re-samples the clay frame after frame, which would
// blur it a little each time. A touch keeps the clay as it was when it started (a snapshot)
// and a map that says, for every sample, where in the snapshot its clay came from. Each
// frame the brushes add to the map, and the clay is read once from the snapshot through it
// (the inverse-displacement Move tool of Oculus Medium). When the touch ends the result is
// the clay, and its field is made a true distance again (redistance.ts).
//
// A contact first seen inside the clay, one that is far inside it, or one moving fast (a
// hand passing in front of the form) does nothing.

import {
  AIR, BAND_CELLS, ISO, SOLID, SOLID_BRICK, UNIT, clayBounds, commitDense, denseView, fieldAt, fieldOf, fillOf, fixBed, getSample, gridI, gridJ, gridK,
  type Clay, type DenseClay, type SampleBox,
} from './clay';
import { kelvinlet, kelvinletAt, type Kelvinlet } from './kelvinlet';
import { redistance } from './redistance';

export type ToolKind = 'push' | 'scoop' | 'grab' | 'palm' | 'smooth';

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
  /** which way the finger (or, for a palm, the hand) points on the axis plane, unit (x
   *  across, y up). A push or palm whose direction lies along the surface is a pad, not a
   *  tip: it smooths. Without it the contact is a tip. */
  dir?: [number, number];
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
  /** 0..1: how much the clay keeps its volume when it is moved. 1: all of it (what is pushed
   *  in bulges out around the dent); 0: it compresses like foam. (Poisson's ratio, 0 to 0.5.) */
  volume: number;
  /** thinnest wall a scoop leaves and smoothing keeps, mm (default two cells) */
  wallMinMm?: number;
  /** radius a flat finger smooths, mm (a flat hand smooths its palm radius) */
  flatMm?: number;
  /** how fast smoothing works: at 4 a 5 mm bump is gone in about a second */
  flatSmooth?: number;
  /** a finger within this many degrees of the surface is lying flat on it */
  flatAngleDeg?: number;
  /** the fastest a squash moves the top (or the sides), mm/s */
  squashSpeed?: number;
  /** 0..1: how much of the volume a squash keeps (1: shorter means as much wider) */
  squashVolume?: number;
};

export type ContactState = 'idle' | 'free' | 'grab';
type Memory = {
  state: ContactState; kind: ToolKind; seenMs: number; x: number; y: number;
  /** a pinch: where the clay it holds has got to (it follows the pinch at a limited speed) */
  ax: number; ay: number;
  /** a pinch: where the clay it holds is from the pinch itself (mm, axis plane): it takes hold
   *  of the surface between its fingers, which need not be at its center */
  hx?: number; hy?: number;
  /** a push: the direction it pressed in when it first touched, on the axis plane (out from
   *  the axis, up). A finger that has gone through a thin wall would find the clay behind it
   *  and push the wall back the other way: it must not. */
  dir: [number, number] | null;
  /** a push: where it first touched, on the axis plane (mm), to measure how deep it has
   *  pressed since (null with dir) */
  touchAt: [number, number] | null;
  /** it changed the clay in the previous frame */
  touching: boolean;
  /** a push or palm that lies flat on the surface (it smooths); kept with some slack, so it
   *  does not flicker between smoothing and pushing at the limit angle */
  flat: boolean;
  /** it is on or in the clay (within its own reach of the surface) since it last was clear */
  landed: boolean;
  /** a push: the clay has caught up with it; it pushes again when it presses REST_MM further */
  rest: boolean;
  /** smoothing passes owed from earlier frames (a fraction of one), and passes done */
  owed: number;
  passes: number;
  /** when it moved to where it is now, ms. Hand contacts move only when a tracking sample
   *  arrives, so its speed is measured over the time between samples, not one frame. */
  movedMs: number;
  /** it moved fast (passing by) and counts as passing until then, ms */
  passUntilMs: number;
};
export type ClayMemory = Map<string, Memory>;

/** A contact unseen this long starts fresh, ms. Bridges short tracking dropouts. */
export const CLAY_FORGET_MS = 250;
const MAX_SUBSTEPS = 16;
/** A contact whose center arrives deeper inside the clay than its own radius (but at least 6
 *  and at most 10 mm) is not touching it: it is a hand in front of the form. It does nothing
 *  until it has been outside again. */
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
/** Above this spin (rad/s, about 10 rpm) the wheel is throwing: a touch shapes the whole ring
 *  at its height at once, as on a real wheel turning fast under a slow hand. Slower, a touch
 *  shapes the spot under it as the clay turns past; stopped, one spot. */
export const THROW_MIN_RAD_S = 1;
/** The brush that moves clay is this many times the contact's radius wide (its radius eps;
 *  the dent it leaves is about half that across): a fingertip, a palm, a pinch. */
const BRUSH = { push: 1.2, palm: 0.5, grab: 0.6 };
/** A finger the clay has caught up with pushes again once it is this far past the surface, mm. */
const REST_MM = 0.4;
/** A touch that has moved no clay for this long has ended, ms: its result becomes the clay. */
export const TOUCH_END_MS = 120;
/** A flat finger smooths when its landmark is within this of the surface, mm (half a finger:
 *  the landmark is in the middle of it). */
export const FLAT_REACH_MM = 4;
/** Defaults of the smoothing and squash values (the app passes its tuning). */
export const FLAT_MM = 9, FLAT_SMOOTH = 4, FLAT_ANGLE_DEG = 30, SQUASH_SPEED = 80, SQUASH_VOLUME = 1;
/** Smoothing passes per second at speed 1, and the most in one frame. */
const POLISH_PASSES_S = 15, POLISH_MAX_PASSES = 4;
/** Every other smoothing pass blends each sample with its neighbors this far away, mm (the
 *  others with the next ones), so smoothing works as fast on fine cells as on coarse ones. */
const POLISH_REACH_MM = 2;
/** Under a pad on a stopped form, the clay smoothing takes off a bump is spread this much
 *  wider than the pad, mm: kept under the pad it would stay as a low mound. */
const POLISH_SPREAD_MM = 8;
/** The field under a pad is made a true distance again every this many smoothing passes. */
const POLISH_REDISTANCE = 12;
/** One squash makes the form at most this much shorter (or narrower): past it walls and
 *  floors thin out fast. Let go and press again to go further. */
export const SQUASH_MIN = 0.5;
/** A palm this far back out past where it has pressed the clay to has let go, mm. */
const SQUASH_RELEASE_MM = 15;
/** A palm starts a squash only while its center is no deeper than this past the surface it
 *  came through, mm: deeper, it is a hand in front of the form. */
const SQUASH_REACH_MM = 15;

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
  /** a touch is still open, or its field is still to be tidied: call again soon, even with
   *  no contacts, so it can end */
  open: boolean;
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

/** One brush moving clay this frame, in grid coordinates (cells). */
type Op = {
  id: string; mem: Memory;
  /** its center and how far the clay there moves */
  x: number; y: number; z: number; dx: number; dy: number; dz: number;
  k: Kelvinlet;
  /** it pushes a wall: clay this far (cells) in front of and behind the brush's center, along
   *  the push, moves as one, so the wall bends as a whole instead of being squeezed thin.
   *  0: solid clay, which flows aside under the brush. */
  slab: number;
};

/** What a touch keeps between frames, per contact memory (one per sculpting session). */
type Work = {
  /** the touch that is moving clay, if one is open */
  deform: Deform | null;
  /** samples edited in place (scoop, smoothing) whose field is still to be redistanced */
  settle: SampleBox | null;
  /** when clay was last moved or edited, ms */
  lastMs: number;
};
const works = new WeakMap<ClayMemory, Work>();

/** One frame of sculpting. Changes `clay` in place. */
export function sculpt(target: Clay, contacts: ClayContact[], memory: ClayMemory, opts: SculptOptions): SculptFrame {
  const { dt, nowMs, angle, params } = opts;
  const frame: SculptFrame = { changed: false, dirty: null, bricks: [], states: new Map(), acting: new Set(), removedMm3: 0, squash: null, baked: null, open: false };
  // the tools work on the dense copy; what they change goes back into the bricks at the end
  const clay = denseView(target);
  const ed = new Editor(clay, frame, opts.beforeChange);
  let work = works.get(memory);
  if (!work) { work = { deform: null, settle: null, lastMs: -Infinity }; works.set(memory, work); }
  if (work.deform && work.deform.target !== target) { work.deform = null; work.settle = null; } // another clay: that touch is gone
  const finish = (): SculptFrame => {
    const d = frame.dirty;
    if (d) {
      if (d.j0 === 0) fixBed(clay, d.i0 - 1, d.i1 + 1, d.k0 - 1, d.k1 + 1);
      frame.bricks = commitDense(target, { i0: d.i0 - 1, j0: d.j0, k0: d.k0 - 1, i1: d.i1 + 1, j1: d.j1, k1: d.k1 + 1 });
    }
    frame.removedMm3 = ed.removed * clay.cell ** 3;
    frame.open = !!work!.deform || !!work!.settle;
    return frame;
  };
  /** end the open touch: its result is the clay; make the field a true distance again */
  const endTouch = (): void => {
    const d = work!.deform;
    work!.deform = null;
    d?.settle(ed); // the last of the rise, so the volume comes out right
    if (d?.box) ed.touched(redistance(clay, d.box));
  };
  const settleNow = (): void => {
    if (work!.settle) ed.touched(redistance(clay, work!.settle));
    work!.settle = null;
  };
  // shortest way round from the previous angle
  const turn = ((((angle - opts.prevAngle + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const cell = clay.cell;

  const wallMin = params.wallMinMm ?? 2 * cell;
  const flatMm = params.flatMm ?? FLAT_MM, flatSmooth = params.flatSmooth ?? FLAT_SMOOTH, flatAngle = params.flatAngleDeg ?? FLAT_ANGLE_DEG;
  const nu = 0.5 * Math.min(1, Math.max(0, params.volume));
  // squash first: while one is open the hands hold the whole form and nothing else shapes it
  const quiet = new Set<string>();
  if (squashes.has(memory) || contacts.some(c => c.kind === 'palm')) {
    if (squash(target, clay, ed, contacts, memory, opts, frame, quiet, () => { endTouch(); settleNow(); })) return finish();
  }
  const throwing = dt > 0 && Math.abs(turn) / dt > THROW_MIN_RAD_S;
  // throwing: the brush makes the groove without a bulge; the clay above rises instead (Deform)
  const brushNu = throwing ? 0 : nu;
  /** this frame's brushes, and its edits in place (they run after the loop, edits first) */
  const ops: Op[] = [];
  const edits: { id: string; mem: Memory; run: () => SampleBox | null }[] = [];
  for (const c of contacts) {
    const m = memory.get(c.id);
    // a finger that curls or straightens (push <-> scoop) is still the same touch; a pinch is not
    const same = !!m && (m.kind === c.kind || (m.kind !== 'grab' && c.kind !== 'grab'));
    const prev = m && same && nowMs - m.seenMs <= CLAY_FORGET_MS ? m : null;
    const lx = c.x * cos, lz = c.x * sin; // the contact in the clay's frame
    const r = c.radiusMm ?? (c.kind === 'scoop' ? params.scoopMm : c.kind === 'palm' ? params.palmMm : c.kind === 'grab' ? params.grabMm : c.kind === 'smooth' ? flatMm : params.fingerMm);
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
    let ax = c.x, ay = c.y, hx = prev?.hx ?? 0, hy = prev?.hy ?? 0;
    let dir = prev?.dir ?? null;
    let touchAt = prev?.touchAt ?? null;
    let touching = prev?.touching ?? false;
    let flat = c.kind === 'smooth';
    let landed = false;
    let at: Probe | null = null;
    if (c.kind === 'grab') {
      // a pinch grabs if it starts on or near clay; otherwise it waits until it is released
      state = prev ? prev.state : ed.anyClayNear(lx, c.y, lz, r) ? 'grab' : 'idle';
      if (prev) { ax = prev.ax; ay = prev.ay; }
      else if (state === 'grab') {
        // what a pinch holds is the clay at the surface between the fingers: it moves with the
        // pinch exactly, so pulled out and pushed back it comes back to where it was
        const p = probe(clay, lx, c.y, lz, r, r);
        if (p.sd !== null && Math.abs(p.sd) <= r) {
          const sx = lx + p.n[0] * p.sd, sz = lz + p.n[2] * p.sd;
          ax = sx * cos + sz * sin; ay = c.y + p.n[1] * p.sd;
          hx = ax - c.x; hy = ay - c.y;
        }
      }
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
      at = p;
      // a pad or a tip? The finger's direction against the surface's, both on the axis plane
      if (!flat && c.dir && (c.kind === 'push' || c.kind === 'palm')) {
        flat = prev?.flat ?? false;
        // (a finger already pushing keeps the direction it first pressed in: the dent it makes
        // turns the surface under it, which must not turn it into a pad)
        const nx = dir ? dir[0] * (Math.sign(c.x) || 1) : p.n[0] * cos + p.n[2] * sin, ny = dir ? dir[1] : p.n[1], len = Math.hypot(nx, ny);
        if (c.kind === 'palm' && prev?.landed) {
          // a palm is a pad or not from when it lands until it lifts: end on it pushes over its
          // whole size, so a moment's misreading of the surface must not flip it mid-touch
        } else if (p.sd !== null && len > 0.3) {
          // the sine of the angle between the finger and the surface; 10 degrees of slack to leave
          const across = Math.abs(c.dir[0] * nx + c.dir[1] * ny) / len;
          flat = across < Math.sin(((flatAngle + (flat ? 10 : 0)) * Math.PI) / 180);
        }
        landed = p.sd !== null || p.inside;
      }
    }
    frame.states.set(c.id, state);
    const mem: Memory = { state, kind: c.kind, seenMs: nowMs, x: c.x, y: c.y, ax, ay, dir, touchAt, touching, movedMs, passUntilMs, flat, landed, rest: false, hx, hy, owed: prev?.owed ?? 0, passes: prev?.passes ?? 0 };
    memory.set(c.id, mem);
    if (state === 'idle' || dt <= 0 || passing) continue;
    // a palm on top of the form, or one of two on its sides, squashes or does nothing: it
    // never dents (see squash)
    if (c.kind === 'palm' && !flat && (quiet.has(c.id) || (at !== null && at.sd !== null && at.n[1] < -0.7))) continue;

    if (state === 'grab') {
      if (!prev) continue;
      // the held clay follows the pinch, at most 4 x strength mm per second
      let dx = c.x + hx - ax, dy = c.y + hy - ay;
      const len = Math.hypot(dx, dy), max = 4 * params.strength * dt;
      if (len < 1e-3) continue;
      if (len > max) { dx *= max / len; dy *= max / len; }
      // the anchor is on the axis plane at the angle the clay is at now
      ops.push({
        id: c.id, mem, x: gridI(clay, ax * cos), y: gridJ(clay, ay), z: gridK(clay, ax * sin),
        dx: (dx * cos) / cell, dy: dy / cell, dz: (dx * sin) / cell, k: kelvinlet((BRUSH.grab * r) / cell, brushNu), slab: 0,
      });
      mem.ax = ax + dx;
      mem.ay = ay + dy;
    } else if (flat) {
      // smoothing: under the pad, or the whole ring at its height on a spinning wheel
      const p = at!;
      if (p.sd === null || p.deep || p.sd > FLAT_REACH_MM) continue;
      const passes = Math.min(POLISH_MAX_PASSES, mem.owed + POLISH_PASSES_S * flatSmooth * dt);
      const whole = Math.floor(passes);
      mem.owed = passes - whole;
      if (!whole) continue;
      const sx = lx + p.n[0] * p.sd, sy = c.y + p.n[1] * p.sd, sz = lz + p.n[2] * p.sd;
      const pad = c.radiusMm ?? (c.kind === 'palm' ? params.palmMm : flatMm);
      edits.push({
        id: c.id, mem, run: () => {
          let box: SampleBox | null = null;
          for (let n = 0; n < whole; n++) {
            // alternate a wide blend (about 2 mm, whatever the cell size) with a fine one
            const stride = (mem.passes++ & 1) === 0 ? Math.max(1, Math.round(POLISH_REACH_MM / cell)) : 1;
            box = throwing ? ed.polishRing(Math.hypot(sx, sz), sy, pad, wallMin, stride) : ed.polishSpot(sx, sy, sz, pad, wallMin, stride);
            // blending wears the field's slope down: rebuild it under the pad now and then
            if (box && mem.passes % POLISH_REDISTANCE === 0) ed.touched(redistance(clay, box));
          }
          return box;
        },
      });
    } else if (c.kind === 'scoop') {
      // sweep the arc the clay turned through under the finger, so a fast wheel leaves no gaps
      const steps = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil((Math.abs(c.x) * Math.abs(turn)) / (r / 2))));
      const sub = dt / steps;
      edits.push({
        id: c.id, mem, run: () => {
          let box: SampleBox | null = null;
          for (let s = 1; s <= steps; s++) {
            const a = angle - turn * (1 - s / steps);
            const px = c.x * Math.cos(a), pz = c.x * Math.sin(a);
            const p = probe(clay, px, c.y, pz, r, prev?.touching ? Math.max(TOUCHING_DEEP_MM, maxInsideMm(r)) : maxInsideMm(r));
            if (p.sd === null || p.deep || r - p.sd <= 0) continue;
            box = union(box, ed.carve(px, c.y, pz, r, 1 - Math.exp(-params.strength * sub), p.n, wallMin));
          }
          return box;
        },
      });
    } else {
      // push or palm: the clay in front of the finger moves the way it first pressed
      const p = at!;
      if (p.sd === null || p.deep) continue;
      // how far the finger reaches past the surface: a fingertip (or the mouse) just past its
      // tip; a palm, or a contact given a radius, over its whole radius
      const reach = c.kind === 'push' && c.radiusMm === undefined ? PUSH_REACH_MM : r;
      const pen = reach - p.sd;
      // once the clay has caught up with the finger it rests until the finger presses on:
      // tidying the field after a touch moves the surface by a hair, which is not a press
      if (pen <= (prev?.rest ? REST_MM : 0.05)) { mem.rest = true; continue; }
      const rr = Math.hypot(lx, lz) || 1;
      // the push direction on the axis plane: out from the axis (radial) and up
      if (!mem.dir) { mem.dir = [(p.n[0] * lx + p.n[2] * lz) / rr, p.n[1]]; mem.touchAt = [c.x, c.y]; }
      const rate = c.kind === 'palm' ? params.strength * PALM_RATE : params.strength;
      const move = Math.min(pen * (1 - Math.exp(-rate * dt)), MAX_PUSH_MM_S * dt) / cell;
      const sx = lx + p.n[0] * p.sd, sy = c.y + p.n[1] * p.sd, sz = lz + p.n[2] * p.sd; // on the surface
      // a wall (little clay behind the surface) bends as a whole. The deeper it is pressed the
      // wider it bends, so its sides stay gentle and it is not stretched thin; and one press
      // bends it no further than WALL_BEND_MM (press again to go on).
      const thick = clayThickness(clay, sx, sy, sz, p.n, THIN_WALL_MM), wall = thick < THIN_WALL_MM;
      const pressed = wall ? pressedMm(c, mem) : 0;
      if (wall && pressed >= WALL_BEND_MM) { mem.rest = true; continue; }
      const eps = (c.kind === 'palm' ? BRUSH.palm : BRUSH.push) * r + 2 * pressed;
      ops.push({
        slab: wall ? (thick + 2 * cell) / cell : 0,
        id: c.id, mem, x: gridI(clay, sx), y: gridJ(clay, sy), z: gridK(clay, sz),
        dx: p.n[0] * move, dy: p.n[1] * move, dz: p.n[2] * move, k: kelvinlet(eps / cell, brushNu),
      });
    }
  }

  // edits in place need the clay itself: an open touch ends first
  if (edits.length) {
    endTouch();
    for (const e of edits) {
      const before = ed.writes;
      const box = e.run();
      if (ed.writes > before) { frame.acting.add(e.id); e.mem.touching = true; work.settle = union(work.settle, box); work.lastMs = nowMs; }
    }
  }
  if (ops.length) {
    const mode = throwing ? 'ring' : 'spot';
    if (work.deform && work.deform.mode !== mode) endTouch(); // the wheel started or stopped under the touch
    if (!work.deform) { settleNow(); work.deform = new Deform(target, clay, mode, Math.min(1, Math.max(0, params.volume))); }
    const before = ed.writes;
    work.deform.step(ed, ops);
    if (ed.writes > before) { for (const op of ops) { frame.acting.add(op.id); op.mem.touching = true; } work.lastMs = nowMs; }
  }
  // nothing has moved for a moment: the touch is over
  if (nowMs - work.lastMs > TOUCH_END_MS) { endTouch(); settleNow(); }
  for (const [id, m] of memory) if (nowMs - m.seenMs > CLAY_FORGET_MS) memory.delete(id);
  return finish();
}

/** Clay this thin behind a pushed surface is a wall, which must bend rather than be squeezed, mm. */
const THIN_WALL_MM = 8;

/** One press bends a wall at most this far, mm. */
export const WALL_BEND_MM = 8;

/** How far a push has pressed in along its direction since it first touched, mm (>= 0). */
function pressedMm(c: ClayContact, m: Memory): number {
  if (!m.dir || !m.touchAt) return 0;
  const out = Math.sign(c.x) || 1; // the radial direction on the axis plane
  const d = (c.x - m.touchAt[0]) * out * m.dir[0] + (c.y - m.touchAt[1]) * m.dir[1];
  return Math.max(0, d);
}

/** How much clay there is behind a surface point along n, mm, up to `max`. */
function clayThickness(c: DenseClay, x: number, y: number, z: number, n: [number, number, number], max: number): number {
  const step = c.cell / 2;
  for (let t = step; t <= max; t += step) {
    if (fieldAt(c, x + n[0] * t, y + n[1] * t, z + n[2] * t) <= ISO) return t;
  }
  return max;
}

function union(a: SampleBox | null, b: SampleBox | null): SampleBox | null {
  if (!a || !b) return a ?? b;
  return { i0: Math.min(a.i0, b.i0), j0: Math.min(a.j0, b.j0), k0: Math.min(a.k0, b.k0), i1: Math.max(a.i1, b.i1), j1: Math.max(a.j1, b.j1), k1: Math.max(a.k1, b.k1) };
}

/** A squash in progress: which palms hold the form, what it measured when they took hold, and
 *  how far they have pressed. Kept per contact memory (one per sculpting session). */
type SquashSession = {
  mode: 'down' | 'squeeze';
  ids: string[];
  /** down: the height of the top under the palm when it took hold; squeeze: the width of the
   *  form between the palms, mm */
  size0: number;
  /** how much of that is left, SQUASH_MIN..1; it only goes down */
  s: number;
  /** the least s that keeps the form inside the working volume */
  min: number;
  seenMs: number;
};
const squashes = new WeakMap<ClayMemory, SquashSession>();

/** The form's scaling for a squash pressed to `s`: volume kept by the given amount. */
export function squashScale(mode: 'down' | 'squeeze', s: number, volume: number): SquashScale {
  return mode === 'down' ? { y: s, xz: s ** (-volume / 2) } : { y: s ** (-2 * volume), xz: s };
}

/** Squash: start, continue or end one. Returns true while one is open (or ended this
 *  frame): the frame is then done, no other tool runs. `quiet`: palms that must not push
 *  this frame because they are placed for a squeeze. */
function squash(target: Clay, clay: DenseClay, ed: Editor, contacts: ClayContact[], memory: ClayMemory, opts: SculptOptions, frame: SculptFrame, quiet: Set<string>, prepare: () => void): boolean {
  const { dt, nowMs, angle, params } = opts;
  const volume = params.squashVolume ?? SQUASH_VOLUME, speed = params.squashSpeed ?? SQUASH_SPEED;
  const palms = contacts.filter(c => c.kind === 'palm');
  let ses = squashes.get(memory) ?? null;
  if (!ses && palms.length === 0) return false;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  /** the height of the top of the clay on the axis plane at x, mm (0: none) */
  const topAt = (x: number): number => {
    for (let y = sampleTop(clay); y > 0; y -= clay.cell / 2) if (fieldAt(clay, x * cos, y, x * sin) > ISO) return y + clay.cell / 4;
    return 0;
  };
  /** how far out the clay reaches on the axis plane at height y, to the side `sign`, mm (0: none) */
  const sideAt = (y: number, sign: number): number => {
    for (let x = ((clay.nx - 1) / 2) * clay.cell; x > 0; x -= clay.cell / 2) if (fieldAt(clay, sign * x * cos, y, sign * x * sin) > ISO) return x + clay.cell / 4;
    return 0;
  };

  if (!ses) {
    // a palm that has been clear of the clay (or is the mouse) may take hold
    const free = palms.filter(c => memory.get(c.id)?.state === 'free');
    const b = free.length ? clayBounds(target) : null;
    if (!b) return false;
    const box = { height: b.max[1], radius: Math.max(-b.min[0], b.max[0], -b.min[2], b.max[2]) };
    const room = (clay.nx - 1) / 2 * clay.cell - 3 * clay.cell, roomY = sampleTop(clay) - 3 * clay.cell;
    // pressed down onto the top: its center has come through the top under it
    for (const c of free) {
      const top = topAt(c.x), was = memory.get(c.id)!, wasTop = topAt(was.x);
      if (top <= 0 || c.y >= top || c.y < top - SQUASH_REACH_MM) continue;
      if (wasTop <= 0 || was.y < wasTop - 2) continue; // it came in from the side, not down through the top
      const widest = room / box.radius; // the widest the form may get
      ses = { mode: 'down', ids: [c.id], size0: top, s: 1, min: Math.max(SQUASH_MIN, volume > 0 ? widest ** (-2 / volume) : 0), seenMs: nowMs };
      break;
    }
    // two palms on opposite sides, at about the same height
    if (!ses) {
      const L = free.find(c => c.x < 0), R = free.find(c => c.x > 0);
      if (L && R && Math.abs(L.y - R.y) < 40 && Math.min(L.y, R.y) > 0 && Math.max(L.y, R.y) < box.height) {
        const xl = sideAt(L.y, -1), xr = sideAt(R.y, 1), pr = params.palmMm;
        if (xl > 0 && xr > 0 && -L.x < xl + 2 * pr && R.x < xr + 2 * pr) {
          quiet.add(L.id); quiet.add(R.id); // placed for a squeeze: they don't push
          if (-L.x < xl && R.x < xr && -L.x > xl - SQUASH_REACH_MM && R.x > xr - SQUASH_REACH_MM) {
            const tallest = roomY / box.height;
            ses = { mode: 'squeeze', ids: [L.id, R.id], size0: xl + xr, s: 1, min: Math.max(SQUASH_MIN, volume > 0 ? tallest ** (-1 / (2 * volume)) : 0), seenMs: nowMs };
          }
        }
      }
    }
    if (!ses) return false;
    prepare(); // the hands take hold of the whole form: any touch that was moving clay ends
    squashes.set(memory, ses);
  }

  // the palms that hold the form, where they are now
  const held = ses.ids.map(id => palms.find(c => c.id === id));
  let done = false;
  if (held.every(c => c)) {
    ses.seenMs = nowMs;
    const size = ses.mode === 'down' ? held[0]!.y : Math.abs(held[1]!.x - held[0]!.x);
    // let go: back out past where the clay has got to
    if (size > ses.size0 * ses.s + SQUASH_RELEASE_MM * (ses.mode === 'down' ? 1 : 2)) done = true;
    else if (dt > 0) ses.s = Math.max(ses.min, Math.min(ses.s, size / ses.size0), ses.s - (speed * dt) / ses.size0);
  } else if (nowMs - ses.seenMs > CLAY_FORGET_MS) done = true;

  const scale = squashScale(ses.mode, ses.s, volume);
  for (const c of contacts) frame.states.set(c.id, ses.ids.includes(c.id) ? 'free' : 'idle');
  if (!done) {
    frame.squash = scale;
    if (ses.s < 1) for (const id of ses.ids) frame.acting.add(id);
    for (const c of held) if (c) { const m = memory.get(c.id); if (m) { m.seenMs = nowMs; m.x = c.x; m.y = c.y; } }
    return true;
  }
  squashes.delete(memory);
  // every contact starts over: after the form changed size under them, one that is inside it
  // must come out before it shapes anything
  memory.clear();
  if (ses.s < 1 - 1e-3) {
    ed.rescale(scale.xz, scale.y);
    frame.baked = scale;
  }
  return true;
}

/** the height of the highest sample that may hold clay, mm */
const sampleTop = (c: DenseClay) => (c.ny - 2 - 0.5) * c.cell;

/** True when there is clay within r mm of a point (clay frame): where a pinch would take
 *  hold of it. */
export function clayNear(clay: Clay, x: number, y: number, z: number, r: number): boolean {
  const g = r / clay.cell, fi = gridI(clay, x), fj = gridJ(clay, y), fk = gridK(clay, z);
  for (let k = Math.max(1, Math.floor(fk - g)); k <= Math.min(clay.nz - 2, Math.ceil(fk + g)); k++) {
    for (let j = Math.max(1, Math.floor(fj - g)); j <= Math.min(clay.ny - 2, Math.ceil(fj + g)); j++) {
      for (let i = Math.max(1, Math.floor(fi - g)); i <= Math.min(clay.nx - 2, Math.ceil(fi + g)); i++) {
        if ((i - fi) ** 2 + (j - fj) ** 2 + (k - fk) ** 2 <= g * g && getSample(clay, i, j, k) > ISO) return true;
      }
    }
  }
  return false;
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
  const d0 = fieldAt(c, x, y, z);
  if (fixed) return march(c, x, y, z, r, maxInside, fixed, d0);
  // into the clay: the density gradient at about the finger's size
  const h = Math.max(c.cell, r / 2);
  let gx = fieldAt(c, x + h, y, z) - fieldAt(c, x - h, y, z);
  let gy = fieldAt(c, x, y + h, z) - fieldAt(c, x, y - h, z);
  let gz = fieldAt(c, x, y, z + h) - fieldAt(c, x, y, z - h);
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
  const at = (t: number) => fieldAt(c, x + n[0] * t, y + n[1] * t, z + n[2] * t);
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


/** The buffers a touch works in, kept between touches and grown as needed. */
let snapBuf = new Int16Array(0);
/** where each sample's clay came from, as a displacement in cells (3 per sample of the box) */
let mapBuf: Float32Array = new Float32Array(0), mapPrev: Float32Array = new Float32Array(0);
/** this frame's step at the nodes of a coarse lattice (3 per node) */
let nodeBuf = new Float32Array(0);
/** columns of a ring (annulus()): grid i, k and distance from the axis in cells */
let colI = new Int32Array(0), colK = new Int32Array(0), colRho = new Float64Array(0);
const tmp3 = new Float64Array(3);

/** A touch that moves clay. It keeps the clay as it was when the touch began and, for every
 *  sample the brushes have reached, where in that snapshot its clay came from. */
class Deform {
  readonly snap: Int16Array;
  /** every sample this touch has written */
  box: SampleBox | null = null;
  // 'spot': the map is a box of lattice nodes (mb), h samples apart, with a displacement
  // each (in cells), in mapBuf
  private mb: SampleBox | null = null;
  private readonly h: number;
  // 'ring': the map is the same at every angle: a displacement (out from the axis, up) per
  // (distance from the axis, height), one cell apart
  private readonly nr: number;
  private readonly ringMap: Float32Array;

  // 'ring' (throwing): the clay above the touch rises by `lift` cells, fading in over
  // liftReach cells above the highest ring (liftY, in cells; -1 before the first ring), so
  // that the clay pushed in comes back as height. dV: clay gained (+) or lost (-) since the
  // snapshot over every sample this touch wrote, in cells (fill units).
  private lift = 0;
  /** the part of the ring map this touch has written: r0, r1, j0, j1 (cells; empty: r1 < r0) */
  private readonly groove = [0, -1, 0, -1];
  private liftY = -1;
  private liftReach = 1;
  private dV = 0;
  /** the snapshot's clay: its radius from the axis and its top, in cells */
  private readonly rMax: number;
  private readonly topJ: number;

  constructor(readonly target: Clay, private readonly clay: DenseClay, readonly mode: 'spot' | 'ring', private readonly keep = 1) {
    const n = clay.data.length;
    if (snapBuf.length !== n) snapBuf = new Int16Array(n);
    snapBuf.set(clay.data);
    this.snap = snapBuf;
    this.h = Math.max(1, Math.round(2 / clay.cell));
    this.nr = Math.ceil(Math.hypot((clay.nx - 1) / 2, (clay.nz - 1) / 2)) + 3;
    this.ringMap = mode === 'ring' ? new Float32Array(2 * this.nr * clay.ny) : new Float32Array(0);
    const b = mode === 'ring' ? clayBounds(target) : null;
    this.rMax = b ? Math.ceil(Math.max(-b.min[0], b.max[0], -b.min[2], b.max[2]) / clay.cell) + 2 : 0;
    this.topJ = b ? Math.ceil(gridJ(clay, b.max[1])) + 1 : 0;
    // Bricks with nothing but air, or nothing but clay, for two bricks all round: whatever
    // clay ends up there came from the same, as long as nothing has moved further than that,
    // so their samples need no work. Most of what a brush reaches is such bricks.
    const { bx, by, bz } = target, B = target.bricks;
    let st = new Uint8Array(B.length);
    for (let n = 0; n < B.length; n++) st[n] = !B[n] ? 1 : B[n] === SOLID_BRICK ? 2 : 0;
    for (const [stepN, len] of [[1, bx], [bx, by], [bx * by, bz]] as const) {
      const out = new Uint8Array(B.length);
      for (let n = 0; n < B.length; n++) {
        const v = st[n], pos = Math.floor(n / stepN) % len;
        if (!v) continue;
        let same = true;
        for (let d = -2; d <= 2 && same; d++) {
          const q = pos + d;
          same = q < 0 || q >= len ? v === 1 : st[n + d * stepN] === v; // beyond the grid is air
        }
        if (same) out[n] = v;
      }
      st = out;
    }
    this.plain = st;
  }

  /** per brick: 1 all air, 2 all clay, for two bricks all round; 0 otherwise */
  private readonly plain: Uint8Array;
  /** the furthest any clay has been moved, cells: beyond 15 the plain bricks can't be trusted */
  private far = 0;

  step(ed: Editor, ops: Op[]): void {
    // no brush moves the clay further than half its radius in one go: the step is undone to
    // find where clay came from, and that is only sure for small steps
    let parts = 1;
    for (const op of ops) parts = Math.max(parts, Math.ceil(Math.hypot(op.dx, op.dy, op.dz) / (0.5 * op.k.e[0])));
    parts = Math.min(parts, 4);
    for (let n = 0; n < parts; n++) {
      if (this.mode === 'ring') this.stepRing(ed, ops, 1 / parts);
      else this.stepSpot(ed, ops, 1 / parts);
    }
  }

  /** trilinear read of the snapshot at fractional grid coordinates; air outside the grid */
  private snapAt(fi: number, fj: number, fk: number): number {
    const c = this.clay;
    if (!(fi >= 0 && fj >= 0 && fk >= 0 && fi <= c.nx - 1 && fj <= c.ny - 1 && fk <= c.nz - 1)) return AIR;
    const i = Math.min(c.nx - 2, Math.floor(fi)), j = Math.min(c.ny - 2, Math.floor(fj)), k = Math.min(c.nz - 2, Math.floor(fk));
    const u = fi - i, v = fj - j, w = fk - k, sy = c.nx, sz = c.nx * c.ny, S = this.snap;
    const o = i + sy * j + sz * k;
    const a = S[o] * (1 - u) + S[o + 1] * u, b = S[o + sy] * (1 - u) + S[o + sy + 1] * u;
    const e = S[o + sz] * (1 - u) + S[o + sz + 1] * u, f = S[o + sz + sy] * (1 - u) + S[o + sz + sy + 1] * u;
    return (a * (1 - v) + b * v) * (1 - w) + (e * (1 - v) + f * v) * w;
  }

  /** How the brushes move the clay at a point this step (cells), into out. The bed does not
   *  give: a brush near it is mirrored in it, so nothing moves through it. */
  private brushes(ops: Op[], part: number, x: number, y: number, z: number, out: Float64Array): void {
    let ux = 0, uy = 0, uz = 0;
    for (const op of ops) {
      let rx = x - op.x, ry = y - op.y, rz = z - op.z;
      const reach = op.k.reach;
      if (op.slab > 0) {
        // a wall: within the slab, as if the point were level with the brush's center
        const len = Math.hypot(op.dx, op.dy, op.dz) || 1, a = (rx * op.dx + ry * op.dy + rz * op.dz) / len;
        const f = (Math.abs(a) < op.slab ? 1 : Math.max(0, 2 - Math.abs(a) / op.slab)) * a / len;
        rx -= f * op.dx; ry -= f * op.dy; rz -= f * op.dz;
      }
      const d2 = rx * rx + ry * ry + rz * rz;
      if (d2 < reach * reach) {
        kelvinletAt(op.k, rx, ry, rz, op.dx, op.dy, op.dz, tmp3);
        ux += tmp3[0] * part; uy += tmp3[1] * part; uz += tmp3[2] * part;
      }
      // its mirror image under the bed (the bed is at j = 0.5)
      const my = y - (1 - op.y), m2 = rx * rx + my * my + rz * rz;
      if (m2 < reach * reach) {
        kelvinletAt(op.k, rx, my, rz, op.dx, -op.dy, op.dz, tmp3);
        ux += tmp3[0] * part; uy += tmp3[1] * part; uz += tmp3[2] * part;
      }
    }
    out[0] = ux; out[1] = uy; out[2] = uz;
  }

  /** The stopped (or slowly turning) form: brushes move the clay around them. The map is kept
   *  on a lattice of nodes about 2 mm apart (what a brush does is smooth at that scale). */
  private stepSpot(ed: Editor, ops: Op[], part: number): void {
    const c = this.clay, { nx, ny, nz } = c, h = this.h;
    // the samples the brushes reach, and the nodes around them
    let i0 = nx, i1 = 0, j0 = ny, j1 = 0, k0 = nz, k1 = 0;
    for (const op of ops) {
      const r = op.k.reach;
      i0 = Math.min(i0, Math.floor(op.x - r)); i1 = Math.max(i1, Math.ceil(op.x + r));
      j0 = Math.min(j0, Math.floor(op.y - r)); j1 = Math.max(j1, Math.ceil(op.y + r));
      k0 = Math.min(k0, Math.floor(op.z - r)); k1 = Math.max(k1, Math.ceil(op.z + r));
    }
    i0 = Math.max(1, i0); j0 = Math.max(1, j0); k0 = Math.max(1, k0);
    i1 = Math.min(nx - 2, i1); j1 = Math.min(ny - 2, j1); k1 = Math.min(nz - 2, k1);
    if (i1 < i0 || j1 < j0 || k1 < k0) return;
    const a0 = Math.floor(i0 / h), b0 = Math.floor(j0 / h), c0 = Math.floor(k0 / h);
    const na = Math.ceil(i1 / h) - a0 + 1, nb = Math.ceil(j1 / h) - b0 + 1, nc = Math.ceil(k1 / h) - c0 + 1;
    // this frame's step at the nodes, already turned round: by how much the clay that ends
    // up at a node has moved (in cells)
    if (nodeBuf.length < 3 * na * nb * nc) nodeBuf = new Float32Array(3 * na * nb * nc);
    let far = 0;
    for (let cc = 0; cc < nc; cc++) for (let bb = 0; bb < nb; bb++) for (let aa = 0; aa < na; aa++) {
      const x = (a0 + aa) * h, y = (b0 + bb) * h, z = (c0 + cc) * h, o = 3 * (aa + na * (bb + nb * cc));
      this.brushes(ops, part, x, y, z, tmp3);
      // where did the clay now at x come from? p with p + u(p) = x: two rounds of p = x - u(p)
      if (tmp3[0] !== 0 || tmp3[1] !== 0 || tmp3[2] !== 0) this.brushes(ops, part, x - tmp3[0], y - tmp3[1], z - tmp3[2], tmp3);
      nodeBuf[o] = tmp3[0]; nodeBuf[o + 1] = tmp3[1]; nodeBuf[o + 2] = tmp3[2];
      far = Math.max(far, Math.abs(tmp3[0]), Math.abs(tmp3[1]), Math.abs(tmp3[2]));
    }
    if (far < 1e-4) return;
    this.far += far;
    // the map covers these nodes; keep how it was there (and a margin the step can reach into)
    this.cover({ i0: a0, j0: b0, k0: c0, i1: a0 + na - 1, j1: b0 + nb - 1, k1: c0 + nc - 1 });
    const mb = this.mb!, mw = mb.i1 - mb.i0 + 1, mh = mb.j1 - mb.j0 + 1, md = mb.k1 - mb.k0 + 1;
    const m = Math.ceil(far / h) + 1;
    const p0i = Math.max(mb.i0, a0 - m), p1i = Math.min(mb.i1, a0 + na - 1 + m), p0j = Math.max(mb.j0, b0 - m), p1j = Math.min(mb.j1, b0 + nb - 1 + m);
    const p0k = Math.max(mb.k0, c0 - m), p1k = Math.min(mb.k1, c0 + nc - 1 + m);
    const pw = p1i - p0i + 1, ph = p1j - p0j + 1, pd = p1k - p0k + 1;
    if (mapPrev.length < 3 * pw * ph * pd) mapPrev = new Float32Array(3 * pw * ph * pd);
    for (let k = p0k; k <= p1k; k++) for (let j = p0j; j <= p1j; j++) {
      const src = 3 * ((p0i - mb.i0) + mw * ((j - mb.j0) + mh * (k - mb.k0)));
      mapPrev.set(mapBuf.subarray(src, src + 3 * pw), 3 * (pw * ((j - p0j) + ph * (k - p0k))));
    }
    // the clay at a node came from p this step, and the clay at p from where the map said
    for (let cc = 0; cc < nc; cc++) for (let bb = 0; bb < nb; bb++) for (let aa = 0; aa < na; aa++) {
      const o = 3 * (aa + na * (bb + nb * cc));
      const wx = nodeBuf[o], wy = nodeBuf[o + 1], wz = nodeBuf[o + 2];
      if (wx === 0 && wy === 0 && wz === 0) continue;
      // the map as it was at p, in node coordinates; nothing outside what was kept
      const x = a0 + aa - wx / h - p0i, y = b0 + bb - wy / h - p0j, z = c0 + cc - wz / h - p0k;
      let ux = wx, uy = wy, uz = wz;
      if (x >= 0 && y >= 0 && z >= 0 && x <= pw - 1 && y <= ph - 1 && z <= pd - 1 && pw > 1 && ph > 1 && pd > 1) {
        // cubic, not linear: the map is re-sampled every step of a touch, and linear
        // re-sampling blurs it a little each time, so a pulled tip would sag behind the pinch
        const i = Math.min(pw - 2, Math.floor(x)), j = Math.min(ph - 2, Math.floor(y)), k = Math.min(pd - 2, Math.floor(z));
        cubicW(x - i, wa); cubicW(y - j, wb); cubicW(z - k, wc);
        for (let qk = 0; qk < 4; qk++) {
          const kk = Math.min(pd - 1, Math.max(0, k + qk - 1)), fk = wc[qk];
          if (fk === 0) continue;
          for (let qj = 0; qj < 4; qj++) {
            const jj = Math.min(ph - 1, Math.max(0, j + qj - 1)), fjk = wb[qj] * fk;
            if (fjk === 0) continue;
            const row = pw * (jj + ph * kk);
            for (let qi = 0; qi < 4; qi++) {
              const wt = wa[qi] * fjk;
              if (wt === 0) continue;
              const po = 3 * (row + Math.min(pw - 1, Math.max(0, i + qi - 1)));
              ux += wt * mapPrev[po]; uy += wt * mapPrev[po + 1]; uz += wt * mapPrev[po + 2];
            }
          }
        }
      }
      const mo = 3 * ((a0 + aa - mb.i0) + mw * ((b0 + bb - mb.j0) + mh * (c0 + cc - mb.k0)));
      mapBuf[mo] = ux; mapBuf[mo + 1] = uy; mapBuf[mo + 2] = uz;
    }
    // read the clay from the snapshot through the map, in every lattice cell the step touched
    const D = c.data, sy = nx, sz = nx * ny, M = mapBuf, sa = 3, sb = 3 * mw, sc = 3 * mw * mh;
    const plain = this.far < 15 ? this.plain : null, bx = this.target.bx, bxy = bx * this.target.by;
    void md;
    for (let cc = 0; cc < nc - 1; cc++) for (let bb = 0; bb < nb - 1; bb++) for (let aa = 0; aa < na - 1; aa++) {
      // a cell none of whose corners moved this step is as it was
      let moved = false;
      for (let q = 0; q < 8 && !moved; q++) {
        const o = 3 * ((aa + (q & 1)) + na * ((bb + (q >> 1 & 1)) + nb * (cc + (q >> 2))));
        moved = nodeBuf[o] !== 0 || nodeBuf[o + 1] !== 0 || nodeBuf[o + 2] !== 0;
      }
      if (!moved) continue;
      const ci0 = (a0 + aa) * h, cj0 = (b0 + bb) * h, ck0 = (c0 + cc) * h;
      if (plain && plain[(ci0 >> 3) + (cj0 >> 3) * bx + (ck0 >> 3) * bxy] && plain[((ci0 + h - 1) >> 3) + ((cj0 + h - 1) >> 3) * bx + ((ck0 + h - 1) >> 3) * bxy]) continue; // nothing but air or clay near
      const o = 3 * ((a0 + aa - mb.i0) + mw * ((b0 + bb - mb.j0) + mh * (c0 + cc - mb.k0)));
      for (let dk = 0; dk < h; dk++) {
        const k = ck0 + dk, vc = dk / h;
        if (k < k0 || k > k1) continue;
        for (let dj = 0; dj < h; dj++) {
          const j = cj0 + dj, vb = dj / h;
          if (j < j0 || j > j1) continue;
          const w00 = (1 - vb) * (1 - vc), w10 = vb * (1 - vc), w01 = (1 - vb) * vc, w11 = vb * vc;
          for (let di = 0; di < h; di++) {
            const i = ci0 + di, va = di / h, ua = 1 - va;
            if (i < i0 || i > i1) continue;
            const ux = (M[o] * ua + M[o + sa] * va) * w00 + (M[o + sb] * ua + M[o + sb + sa] * va) * w10 + (M[o + sc] * ua + M[o + sc + sa] * va) * w01 + (M[o + sc + sb] * ua + M[o + sc + sb + sa] * va) * w11;
            const uy = (M[o + 1] * ua + M[o + sa + 1] * va) * w00 + (M[o + sb + 1] * ua + M[o + sb + sa + 1] * va) * w10 + (M[o + sc + 1] * ua + M[o + sc + sa + 1] * va) * w01 + (M[o + sc + sb + 1] * ua + M[o + sc + sb + sa + 1] * va) * w11;
            const uz = (M[o + 2] * ua + M[o + sa + 2] * va) * w00 + (M[o + sb + 2] * ua + M[o + sb + sa + 2] * va) * w10 + (M[o + sc + 2] * ua + M[o + sc + sa + 2] * va) * w01 + (M[o + sc + sb + 2] * ua + M[o + sc + sb + sa + 2] * va) * w11;
            const v = Math.round(this.snapAt(i - ux, j - uy, k - uz));
            if (v !== D[i + sy * j + sz * k]) ed.set(i, j, k, v);
          }
        }
      }
    }
    this.box = union(this.box, { i0, j0, k0, i1, j1, k1 });
  }

  /** Make the map cover a box of nodes: grown with room to spare, what it held kept. */
  private cover(b: SampleBox): void {
    const mb = this.mb;
    if (mb && b.i0 >= mb.i0 && b.i1 <= mb.i1 && b.j0 >= mb.j0 && b.j1 <= mb.j1 && b.k0 >= mb.k0 && b.k1 <= mb.k1) return;
    const pad = mb ? 8 : 3;
    const nb: SampleBox = {
      i0: Math.min(b.i0 - pad, mb?.i0 ?? Infinity), i1: Math.max(b.i1 + pad, mb?.i1 ?? -Infinity),
      j0: Math.min(b.j0 - pad, mb?.j0 ?? Infinity), j1: Math.max(b.j1 + pad, mb?.j1 ?? -Infinity),
      k0: Math.min(b.k0 - pad, mb?.k0 ?? Infinity), k1: Math.max(b.k1 + pad, mb?.k1 ?? -Infinity),
    };
    const w = nb.i1 - nb.i0 + 1, hh = nb.j1 - nb.j0 + 1, d = nb.k1 - nb.k0 + 1;
    const next = new Float32Array(3 * w * hh * d);
    if (mb) {
      const ow = mb.i1 - mb.i0 + 1, oh = mb.j1 - mb.j0 + 1;
      for (let k = mb.k0; k <= mb.k1; k++) for (let j = mb.j0; j <= mb.j1; j++) {
        const src = 3 * (ow * ((j - mb.j0) + oh * (k - mb.k0)));
        next.set(mapBuf.subarray(src, src + 3 * ow), 3 * ((mb.i0 - nb.i0) + w * ((j - nb.j0) + hh * (k - nb.k0))));
      }
    }
    mapBuf = next;
    this.mb = nb;
  }

  /** How a ring brush moves the clay at (rho, y) on the axis plane this step (cells): the
   *  brush repeated all round the axis at its distance from it, scaled so the ring itself
   *  moves by what was asked. Into out[0] (out from the axis) and out[1] (up). */
  private ringBrushes(rings: Ring[], part: number, rho: number, y: number, out: Float64Array): void {
    let ur = 0, uy = 0;
    for (const g of rings) {
      for (let image = 0; image < 2; image++) {
        const yc = image ? 1 - g.y : g.y, dy = image ? -g.dy : g.dy; // the mirror image under the bed
        if (Math.hypot(rho - g.rho, y - yc) >= g.k.reach) continue;
        const f = part * g.scale;
        ringSum(g, rho, y - yc, dy, tmp3);
        ur += tmp3[0] * f; uy += tmp3[1] * f;
      }
    }
    out[0] = ur; out[1] = uy;
  }

  /** The spinning wheel: every brush shapes the whole ring at its height. */
  private stepRing(ed: Editor, ops: Op[], part: number): void {
    const c = this.clay, { nx, ny, nz } = c, ci = (nx - 1) / 2, ck = (nz - 1) / 2, nr = this.nr;
    // each brush as a ring: its distance from the axis and its push out from the axis and up
    const rings: Ring[] = [];
    let r0 = nr, r1 = 0, j0 = ny, j1 = 0;
    for (const op of ops) {
      const x = op.x - ci, z = op.z - ck, rho = Math.hypot(x, z);
      const g: Ring = { rho, y: op.y, dr: rho > 1e-6 ? (op.dx * x + op.dz * z) / rho : 0, dy: op.dy, k: op.k, scale: 1, slab: op.slab };
      // the scale that makes the ring itself move by (dr, dy)
      ringSum(g, rho, 0, g.dy, tmp3);
      const dot = tmp3[0] * g.dr + tmp3[1] * g.dy, want = g.dr * g.dr + g.dy * g.dy;
      if (!(want > 1e-12) || !(dot > 1e-12)) continue;
      g.scale = Math.min(4, want / dot);
      rings.push(g);
      r0 = Math.min(r0, Math.floor(rho - op.k.reach)); r1 = Math.max(r1, Math.ceil(rho + op.k.reach));
      j0 = Math.min(j0, Math.floor(op.y - op.k.reach)); j1 = Math.max(j1, Math.ceil(op.y + op.k.reach));
    }
    if (!rings.length) return;
    // the clay above the highest ring is what rises
    for (const g of rings) { if (g.y > this.liftY) this.liftY = g.y; if (g.k.reach > this.liftReach) this.liftReach = g.k.reach; }
    r0 = Math.max(0, r0); r1 = Math.min(nr - 2, r1); j0 = Math.max(1, j0); j1 = Math.min(ny - 2, j1);
    if (r1 < r0 || j1 < j0) return;
    // the step on a lattice about 2 mm apart, turned round as in stepSpot
    const h = Math.max(1, Math.round(2 / c.cell));
    const a0 = Math.floor(r0 / h), b0 = Math.floor(j0 / h), na = Math.ceil(r1 / h) - a0 + 1, nb = Math.ceil(j1 / h) - b0 + 1;
    if (nodeBuf.length < 3 * na * nb) nodeBuf = new Float32Array(3 * na * nb);
    let far = 0;
    for (let bb = 0; bb < nb; bb++) for (let aa = 0; aa < na; aa++) {
      const rho = (a0 + aa) * h, y = (b0 + bb) * h, o = 2 * (aa + na * bb);
      this.ringBrushes(rings, part, rho, y, tmp3);
      if (tmp3[0] !== 0 || tmp3[1] !== 0) this.ringBrushes(rings, part, Math.abs(rho - tmp3[0]), y - tmp3[1], tmp3);
      if (rho === 0) tmp3[0] = 0; // on the axis nothing moves sideways
      nodeBuf[o] = tmp3[0]; nodeBuf[o + 1] = tmp3[1];
      far = Math.max(far, Math.abs(tmp3[0]), Math.abs(tmp3[1]));
    }
    if (far < 1e-4) return;
    // the map, one cell apart in (distance from the axis, height): as it was, then with the step
    const M = this.ringMap;
    if (mapPrev.length < M.length) mapPrev = new Float32Array(M.length);
    mapPrev.set(M);
    const mapAt = (src: Float32Array, rho: number, y: number, out: Float64Array): void => {
      const fr = Math.min(nr - 1.001, Math.abs(rho)), fy = Math.min(ny - 1.001, Math.max(0, y));
      const a = Math.floor(fr), b = Math.floor(fy), u = fr - a, v = fy - b, o = 2 * (a + nr * b);
      out[0] = (src[o] * (1 - u) + src[o + 2] * u) * (1 - v) + (src[o + 2 * nr] * (1 - u) + src[o + 2 * nr + 2] * u) * v;
      out[1] = (src[o + 1] * (1 - u) + src[o + 3] * u) * (1 - v) + (src[o + 2 * nr + 1] * (1 - u) + src[o + 2 * nr + 3] * u) * v;
    };
    for (let j = j0; j <= j1; j++) {
      const fb = j / h - b0, bb = Math.min(nb - 2, Math.floor(fb)), vb = fb - bb;
      for (let a = r0; a <= r1; a++) {
        const fa = a / h - a0, aa = Math.min(na - 2, Math.floor(fa)), va = fa - aa, o = 2 * (aa + na * bb);
        const wr = (nodeBuf[o] * (1 - va) + nodeBuf[o + 2] * va) * (1 - vb) + (nodeBuf[o + 2 * na] * (1 - va) + nodeBuf[o + 2 * na + 2] * va) * vb;
        const wy = (nodeBuf[o + 1] * (1 - va) + nodeBuf[o + 3] * va) * (1 - vb) + (nodeBuf[o + 2 * na + 1] * (1 - va) + nodeBuf[o + 2 * na + 3] * va) * vb;
        if (wr === 0 && wy === 0) continue;
        mapAt(mapPrev, a - wr, j - wy, tmp3);
        M[2 * (a + nr * j)] = a === 0 ? 0 : wr + tmp3[0];
        M[2 * (a + nr * j) + 1] = wy + tmp3[1];
      }
    }
    this.far += far;
    // the groove so far: the rows of the map this touch has written
    const g = this.groove;
    if (g[1] < g[0]) { g[0] = r0; g[1] = r1; g[2] = j0; g[3] = j1; }
    else { g[0] = Math.min(g[0], r0); g[1] = Math.max(g[1], r1); g[2] = Math.min(g[2], j0); g[3] = Math.max(g[3], j1); }
    this.writeRing(ed, r0, r1, j0, j1);
    this.raise();
  }

  /** How far the clay at height j (cells) has risen. */
  private liftAt(j: number): number {
    if (this.lift === 0 || this.liftY < 0) return 0;
    const t = (j - this.liftY) / this.liftReach;
    if (t <= 0) return 0;
    if (t >= 1) return this.lift;
    return this.lift * t * t * (3 - 2 * t);
  }

  /** The height (cells) the clay now at j came from: the rise undone. The rise only goes up
   *  and never folds over, so this is a bisection on a monotone map. */
  private unlift(j: number): number {
    if (this.lift === 0 || j <= this.liftY) return j;
    let lo = Math.max(this.liftY, Math.min(j, j - this.lift)), hi = Math.max(j, j - this.lift);
    for (let n = 0; n < 24; n++) {
      const m = (lo + hi) / 2;
      if (m + this.liftAt(m) < j) lo = m; else hi = m;
    }
    return (lo + hi) / 2;
  }

  /** Read the ring's clay from the snapshot: through the rise (the clay above the touch), then
   *  through the map (the groove). Rows r0..r1 x j0..j1 hold the groove; with a rise, every
   *  column of the form from the touch up is read too. */
  private writeRing(ed: Editor, r0: number, r1: number, j0: number, j1: number): void {
    const c = this.clay, { nx, ny, nz } = c, ci = (nx - 1) / 2, ck = (nz - 1) / 2, M = this.ringMap, nr = this.nr;
    const lifting = this.lift !== 0 && this.liftY >= 0;
    const R = lifting ? Math.max(r1 + 1, this.rMax) : r1 + 1;
    const jb = lifting ? Math.max(1, Math.min(j0, Math.floor(this.liftY))) : j0;
    const jt = lifting ? Math.min(ny - 2, Math.max(j1, Math.ceil(this.topJ + Math.max(0, this.lift)) + 2)) : j1;
    const cols = ed.annulus(lifting ? 0 : r0 * c.cell, R * c.cell);
    const D = c.data, sy = nx, sz = nx * ny;
    const plain = this.far < 15 ? this.plain : null, bx = this.target.bx, bxy = bx * this.target.by;
    let bi0 = nx, bi1 = 0, bk0 = nz, bk1 = 0;
    const before = ed.removed;
    const rows = new Float64Array(jt - jb + 1);
    for (let j = jb; j <= jt; j++) rows[j - jb] = this.unlift(j);
    for (let q = 0; q < cols; q++) {
      const i = colI[q], k = colK[q], rho = colRho[q];
      const groove = rho >= r0 - 1 && rho <= r1 + 1;
      if (!groove && !lifting) continue;
      if (i < bi0) bi0 = i; if (i > bi1) bi1 = i; if (k < bk0) bk0 = k; if (k > bk1) bk1 = k;
      const col = (i >> 3) + (k >> 3) * bxy;
      for (let j = jb; j <= jt; j++) {
        if (!lifting && plain && plain[col + (j >> 3) * bx]) { j |= 7; continue; } // nothing but air or clay near
        const jl = lifting ? rows[j - jb] : j; // the rise undone
        if (lifting && plain) {
          // where this sample's clay comes from is all air or all clay, two bricks round
          const st = plain[col + (Math.floor(jl) >> 3) * bx];
          if (st) {
            const v = st === 2 ? SOLID : AIR;
            if (v !== D[i + sy * j + sz * k]) ed.set(i, j, k, v);
            continue;
          }
        }
        let ur = 0, uy = 0;
        if (groove && jl >= j0 - 1 && jl <= j1 + 1) {
          const fr = Math.min(nr - 1.001, rho), fy = Math.min(ny - 1.001, Math.max(0, jl));
          const a = Math.floor(fr), bq = Math.floor(fy), u = fr - a, v = fy - bq, o = 2 * (a + nr * bq);
          ur = (M[o] * (1 - u) + M[o + 2] * u) * (1 - v) + (M[o + 2 * nr] * (1 - u) + M[o + 2 * nr + 2] * u) * v;
          uy = (M[o + 1] * (1 - u) + M[o + 3] * u) * (1 - v) + (M[o + 2 * nr + 1] * (1 - u) + M[o + 2 * nr + 3] * u) * v;
        }
        if (ur === 0 && uy === 0 && jl === j) continue;
        const sc = rho > 1e-6 ? Math.abs(rho - ur) / rho : 1; // the same angle, nearer or further
        const v = Math.round(this.snapAt(ci + (i - ci) * sc, jl - uy, ck + (k - ck) * sc));
        if (v !== D[i + sy * j + sz * k]) ed.set(i, j, k, v);
      }
    }
    this.dV -= ed.removed - before;
    if (bi1 >= bi0) this.box = union(this.box, { i0: bi0, j0: jb, k0: bk0, i1: bi1, j1: jt, k1: bk1 });
  }

  /** Set the rise so the clay comes back: what the touch has pushed in (dV), over how much
   *  the form grows per cell of rise, by the keep-volume share. Raising the clay above the
   *  touch makes each column of the form taller by the rise at its top, so the growth is the
   *  sum over the columns of how far up the ramp their tops are. Used by the next step (and
   *  settle()). */
  private raise(): void {
    if (this.keep <= 0 || this.liftY < 0 || this.dV === 0) return;
    const c = this.clay, D = c.data, sy = c.nx, sz = c.nx * c.ny, ci = (c.nx - 1) / 2, ck = (c.nz - 1) / 2;
    const R2 = this.rMax * this.rMax, jTop = Math.min(c.ny - 2, Math.ceil(this.topJ + Math.max(0, this.lift)) + 2);
    const jLow = Math.max(1, Math.floor(this.liftY));
    let area = 0;
    for (let k = Math.max(1, Math.floor(ck - this.rMax)); k <= Math.min(c.nz - 2, Math.ceil(ck + this.rMax)); k++) {
      for (let i = Math.max(1, Math.floor(ci - this.rMax)); i <= Math.min(c.nx - 2, Math.ceil(ci + this.rMax)); i++) {
        if ((i - ci) ** 2 + (k - ck) ** 2 > R2) continue;
        const o = i + sz * k;
        let j = jTop;
        while (j >= jLow && D[o + sy * j] <= ISO) j--;
        if (j < jLow) continue; // the column's clay ends below the touch
        // the top's height before the rise, and how far up the ramp that is
        const y0 = this.unlift(j), t = (y0 - this.liftY) / this.liftReach;
        area += t >= 1 ? 1 : t * t * (3 - 2 * t);
      }
    }
    if (area < 4) return; // nothing above to raise (the touch is at the top)
    const room = Math.min(c.ny - 3 - this.topJ, 2 * this.liftReach); // never a tower, nor past the top of the volume
    const next = Math.max(-this.topJ / 2, Math.min(room, this.lift - (this.keep * this.dV) / area));
    this.lift = next;
  }

  /** The touch ends: bring the rise to where it keeps the volume, and write it. */
  settle(ed: Editor): void {
    if (this.mode !== 'ring' || this.liftY < 0) return;
    for (let n = 0; n < 2; n++) {
      const was = this.lift;
      this.raise();
      if (Math.abs(this.lift - was) < 0.02) break;
      const g = this.groove;
      this.writeRing(ed, g[0], g[1], g[2], g[3]); // the groove as it is, with the new rise
    }
  }
}

const wa = new Float64Array(4), wb = new Float64Array(4), wc = new Float64Array(4);
/** Catmull-Rom weights for the four samples around t in [0, 1] (at -1, 0, 1, 2) */
function cubicW(t: number, w: Float64Array): void {
  const t2 = t * t, t3 = t2 * t;
  w[0] = (-t3 + 2 * t2 - t) / 2;
  w[1] = (3 * t3 - 5 * t2 + 2) / 2;
  w[2] = (-3 * t3 + 4 * t2 + t) / 2;
  w[3] = (t3 - t2) / 2;
}

/** A brush on the spinning wheel: where it is on the axis plane, and its push (cells). */
type Ring = { rho: number; y: number; dr: number; dy: number; k: Kelvinlet; scale: number; slab: number };

/** The brush of a ring summed round the axis, at a point on the axis plane `ry` above the
 *  ring and `rho` from the axis: out[0] out from the axis, out[1] up. Only the part of the
 *  ring within the brush's reach of the point counts. */
function ringSum(g: Ring, rho: number, ry: number, dy: number, out: Float64Array): void {
  const k = g.k;
  if (g.rho < 1e-3) { // on the axis: one brush, pushing up or down
    kelvinletAt(k, rho, ry, 0, 0, dy, 0, sum3);
    out[0] = sum3[0]; out[1] = sum3[1];
    return;
  }
  // steps of half the brush's radius along the ring, over the arc within reach
  const arc = Math.min(Math.PI, (1.2 * k.reach + Math.abs(rho - g.rho)) / g.rho);
  const n = Math.max(1, Math.ceil(arc / Math.min(Math.PI / 8, (0.5 * k.e[0]) / g.rho)));
  const step = arc / n;
  let ur = 0, uy = 0;
  for (let m = -n; m <= n; m++) {
    if (arc === Math.PI && m === -n) continue; // the far point once
    const t = m * step, ct = Math.cos(t), st = Math.sin(t);
    let rx = rho - g.rho * ct, rY = ry, rz = -g.rho * st;
    const dx = g.dr * ct, dz = g.dr * st;
    if (g.slab > 0) {
      // a wall: within the slab, as if the point were level with the brush's center (see Op.slab)
      const len = Math.hypot(g.dr, dy) || 1, a = (rx * dx + rY * dy + rz * dz) / len;
      const f = (Math.abs(a) < g.slab ? 1 : Math.max(0, 2 - Math.abs(a) / g.slab)) * a / len;
      rx -= f * dx; rY -= f * dy; rz -= f * dz;
    }
    kelvinletAt(k, rx, rY, rz, dx, dy, dz, sum3);
    ur += sum3[0]; uy += sum3[1];
  }
  out[0] = ur; out[1] = uy;
}
const sum3 = new Float64Array(3);

let scratch = new Int16Array(0);
/** polish(): the listed samples' indices, grid coordinates, blend weight and share of the
 *  volume given back */
let listO = new Int32Array(0), listI = new Int16Array(0), listJ = new Int16Array(0), listK = new Int16Array(0);
let listW = new Float32Array(0), listG = new Float32Array(0);

/** The operations on the grid. Never writes the outermost samples (they stay air, which keeps
 *  the surface closed) and tracks what changed. */
class Editor {
  writes = 0;
  /** clay removed minus clay added, in cells */
  removed = 0;
  private readonly D: Int16Array;
  private readonly sy: number;
  private readonly sz: number;

  constructor(private readonly clay: DenseClay, private readonly frame: SculptFrame, private readonly beforeChange?: () => void) {
    this.D = clay.data;
    this.sy = clay.nx;
    this.sz = clay.nx * clay.ny;
  }

  set(i: number, j: number, k: number, value: number): void {
    const o = i + this.sy * j + this.sz * k, old = this.D[o];
    const v = value < AIR ? AIR : value > SOLID ? SOLID : value;
    if (v === old) return;
    if (!this.frame.changed) { this.beforeChange?.(); this.frame.changed = true; }
    this.D[o] = v;
    this.removed += fillOf(old) - fillOf(v);
    this.writes++;
    this.grow(i, i, j <= BAND_CELLS ? 0 : j, j, k, k); // the layers by the bed are redone with it (fixBed)
  }

  private grow(i0: number, i1: number, j0: number, j1: number, k0: number, k1: number): void {
    const d = this.frame.dirty;
    if (!d) this.frame.dirty = { i0, j0, k0, i1, j1, k1 };
    else {
      if (i0 < d.i0) d.i0 = i0; if (i1 > d.i1) d.i1 = i1;
      if (j0 < d.j0) d.j0 = j0; if (j1 > d.j1) d.j1 = j1;
      if (k0 < d.k0) d.k0 = k0; if (k1 > d.k1) d.k1 = k1;
    }
  }

  /** Samples in a box were written directly (redistance): count them as changed. */
  touched(box: SampleBox | null): void {
    if (!box) return;
    if (!this.frame.changed) { this.beforeChange?.(); this.frame.changed = true; }
    this.writes++;
    this.grow(box.i0, box.i1, box.j0, box.j1, box.k0, box.k1);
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
   *  floor. Returns the box it worked in. */
  carve(x: number, y: number, z: number, r: number, amount: number, n: [number, number, number], wallMin: number): SampleBox {
    const c = this.clay, [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, r + BAND_CELLS * c.cell);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    const ox = -((c.nx - 1) / 2) * c.cell, oy = -0.5 * c.cell, oz = -((c.nz - 1) / 2) * c.cell;
    const behind = wallMin + c.cell; // a sample at the surface carries half a cell of the wall
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const old = this.D[i + this.sy * j + this.sz * k];
      if (old === AIR) continue;
      // what the clay may be here: the field of everything outside the sphere
      const allowed = fieldOf(this.dist(i, j, k, fi, fj, fk) - r, c.cell);
      if (old <= allowed) continue;
      const px = ox + i * c.cell, py = oy + j * c.cell, pz = oz + k * c.cell;
      if (fieldAt(c, px + n[0] * behind, py + n[1] * behind, pz + n[2] * behind) <= ISO) continue; // too thin behind
      this.set(i, j, k, Math.max(allowed, Math.floor(old - (old - allowed) * amount)));
    }
    return { i0, j0, k0, i1, j1, k1 };
  }

  /** The grid columns whose axis distance is rho0..rho1 (mm), into the shared scratch arrays
   *  (colRho in cells). Returns how many. Only the columns of the ring are visited. */
  annulus(rho0: number, rho1: number): number {
    const c = this.clay, ci = (c.nx - 1) / 2, ck = (c.nz - 1) / 2;
    if (colI.length < c.nx * c.nz) { colI = new Int32Array(c.nx * c.nz); colK = new Int32Array(c.nx * c.nz); colRho = new Float64Array(c.nx * c.nz); }
    const lo = Math.max(0, rho0) / c.cell, g = Math.max(0, rho1) / c.cell, lo2 = lo * lo, hi2 = g * g;
    const k0 = Math.max(1, Math.floor(ck - g)), k1 = Math.min(c.nz - 2, Math.ceil(ck + g));
    let n = 0;
    for (let k = k0; k <= k1; k++) {
      const z = k - ck, rest = hi2 - z * z;
      if (rest < 0) continue;
      const w = Math.sqrt(rest);
      const i0 = Math.max(1, Math.floor(ci - w)), i1 = Math.min(c.nx - 2, Math.ceil(ci + w));
      for (let i = i0; i <= i1; i++) {
        const x = i - ci, r2 = x * x + z * z;
        if (r2 < lo2 || r2 > hi2) continue;
        colI[n] = i; colK[n] = k; colRho[n] = Math.sqrt(r2); n++;
      }
    }
    return n;
  }

  /** One pass of smoothing under a pad: the samples within r of a surface point are blended,
   *  and what that takes off (or adds) is spread over a somewhat wider patch. */
  polishSpot(x: number, y: number, z: number, r: number, wallMin: number, stride: number): SampleBox | null {
    const c = this.clay, rg = r + POLISH_SPREAD_MM, [i0, i1, j0, j1, k0, k1] = this.box(x, y, z, rg);
    const fi = gridI(c, x), fj = gridJ(c, y), fk = gridK(c, z);
    this.listStart();
    for (let k = k0; k <= k1; k++) for (let j = Math.max(1, j0); j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = this.dist(i, j, k, fi, fj, fk);
      if (d < rg) this.listAdd(i, j, k, d < r ? 1 - d / r : 0, Math.min(1, 2 * (1 - d / rg)));
    }
    return this.polish(wallMin, stride);
  }

  /** One pass of smoothing for a whole ring (the wheel is spinning): the samples within r of
   *  the circle at distance rc from the axis and height yc. */
  polishRing(rc: number, yc: number, r: number, wallMin: number, stride: number): SampleBox | null {
    const c = this.clay, cell = c.cell;
    const cols = this.annulus(rc - r, rc + r);
    const j0 = Math.max(1, Math.floor(gridJ(c, yc - r))), j1 = Math.min(c.ny - 2, Math.ceil(gridJ(c, yc + r)));
    this.listStart();
    for (let m = 0; m < cols; m++) {
      const dr = colRho[m] * cell - rc;
      for (let j = j0; j <= j1; j++) {
        const dy = (j - 0.5) * cell - yc, d = Math.sqrt(dr * dr + dy * dy);
        if (d < r) this.listAdd(colI[m], j, colK[m], 1 - d / r, Math.min(1, 2 * (1 - d / r)));
      }
    }
    return this.polish(wallMin, stride);
  }

  private listCount = 0;
  private lb: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  private listStart(): void {
    const size = this.D.length;
    if (listO.length !== size) {
      listO = new Int32Array(size); listI = new Int16Array(size); listJ = new Int16Array(size); listK = new Int16Array(size);
      listW = new Float32Array(size); listG = new Float32Array(size);
    }
    this.listCount = 0;
    this.lb = [this.clay.nx, 0, this.clay.ny, 0, this.clay.nz, 0];
  }
  /** `w`: how much the sample is blended, 0..1; `g`: its share of the volume given back */
  private listAdd(i: number, j: number, k: number, w: number, g: number): void {
    const q = this.listCount++, b = this.lb;
    listO[q] = i + this.sy * j + this.sz * k; listI[q] = i; listJ[q] = j; listK[q] = k; listW[q] = w; listG[q] = g;
    if (i < b[0]) b[0] = i; if (i > b[1]) b[1] = i; if (j < b[2]) b[2] = j; if (j > b[3]) b[3] = j; if (k < b[4]) b[4] = k; if (k > b[5]) b[5] = k;
  }

  /** Smooth the listed samples: blend the field of each toward the average of its neighbors
   *  (`stride` samples away), which lowers bumps and fills hollows; then shift the field of
   *  the patch by what gives the volume back (the idea of Taubin smoothing: smooth, then
   *  undo the shrinking). Only the part of the band next to the surface is blended, so the
   *  rest holds the field's slope. Clay is never taken off where less than wallMin of it lies
   *  behind the surface. */
  private polish(wallMin: number, stride: number): SampleBox | null {
    const count = this.listCount;
    if (!count) return null;
    const c = this.clay, D = this.D, sy = this.sy, sz = this.sz, cell = c.cell, b = this.lb;
    const ox = -((c.nx - 1) / 2) * cell, oy = -0.5 * cell, oz = -((c.nz - 1) / 2) * cell;
    const behind = wallMin + cell;
    const NEAR = 2 * UNIT; // blend within two cells of the surface
    /** the wall is at the minimum here: no clay `behind` mm in from this sample */
    const thin = (src: Int16Array, o: number, i: number, j: number, k: number): boolean => {
      const gx = src[o + 1] - src[o - 1], gy = src[o + sy] - src[o - sy], gz = src[o + sz] - src[o - sz];
      const len = Math.sqrt(gx * gx + gy * gy + gz * gz);
      if (len < 8) return false; // no surface near
      const t = behind / len;
      return fieldAt(c, ox + i * cell + gx * t, oy + j * cell + gy * t, oz + k * cell + gz * t) <= ISO;
    };
    let before = 0;
    for (let q = 0; q < count; q++) before += fillOf(D[listO[q]]);
    // 1. the blend
    let src = this.snapshot(b[0], b[1], b[2], b[3], b[4], b[5], stride);
    const di = stride, dj = stride * sy, dk = stride * sz, nx = c.nx, ny = c.ny, nz = c.nz;
    for (let q = 0; q < count; q++) {
      if (listW[q] <= 0) continue;
      const o = listO[q], v = src[o], i = listI[q], j = listJ[q], k = listK[q];
      if (v - ISO > NEAR || ISO - v > NEAR) continue;
      if (i < stride || j < stride || k < stride || i >= nx - stride || j >= ny - stride || k >= nz - stride) continue;
      const sum = src[o - di] + src[o + di] + src[o - dj] + src[o + dj] + src[o - dk] + src[o + dk];
      const nv = Math.round(v + ((v * 2 + sum) / 8 - v) * listW[q]);
      if (nv === v || (nv < v && thin(src, o, i, j, k))) continue;
      this.set(i, j, k, nv);
    }
    // 2. the volume: move the surface of the patch out (or in) evenly by what the blend took
    // (or added). A step s of the field adds s / (2 UNIT) of a cell at each surface sample.
    let after = 0, share = 0;
    for (let q = 0; q < count; q++) {
      const v = D[listO[q]];
      after += fillOf(v);
      if (v - ISO < UNIT && ISO - v < UNIT) share += listG[q];
    }
    const box: SampleBox = { i0: b[0], i1: b[1], j0: b[2], j1: b[3], k0: b[4], k1: b[5] };
    const give = share > 0 ? Math.max(-UNIT / 2, Math.min(UNIT / 2, ((before - after) * 2 * UNIT) / share)) : 0;
    if (Math.abs(give) < 0.02) return box;
    src = this.snapshot(b[0], b[1], b[2], b[3], b[4], b[5], 1);
    let carry = 0; // the fractions rounding drops, passed on to the next sample
    for (let q = 0; q < count; q++) {
      const o = listO[q], v = src[o];
      if (v - ISO > NEAR || ISO - v > NEAR || listG[q] <= 0) continue;
      if (give < 0 && thin(src, o, listI[q], listJ[q], listK[q])) continue;
      const want = give * listG[q] + carry, add = Math.round(want);
      carry = want - add;
      if (add !== 0) this.set(listI[q], listJ[q], listK[q], v + add);
    }
    return box;
  }

  /** Squash: the whole form scaled by `sxz` out from the axis and `sy` up from the bed. Every
   *  sample is read from where it came from in a copy of the clay as it was; then the field,
   *  which the scaling stretched, is made a true distance again. */
  rescale(sxz: number, sy: number): void {
    const c = this.clay, D = this.D;
    const src = D.slice();
    const ci = (c.nx - 1) / 2, ck = (c.nz - 1) / 2;
    // the samples that hold clay now, and where they go
    let i0 = c.nx, i1 = 0, j0 = c.ny, j1 = 0, k0 = c.nz, k1 = 0, n = 0;
    for (let k = 0; k < c.nz; k++) for (let j = 0; j < c.ny; j++) for (let i = 0; i < c.nx; i++, n++) {
      if (D[n] === AIR) continue;
      if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; if (k < k0) k0 = k; if (k > k1) k1 = k;
    }
    if (i1 < i0) return;
    const grow = (lo: number, hi: number, mid: number, f: number, max: number): [number, number] =>
      [Math.max(1, Math.floor(Math.min(lo, mid + (lo - mid) * f)) - 1), Math.min(max, Math.ceil(Math.max(hi, mid + (hi - mid) * f)) + 1)];
    const [a0, a1] = grow(i0, i1, ci, sxz, c.nx - 2), [b0, b1] = grow(Math.max(1, j0), j1, 0.5, sy, c.ny - 2), [c0, c1] = grow(k0, k1, ck, sxz, c.nz - 2);
    for (let k = c0; k <= c1; k++) for (let j = b0; j <= b1; j++) {
      const fj = (j - 0.5) / sy + 0.5, fk = (k - ck) / sxz + ck;
      for (let i = a0; i <= a1; i++) {
        const v = Math.round(this.sample(src, (i - ci) / sxz + ci, fj, fk));
        if (v !== D[i + this.sy * j + this.sz * k]) this.set(i, j, k, v);
      }
    }
    this.touched(redistance(c, { i0: a0, j0: b0, k0: c0, i1: a1, j1: b1, k1: c1 }));
  }

  /** a copy of a box of samples (plus a margin) as they are now, to read from while writing.
   *  Same indexing as the grid; samples outside the copied box are stale. */
  private snapshot(i0: number, i1: number, j0: number, j1: number, k0: number, k1: number, margin: number): Int16Array {
    const c = this.clay;
    if (scratch.length !== this.D.length) scratch = new Int16Array(this.D.length);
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
  private sample(src: Int16Array, fi: number, fj: number, fk: number): number {
    const c = this.clay;
    if (!(fi >= 0 && fj >= 0 && fk >= 0 && fi <= c.nx - 1 && fj <= c.ny - 1 && fk <= c.nz - 1)) return AIR;
    const i = Math.min(c.nx - 2, Math.floor(fi)), j = Math.min(c.ny - 2, Math.floor(fj)), k = Math.min(c.nz - 2, Math.floor(fk));
    const u = fi - i, v = fj - j, w = fk - k, sy = this.sy, sz = this.sz;
    const o = i + sy * j + sz * k;
    const a = src[o] * (1 - u) + src[o + 1] * u, b = src[o + sy] * (1 - u) + src[o + sy + 1] * u;
    const e = src[o + sz] * (1 - u) + src[o + sz + 1] * u, f = src[o + sz + sy] * (1 - u) + src[o + sz + sy + 1] * u;
    return (a * (1 - v) + b * v) * (1 - w) + (e * (1 - v) + f * v) * w;
  }
}
