// "Hand detected" indicator: which of the user's hands the tracker sees right now.

import type { CameraState } from '../tracking/camera';
import type { HandTracker } from '../tracking/handTracker';

export class HandsIndicator {
  private readonly el = document.getElementById('hands') as HTMLDivElement;
  private readonly msg = document.getElementById('handsMsg') as HTMLSpanElement;
  private readonly dots = Object.fromEntries(
    [...this.el.querySelectorAll<HTMLElement>('.hand')].map(d => [d.dataset.side!, d]),
  ) as Record<'left' | 'right', HTMLElement>;
  private last = '';

  update(camera: CameraState, tracker: HandTracker, lowLight: boolean): void {
    const seen = new Set(tracker.hands.map(h => h.side));
    const text = camera !== 'live' ? '' :
      tracker.state === 'loading' || tracker.state === 'idle' ? 'Loading hand tracking…' :
      tracker.state === 'error' ? 'Hand tracking could not start. The mouse still works.' :
      lowLight ? 'Low light. Hands track better in a brighter room.' :
      seen.size === 0 ? 'Show your hands' : '';
    const key = `${camera}|${tracker.state}|${[...seen].join()}|${text}`;
    if (key === this.last) return;
    this.last = key;
    this.el.hidden = camera !== 'live';
    this.msg.textContent = text;
    const showDots = camera === 'live' && tracker.state === 'ready';
    for (const side of ['left', 'right'] as const) {
      this.dots[side].hidden = !showDots;
      this.dots[side].classList.toggle('seen', seen.has(side));
      const name = side === 'left' ? 'Left' : 'Right';
      this.dots[side].textContent = name;
      this.dots[side].title = `${name} hand ${seen.has(side) ? 'detected' : 'not detected'}`;
    }
  }
}
