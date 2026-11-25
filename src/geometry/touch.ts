// Organic shaping (prompts/02 Step 3): anything that touches the form shapes it. No modes.
// Every fingertip of both hands is a contact; a pinch grabs; an open palm on top presses down.
// Pure TS, no Three.js: the app feeds contacts on the axis plane each frame.
//
// What a touch does depends on where the contact came from, which is remembered per contact id
// across frames (a webcam can't tell in front from behind, so history decides):
//   outside  came from outside the outline: pushes the wall in
//   inside   came down through the opening into the vessel: pushes the wall out
//   above    over the opening, may come down into it
//   idle     first seen overlapping the form (a hand passing in front): ignored until it leaves
//   grab     a pinch on the wall: the wall follows it, in or out
//   grabRim  a pinch at the rim: the height follows it
//   top      a palm, fist or fingertip that came down onto the top: presses the height down
//
// Clay also follows a touch that slides along the wall: sliding up pulls the form taller,
// sliding down packs it shorter and wider there (`lift`).

import { easeAmount, falloff, sampleRows } from './sculpt';
import { clampShape, radiusAt, rowAt, type Shape, type ShapeLimits } from './shape';

export type ContactKind = 'tip' | 'pinch' | 'palm';

export type Contact = {
  /** stable across frames, e.g. "left-8", "right-pinch", "mouse" */
  id: string;
  /** contacts in one group act together (one hand): their spread widens the touch */
  group: string;
  kind: ContactKind;
  /** axis plane, mm: |x| is the distance from the axis, y the height */
  x: number;
  y: number;
  /** contact radius override, mm (the mouse is nearly a point) */
  radiusMm?: number;
  /** classify from position on first sight (the mouse), instead of ignoring a contact that
   *  appears overlapping the form */
  trusted?: boolean;
};

export type ContactMode = 'outside' | 'inside' | 'above' | 'idle' | 'grab' | 'grabRim' | 'top';

export type TouchParams = {
  /** per second: how fast the wall follows a touch */
  strength: number;
  /** fingertip radius, mm */
  contactMm: number;
  /** gaussian sigma of one touch, mm */
  falloffMm: number;
  /** 0..1: squeezing makes it taller, pressing down makes it wider */
  volume: number;
  /** per second: smoothing on touched rows */
  autoSmooth: number;
  /** a pinch grabs the wall when it starts this close to it, mm */
  grabReachMm: number;
  /** 0..1.5: how much the clay follows a touch sliding up or down the wall. Default 0 (off). */
  lift?: number;
};

/** A pinch this close below the rim, or above it, grabs the height, mm. */
export const RIM_ZONE_MM = 6;
/** A contact unseen this long starts fresh, ms. Bridges short tracking dropouts. */
export const FORGET_MS = 250;

/** A contact this close to the wall (mm) is touching it and can drag the clay up or down. */
const TOUCH_GAP_MM = 1.5;
/** Vertical moves smaller than this per frame are tracking noise, mm. */
const DRAG_MIN_MM = 0.2;

type Memory = { mode: ContactMode; seenMs: number; y: number };
export type TouchMemory = Map<string, Memory>;

export type TouchFrame = {
  shape: Shape;
  /** each contact's mode after this frame */
  modes: Map<string, ContactMode>;
  /** contacts that acted this frame, for the glow rings: height (mm) and strength 0..1 */
  touches: { y: number; strength: number }[];
  /** ids of the contacts that acted this frame */
  acting: Set<string>;
  pushedIn: boolean;
  pushedOut: boolean;
  /** height change this frame, mm */
  heightDelta: number;
  /** anything changed */
  changed: boolean;
};

type Ctx = { shape: Shape; H: number; hollow: boolean; reach: (c: Contact) => number; grabReach: number };

const R = (ctx: Ctx, y: number) => radiusAt(ctx.shape, Math.min(ctx.H, Math.max(0, y)));
const innerR = (ctx: Ctx, y: number) => (ctx.hollow ? R(ctx, y) - ctx.shape.wallMm : -Infinity);
/** Over the top of the form: the opening of a vessel, or the whole top of a solid. */
const overTop = (ctx: Ctx, d: number) => d < (ctx.hollow ? innerR(ctx, ctx.H) : ctx.shape.radii[ctx.shape.radii.length - 1]);

