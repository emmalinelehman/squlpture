import { DEFAULT_PRESET, PRESETS, PRINTERS, DEFAULT_PRINTER, clampShape, presetShape, shapeLimits, type PresetId } from './geometry';
import { Stage } from './render/stage';

const printer = PRINTERS[DEFAULT_PRINTER];

let stage: Stage;
try {
  stage = new Stage(document.body);
} catch (e) {
  document.getElementById('err')!.style.display = 'grid';
  throw e;
}

let preset: PresetId = DEFAULT_PRESET;
let shape = makePreset(preset);

function makePreset(id: PresetId) {
  const s = presetShape(id, { wallMm: printer.wallMm, floorMm: printer.floorMm, mode: printer.defaultMode });
  return clampShape(s, shapeLimits(s, printer));
}

const presetsEl = document.getElementById('presets')!;
presetsEl.innerHTML = (Object.keys(PRESETS) as PresetId[])
  .map(id => `<button type="button" data-k="${id}">${PRESETS[id].label}</button>`).join('');
presetsEl.addEventListener('click', e => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  preset = b.dataset.k as PresetId;
  shape = makePreset(preset);
  refresh();
});

function refresh() {
  for (const b of presetsEl.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.k === preset));
  stage.setShape(shape, printer);
}
refresh();

let last = performance.now();
let first = true;
stage.renderer.setAnimationLoop(now => {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  stage.render(dt, first);
  first = false;
});
