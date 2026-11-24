// First-run walkthrough card (SPEC.md 4.7). Sits in the top-left column, clear of the form
// and the hands. Shown once per browser, skippable; ?onboarding in the URL shows it again.

import { STEPS, Walkthrough, type WalkthroughInput } from '../app/walkthrough';

const KEY = 'squlpture.onboarded';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class Onboarding {
  private readonly el = $<HTMLDivElement>('onboard');
  private readonly stepEl = $<HTMLSpanElement>('onboardStep');
  private readonly titleEl = $<HTMLElement>('onboardTitle');
  private readonly textEl = $<HTMLParagraphElement>('onboardText');
  private readonly bar = $<HTMLSpanElement>('onboardBar');
  private readonly skipBtn = $<HTMLButtonElement>('onboardSkip');
  private readonly walk = new Walkthrough();
  private pending: boolean;
  private handSeenS = 0;
  private finishedAt = 0;
  private lastKey = '';

  constructor() {
    let seen = false;
    try { seen = localStorage.getItem(KEY) === '1'; } catch { /* show it */ }
    this.pending = !seen || new URLSearchParams(location.search).has('onboarding');
    this.skipBtn.addEventListener('click', () => this.finish(true));
  }

  get active(): boolean {
    return this.pending;
  }

  /** Call every frame. `ready` = camera live and hand tracking loaded. */
  update(ready: boolean, handVisible: boolean, swapped: boolean, input: WalkthroughInput, dt: number, nowMs: number): void {
    if (!this.pending) return;
    if (!ready) { this.show(''); return; }
    const spin = swapped ? 'right' : 'left', shape = swapped ? 'left' : 'right';
    if (this.finishedAt) {
      if (nowMs - this.finishedAt > 5000) this.finish(false);
      return;
    }
    // before the steps: wait until a hand has been in view for a moment
    if (this.handSeenS < 0.5) {
      if (handVisible) this.handSeenS += dt;
      this.render('Getting started', 'Show your hands', 'Hold your hands up where the camera can see them.', this.handSeenS / 0.5, 'hands');
      return;
    }
    this.walk.update(input, dt);
    const s = this.walk.step;
    if (!s) {
      this.finishedAt = nowMs;
      this.render('Done', 'You’re set', 'Shape it until you like it, then press Export.', 1, 'done');
      this.skipBtn.textContent = 'Close';
      return;
    }
    this.render(`Step ${this.walk.index + 1} of ${STEPS.length}`, s.title, s.text(spin, shape), this.walk.fraction, `${s.id}|${swapped}`);
  }

  private render(step: string, title: string, text: string, fraction: number, key: string): void {
    this.bar.style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
    this.show(key);
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.stepEl.textContent = step;
    this.titleEl.textContent = title;
    this.textEl.textContent = text;
  }

  private show(key: string): void {
    this.el.hidden = !key;
  }

  private finish(skipped: boolean): void {
    if (skipped) this.walk.skip();
    this.pending = false;
    this.el.hidden = true;
    try { localStorage.setItem(KEY, '1'); } catch { /* shown again next time */ }
  }
}
