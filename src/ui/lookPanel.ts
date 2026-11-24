// Look panel (SPEC.md 5): material preset and tint. Sits at the right edge, like the export
// panel, so it never covers the form.

import { MATERIALS, TINTS, type Look, type MaterialId } from '../render/materials';

export type LookPanelHost = {
  readonly look: Look;
  setLook(look: Look): void;
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class LookPanel {
  private readonly el = $<HTMLElement>('lookPanel');
  private readonly openBtn = $<HTMLButtonElement>('lookBtn');
  private readonly matSeg = $<HTMLDivElement>('materialSeg');
  private readonly note = $<HTMLParagraphElement>('materialNote');
  private readonly tints = $<HTMLDivElement>('tints');
  /** called when this panel opens, so the app can close the other one */
  onOpen: () => void = () => {};

  constructor(private readonly host: LookPanelHost) {
    this.matSeg.innerHTML = (Object.keys(MATERIALS) as MaterialId[])
      .map(id => `<button type="button" data-k="${id}" title="${MATERIALS[id].label}">${MATERIALS[id].short}</button>`).join('');
    this.tints.innerHTML = TINTS
      .map(t => `<button type="button" class="swatch" data-k="${t.hex}" style="--c:${t.hex}" aria-label="${t.name}" title="${t.name}"></button>`).join('');
    this.matSeg.addEventListener('click', e => this.pick(e, k => host.setLook({ ...host.look, material: k as MaterialId })));
    this.tints.addEventListener('click', e => this.pick(e, k => host.setLook({ ...host.look, tint: k })));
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
  }

  private pick(e: Event, fn: (k: string) => void): void {
    const b = (e.target as HTMLElement).closest('button');
    if (!b?.dataset.k) return;
    fn(b.dataset.k);
    this.sync();
  }
}
