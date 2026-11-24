// Webcam capture. Frames stay in this browser tab: they go to a <video> element, the
// renderer and the in-page hand tracker, and nowhere else. No uploads, no analytics.

export type CameraState = 'off' | 'requesting' | 'live' | 'denied' | 'unavailable' | 'error';

export type CameraStatus = { state: CameraState; message: string };

export class Camera {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private status: CameraStatus = { state: 'off', message: '' };
  private listeners = new Set<(s: CameraStatus) => void>();

  constructor() {
    this.video = document.createElement('video');
    Object.assign(this.video, { muted: true, playsInline: true, autoplay: true });
    this.video.setAttribute('aria-hidden', 'true');
    // kept in the document (some browsers throttle detached videos) but invisible
    this.video.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    document.body.append(this.video);
  }

  get state(): CameraState {
    return this.status.state;
  }

  get current(): CameraStatus {
    return this.status;
  }

  onChange(fn: (s: CameraStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  /** 'granted' when the browser will start the camera without asking. */
  static async permission(): Promise<PermissionState | 'unknown'> {
    try {
      const p = await navigator.permissions.query({ name: 'camera' as PermissionName });
      return p.state;
    } catch {
      return 'unknown';
    }
  }

  async start(): Promise<void> {
    if (this.state === 'live' || this.state === 'requesting') return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.set('unavailable', window.isSecureContext ? 'This browser has no camera access.' : 'The camera needs a secure (https) page.');
      return;
    }
    this.set('requesting', '');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      });
      this.video.srcObject = this.stream;
      await this.video.play();
      // a track can end on its own (unplugged, another app took it, permission revoked)
      for (const t of this.stream.getVideoTracks()) t.addEventListener('ended', () => this.stop('error', 'The camera stopped.'));
      this.set('live', '');
    } catch (e) {
      this.release();
      const name = e instanceof DOMException ? e.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') this.set('denied', '');
      else if (name === 'NotFoundError' || name === 'OverconstrainedError') this.set('unavailable', 'No camera found.');
      else if (name === 'NotReadableError' || name === 'AbortError') this.set('error', 'The camera is in use by another app.');
      else this.set('error', 'The camera could not start.');
    }
  }

  stop(state: CameraState = 'off', message = ''): void {
    this.release();
    this.set(state, message);
  }

  private release(): void {
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.video.srcObject = null;
  }

  private set(state: CameraState, message: string): void {
    this.status = { state, message };
    for (const fn of this.listeners) fn(this.status);
  }
}
