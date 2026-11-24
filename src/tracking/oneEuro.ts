// One Euro filter (Casiez, Roussel, Vogel 2012): heavy smoothing at rest, little lag when moving.
// Landmarks are smoothed with this before anything else uses them (SPEC.md 4.3). Pure.

export type OneEuroParams = {
  /** Hz. Lower = steadier at rest, more lag on slow moves. */
  minCutoff: number;
  /** How fast the cutoff rises with speed. Higher = less lag on fast moves. */
  beta: number;
  /** Hz, for the speed estimate. */
  dCutoff: number;
};

/** Tuned for MediaPipe's normalized image coordinates (0..1 across the frame) at about 30 Hz.
 *  Responsive over steady: fingertips have to follow the hand closely for shaping to feel
 *  direct. Live-tunable (app/tuning.ts: filterMinCutoff, filterBeta). */
export const LANDMARK_FILTER: OneEuroParams = { minCutoff: 1.5, beta: 8, dCutoff: 1.0 };

const alpha = (cutoff: number, dt: number) => {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
};

export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;
  private t = 0;

  constructor(private p: OneEuroParams = LANDMARK_FILTER) {}

  setParams(p: OneEuroParams): void {
    this.p = p;
  }

  /** Filter a sample taken at time tSeconds. */
  filter(value: number, tSeconds: number): number {
    if (this.x === null) {
      this.x = value;
      this.t = tSeconds;
      return value;
    }
    const dt = tSeconds - this.t;
    if (dt <= 0) return this.x;
    this.t = tSeconds;
    const rawDx = (value - this.x) / dt;
    this.dx += alpha(this.p.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.p.minCutoff + this.p.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  reset(): void {
    this.x = null;
    this.dx = 0;
  }
}

export type Landmark = { x: number; y: number; z: number };

/** One filter per coordinate of each of a hand's 21 landmarks. */
export class LandmarkSmoother {
  private filters: OneEuroFilter[] = [];

  constructor(private p: OneEuroParams = LANDMARK_FILTER) {}

  setParams(p: OneEuroParams): void {
    this.p = p;
    for (const f of this.filters) f.setParams(p);
  }

  smooth(points: Landmark[], tSeconds: number): Landmark[] {
    while (this.filters.length < points.length * 3) this.filters.push(new OneEuroFilter(this.p));
    return points.map((pt, i) => ({
      x: this.filters[i * 3].filter(pt.x, tSeconds),
      y: this.filters[i * 3 + 1].filter(pt.y, tSeconds),
      z: this.filters[i * 3 + 2].filter(pt.z, tSeconds),
    }));
  }

  reset(): void {
    for (const f of this.filters) f.reset();
  }
}
