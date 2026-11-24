import { describe, expect, it } from 'vitest';
import { History } from '../src/app/history';

const h = (limit?: number) => new History<number>((a, b) => a === b, limit);

describe('history', () => {
  it('undoes and redoes a gesture', () => {
    const hist = h();
    hist.begin(1);
    hist.commit(2);
    expect(hist.canUndo).toBe(true);
    expect(hist.undo(2)).toBe(1);
    expect(hist.canRedo).toBe(true);
    expect(hist.redo(1)).toBe(2);
    expect(hist.redo(2)).toBeNull();
  });

  it('ignores gestures that changed nothing', () => {
    const hist = h();
    hist.begin(5);
    hist.commit(5);
    expect(hist.canUndo).toBe(false);
  });

  it('records discrete changes and clears redo on a new change', () => {
    const hist = h();
    hist.record(1); // e.g. load a preset over shape 1, now at 2
    expect(hist.undo(2)).toBe(1);
    hist.begin(1);
    hist.commit(3);
    expect(hist.canRedo).toBe(false);
    expect(hist.undo(3)).toBe(1);
  });

  it('walks back several steps in order', () => {
    const hist = h();
    for (let v = 0; v < 5; v++) { hist.begin(v); hist.commit(v + 1); }
    const seen: number[] = [];
    let cur = 5;
    for (let r = hist.undo(cur); r !== null; r = hist.undo(cur)) { seen.push(r); cur = r; }
    expect(seen).toEqual([4, 3, 2, 1, 0]);
  });

  it('keeps at most `limit` steps', () => {
    const hist = h(3);
    for (let v = 0; v < 10; v++) hist.record(v);
    let n = 0;
    for (let cur = 10; hist.undo(cur) !== null; cur--) n++;
    expect(n).toBe(3);
  });
});
