// Camera on/off, permission and denied states (SPEC.md 4.1). Mouse controls work in every state.

import { Camera, type CameraStatus } from '../tracking/camera';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const PREF_KEY = 'squlpture.camera';

function readPref(): 'on' | 'off' | null {
  try {
    const v = localStorage.getItem(PREF_KEY);
    return v === 'on' || v === 'off' ? v : null;
  } catch {
    return null;
  }
}

function writePref(v: 'on' | 'off'): void {
  try { localStorage.setItem(PREF_KEY, v); } catch { /* private mode: not remembered */ }
}

export class CameraUi {
  private readonly chip = $<HTMLDivElement>('camChip');
  private readonly msg = $<HTMLSpanElement>('camMsg');
  private readonly startBtn = $<HTMLButtonElement>('camStart');
  private readonly toggle = $<HTMLButtonElement>('camToggle');

  constructor(private readonly camera: Camera) {
    this.startBtn.addEventListener('click', () => this.turnOn());
    this.toggle.addEventListener('click', () => (camera.state === 'live' ? this.turnOff() : this.turnOn()));
    camera.onChange(s => this.render(s));
  }

  /** Start right away if the browser already allows it and the user didn't turn it off last time. */
  async autoStart(): Promise<void> {
    if (readPref() === 'off') return;
    if ((await Camera.permission()) === 'granted') await this.camera.start();
  }

  private turnOn(): void {
    writePref('on');
    void this.camera.start();
  }

  private turnOff(): void {
    writePref('off');
    this.camera.stop();
  }

  private render({ state, message }: CameraStatus): void {
    const live = state === 'live';
    this.toggle.setAttribute('aria-pressed', String(live));
    this.toggle.title = live ? 'Turn camera off (C)' : 'Turn camera on (C). Your camera stays on your device.';
    this.toggle.setAttribute('aria-label', live ? 'Turn camera off' : 'Turn camera on');
    const mouse = ' The mouse still works.';
    let text = '', button = '';
    switch (state) {
      case 'off':
        if (readPref() !== 'off') { text = 'Sculpt with your hands.'; button = 'Turn on camera'; }
        break;
      case 'requesting':
        text = 'Allow camera access in the browser prompt.';
        break;
      case 'denied':
        text = 'Camera blocked. To use your hands, allow the camera in your browser’s site settings.' + mouse;
        break;
      case 'unavailable':
        text = message + mouse;
        break;
      case 'error':
        text = message + mouse;
        button = 'Try again';
        break;
      case 'live':
        break;
    }
    this.chip.hidden = !text;
    this.msg.textContent = text;
    this.startBtn.hidden = !button;
    this.startBtn.textContent = button;
  }
}
