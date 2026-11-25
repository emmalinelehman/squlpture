// Live-tunable feel values (prompts/02 Step 1). Every number that decides how the hands feel
// lives here, so it can be tuned by hand in the tuning panel (Shift+T or ?tune) and the
// result copied back into these defaults. Pure: storage is the caller's job.

export type TuningKey =
  | 'filterMinCutoff' | 'filterBeta' | 'detectWidth' | 'trackConfidence'
  | 'spinRpm' | 'fullShapingRpm' | 'swipeGain'
  | 'strength' | 'contactMm' | 'falloffMm' | 'volume' | 'lift' | 'autoSmooth' | 'grabReachMm'
  | 'drawSmoothMm' | 'drawBlendMm' | 'penPoint';

export type TuningDef = {
  key: TuningKey;
  group: 'Tracking' | 'Spin' | 'Shaping' | 'Draw';
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  /** shown next to the value */
  unit?: string;
  /** a slider over named values instead of a range */
  choices?: { value: number; label: string }[];
  help: string;
};

export const TUNING_DEFS: TuningDef[] = [
  { key: 'filterMinCutoff', group: 'Tracking', label: 'Steadiness', min: 0.2, max: 5, step: 0.1, def: 1.5, unit: 'Hz',
    help: 'One Euro filter cutoff at rest. Lower = steadier but laggier.' },
  { key: 'filterBeta', group: 'Tracking', label: 'Speed follow', min: 0, max: 40, step: 0.5, def: 8,
    help: 'How fast the filter opens up when a finger moves. Higher = less lag on fast moves.' },
  { key: 'detectWidth', group: 'Tracking', label: 'Detect size', min: 0, max: 3, step: 1, def: 1,
    choices: [{ value: 480, label: '480 px' }, { value: 640, label: '640 px' }, { value: 960, label: '960 px' }, { value: 0, label: 'Full' }],
    help: 'Width of the frame given to the hand model. Smaller is faster; compare Hz in the debug overlay (`).' },
  { key: 'trackConfidence', group: 'Tracking', label: 'Keep hands', min: 0.1, max: 0.9, step: 0.05, def: 0.3,
    help: 'Presence and tracking confidence. Lower keeps hands through fast moves, higher drops doubtful ones.' },
  { key: 'spinRpm', group: 'Spin', label: 'Start speed', min: 5, max: 90, step: 5, def: 30, unit: 'rpm',
    help: 'Speed the wheel runs at when the app starts.' },
  { key: 'fullShapingRpm', group: 'Spin', label: 'Full shaping at', min: 3, max: 60, step: 1, def: 15, unit: 'rpm',
    help: 'Shaping is at full strength at or above this speed, and off when stopped.' },
  { key: 'swipeGain', group: 'Spin', label: 'Swipe gain', min: 1, max: 10, step: 0.5, def: 4,
    help: 'Wheel speed per palm speed when swiping beside the form.' },
  { key: 'strength', group: 'Shaping', label: 'Strength', min: 1, max: 40, step: 0.5, def: 10, unit: '/s',
    help: 'How fast the wall follows a touching finger.' },
  { key: 'contactMm', group: 'Shaping', label: 'Finger size', min: 0, max: 20, step: 0.5, def: 6, unit: 'mm',
    help: 'Radius of a fingertip. Bigger = a finger acts from farther outside the outline.' },
  { key: 'falloffMm', group: 'Shaping', label: 'Touch width', min: 3, max: 40, step: 1, def: 9, unit: 'mm',
    help: 'How far up and down a touch spreads (gaussian sigma). Several fingers together spread wider.' },
  { key: 'volume', group: 'Shaping', label: 'Keep volume', min: 0, max: 1, step: 0.05, def: 0.6,
    help: 'Squeezing in makes it taller and pressing down makes it wider, like clay. 0 = off.' },
  { key: 'lift', group: 'Shaping', label: 'Drag clay', min: 0, max: 1.5, step: 0.05, def: 0.7,
    help: 'How much the clay follows a finger sliding along the wall: up pulls it taller, down packs it squatter. 0 = off.' },
  { key: 'autoSmooth', group: 'Shaping', label: 'Auto smooth', min: 0, max: 8, step: 0.25, def: 1.5, unit: '/s',
    help: 'Smoothing on touched rows, so tracking noise never makes the form jagged.' },
  { key: 'grabReachMm', group: 'Shaping', label: 'Pinch reach', min: 0, max: 40, step: 1, def: 15, unit: 'mm',
    help: 'A pinch grabs the wall when it starts this close to it.' },
  { key: 'drawSmoothMm', group: 'Draw', label: 'Stroke smoothing', min: 0, max: 15, step: 0.5, def: 4, unit: 'mm',
    help: 'Smooths hand jitter out of a drawn stroke.' },
  { key: 'drawBlendMm', group: 'Draw', label: 'Stroke blend', min: 0, max: 40, step: 1, def: 12, unit: 'mm',
    help: 'A partial stroke blends into the form over this distance at its ends.' },
  { key: 'penPoint', group: 'Draw', label: 'Pen', min: 0, max: 1, step: 1, def: 0,
    choices: [{ value: 0, label: 'Pinch' }, { value: 1, label: 'Point' }],
    help: 'Draw while pinching, or while pointing the index finger.' },
];

export type Tuning = Record<TuningKey, number>;

const DEFS = Object.fromEntries(TUNING_DEFS.map(d => [d.key, d])) as Record<TuningKey, TuningDef>;

export function tuningDef(key: TuningKey): TuningDef {
  return DEFS[key];
}

export function defaultTuning(): Tuning {
  return Object.fromEntries(TUNING_DEFS.map(d => [d.key, d.def])) as Tuning;
}

/** Defaults overlaid with any valid, in-range values from `raw` (e.g. parsed localStorage). */
export function validTuning(raw: unknown): Tuning {
  const t = defaultTuning();
  if (!raw || typeof raw !== 'object') return t;
  for (const d of TUNING_DEFS) {
    const v = (raw as Record<string, unknown>)[d.key];
    if (typeof v === 'number' && Number.isFinite(v)) t[d.key] = clampTo(d, v);
  }
  return t;
}

export function clampTo(d: TuningDef, v: number): number {
  const c = Math.min(d.max, Math.max(d.min, v));
  return Math.round((c - d.min) / d.step) * d.step + d.min;
}

/** The value a choice slider stands for (e.g. detect width in px), or the number itself. */
export function tuningValue(t: Tuning, key: TuningKey): number {
  const d = DEFS[key];
  return d.choices ? d.choices[Math.round(t[key])]?.value ?? d.choices[0].value : t[key];
}

/** How a value reads in the panel. */
export function formatTuning(d: TuningDef, v: number): string {
  if (d.choices) return d.choices[Math.round(v)]?.label ?? '';
  const digits = d.step >= 1 ? 0 : d.step >= 0.1 ? 1 : 2;
  return `${v.toFixed(digits)}${d.unit ? ' ' + d.unit : ''}`;
}

/** Only the values that differ from the defaults, for "Copy values". */
export function changedTuning(t: Tuning): Partial<Tuning> {
  const out: Partial<Tuning> = {};
  for (const d of TUNING_DEFS) if (Math.abs(t[d.key] - d.def) > 1e-9) out[d.key] = t[d.key];
  return out;
}
