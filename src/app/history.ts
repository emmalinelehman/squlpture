// Undo/redo (SPEC.md 7). Snapshots are taken when a gesture starts, not every frame,
// and only kept if the gesture actually changed something.

export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  private pending: T | null = null;

  constructor(
    private readonly equal: (a: T, b: T) => boolean,
    private readonly limit = 100,
  ) {}

  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }

  /** A continuous change (a drag) begins from `before`. */
  begin(before: T): void {
    this.pending = before;
  }

  /** The change ended at `after`. Records it only if something changed. */
  commit(after: T): void {
    if (this.pending !== null && !this.equal(this.pending, after)) this.push(this.pending);
    this.pending = null;
  }

  /** A discrete change (load a preset, reset) replaces `before`. */
  record(before: T): void {
    this.pending = null;
    this.push(before);
  }

  undo(current: T): T | null {
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(current);
    return prev;
  }

  redo(current: T): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(current);
    return next;
  }

  clear(): void {
    this.past = [];
    this.future = [];
    this.pending = null;
  }

  private push(s: T): void {
    this.past.push(s);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
}
