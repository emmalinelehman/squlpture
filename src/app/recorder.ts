// Record mode (SPEC.md 7): records the stage canvas, which already holds the mirrored camera
// feed with the form on top, as a video file. The recording is made and saved in the browser;
// nothing is uploaded.

/** Preferred formats, best first: MP4 plays everywhere, WebM is what most browsers can record. */
export const RECORD_TYPES = ['video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export function pickRecordType(isSupported: (type: string) => boolean): string | null {
  return RECORD_TYPES.find(isSupported) ?? null;
}

export function recordExtension(type: string): string {
  return type.startsWith('video/mp4') ? 'mp4' : 'webm';
}

/** m:ss */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export class Recorder {
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private type = '';
  startedAt = 0;

  static get supported(): boolean {
    return typeof MediaRecorder !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype
      && pickRecordType(t => MediaRecorder.isTypeSupported(t)) !== null;
  }

  get recording(): boolean {
    return this.rec !== null;
  }

  /** Returns false if recording could not start. */
  start(canvas: HTMLCanvasElement, fps = 30): boolean {
    if (this.rec) return true;
    const type = Recorder.supported ? pickRecordType(t => MediaRecorder.isTypeSupported(t)) : null;
    if (!type) return false;
    try {
      const rec = new MediaRecorder(canvas.captureStream(fps), { mimeType: type, videoBitsPerSecond: 8_000_000 });
      this.chunks = [];
      rec.ondataavailable = e => { if (e.data.size) this.chunks.push(e.data); };
      rec.start(1000);
      this.rec = rec;
      this.type = type;
      this.startedAt = performance.now();
      return true;
    } catch {
      return false;
    }
  }

  /** Stop and get the video, or null if nothing was recorded. */
  stop(): Promise<{ blob: Blob; ext: string } | null> {
    const rec = this.rec;
    if (!rec) return Promise.resolve(null);
    this.rec = null;
    return new Promise(resolve => {
      rec.onstop = () => {
        for (const t of rec.stream.getTracks()) t.stop();
        const blob = new Blob(this.chunks, { type: this.type.split(';')[0] });
        this.chunks = [];
        resolve(blob.size ? { blob, ext: recordExtension(this.type) } : null);
      };
      rec.stop();
    });
  }
}
