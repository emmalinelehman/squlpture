// Turning the stopped form on its axis by hand: arrow keys, a mouse drag on the form, a pinch
// moved sideways. Pure: no DOM, no Three.js. Positive angles turn the front of the form to
// the right as seen by the user (as in spin.ts).
//
// Every input adds to an angle still to be turned, and the form eases into it, so a key press
// is a short smooth turn and steps between tracking samples don't show.

/** one press of an arrow key, rad */
export const TURN_STEP = Math.PI / 12;
/** an arrow key held this long turns the form steadily, s */
export const HOLD_DELAY_S = 0.3;
/** the form covers most of what is left to turn in about this long, s */
const EASE_S = 0.06;
/** a form narrower than this turns as if it were this wide, mm (a drag on a thin neck would
 *  otherwise whirl it) */
const MIN_RADIUS_MM = 15;
/** a pinch that moves further than this between two samples jumped (tracking), mm */
export const MAX_DRAG_STEP_MM = 60;

export type Turn = {
  /** still to be turned, rad */
  pending: number;
  /** the arrow key held: -1 left, 1 right, 0 none; and for how long, s */
  held: -1 | 0 | 1;
  heldS: number;
};

export function newTurn(): Turn {
  return { pending: 0, held: 0, heldS: 0 };
}

/** An arrow key went down: one step, and the key counts as held from now. */
export function pressTurn(t: Turn, dir: -1 | 1): Turn {
  return { pending: t.pending + dir * TURN_STEP, held: dir, heldS: 0 };
}

/** An arrow key came up (`dir`: which; only the one that is held ends the hold). */
export function releaseTurn(t: Turn, dir: -1 | 1): Turn {
  return t.held === dir ? { ...t, held: 0, heldS: 0 } : t;
}

/** The form is grabbed at its surface and dragged sideways by `dxMm` on the axis plane: the
 *  surface facing the user moves with the hand. `radiusMm`: how wide the form is from its
 *  axis; `gain`: 1 follows the hand exactly. */
export function dragTurn(t: Turn, dxMm: number, radiusMm: number, gain = 1): Turn {
  if (!Number.isFinite(dxMm) || Math.abs(dxMm) > MAX_DRAG_STEP_MM) return t;
  return { ...t, pending: t.pending + (gain * dxMm) / Math.max(MIN_RADIUS_MM, radiusMm) };
}

/** One frame: how far the form turns now (`delta`, rad), and the rest. `rate`: rad/s while
 *  an arrow key is held. */
export function stepTurn(t: Turn, dt: number, rate: number): { turn: Turn; delta: number } {
  let { pending, heldS } = t;
  if (t.held !== 0) {
    heldS += dt;
    if (heldS > HOLD_DELAY_S) pending += t.held * rate * Math.min(dt, heldS - HOLD_DELAY_S);
  }
  let delta = pending * (1 - Math.exp(-dt / EASE_S));
  if (Math.abs(pending - delta) < 1e-4) delta = pending; // arrive
  return { turn: { pending: pending - delta, held: t.held, heldS }, delta };
}

/** The pinch that turns the form: it starts in the air (a pinch on the clay pulls it) with
 *  the wheel stopped, and holds until the pinch opens. */
export class PinchTurn {
  /** the pinch is turning the form */
  active = false;
  private pinching = false;
  private lastX: number | null = null;

  /** Once per tracking sample. `pinch`: the turning hand's pinch point on the axis plane, or
   *  null while it is not pinching. `canStart`: the wheel is stopped and nothing else has the
   *  hand; `onClay`: is this point on or near the clay. Returns how far the pinch moved
   *  sideways since the last sample while turning, mm. */
  update(pinch: { x: number; y: number } | null, canStart: boolean, onClay: (p: { x: number; y: number }) => boolean): number {
    if (!pinch) { this.pinching = this.active = false; this.lastX = null; return 0; }
    if (!this.pinching) {
      // the pinch closes: it turns the form if it closes in the air
      this.pinching = true;
      this.active = canStart && !onClay(pinch);
      this.lastX = pinch.x;
      return 0;
    }
    if (!this.active) return 0;
    if (!canStart) { this.active = false; return 0; } // the wheel started
    const dx = pinch.x - (this.lastX ?? pinch.x);
    this.lastX = pinch.x;
    return dx;
  }

  reset(): void {
    this.pinching = this.active = false;
    this.lastX = null;
  }
}
