import { describe, expect, it } from 'vitest';
import { handContacts, TIPS } from '../src/gestures/handContacts';
import { handFeatures, rawPose } from '../src/gestures/pose';
import { makeHand, type HandShape } from './hands';

const A = 16 / 9;
// identity-ish mapping: raw video units to "mm"
const toAxis = (p: { x: number; y: number }) => ({ x: p.x * 100, y: (1 - p.y) * 100 });

function contactsFor(shape: HandShape) {
  const lm = makeHand(shape, { aspect: A });
  const f = handFeatures(lm, A);
  return handContacts('right', lm, rawPose(f, false), f, toAxis);
}

describe('a hand as touch contacts (prompts/02 Step 3)', () => {
  it('every fingertip of a pointing hand is a contact', () => {
    const c = contactsFor('point');
    expect(c.map(x => x.id)).toEqual(TIPS.map(t => `right-${t}`));
    expect(c.every(x => x.kind === 'tip' && x.group === 'right')).toBe(true);
  });

  it('an open hand or a fist adds its palm, which can press the top down', () => {
    for (const shape of ['open', 'fist'] as const) {
      const c = contactsFor(shape);
      expect(c.filter(x => x.kind === 'tip')).toHaveLength(5);
      expect(c.find(x => x.kind === 'palm')?.id).toBe('right-palm');
    }
  });

  it('a pinch is one grabbing contact between thumb and index, plus any stretched fingers', () => {
    const c = contactsFor('pinch');
    expect(c.filter(x => x.kind === 'pinch')).toHaveLength(1);
    expect(c.some(x => x.id === 'right-4' || x.id === 'right-8')).toBe(false);
  });

  it('drops points that miss the axis plane', () => {
    const lm = makeHand('point', { aspect: A });
    const f = handFeatures(lm, A);
    expect(handContacts('left', lm, 'point', f, () => null)).toEqual([]);
  });
});
