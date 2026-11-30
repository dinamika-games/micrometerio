// Which frames of a recording are good enough to be combined, and when there
// are enough of them. Pure: no DOM, no workers.
//
// A frame is first checked on its own (the gate: plate found, markers spread
// over the plate, not too blurry, the markers agree), in the worker, before
// it is resampled. Then it is compared with the others: only frames about as
// sharp as the sharpest one seen are combined ("lucky imaging": a hand shakes
// in bursts, and the still moments give the sharp frames).

/** How a recording collects frames. */
export const RECORDING = {
  /** Sharp frames wanted: the noise drops by about √16 = 4. */
  target: 16,
  /** Frames kept at most (the sharpest; up to 8 MB each at 1920 x 1080, less as only the plate is kept). */
  keep: 20,
  /** At least this many to make a picture when stopped early or after the time limit. */
  minimum: 3,
  /** Give up waiting for the target after this long, seconds. */
  maxSeconds: 30,
  /** A frame is "as sharp" as the best if its blur is at most this factor ... */
  relativeBlur: 1.35,
  /** ... or at most this many pixels more. */
  slackPixels: 0.5,
} as const;

/** What a single frame must have to be considered at all (checked in the worker). */
export interface FrameGate {
  /** Width of the marker edges, px. */
  readonly maxEdgeWidth: number;
  /** Reprojection error of the plate fit, px. */
  readonly maxRms: number;
  /** Spread of the markers used over the plate (0..1). */
  readonly minCoverage: number;
}

export const FRAME_GATE: FrameGate = { maxEdgeWidth: 6, maxRms: 1.5, minCoverage: 0.45 };

export interface FrameStats {
  readonly edgeWidth: number;
  readonly rmsPixels: number;
  readonly pixelsPerMm: number;
  readonly coverage: number;
}

export function passesGate(s: FrameStats, gate: FrameGate): boolean {
  return (
    Number.isFinite(s.edgeWidth) &&
    Number.isFinite(s.rmsPixels) &&
    Number.isFinite(s.pixelsPerMm) &&
    s.edgeWidth <= gate.maxEdgeWidth &&
    s.rmsPixels <= gate.maxRms &&
    s.coverage >= gate.minCoverage
  );
}

/**
 * The blur of a frame as it will appear in the reference picture, in
 * reference pixels: the edge width (defocus, motion) together with how well
 * the plate fit (a frame that is registered badly blurs the combination),
 * scaled from the frame's pixels to the reference's.
 */
export function frameBlur(s: FrameStats, referencePixelsPerMm: number): number {
  const own = Math.hypot(s.edgeWidth, 2 * s.rmsPixels);
  return (own * referencePixelsPerMm) / s.pixelsPerMm;
}

export interface Candidate<T> {
  readonly frame: T;
  readonly blur: number;
}

export interface Progress {
  /** Frames sharp enough to combine. */
  readonly good: number;
  readonly target: number;
  readonly enough: boolean;
}

/** The frames collected so far: the sharpest ones are kept. */
export class FrameSelection<T> {
  private candidates: Candidate<T>[] = [];
  private readonly target: number;
  private readonly keep: number;

  constructor(target: number = RECORDING.target, keep: number = RECORDING.keep) {
    this.target = target;
    this.keep = keep;
  }

  /** The blur of the sharpest frame so far (Infinity before any). */
  get bestBlur(): number {
    return this.candidates.length > 0 ? this.candidates[0].blur : Infinity;
  }

  get size(): number {
    return this.candidates.length;
  }

  /** The largest blur still combined with the sharpest frame. */
  limit(): number {
    const best = this.bestBlur;
    return Math.max(best * RECORDING.relativeBlur, best + RECORDING.slackPixels);
  }

  /** Offer a frame. Returns the frames no longer needed (possibly the offered one), to be released. */
  offer(frame: T, blur: number): T[] {
    if (!Number.isFinite(blur)) return [frame];
    const all = [...this.candidates, { frame, blur }].sort((a, b) => a.blur - b.blur);
    this.candidates = all;
    // Too many, or too blurry next to the sharpest: let go.
    const limit = this.limit();
    const kept = all.filter((c, i) => i < this.keep && c.blur <= limit);
    this.candidates = kept;
    return all.filter((c) => !kept.includes(c)).map((c) => c.frame);
  }

  progress(): Progress {
    const good = Math.min(this.candidates.length, this.target);
    return { good, target: this.target, enough: this.candidates.length >= this.target };
  }

  /** The frames to combine, sharpest first. */
  frames(): readonly Candidate<T>[] {
    return this.candidates;
  }

  /** Take every frame out (to combine or to release). */
  drain(): Candidate<T>[] {
    const all = this.candidates;
    this.candidates = [];
    return all;
  }
}

/** The weight of a frame in the combination: sharper frames count more. */
export function blurWeight(blur: number): number {
  return 1 / Math.max(0.5, blur) ** 2;
}
