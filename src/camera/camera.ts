// The camera: rear camera preferred, the highest practical resolution for the
// live picture (the frames of a recording come from it), continuous autofocus
// and the torch where available, switching between cameras. Where the browser
// can take photos (ImageCapture: Chrome on Android), also stills at the
// sensor's full resolution, focused on a point and with the flash.

export interface CameraInfo {
  readonly deviceId: string;
  readonly label: string;
}

interface TorchCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
  focusMode?: string[];
}

interface Range {
  readonly min: number;
  readonly max: number;
}

interface PhotoCapabilities {
  readonly imageWidth?: Range;
  readonly imageHeight?: Range;
  readonly fillLightMode?: string[];
}

interface PhotoSettings {
  imageWidth?: number;
  imageHeight?: number;
  fillLightMode?: string;
}

declare class ImageCapture {
  constructor(track: MediaStreamTrack);
  takePhoto(settings?: PhotoSettings): Promise<Blob>;
  getPhotoCapabilities(): Promise<PhotoCapabilities>;
}

/** The flash of a photo: never, when the camera finds it dark, always. */
export type FlashMode = "off" | "auto" | "flash";
const FLASH_MODES: readonly FlashMode[] = ["off", "auto", "flash"];

/** Photos are drawn as one GPU texture: WebGPU guarantees 8192 px a side. */
const MAX_PHOTO_SIDE = 8192;
/** How long a single-shot focus is given before the photo, ms (there is no event for it). */
const FOCUS_SETTLE_MS = 700;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([promise, delay(ms).then(() => Promise.reject(new Error("Timed out")))]);
}

export class Camera {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private torchOn = false;
  private deviceIndex = -1;
  private devices: CameraInfo[] = [];
  private capture: ImageCapture | null = null;
  private photoCaps: PhotoCapabilities | null = null;

  constructor(video: HTMLVideoElement) {
    this.video = video;
  }

  static get supported(): boolean {
    return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  }

  get active(): boolean {
    return this.stream !== null;
  }

  get track(): MediaStreamTrack | null {
    return this.stream?.getVideoTracks()[0] ?? null;
  }

  async start(deviceId?: string): Promise<void> {
    this.stop();
    const video: MediaTrackConstraints = {
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: "environment" } }),
    };
    this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
    this.torchOn = false;
    await this.enableAutofocus();
    await this.preparePhotos();
    // Labels are only known once permission is given.
    this.devices = (await navigator.mediaDevices.enumerateDevices())
      .filter((d) => d.kind === "videoinput")
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
    const current = this.track?.getSettings().deviceId;
    this.deviceIndex = this.devices.findIndex((d) => d.deviceId === current);
  }

  stop(): void {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.capture = null;
    this.photoCaps = null;
  }

  get cameras(): readonly CameraInfo[] {
    return this.devices;
  }

  async switchCamera(): Promise<void> {
    if (this.devices.length < 2) return;
    const next = this.devices[(this.deviceIndex + 1) % this.devices.length];
    await this.start(next.deviceId);
  }

  get hasTorch(): boolean {
    const caps = this.track?.getCapabilities?.() as TorchCapabilities | undefined;
    return caps?.torch === true;
  }

  async setTorch(on: boolean): Promise<boolean> {
    const track = this.track;
    if (track === null || !this.hasTorch) return false;
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      this.torchOn = on;
    } catch {
      return false;
    }
    return this.torchOn;
  }

  get torch(): boolean {
    return this.torchOn;
  }

  private async enableAutofocus(): Promise<void> {
    const track = this.track;
    const caps = track?.getCapabilities?.() as TorchCapabilities | undefined;
    if (track && caps?.focusMode?.includes("continuous")) {
      try {
        await track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] });
      } catch {
        // Not supported after all: fine.
      }
    }
  }

  private async preparePhotos(): Promise<void> {
    this.capture = null;
    this.photoCaps = null;
    const track = this.track;
    if (track === null || typeof (globalThis as { ImageCapture?: unknown }).ImageCapture !== "function") return;
    try {
      const capture = new ImageCapture(track);
      // Some cameras never answer: then there are no photos.
      this.photoCaps = await withTimeout(capture.getPhotoCapabilities(), 3000);
      this.capture = capture;
    } catch {
      // No photos: recording only.
    }
  }

  /** Whether full-resolution photos can be taken (ImageCapture). */
  get canTakePhotos(): boolean {
    return this.capture !== null;
  }

  /** The flash modes of a photo, in the order a button cycles through them; empty without a flash. */
  get flashModes(): readonly FlashMode[] {
    const modes = this.photoCaps?.fillLightMode ?? [];
    if (!modes.includes("flash") && !modes.includes("auto")) return [];
    return FLASH_MODES.filter((m) => m === "off" || modes.includes(m));
  }

  /** The size photos are taken at: the largest the camera offers, at most 8192 px a side. */
  get photoSize(): { width: number; height: number } | null {
    const w = this.photoCaps?.imageWidth;
    const h = this.photoCaps?.imageHeight;
    if (!w?.max || !h?.max) return null;
    const k = Math.min(1, MAX_PHOTO_SIDE / Math.max(w.max, h.max));
    return { width: Math.max(w.min || 1, Math.floor(w.max * k)), height: Math.max(h.min || 1, Math.floor(h.max * k)) };
  }

  /**
   * Focus once on a point of the live picture (0..1 across and down), and
   * give the lens time to get there. Does nothing where focus cannot be
   * steered; continuous autofocus then keeps going.
   */
  async focusAt(x: number, y: number): Promise<void> {
    const track = this.track;
    if (track === null) return;
    const caps = track.getCapabilities?.() as TorchCapabilities | undefined;
    const point = { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
    const set: Record<string, unknown> = { pointsOfInterest: [point] };
    if (caps?.focusMode?.includes("single-shot")) set.focusMode = "single-shot";
    try {
      await track.applyConstraints({ advanced: [set as MediaTrackConstraintSet] });
    } catch {
      // The point may not be supported: the camera focuses as it likes.
      return;
    }
    await delay(FOCUS_SETTLE_MS);
  }

  /**
   * A photo at the camera's full resolution, with the flash as asked (where
   * there is one; null: as the camera likes, e.g. lit by the torch).
   * Continuous autofocus is restored afterwards.
   */
  async takePhoto(flash: FlashMode | null): Promise<ImageBitmap> {
    const capture = this.capture;
    if (capture === null) throw new Error("This camera cannot take photos");
    const settings: PhotoSettings = {};
    const size = this.photoSize;
    if (size) {
      settings.imageWidth = size.width;
      settings.imageHeight = size.height;
    }
    if (flash !== null && this.flashModes.includes(flash)) settings.fillLightMode = flash;
    try {
      // A camera that refuses the settings still takes its own default photo.
      const blob = await withTimeout(
        capture.takePhoto(settings).catch(() => capture.takePhoto()),
        15_000,
      );
      return await createImageBitmap(blob, { imageOrientation: "from-image" });
    } finally {
      await this.enableAutofocus();
    }
  }
}
