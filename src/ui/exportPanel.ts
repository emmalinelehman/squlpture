// Export panel (SPEC.md 6.2): printer, checks, readouts, STL download.
// Sits at the right edge so it never covers the form.

import { PRINTERS, clayToBlob, pendingWatertight, runClayChecks, type AirStroke, type Check, type Clay, type PrinterId, type PrinterProfile, type Report, type StrokeStatus } from '../geometry';
import type { ExportRequest, ExportResponse } from '../app/exportWorker';

export type ExportPanelHost = {
  readonly clay: Clay;
  /** the drawn strokes, and which of them print */
  readonly strokes: AirStroke[];
  readonly strokeStatus: StrokeStatus[];
  /** goes up every time the clay or the strokes change (the clay is edited in place) */
  readonly clayVersion: number;
  readonly printer: PrinterProfile;
  setPrinter(id: PrinterId): void;
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ICON: Record<Check['status'], string> = { pass: '✓', warn: '!', fail: '✕', pending: '…' };

export class ExportPanel {
  private readonly el = $<HTMLElement>('exportPanel');
  private readonly openBtn = $<HTMLButtonElement>('exportBtn');
  private readonly printerSeg = $<HTMLDivElement>('printerSeg');
  private readonly checksEl = $<HTMLUListElement>('checks');
  private readonly readoutsEl = $<HTMLDListElement>('readouts');
  private readonly download = $<HTMLButtonElement>('download');
  private readonly status = $<HTMLParagraphElement>('downloadStatus');

  private worker: Worker | null = null;
  private reqId = 0;
  private latestCheckId = 0;
  private watertight: Check = pendingWatertight();
  private checkedVersion = -1;
  private dirty = true;
  private lastReport = 0;
  private debounce = 0;
  /** called when this panel opens, so the app can close the other one */
  onOpen: () => void = () => {};

  constructor(private readonly host: ExportPanelHost) {
    this.printerSeg.innerHTML = (Object.keys(PRINTERS) as PrinterId[])
      .map(id => `<button type="button" data-k="${id}" title="${PRINTERS[id].label}">${PRINTERS[id].shortLabel}</button>`).join('');
    this.printerSeg.addEventListener('click', e => this.pick(e, k => host.setPrinter(k as PrinterId)));
    this.openBtn.addEventListener('click', () => this.toggle());
    $('exportClose').addEventListener('click', () => this.toggle(false));
    this.download.addEventListener('click', () => this.requestDownload());
    addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.isOpen) this.toggle(false);
    });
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
      this.dirty = true;
      this.update(true);
      if (focus) this.download.focus({ preventScroll: true });
    } else if (focus) {
      this.openBtn.focus({ preventScroll: true });
    }
  }

  /** The shape or settings changed. */
  markDirty(): void {
    this.dirty = true;
  }

  /** Called every frame; cheap checks at most 10 times a second, the watertight check debounced. */
  update(force = false): void {
    if (!this.isOpen || (!this.dirty && !force)) return;
    const now = performance.now();
    if (!force && now - this.lastReport < 100) return;
    this.lastReport = now;
    this.dirty = false;
    const { clay, printer } = this.host;
    for (const b of this.printerSeg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.k === printer.id));
    if (this.checkedVersion !== this.host.clayVersion) {
      this.watertight = pendingWatertight();
      clearTimeout(this.debounce);
      this.debounce = window.setTimeout(() => this.checkWatertight(), 350);
    }
    this.render(runClayChecks(clay, printer, this.watertight, this.host.strokes, this.host.strokeStatus));
  }

  private render({ checks, readouts: r }: Report): void {
    this.checksEl.innerHTML = checks.map(c => `
      <li class="check ${c.status}">
        <span class="mark" aria-hidden="true">${ICON[c.status]}</span>
        <span><b>${c.label}</b><span class="detail">${c.detail}</span></span>
        <span class="visually-hidden">${c.status === 'pass' ? 'passed' : c.status === 'warn' ? 'warning' : c.status === 'fail' ? 'failed' : 'checking'}</span>
      </li>`).join('');
    const rows: [string, string][] = [
      ['Height', `${r.heightMm.toFixed(0)} mm`],
      ['Max width', `${r.maxWidthMm.toFixed(0)} mm`],
      ['Volume', `${r.volumeCm3.toFixed(1)} cm³`],
      ['Weight', `about ${Math.round(r.grams)} g ${r.materialLabel}`],
    ];
    this.readoutsEl.innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    this.download.disabled = this.watertight.status === 'fail';
  }

  private pick(e: Event, fn: (k: string) => void): void {
    const b = (e.target as HTMLElement).closest('button');
    if (b?.dataset.k) fn(b.dataset.k);
  }

  private getWorker(): Worker {
    this.worker ??= new Worker(new URL('../app/exportWorker.ts', import.meta.url), { type: 'module' });
    return this.worker;
  }

  private send(wantSTL: boolean): Promise<ExportResponse> {
    const id = ++this.reqId;
    const { strokes, strokeStatus } = this.host;
    const printing = strokes.filter((_, i) => strokeStatus[i]?.valid);
    const req: ExportRequest = { id, clay: clayToBlob(this.host.clay), strokes: printing, wantSTL, time: Date.now() };
    const w = this.getWorker();
    return new Promise(resolve => {
      const onMsg = (e: MessageEvent<ExportResponse>) => {
        if (e.data.id !== id) return;
        w.removeEventListener('message', onMsg);
        resolve(e.data);
      };
      w.addEventListener('message', onMsg);
      w.postMessage(req);
    });
  }

  private async checkWatertight(): Promise<void> {
    const version = this.host.clayVersion;
    const id = ++this.latestCheckId;
    const res = await this.send(false);
    if (id !== this.latestCheckId || version !== this.host.clayVersion) return; // superseded by a newer change
    this.watertight = res.check;
    this.checkedVersion = version;
    this.dirty = true;
    this.update(true);
  }

  private async requestDownload(): Promise<void> {
    this.download.disabled = true;
    this.status.textContent = 'Building the print mesh…';
    const version = this.host.clayVersion;
    const res = await this.send(true);
    this.download.disabled = false;
    if (res.check.status !== 'pass' || !res.stl) {
      this.watertight = res.check;
      this.status.textContent = 'Not downloaded: the mesh failed the watertight check.';
      this.update(true);
      return;
    }
    if (version === this.host.clayVersion) { this.watertight = res.check; this.checkedVersion = version; }
    const url = URL.createObjectURL(new Blob([res.stl], { type: 'model/stl' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: res.fileName });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    this.status.textContent = `Saved ${res.fileName} (${(res.stl.byteLength / 1e6).toFixed(1)} MB)`;
    this.update(true);
  }
}
