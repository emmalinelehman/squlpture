// Settings panel: spin speed and stop/start (also on the keyboard: Space and the arrows),
// reduced motion, full graphics. Small, at the right edge, so it never covers the form.

export type SettingsPanelHost = {
  readonly reducedMotion: boolean;
  setReducedMotion(on: boolean): void;
  /** full graphics while the camera runs */
  readonly fullGraphics: boolean;
  setFullGraphics(on: boolean): void;
  /** 1x, 30 fps, hand tracking on the CPU */
  readonly safeGraphics: boolean;
  setSafeGraphics(on: boolean): void;
  /** 1 mm cells instead of 2 mm */
  readonly fineDetail: boolean;
  setFineDetail(on: boolean): void;
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class SettingsPanel {
  private readonly el = $<HTMLElement>('settingsPanel');
  private readonly openBtn = $<HTMLButtonElement>('settingsBtn');
  private readonly motion = $<HTMLInputElement>('motionToggle');
  private readonly fullGfx = $<HTMLInputElement>('fullGfxToggle');
  private readonly safeGfx = $<HTMLInputElement>('safeGfxToggle');
  private readonly fine = $<HTMLInputElement>('fineToggle');
  /** called when this panel opens, so the app can close the others */
  onOpen: () => void = () => {};

  constructor(private readonly host: SettingsPanelHost) {
    this.motion.addEventListener('change', () => host.setReducedMotion(this.motion.checked));
    this.fullGfx.addEventListener('change', () => { host.setFullGraphics(this.fullGfx.checked); this.sync(); });
    this.safeGfx.addEventListener('change', () => { host.setSafeGraphics(this.safeGfx.checked); this.sync(); });
    this.fine.addEventListener('change', () => { host.setFineDetail(this.fine.checked); this.sync(); });
    this.openBtn.addEventListener('click', () => this.toggle());
    $('settingsClose').addEventListener('click', () => this.toggle(false));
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
      if (focus) $<HTMLButtonElement>('pauseBtn').focus({ preventScroll: true });
    } else if (focus) {
      this.openBtn.focus({ preventScroll: true });
    }
  }

  sync(): void {
    this.motion.checked = this.host.reducedMotion;
    this.fullGfx.checked = this.host.fullGraphics;
    this.safeGfx.checked = this.host.safeGraphics;
    this.fine.checked = this.host.fineDetail;
    this.fullGfx.disabled = this.host.safeGraphics; // safe graphics wins
  }
}
