// Look panel (SPEC.md 5): material preset and tint. Sits at the right edge, like the export
// panel, so it never covers the form.

import type { PrinterProfile } from '../geometry';
import { MATERIALS, TINTS, type Look, type MaterialId } from '../render/materials';

export type LookPanelHost = {
  readonly look: Look;
  setLook(look: Look): void;
  readonly printer: PrinterProfile;
  readonly showOverhangs: boolean;
  setShowOverhangs(on: boolean): void;
  readonly reducedMotion: boolean;
  setReducedMotion(on: boolean): void;
  /** the performance fallback is active */
  readonly simpleMaterial: boolean;
  useFullQuality(): void;
  /** full graphics while the camera runs */
  readonly fullGraphics: boolean;
  setFullGraphics(on: boolean): void;
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class LookPanel {
  private readonly el = $<HTMLElement>('lookPanel');
  private readonly openBtn = $<HTMLButtonElement>('lookBtn');
  private readonly matSeg = $<HTMLDivElement>('materialSeg');
  private readonly note = $<HTMLParagraphElement>('materialNote');
  private readonly tints = $<HTMLDivElement>('tints');
  private readonly overhang = $<HTMLInputElement>('overhangToggle');
  private readonly overhangNote = $<HTMLParagraphElement>('overhangNote');
  private readonly perfNote = $<HTMLParagraphElement>('perfNote');
  private readonly motion = $<HTMLInputElement>('motionToggle');
  private readonly fullGfx = $<HTMLInputElement>('fullGfxToggle');
  /** called when this panel opens, so the app can close the other one */
  onOpen: () => void = () => {};

  constructor(private readonly host: LookPanelHost) {
    this.matSeg.innerHTML = (Object.keys(MATERIALS) as MaterialId[])
      .map(id => `<button type="button" data-k="${id}" title="${MATERIALS[id].label}">${MATERIALS[id].short}</button>`).join('');
    this.tints.innerHTML = TINTS
      .map(t => `<button type="button" class="swatch" data-k="${t.hex}" style="--c:${t.hex}" aria-label="${t.name}" title="${t.name}"></button>`).join('');
    this.matSeg.addEventListener('click', e => this.pick(e, k => host.setLook({ ...host.look, material: k as MaterialId })));
    this.tints.addEventListener('click', e => this.pick(e, k => host.setLook({ ...host.look, tint: k })));
    this.overhang.addEventListener('change', () => { host.setShowOverhangs(this.overhang.checked); this.sync(); });
    this.motion.addEventListener('change', () => host.setReducedMotion(this.motion.checked));
    this.fullGfx.addEventListener('change', () => host.setFullGraphics(this.fullGfx.checked));
    $('perfRestore').addEventListener('click', () => { host.useFullQuality(); this.sync(); });
    this.openBtn.addEventListener('click', () => this.toggle());
    $('lookClose').addEventListener('click', () => this.toggle(false));
    addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.isOpen) this.toggle(false);
    });
    this.sync();
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  toggle(open = !this.isOpen, focus = true): void {
    if (open === this.isOpen) return;
    this.el.hidden = !open;
    this.openBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      this.onOpen();
      this.sync();
      if (focus) this.matSeg.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    } else if (focus) {
      this.openBtn.focus({ preventScroll: true });
    }
  }

  /** Reflect the current look in the controls. */
  sync(): void {
    const { material, tint } = this.host.look;
    for (const b of this.matSeg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.k === material));
    for (const b of this.tints.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.k === tint));
    this.note.textContent = MATERIALS[material].note;
    const limit = this.host.printer.overhangDeg;
    this.overhang.checked = this.host.showOverhangs;
    this.motion.checked = this.host.reducedMotion;
    this.fullGfx.checked = this.host.fullGraphics;
    this.overhangNote.textContent = !this.host.showOverhangs ? ''
      : limit === null ? `${this.host.printer.shortLabel} printer: no overhang limit, the slicer adds supports.`
      : `Red marks surfaces steeper than ${limit}° on the ${this.host.printer.shortLabel.toLowerCase()} printer.`;
    this.perfNote.hidden = !this.host.simpleMaterial;
  }

  private pick(e: Event, fn: (k: string) => void): void {
    const b = (e.target as HTMLElement).closest('button');
    if (!b?.dataset.k) return;
    fn(b.dataset.k);
    this.sync();
  }
}
