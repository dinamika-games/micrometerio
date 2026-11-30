// The camera: rear camera preferred, the highest practical resolution for the
// live picture, continuous autofocus and the torch where available, switching
// between cameras, and high-resolution stills (ImageCapture.takePhoto, where
// supported; the live stream usually has a lower resolution than photos).

export interface CameraInfo {
  readonly deviceId: string;
  readonly label: string;
}

interface TorchCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
  focusMode?: string[];
}

declare class ImageCapture {
  constructor(track: MediaStreamTrack);
  takePhoto(settings?: { imageWidth?: number; imageHeight?: number }): Promise<Blob>;
  getPhotoCapabilities(): Promise<{ imageWidth?: { max: number }; imageHeight?: { max: number } }>;
}

export class Camera {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private torchOn = false;
  private deviceIndex = -1;
  private devices: CameraInfo[] = [];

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

  /** The current frame of the live picture. */
  async grabFrame(): Promise<ImageBitmap> {
    return createImageBitmap(this.video);
  }

  /**
   * A still picture at the camera's full resolution where the browser can
   * take photos (Chrome on Android), else the current frame of the stream.
   */
  async takePhoto(): Promise<{ bitmap: ImageBitmap; highResolution: boolean }> {
    const track = this.track;
    if (track !== null && typeof (globalThis as { ImageCapture?: unknown }).ImageCapture === "function") {
      try {
        const capture = new ImageCapture(track);
        const caps = await capture.getPhotoCapabilities().catch(() => ({}) as Awaited<ReturnType<ImageCapture["getPhotoCapabilities"]>>);
        const blob = await capture.takePhoto(caps.imageWidth?.max ? { imageWidth: caps.imageWidth.max } : undefined);
        const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
        if (bitmap.width >= this.video.videoWidth) return { bitmap, highResolution: bitmap.width > this.video.videoWidth };
        bitmap.close();
      } catch {
        // Fall back to the frame of the stream.
      }
    }
    return { bitmap: await this.grabFrame(), highResolution: false };
  }
}
