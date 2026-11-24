// App state and the frame loop. Wires the pure modules (geometry, gestures) to the
// renderer and the DOM.

import {
  DEFAULT_PRESET, DEFAULT_PRINTER, PRESETS, PRINTERS, clampShape, presetShape, shapeLimits,
  type PresetId, type PrinterProfile, type Shape,
} from '../geometry';
import { newSpin, rpmOf, setMotorRpm, stepSpin, type Spin } from '../gestures/spin';
import type { Stage } from '../render/stage';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class App {
  printer: PrinterProfile = PRINTERS[DEFAULT_PRINTER];
  preset: PresetId = DEFAULT_PRESET;
  shape: Shape;
  spin: Spin = newSpin(20);

  private shapeDirty = true;
  private readonly spinInput = $<HTMLInputElement>('spin');
  private readonly spinOut = $<HTMLOutputElement>('spinOut');
  private readonly presetSelect = $<HTMLSelectElement>('preset');

  constructor(private readonly stage: Stage) {
    this.shape = this.makePreset(this.preset);
    this.bindSpin();
    this.bindPresets();
  }

  private makePreset(id: PresetId): Shape {
    const p = this.printer;
    const s = presetShape(id, { wallMm: p.wallMm, floorMm: p.floorMm, mode: p.defaultMode });
    return clampShape(s, shapeLimits(s, p));
  }

  setShape(shape: Shape): void {
    this.shape = shape;
    this.shapeDirty = true;
  }

  loadPreset(id: PresetId): void {
    this.preset = id;
    this.presetSelect.value = id;
    this.setShape(this.makePreset(id));
  }

  setSpinRpm(rpm: number): void {
    this.spin = setMotorRpm(this.spin, rpm);
    this.spinInput.value = String(Math.round(rpm));
  }

  private bindSpin(): void {
    this.spinInput.addEventListener('input', () => this.setSpinRpm(Number(this.spinInput.value)));
    addEventListener('keydown', e => {
      if (isTyping(e.target)) return;
      const step = Number(this.spinInput.step) * 2;
      const now = Number(this.spinInput.value);
      if (e.key === 'ArrowRight') this.setSpinRpm(Math.min(Number(this.spinInput.max), now + step));
      else if (e.key === 'ArrowLeft') this.setSpinRpm(Math.max(Number(this.spinInput.min), now - step));
      else if (e.key === ' ') this.setSpinRpm(0);
      else return;
      e.preventDefault();
    });
  }

  private bindPresets(): void {
    this.presetSelect.innerHTML = (Object.keys(PRESETS) as PresetId[])
      .map(id => `<option value="${id}">${PRESETS[id].label}</option>`).join('');
    this.presetSelect.value = this.preset;
    this.presetSelect.addEventListener('change', () => this.loadPreset(this.presetSelect.value as PresetId));
  }

  start(): void {
    let last = performance.now();
    let first = true;
    this.stage.renderer.setAnimationLoop(now => {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      this.update(dt);
      this.stage.render(dt, first);
      first = false;
    });
  }

  private update(dt: number): void {
    this.spin = stepSpin(this.spin, dt);
    this.stage.setSpinAngle(this.spin.angle);
    this.spinOut.textContent = `${Math.round(rpmOf(this.spin))} rpm`;
    if (this.shapeDirty) {
      this.stage.setShape(this.shape, this.printer);
      this.shapeDirty = false;
    }
  }
}

/** True when a key press belongs to a text field or other control that uses arrows itself. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLInputElement) return target.type !== 'button' && target.type !== 'checkbox';
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}
