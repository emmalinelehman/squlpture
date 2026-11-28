// Turning the stopped form: arrow keys, drags, the pinch that turns.
import { describe, expect, it } from 'vitest';
import { HOLD_DELAY_S, MAX_DRAG_STEP_MM, PinchTurn, TURN_STEP, dragTurn, newTurn, pressTurn, releaseTurn, stepTurn, type Turn } from '../src/gestures/turn';

const RATE = (120 * Math.PI) / 180;
/** run frames at 60 fps, return the total turned and the largest single step */
function run(t: Turn, seconds: number): { turn: Turn; total: number; maxStep: number } {
  let total = 0, maxStep = 0;
  for (let f = 0; f < Math.round(seconds * 60); f++) {
    const r = stepTurn(t, 1 / 60, RATE);
    t = r.turn; total += r.delta; maxStep = Math.max(maxStep, Math.abs(r.delta));
  }
  return { turn: t, total, maxStep };
}

describe('turning the stopped form', () => {
  it('one press of an arrow turns it 15 degrees, smoothly, and then it rests', () => {
    const r = run(releaseTurn(pressTurn(newTurn(), 1), 1), 0.5);
    expect(r.total).toBeCloseTo(TURN_STEP, 6);
    expect(TURN_STEP).toBeCloseTo((15 * Math.PI) / 180, 9);
    expect(r.maxStep).toBeLessThan(TURN_STEP / 3); // eased over several frames, not a jump
    expect(r.turn.pending).toBe(0);
    expect(run(r.turn, 0.2).total).toBe(0);
    expect(run(releaseTurn(pressTurn(newTurn(), -1), -1), 0.5).total).toBeCloseTo(-TURN_STEP, 6);
  });

  it('a held arrow turns it steadily after the first step, and stops when released', () => {
    const held = run(pressTurn(newTurn(), 1), 2);
    expect(held.total).toBeGreaterThan(TURN_STEP + RATE * (2 - HOLD_DELAY_S) * 0.9);
    expect(held.total).toBeLessThan(TURN_STEP + RATE * (2 - HOLD_DELAY_S) + 1e-6);
    expect(held.maxStep).toBeLessThan(RATE / 60 + TURN_STEP / 3); // no jumps
    const after = run(releaseTurn(held.turn, 1), 0.5);
    expect(after.total).toBeLessThan(RATE * 0.08); // only what was already under way
    expect(after.turn.pending).toBe(0);
  });

  it('taps add up; releasing the other key does not end a hold', () => {
    let t = newTurn();
    for (let n = 0; n < 3; n++) t = releaseTurn(pressTurn(t, 1), 1);
    expect(run(t, 1).total).toBeCloseTo(3 * TURN_STEP, 6);
    const both = releaseTurn(pressTurn(pressTurn(newTurn(), -1), 1), -1);
    expect(both.held).toBe(1);
  });

  it('a drag moves the surface with the hand: the form’s radius sideways is one radian', () => {
    expect(run(dragTurn(newTurn(), 35, 35), 0.5).total).toBeCloseTo(1, 3);
    expect(run(dragTurn(newTurn(), -35, 35), 0.5).total).toBeCloseTo(-1, 3);
    expect(run(dragTurn(newTurn(), 35, 35, 2), 0.5).total).toBeCloseTo(2, 3); // the gain is a setting
    // a thin neck turns as if it were 15 mm wide; a tracking jump is ignored
    expect(run(dragTurn(newTurn(), 15, 2), 0.5).total).toBeCloseTo(1, 3);
    expect(dragTurn(newTurn(), MAX_DRAG_STEP_MM + 1, 35).pending).toBe(0);
    expect(dragTurn(newTurn(), NaN, 35).pending).toBe(0);
  });
});

describe('the pinch that turns', () => {
  const air = () => false, clay = () => true;
  const p = (x: number) => ({ x, y: 40 });

  it('a pinch closed in the air turns the form by how far it moves sideways', () => {
    const t = new PinchTurn();
    expect(t.update(p(80), true, air)).toBe(0); // it closes: nothing yet
    expect(t.active).toBe(true);
    expect(t.update(p(70), true, air)).toBe(-10);
    expect(t.update(p(75), true, air)).toBe(5);
    expect(t.update(null, true, air)).toBe(0); // it opens
    expect(t.active).toBe(false);
  });

  it('a pinch closed on the clay pulls it instead, for as long as it holds, wherever it goes', () => {
    const t = new PinchTurn();
    t.update(p(30), true, clay);
    expect(t.active).toBe(false);
    expect(t.update(p(90), true, air)).toBe(0); // now in the air, still the same pinch
    expect(t.active).toBe(false);
    t.update(null, true, air);
    t.update(p(90), true, air); // a new pinch, in the air
    expect(t.active).toBe(true);
  });

  it('only with the wheel stopped; starting the wheel ends it', () => {
    const t = new PinchTurn();
    t.update(p(80), false, air);
    expect(t.active).toBe(false);
    expect(t.update(p(60), true, air)).toBe(0); // it closed while the wheel ran: not a turn
    t.reset();
    t.update(p(80), true, air);
    expect(t.update(p(70), false, air)).toBe(0);
    expect(t.active).toBe(false);
  });
});