/** Where a contact is relative to the form, ignoring history. */
function byPosition(c: Contact, ctx: Ctx, trusted: boolean): ContactMode {
  const d = Math.abs(c.x), reach = ctx.reach(c);
  if (c.y > ctx.H + (trusted ? 0 : reach * 0.5)) return overTop(ctx, d) ? 'above' : 'outside';
  if (c.y < 0) return 'outside';
  if (trusted && ctx.hollow && d < innerR(ctx, c.y) && c.y > ctx.shape.floorMm) return 'inside';
  // at or outside the wall: may push. A contact that first shows up well inside the outline is
  // a hand passing in front of the form, not a touch.
  return d >= R(ctx, c.y) - reach * 0.25 || trusted ? 'outside' : 'idle';
}

function classify(c: Contact, prev: ContactMode | null, ctx: Ctx): ContactMode {
  const d = Math.abs(c.x), reach = ctx.reach(c), H = ctx.H;
  const topR = ctx.shape.radii[ctx.shape.radii.length - 1];

  if (c.kind === 'pinch') {
    if (prev === 'grab' || prev === 'grabRim') return prev;
    if (c.y >= H - RIM_ZONE_MM) return d <= topR + ctx.grabReach ? 'grabRim' : 'idle';
    if (c.y >= 0 && Math.abs(d - R(ctx, c.y)) <= ctx.grabReach) return 'grab';
    return 'idle';
  }

  if (c.kind === 'palm') {
    const overTop = d <= topR + reach;
    if (prev === 'top') return c.y > H + reach ? 'above' : overTop ? 'top' : 'idle';
    if (c.y > H + reach) return overTop ? 'above' : 'idle';
    if (prev === 'above' && overTop) return 'top';
    return 'idle';
  }

  // fingertip
  switch (prev) {
    case 'outside':
      return c.y > H + reach && overTop(ctx, d) ? 'above' : 'outside';
    case 'inside':
      return c.y > H + reach ? 'above' : 'inside';
    case 'above':
      if (c.y > H) return d >= topR + reach ? 'outside' : 'above';
      if (ctx.hollow && d < innerR(ctx, c.y)) return 'inside';
      if (d >= R(ctx, c.y)) return 'outside';
      // came down onto the top of a solid form: presses it down. On a vessel that spot is the
      // thin rim, where a finger is usually on its way in, so it waits.
      return ctx.hollow ? 'idle' : 'top';
    case 'top':
      if (c.y > H + reach) return 'above';
      return d <= topR + reach ? 'top' : 'outside';
    default: // new, or idle: wait until it is somewhere that makes sense
      return byPosition(c, ctx, !!c.trusted);
  }
}

/** One frame of shaping. `spinRate` is 0..1 from shapingRate(): nothing changes when stopped,
 *  but contact modes are still tracked. */
