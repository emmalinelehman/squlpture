// Debug overlay (prompts/02 Step 1): what the hand tracker sees, drawn over the mirrored video.
// All 21 landmarks and bones per hand, each fingertip colored by what it is doing to the form,
// and the numbers that matter: tracking Hz, detection ms, frame ms, delegate, detect size.
// Toggle with the ` key, or start with ?debug.

import type { TrackedHand } from '../tracking/handTracker';
import { coverFit, rawToView } from '../tracking/videoFit';

const BONES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];
const TIPS = new Set([4, 8, 12, 16, 20]);
const HAND_COLOR = { left: '#8ab4ff', right: '#ffb15a' } as const;
/** fingertip ring color by contact mode */
const MODE_COLOR: Record<string, string> = { outside: '#9be8c4', inside: '#ff8ea4', above: '#b49cff', grab: '#ffd35a', grabRim: '#ffd35a', idle: '#6b717c' };

export type DebugStats = { trackHz: number; detectMs: number; frameMs: number; delegate: string; detectSize: string; pose: string };

export class DebugOverlay {
  private readonly canvas = document.createElement('canvas');
  private readonly ctx = this.canvas.getContext('2d')!;
  private readonly stats = document.createElement('div');
  visible: boolean;

  constructor() {
    this.canvas.className = 'debug-overlay';
    this.stats.className = 'debug-stats';
    this.canvas.setAttribute('aria-hidden', 'true');
    document.body.append(this.canvas, this.stats);
    this.visible = new URLSearchParams(location.search).has('debug');
    this.apply();
    addEventListener('keydown', e => {
      if (e.key !== '`' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox') return;
      this.visible = !this.visible;
      this.apply();
    });
  }

  private apply(): void {
    this.canvas.hidden = this.stats.hidden = !this.visible;
  }

  /** `modes` maps contact ids like "left-8" to their contact mode. */
  draw(hands: TrackedHand[], video: HTMLVideoElement, modes: ReadonlyMap<string, string>, s: DebugStats): void {
    if (!this.visible) return;
    const w = innerWidth, h = innerHeight, dpr = Math.min(devicePixelRatio, 2);
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const g = this.ctx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (video.videoWidth) {
      const fit = coverFit(video.videoWidth, video.videoHeight, w, h);
      for (const hand of hands) {
        const pts = hand.landmarks.map(p => { const v = rawToView(p.x, p.y, fit); return { x: v.u * w, y: v.v * h }; });
        g.strokeStyle = HAND_COLOR[hand.side];
        g.globalAlpha = 0.8;
        g.lineWidth = 2;
        g.beginPath();
        for (const [a, b] of BONES) { g.moveTo(pts[a].x, pts[a].y); g.lineTo(pts[b].x, pts[b].y); }
        g.stroke();
        g.globalAlpha = 1;
        pts.forEach((p, i) => {
          g.fillStyle = HAND_COLOR[hand.side];
          g.beginPath();
          g.arc(p.x, p.y, TIPS.has(i) ? 4 : 2.5, 0, Math.PI * 2);
          g.fill();
          if (!TIPS.has(i)) return;
          // a pinch replaces the thumb and index tips with one contact between them
          const mode = modes.get(`${hand.side}-${i}`) ?? (i === 4 || i === 8 ? modes.get(`${hand.side}-pinch`) : undefined);
          if (!mode) return;
          g.strokeStyle = MODE_COLOR[mode] ?? '#fff';
          g.lineWidth = 2;
          g.beginPath();
          g.arc(p.x, p.y, 9, 0, Math.PI * 2);
          g.stroke();
        });
        g.fillStyle = HAND_COLOR[hand.side];
        g.font = '12px system-ui, sans-serif';
        g.fillText(`${hand.side} ${hand.score.toFixed(2)}`, pts[0].x + 8, pts[0].y + 16);
      }
    }
    this.stats.textContent = [
      `tracking ${s.trackHz.toFixed(0)} Hz`,
      `detect ${s.detectMs.toFixed(0)} ms`,
      `frame ${s.frameMs.toFixed(0)} ms`,
      `${s.delegate || '…'} · input ${s.detectSize || '…'}`,
      s.pose,
      'rings: green pushes in · pink pushes out · violet above opening · yellow grab · grey ignored',
    ].filter(Boolean).join('\n');
  }
}
