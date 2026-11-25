import { describe, expect, it } from 'vitest';
import { handContacts } from '../src/gestures/handContacts';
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
const kinds = (shape: HandShape) => Object.fromEntries(contactsFor(shape).map(c => [c.id, c.kind]));

describe('a hand as clay contacts', () => {
  it('an open hand pushes with every fingertip and adds its palm', () => {
    expect(kinds('open')).toEqual({ 'right-4': 'push', 'right-8': 'push', 'right-12': 'push', 'right-16': 'push', 'right-20': 'push', 'right-palm': 'palm' });
  });

  it('a pointing hand pushes with the index finger and thumb; its tucked fingers do nothing', () => {
    expect(kinds('point')).toEqual({ 'right-4': 'push', 'right-8': 'push' });
  });

  it('a curled hand scoops with every finger: tips and middle joints', () => {
    const c = contactsFor('fist');
    expect(c).toHaveLength(8);
    expect(c.every(x => x.kind === 'scoop')).toBe(true);
    expect(c.map(x => x.id)).toContain('right-6');
  });

  it('a pinch is one grab between thumb and index', () => {
    const c = contactsFor('pinch');
    expect(c.filter(x => x.kind === 'grab').map(x => x.id)).toEqual(['right-pinch']);
    expect(c.some(x => x.id === 'right-4' || x.id === 'right-8' || x.kind === 'scoop')).toBe(false);
  });

  it('drops points that miss the axis plane', () => {
    const lm = makeHand('point', { aspect: A });
    expect(handContacts('left', lm, 'point', handFeatures(lm, A), () => null)).toEqual([]);
  });
});