export function touchShape(
  shape: Shape,
  contacts: Contact[],
  memory: TouchMemory,
  opts: { dt: number; nowMs: number; spinRate: number; params: TouchParams; limits: ShapeLimits },
): TouchFrame {
  const { dt, nowMs, spinRate, params, limits } = opts;
  const n = shape.radii.length, H = shape.heightMm;
  const ctx: Ctx = {
    shape, H, hollow: shape.mode === 'hollow', grabReach: params.grabReachMm,
    reach: c => c.radiusMm ?? params.contactMm,
  };

  // 1. modes, from history
  const modes = new Map<string, ContactMode>();
  const prevY = new Map<string, number>();
  for (const c of contacts) {
    const m = memory.get(c.id);
    const fresh = !!m && nowMs - m.seenMs <= FORGET_MS;
    const mode = classify(c, fresh ? m!.mode : null, ctx);
    if (fresh && m!.mode === mode) prevY.set(c.id, m!.y);
    modes.set(c.id, mode);
    memory.set(c.id, { mode, seenMs: nowMs, y: c.y });
  }
  for (const [id, m] of memory) if (nowMs - m.seenMs > FORGET_MS) memory.delete(id);

  const result: TouchFrame = { shape, modes, touches: [], acting: new Set(), pushedIn: false, pushedOut: false, heightDelta: 0, changed: false };
  const amount = easeAmount(params.strength, dt, spinRate);
  if (amount <= 0 || contacts.length === 0) return result;

  // 2. what each wall contact wants: a displacement at its row (mm, - in, + out)
  type Push = { c: Contact; row: number; disp: number; grab: boolean };
  const pushes: Push[] = [];
  /** touching contacts that slid along the wall this frame: where, and how far up (+) or down */
  const drags: { y: number; dy: number }[] = [];
  const lift = params.lift ?? 0;
  let heightTarget: number | null = null;
  for (const c of contacts) {
    const mode = modes.get(c.id)!, d = Math.abs(c.x), reach = ctx.reach(c);
    if (mode === 'grabRim') { heightTarget = c.y; result.touches.push({ y: H, strength: 1 }); result.acting.add(c.id); continue; }
    if (mode === 'top') {
      if (c.y < H) { heightTarget = Math.min(heightTarget ?? Infinity, c.y); result.touches.push({ y: H, strength: 1 }); result.acting.add(c.id); }
      continue;
    }
    if (mode !== 'outside' && mode !== 'inside' && mode !== 'grab') continue;
    if (c.y < -reach || c.y > H + reach * 0.5) continue;
    const y = Math.min(H, Math.max(0, c.y));
    const row = rowAt(shape, y);
    const current = sampleRows(shape.radii, row);
    let disp = 0;
    if (mode === 'outside') disp = Math.min(0, d - reach - current);
    else if (mode === 'inside') disp = y >= shape.floorMm ? Math.max(0, d + reach + shape.wallMm - current) : 0;
    else disp = d - current; // grab: the wall follows the pinch
    // a contact on the wall that slides up or down takes the clay with it
    if (lift > 0 && prevY.has(c.id) && (mode !== 'inside' || y >= shape.floorMm)) {
      const gap = mode === 'outside' ? d - reach - current : mode === 'inside' ? current - (d + reach + shape.wallMm) : 0;
      const dy = c.y - prevY.get(c.id)!;
      if (gap <= TOUCH_GAP_MM && Math.abs(dy) >= DRAG_MIN_MM) {
        drags.push({ y, dy });
        result.acting.add(c.id);
        if (Math.abs(disp) < 1e-3) result.touches.push({ y, strength: 0.5 });
      }
    }
    if (Math.abs(disp) < 1e-3) continue;
    pushes.push({ c, row, disp, grab: mode === 'grab' });
  }

  // 3. spread: several contacts of one hand touching at different heights act as one wide touch
  const spread = new Map<string, number>();
  for (const g of new Set(pushes.map(p => p.c.group))) {
    const ys = pushes.filter(p => p.c.group === g).map(p => p.c.y);
    spread.set(g, ys.length > 1 ? Math.max(...ys) - Math.min(...ys) : 0);
  }
  const groupsTouching = new Map<string, number>();
  for (const p of pushes) groupsTouching.set(p.c.group, (groupsTouching.get(p.c.group) ?? 0) + 1);

  // 4. combine per row: the strongest push in, the strongest push out, plus grabs.
  // Several fingers on the same rows never add up.
  const inward = new Float64Array(n), outward = new Float64Array(n), grabbed = new Float64Array(n), touchW = new Float64Array(n);
  for (const p of pushes) {
    const sigmaMm = Math.max(params.falloffMm, (spread.get(p.c.group) ?? 0) / 2);
    const w = falloff(n, p.row, Math.max(0.5, (sigmaMm / H) * (n - 1)));
    for (let i = 0; i < n; i++) {
      if (w[i] === 0) continue;
      const v = p.disp * w[i];
      if (p.grab) grabbed[i] = Math.abs(v) > Math.abs(grabbed[i]) ? v : grabbed[i];
      else if (v < 0) inward[i] = Math.min(inward[i], v);
      else outward[i] = Math.max(outward[i], v);
      touchW[i] = Math.max(touchW[i], w[i]);
    }
    if (p.disp < 0 && !p.grab) result.pushedIn = true;
    if (p.disp > 0 && !p.grab) result.pushedOut = true;
    if (p.grab) { if (p.disp < 0) result.pushedIn = true; else result.pushedOut = true; }
    result.touches.push({ y: Math.min(H, Math.max(0, p.c.y)), strength: Math.min(1, 0.35 + Math.abs(p.disp) / 6) });
    result.acting.add(p.c.id);
  }

  let radii = shape.radii;
  let heightMm = H;
  if (pushes.length) {
    radii = radii.map((r, i) => r + (inward[i] + outward[i] + grabbed[i]) * amount);
    // auto-smoothing on touched rows; a flat hand (3+ fingers touching) smooths harder
    const flat = [...groupsTouching.values()].some(k => k >= 3);
    const s = easeAmount(params.autoSmooth * (flat ? 3 : 1), dt, spinRate);
    if (s > 0) radii = smoothRows(radii, touchW, s);
    // keep volume: squeezing in makes the form taller, pushing out makes it shorter
    if (params.volume > 0) {
      const before = sumSq(shape.radii), after = sumSq(radii);
      if (after > 0) heightMm = H * Math.pow(before / after, params.volume);
    }
  }

  // 5. drag: the strongest slide up plus the strongest slide down (hands never add up).
  // The clay above the touch moves with it; the band around the touch stretches or packs.
  if (drags.length) {
    let up = { y: 0, dy: 0 }, down = { y: 0, dy: 0 };
    for (const g of drags) { if (g.dy > up.dy) up = g; if (g.dy < down.dy) down = g; }
    const pivot = Math.abs(up.dy) >= Math.abs(down.dy) ? up : down;
    const w = Math.max(10, params.falloffMm * 2);
    const delta = Math.max(-w / 2, Math.min(w / 2, (up.dy + down.dy) * lift * Math.min(1, spinRate)));
    const st = stretchRows(radii, heightMm, (pivot.y / H) * heightMm, delta, w, params.volume, limits);
    radii = st.radii;
    heightMm = st.heightMm;
  }

  // 6. explicit height: a pinch at the rim, or something pressing down on top
  if (heightTarget !== null) {
    const t = Math.min(limits.maxH, Math.max(limits.minH, heightTarget));
    const next = heightMm + (t - heightMm) * amount;
    // keep volume: taller gets thinner, shorter gets wider
    if (params.volume > 0 && next > 0) {
      const k = Math.pow(heightMm / next, params.volume / 2);
      radii = radii.map(r => r * k);
    }
    heightMm = next;
  }

  if (radii === shape.radii && heightMm === H) return result;
  const next = clampShape({ ...shape, radii, heightMm }, limits);
  result.shape = next;
  result.heightDelta = next.heightMm - H;
  result.changed = true;
  return result;
}

