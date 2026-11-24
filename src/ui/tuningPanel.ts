// Tuning panel (prompts/02 Step 1): a slider for every feel value, so the hands can be tuned
// by feel. Opens with Shift+T or ?tune. Values persist per browser; "Copy values" copies the
// ones that differ from the defaults, to be baked into app/tuning.ts.

import { TUNING_DEFS, changedTuning, defaultTuning, formatTuning, type Tuning, type TuningKey } from '../app/tuning';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class TuningPanel {
  private readonly el = $<HTMLElement>('tunePanel');
  private readonly body = $<HTMLDivElement>('tuneBody');
  private readonly status = $<HTMLParagraphElement>('tuneStatus');
  private readonly inputs = new Map<TuningKey, { input: HTMLInputElement; out: HTMLOutputElement }>();
  /** called when this panel opens, so the app can close the others */
  onOpen: () => void = () => {};

  constructor(private tuning: Tuning, private readonly onChange: (t: Tuning) => void) {
    let group = '';
    const rows: string[] = [];
    for (const d of TUNING_DEFS) {
      if (d.group !== group) { group = d.group; rows.push(`<h3>${group}</h3>`); }
      rows.push(`<label class="tune" title="${escapeAttr(d.help)}">
        <span>${d.label}</span>
        <input type="range" id="tune-${d.key}" min="${d.min}" max="${d.max}" step="${d.step}" />
        <output for="tune-${d.key}"></output>
      </label>`);
    }
    this.body.innerHTML = rows.join('');
    for (const d of TUNING_DEFS) {
      const input = $<HTMLInputElement>(`tune-${d.key}`);
      const out = input.nextElementSibling as HTMLOutputElement;
      this.inputs.set(d.key, { input, out });
      input.addEventListener('input', () => {
        this.tuning = { ...this.tuning, [d.key]: Number(input.value) };
        out.textContent = formatTuning(d, this.tuning[d.key]);
        this.onChange(this.tuning);
      });
    }
    $('tuneCopy').addEventListener('click', () => void this.copy());
    $('tuneReset').addEventListener('click', () => {
      this.tuning = defaultTuning();
      this.sync();
      this.onChange(this.tuning);
      this.status.textContent = 'Back to the defaults.';
    });
    $('tuneClose').addEventListener('click', () => this.toggle(false));
    addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.isOpen) this.toggle(false);
      if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 't' && !isField(e.target)) this.toggle();
    });
    this.sync();
    if (new URLSearchParams(location.search).has('tune')) this.toggle(true, false);
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  toggle(open = !this.isOpen, focus = true): void {
    if (open === this.isOpen) return;
    this.el.hidden = !open;
    if (open) {
      this.onOpen();
      this.sync();
      if (focus) this.body.querySelector('input')?.focus({ preventScroll: true });
    }
  }

  private sync(): void {
    for (const d of TUNING_DEFS) {
      const { input, out } = this.inputs.get(d.key)!;
      input.value = String(this.tuning[d.key]);
      out.textContent = formatTuning(d, this.tuning[d.key]);
    }
  }

  private async copy(): Promise<void> {
    const changed = changedTuning(this.tuning);
    const text = Object.keys(changed).length ? JSON.stringify(changed, null, 2) : 'All values are at their defaults.';
    try {
      await navigator.clipboard.writeText(text);
      this.status.textContent = Object.keys(changed).length ? 'Copied the changed values. Paste them to Claude Code to make them the defaults.' : text;
    } catch {
      this.status.textContent = text; // clipboard refused: show it so it can be copied by hand
    }
  }
}

function isField(t: EventTarget | null): boolean {
  return t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox' || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
