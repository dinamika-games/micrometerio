// A recording: while the user holds the device over the plate, every new
// camera frame goes to an idle vision worker; the good ones come back
// resampled into the reference picture and the sharpest are kept. When
// enough are collected (or the user stops), they are combined into one
// picture with much less noise.

import type { AnalyseOptions, Analysis } from "../workers/analyse.ts";
import type { VisionClient } from "../workers/client.ts";
import type { PreparedFrame, ReferencePicture } from "./frame.ts";
import { bandOf, fuseResult, fuseStatistics, type FuseResult } from "./fuse.ts";
import { FRAME_GATE, FrameSelection, RECORDING, blurWeight, frameBlur, passesGate, type Progress } from "./selection.ts";

interface Reference extends ReferencePicture {
  /** At the plate's centre, in the frame that made the reference. */
  readonly pixelsPerMm: number;
}

export interface RecordingStatus extends Progress {
  readonly seconds: number;
  /** Frames analysed so far, and how many had the plate. */
  readonly analysed: number;
  readonly withPlate: number;
  /** Frames rejected as too blurry (by the gate or next to the sharpest). */
  readonly blurry: number;
}

export class Recorder {
  private reference: Reference | null = null;
  private readonly selection = new FrameSelection<Uint8ClampedArray>();
  private readonly started = performance.now();
  private lastVideoTime = -1;
  private inFlight = 0;
  private stopped = false;
  private analysed = 0;
  private withPlate = 0;
  private blurry = 0;
  private idleWaiters: (() => void)[] = [];

  private readonly clients: readonly VisionClient[];
  private readonly options: () => AnalyseOptions;
  private readonly onAnalysis: (analysis: Analysis) => void;

  /** `onAnalysis` gets every analysis, for the live view (the markers). */
  constructor(clients: readonly VisionClient[], options: () => AnalyseOptions, onAnalysis: (analysis: Analysis) => void) {
    this.clients = clients;
    this.options = options;
    this.onAnalysis = onAnalysis;
  }

  /** Send the newest camera frame to every idle worker (call once per animation frame). */
  pump(video: HTMLVideoElement): void {
    if (this.stopped || video.readyState < 2 || video.videoWidth === 0) return;
    // Only new frames: the same frame twice adds nothing.
    if (video.currentTime === this.lastVideoTime) return;
    const client = this.clients.find((c) => !c.busy);
    if (client === undefined) return;
    this.lastVideoTime = video.currentTime;
    this.inFlight++;
    const reference = this.reference;
    void createImageBitmap(video)
      .then((bitmap) =>
        client.record(bitmap, this.options(), {
          reference: reference ? { plateToImage: reference.plateToImage, width: reference.width, height: reference.height } : null,
          gate: FRAME_GATE,
        }),
      )
      .then(({ analysis, frame }) => this.receive(analysis, frame, reference))
      .catch(() => undefined)
      .finally(() => {
        this.inFlight--;
        if (this.inFlight === 0) for (const w of this.idleWaiters.splice(0)) w();
      });
  }

  private receive(analysis: Analysis, frame: PreparedFrame | null, sentWith: Reference | null): void {
    if (this.stopped) return;
    this.analysed++;
    this.onAnalysis(analysis);
    if (analysis.plateToImage === null) return;
    this.withPlate++;
    if (frame === null) {
      if (!passesGate(analysis, FRAME_GATE)) this.blurry++;
      return;
    }
    if (sentWith === null) {
      // Sent before there was a reference: it is the reference, unless another frame got there first.
      if (this.reference !== null || frame.reference === null) return;
      this.reference = { ...frame.reference, pixelsPerMm: analysis.pixelsPerMm };
    } else if (sentWith !== this.reference) {
      return;
    }
    const blur = frameBlur(analysis, this.reference.pixelsPerMm);
    const released = this.selection.offer(frame.data, blur);
    if (released.includes(frame.data)) this.blurry++;
  }

  status(): RecordingStatus {
    return {
      ...this.selection.progress(),
      seconds: (performance.now() - this.started) / 1000,
      analysed: this.analysed,
      withPlate: this.withPlate,
      blurry: this.blurry,
    };
  }

  /** Enough frames, or the time is up with at least the minimum. */
  get done(): boolean {
    const s = this.status();
    return s.enough || (s.seconds > RECORDING.maxSeconds && this.selection.size >= RECORDING.minimum);
  }

  /** The time is up without even the minimum: give up. */
  get failed(): boolean {
    const s = this.status();
    return s.seconds > RECORDING.maxSeconds && this.selection.size < RECORDING.minimum;
  }

  get frames(): number {
    return this.selection.size;
  }

  /**
   * Stop and combine. Null if there are fewer than the minimum of good
   * frames. The plate pose of the result is not given: the combined picture
   * is analysed again like any photo.
   */
  async finish(): Promise<FuseResult | null> {
    this.stopped = true;
    if (this.inFlight > 0) await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
    const candidates = this.selection.drain();
    if (candidates.length < RECORDING.minimum || this.reference === null) return null;
    const { width, height } = this.reference;
    const frames = candidates.map((c) => ({ data: c.frame, weight: blurWeight(c.blur) }));
    // The sharpest frame (the first) keeps its brightness.
    const statistics = fuseStatistics(frames, width, height, 0);
    // One band of rows per worker, all at once.
    const count = this.clients.length;
    const bands = this.clients.map((client, i) => {
      const from = Math.round((i * height) / count);
      const to = Math.round(((i + 1) * height) / count);
      return client.fuse(bandOf(frames, width, from, to), width, to - from, statistics);
    });
    return fuseResult(width, height, frames.length, statistics, await Promise.all(bands));
  }

  cancel(): void {
    this.stopped = true;
    this.selection.drain();
  }
}