/** Move the clay above height `yc` up (or down) by `delta` mm. Rows well below stay put, rows
 *  well above ride along, and the band of half-width `w` around yc stretches or packs. With
 *  `volume`, a stretched band gets thinner and a packed band bulges, keeping its volume. */
function stretchRows(
  radii: number[], H: number, yc: number, delta: number, w: number, volume: number, limits: ShapeLimits,
): { radii: number[]; heightMm: number } {
  const H2 = Math.min(limits.maxH, Math.max(limits.minH, H + delta));
  const D = H2 - H;
  if (Math.abs(D) < 1e-6) return { radii, heightMm: H };
  const n = radii.length;
  const half = Math.min(w, H2 / 2);
  const a = Math.min(H2 - 2 * half, Math.max(0, yc - half)); // the band stays inside the form
  const out = radii.map((_, i) => {
    const y2 = (i / (n - 1)) * H2;
    const t = Math.min(1, Math.max(0, (y2 - a) / (2 * half)));
    const s = t * t * (3 - 2 * t), ds = (6 * t * (1 - t)) / (2 * half);
    const src = Math.min(H, Math.max(0, y2 - D * s));
    const g = Math.max(0.2, 1 - D * ds); // old height per new height here
    return sampleRows(radii, (src / H) * (n - 1)) * Math.pow(g, volume / 2);
  });
  return { radii: out, heightMm: H2 };
}

function sumSq(radii: number[]): number {
  let s = 0;
  for (const r of radii) s += r * r;
  return s;
}

/** Blend each row toward a small local average, weighted per row (0..1) times `amount`. */
function smoothRows(radii: number[], weight: Float64Array, amount: number): number[] {
  const n = radii.length;
  const k = [1, 4, 6, 4, 1];
  return radii.map((r, i) => {
    if (weight[i] === 0) return r;
    let sum = 0;
    for (let j = -2; j <= 2; j++) sum += radii[Math.min(n - 1, Math.max(0, i + j))] * k[j + 2];
    return r + (sum / 16 - r) * weight[i] * amount;
  });
}
