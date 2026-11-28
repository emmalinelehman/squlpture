// Live-tunable feel values (prompts/02 Step 1). Every number that decides how the hands feel
// lives here, so it can be tuned by hand in the tuning panel (Shift+T or ?tune) and the
// result copied back into these defaults. Pure: storage is the caller's job.

export type TuningKey =
  | 'filterMinCutoff' | 'filterBeta' | 'detectWidth' | 'trackConfidence'
  | 'spinRpm' | 'turnRate' | 'turnGain' | 'turnHand'
  | 'strength' | 'fingerMm' | 'scoopMm' | 'palmMm' | 'grabMm' | 'volume' | 'smooth'
  | 'flatMm' | 'flatSmooth' | 'flatAngleDeg' | 'squashSpeed' | 'squashVolume'
  | 'drawSmoothMm' | 'ribbonWidthMm' | 'penPoint';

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
  { key: 'turnRate', group: 'Spin', label: 'Turn speed (held arrow)', min: 30, max: 360, step: 10, def: 120, unit: '\u00b0/s',
    help: 'With the wheel stopped, how fast the form turns while \u2190 or \u2192 is held. One press is always 15\u00b0.' },
  { key: 'turnGain', group: 'Spin', label: 'Turn follow', min: 0.25, max: 3, step: 0.25, def: 1,
    help: 'Turning the stopped form by dragging it or with the turning pinch: at 1 its surface moves with your hand, higher turns it further.' },
  { key: 'turnHand', group: 'Spin', label: 'Turning pinch', min: 0, max: 2, step: 1, def: 0,
    choices: [{ value: 0, label: 'Left hand' }, { value: 1, label: 'Right hand' }, { value: 2, label: 'Off' }],
    help: 'With the wheel stopped, this hand pinching in the air and moving sideways turns the form. A pinch on the clay still pulls it.' },
  { key: 'strength', group: 'Shaping', label: 'Strength', min: 1, max: 40, step: 0.5, def: 20, unit: '/s',
    help: 'How fast the clay gives way to a touch. At 20 it keeps up with a hand pressing in, and a finger on the spinning wheel cuts most of its depth in one pass. Lower = stiffer clay.' },
  { key: 'fingerMm', group: 'Shaping', label: 'Finger size', min: 3, max: 16, step: 0.5, def: 7, unit: 'mm',
    help: 'Radius of the dent a fingertip makes. The clay moves only where the tip reaches; bigger = wider, softer dents.' },
  { key: 'scoopMm', group: 'Shaping', label: 'Scoop size', min: 3, max: 20, step: 0.5, def: 9, unit: 'mm',
    help: 'Radius of a curled finger, which digs clay out.' },
  { key: 'palmMm', group: 'Shaping', label: 'Palm size', min: 10, max: 40, step: 1, def: 22, unit: 'mm',
    help: 'Radius of the open palm, a big soft push that flattens and smooths.' },
  { key: 'grabMm', group: 'Shaping', label: 'Pinch size', min: 6, max: 40, step: 1, def: 16, unit: 'mm',
    help: 'How much clay a pinch carries with it. It also grabs from this far away.' },
  { key: 'volume', group: 'Shaping', label: 'Keep volume', min: 0, max: 1, step: 0.05, def: 0.6,
    help: 'With the wheel stopped: how much of the clay a push displaces bulges up around the dent. Spinning, all of it rises and the form gets taller. 0 = it just disappears.' },
  { key: 'smooth', group: 'Shaping', label: 'Auto smooth', min: 0, max: 8, step: 0.25, def: 1.5, unit: '/s',
    help: 'Smoothing where a finger pushes, so tracking noise never leaves the clay rough.' },
  { key: 'flatAngleDeg', group: 'Shaping', label: 'Flat finger angle', min: 10, max: 60, step: 5, def: 30, unit: '°',
    help: 'A finger within this angle of the surface lies flat on it: its pad smooths instead of its tip pushing. Higher = smooths more readily. Hold F to smooth with any contact.' },
  { key: 'flatMm', group: 'Shaping', label: 'Pad size', min: 4, max: 20, step: 0.5, def: 9, unit: 'mm',
    help: 'Radius a flat finger smooths. A flat hand smooths its palm size.' },
  { key: 'flatSmooth', group: 'Shaping', label: 'Smoothing speed', min: 0.5, max: 8, step: 0.5, def: 4,
    help: 'How fast a pad evens out bumps. At 4 a 5 mm bump is gone in about a second.' },
  { key: 'squashSpeed', group: 'Shaping', label: 'Squash speed', min: 10, max: 200, step: 10, def: 80, unit: 'mm/s',
    help: 'The fastest the form follows a palm pressing down on its top, or two palms squeezing its sides.' },
  { key: 'squashVolume', group: 'Shaping', label: 'Squash keeps volume', min: 0, max: 1, step: 0.05, def: 1,
    help: 'At 1 a squashed form gets as much wider as it gets shorter (and a squeezed one taller): the same clay. At 0 it only gets shorter.' },
  { key: 'drawSmoothMm', group: 'Draw', label: 'Stroke smoothing', min: 0, max: 15, step: 0.5, def: 4, unit: 'mm',
    help: 'Smooths hand jitter out of a drawn stroke.' },
  { key: 'ribbonWidthMm', group: 'Draw', label: 'Ribbon width', min: 4, max: 40, step: 1, def: 12, unit: 'mm',
    help: 'How wide a ribbon is. Its thickness is the Draw bar\u2019s thickness.' },
  { key: 'penPoint', group: 'Draw', label: 'Pen', min: 0, max: 1, step: 1, def: 0,
    choices: [{ value: 0, label: 'Pinch' }, { value: 1, label: 'Point' }],
    help: 'Draw while pinching, or while pointing the index finger.' },
];

export type Tuning = Record<TuningKey, number>;

/** Bumped when a value's meaning or default changes: saved values of the keys changed after
 *  the version they were saved with are dropped, so the new default applies. */
export const TUNING_VERSION = 2;
const CHANGED_IN: Record<number, TuningKey[]> = {
  // 2026-11-25: strength 3 -> 20, the clay now keeps up with a hand (sculpting feel)
  2: ['strength'],
};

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
  const saved = (raw as { _v?: unknown })._v;
  const from = typeof saved === 'number' ? saved : 1;
  const stale = new Set(Object.entries(CHANGED_IN).flatMap(([v, keys]) => (Number(v) > from ? keys : [])));
  for (const d of TUNING_DEFS) {
    if (stale.has(d.key)) continue;
    const v = (raw as Record<string, unknown>)[d.key];
    if (typeof v === 'number' && Number.isFinite(v)) t[d.key] = clampTo(d, v);
  }
  return t;
}

/** Tuning as it is saved: the values and the version they were saved with. */
export function storedTuning(t: Tuning): Record<string, number> {
  return { ...t, _v: TUNING_VERSION };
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
