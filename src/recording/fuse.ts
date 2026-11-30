// Combining the frames of a recording, already resampled into the reference
// picture (src/recording/warp.ts), into one picture with much less noise.
//
// Per pixel, a robust weighted mean:
//   1. each frame's brightness is matched to the reference (per colour
//      channel), since the camera's exposure and white balance drift;
//   2. each frame's noise level is estimated from how it differs from the
//      per-pixel median;
//   3. starting from the median of the sharpest few, two rounds of Tukey's
//      biweight: samples that disagree a lot with the others (an edge that
//      did not line up, a finger moving, parallax of an object standing off
//      the paper) get no weight, the others are averaged, weighted by the
//      frame's sharpness and noise.
// With N agreeing frames the noise drops by about √N.
//
// Steps 1 and 2 look at a sample of the pixels (fuseStatistics); step 3 is
// independent per pixel (fuseRows), so bands of rows can be combined in
// several workers at once.

export interface FuseFrame {
  /** RGBA in the reference picture; alpha 0 where the frame has no data. */
  readonly data: Uint8ClampedArray;
  /** Relative weight (sharper frames weigh more). */
  readonly weight: number;
}

export interface FuseResult {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
  readonly frames: number;
  /** Median noise of a single frame, grey levels. */
  readonly noiseSingle: number;
  /** By how much the noise was reduced, estimated: √(effective number of frames), averaged over the picture. */
  readonly noiseReduction: number;
}

/** Tukey's biweight tuning constant (95 % efficiency for Gaussian noise). */
const TUKEY_C = 4.685;
/** Noise below this is not believed (8-bit quantisation, compression). */
const MIN_SIGMA = 0.8;
const MAX_FRAMES = 64;
/** The robust start of every pixel is the median of this many samples (odd). */
const START_SAMPLES = 5;

function luma(d: Uint8ClampedArray, o: number, g: Float64Array, k: number): number {
  return 0.299 * d[o] * g[k * 3] + 0.587 * d[o + 1] * g[k * 3 + 1] + 0.114 * d[o + 2] * g[k * 3 + 2];
}

/** Median of the first n values (sorts them in place; n is small). */
function medianOf(values: Float64Array, n: number): number {
  for (let i = 1; i < n; i++) {
    const v = values[i];
    let j = i - 1;
    while (j >= 0 && values[j] > v) {
      values[j + 1] = values[j];
      j--;
    }
    values[j + 1] = v;
  }
  const m = n >> 1;
  return n % 2 ? values[m] : 0.5 * (values[m - 1] + values[m]);
}

function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : 0.5 * (v[m - 1] + v[m]);
}

/** Per frame and channel: the gain that matches its brightness to the reference. */
function matchBrightness(frames: readonly FuseFrame[], reference: number, n: number, step: number): Float64Array {
  const gains = new Float64Array(frames.length * 3).fill(1);
  const ref = frames[reference].data;
  for (let k = 0; k < frames.length; k++) {
    if (k === reference) continue;
    const d = frames[k].data;
    const sums = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < n; i += step) {
      const o = i * 4;
      if (d[o + 3] === 0 || ref[o + 3] === 0) continue;
      for (let c = 0; c < 3; c++) {
        sums[c] += ref[o + c];
        sums[3 + c] += d[o + c];
      }
    }
    for (let c = 0; c < 3; c++) {
      const gain = sums[3 + c] > 0 ? sums[c] / sums[3 + c] : 1;
      gains[k * 3 + c] = Math.max(0.6, Math.min(1.6, gain));
    }
  }
  return gains;
}

/** Per frame: the noise (sigma, grey levels) from the median absolute deviation to the per-pixel median. */
function estimateNoise(frames: readonly FuseFrame[], gains: Float64Array, n: number, step: number): Float64Array {
  const K = frames.length;
  const deviations: number[][] = Array.from({ length: K }, () => []);
  const ys = new Float64Array(K);
  const sorted = new Float64Array(K);
  const who = new Int32Array(K);
  for (let i = 0; i < n; i += step) {
    const o = i * 4;
    let m = 0;
    for (let k = 0; k < K; k++) {
      if (frames[k].data[o + 3] === 0) continue;
      ys[m] = luma(frames[k].data, o, gains, k);
      who[m++] = k;
    }
    if (m < 3) continue;
    sorted.set(ys.subarray(0, m));
    const med = medianOf(sorted, m);
    for (let j = 0; j < m; j++) deviations[who[j]].push(Math.abs(ys[j] - med));
  }
  const sigmas = new Float64Array(K);
  for (let k = 0; k < K; k++) {
    const mad = median(deviations[k]);
    // Deviations from a median of a few samples are a little smaller than from the truth.
    sigmas[k] = Number.isFinite(mad) ? Math.max(MIN_SIGMA, 1.4826 * mad * Math.sqrt(K / Math.max(1, K - 1))) : MIN_SIGMA * 4;
  }
  return sigmas;
}

/** What every band of the combination needs: per frame, brightness gains and weights. */
export interface FuseStatistics {
  /** Per frame and channel (R, G, B). */
  readonly gains: readonly number[];
  /** Per frame: the noise, grey levels. */
  readonly sigmas: readonly number[];
  /** Per frame: sharpness over noise variance. */
  readonly weights: readonly number[];
}

export function fuseStatistics(frames: readonly FuseFrame[], width: number, height: number, reference = 0): FuseStatistics {
  if (frames.length === 0) throw new Error("Nothing to fuse");
  if (frames.length > MAX_FRAMES) throw new Error(`At most ${MAX_FRAMES} frames`);
  const n = width * height;
  for (const f of frames) if (f.data.length !== n * 4) throw new Error("Frames differ in size");
  // About 40 000 pixels are plenty for the statistics.
  const step = Math.max(1, Math.floor(n / 40_000)) | 1;
  const gains = matchBrightness(frames, reference, n, step);
  const sigmas = estimateNoise(frames, gains, n, step);
  return {
    gains: [...gains],
    sigmas: [...sigmas],
    weights: frames.map((f, k) => Math.max(0, f.weight) / (sigmas[k] * sigmas[k])),
  };
}

export interface FusedRows {
  /** RGBA. */
  readonly data: Uint8ClampedArray;
  /** Sum over pixels of the effective number of frames, and the number of pixels it is over. */
  readonly effectiveSum: number;
  readonly effectiveCount: number;
}

/** Combine every pixel of frames of `width` x `rows` (whole pictures or the same band of each). */
export function fuseRows(frames: readonly FuseFrame[], width: number, rows: number, statistics: FuseStatistics): FusedRows {
  const K = frames.length;
  const n = width * rows;
  const { gains, weights } = statistics;
  const cut = statistics.sigmas.map((s) => TUKEY_C * s);
  const gr = new Float64Array(K);
  const gg = new Float64Array(K);
  const gb = new Float64Array(K);
  for (let k = 0; k < K; k++) {
    gr[k] = gains[k * 3];
    gg[k] = gains[k * 3 + 1];
    gb[k] = gains[k * 3 + 2];
  }

  const out = new Uint8ClampedArray(n * 4);
  const ys = new Float64Array(K);
  const rs = new Float64Array(K);
  const gs = new Float64Array(K);
  const bs = new Float64Array(K);
  const sorted = new Float64Array(K);
  const who = new Int32Array(K);
  const datas = frames.map((f) => f.data);
  let effectiveSum = 0;
  let effectiveCount = 0;
  for (let o = 0; o < n * 4; o += 4) {
    let m = 0;
    for (let k = 0; k < K; k++) {
      const d = datas[k];
      if (d[o + 3] === 0) continue;
      const r0 = d[o] * gr[k];
      const g0 = d[o + 1] * gg[k];
      const b0 = d[o + 2] * gb[k];
      rs[m] = r0;
      gs[m] = g0;
      bs[m] = b0;
      ys[m] = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
      who[m++] = k;
    }
    out[o + 3] = 255;
    if (m === 0) continue;
    effectiveCount++;
    if (m === 1) {
      out[o] = rs[0];
      out[o + 1] = gs[0];
      out[o + 2] = bs[0];
      effectiveSum += 1;
      continue;
    }
    // The start: the median of the sharpest few (the frames come sharpest first).
    const few = Math.min(m, START_SAMPLES);
    for (let j = 0; j < few; j++) sorted[j] = ys[j];
    let centre = medianOf(sorted, few);
    let r = 0;
    let g = 0;
    let b = 0;
    let sw = 0;
    let sw2 = 0;
    for (let round = 0; round < 2; round++) {
      let tr = 0;
      let tg = 0;
      let tb = 0;
      let tw = 0;
      let tw2 = 0;
      let ty = 0;
      for (let j = 0; j < m; j++) {
        const k = who[j];
        const u = (ys[j] - centre) / cut[k];
        if (u <= -1 || u >= 1) continue;
        const t = 1 - u * u;
        const w = weights[k] * t * t;
        tr += w * rs[j];
        tg += w * gs[j];
        tb += w * bs[j];
        ty += w * ys[j];
        tw += w;
        tw2 += w * w;
      }
      // Keep the last round that had anyone in it.
      if (tw <= 0) break;
      r = tr;
      g = tg;
      b = tb;
      sw = tw;
      sw2 = tw2;
      centre = ty / tw;
    }
    if (sw > 0) {
      out[o] = r / sw;
      out[o + 1] = g / sw;
      out[o + 2] = b / sw;
      effectiveSum += (sw * sw) / sw2;
    } else {
      // Nobody near the start (rare): the sharpest.
      out[o] = rs[0];
      out[o + 1] = gs[0];
      out[o + 2] = bs[0];
      effectiveSum += 1;
    }
  }
  return { data: out, effectiveSum, effectiveCount };
}

/** The result from the combined rows (in order) and the statistics. */
export function fuseResult(width: number, height: number, frames: number, statistics: FuseStatistics, bands: readonly FusedRows[]): FuseResult {
  const data = new Uint8ClampedArray(width * height * 4);
  let offset = 0;
  let effectiveSum = 0;
  let effectiveCount = 0;
  for (const band of bands) {
    data.set(band.data, offset);
    offset += band.data.length;
    effectiveSum += band.effectiveSum;
    effectiveCount += band.effectiveCount;
  }
  const effective = effectiveCount > 0 ? effectiveSum / effectiveCount : 1;
  return { width, height, data, frames, noiseSingle: median([...statistics.sigmas]), noiseReduction: Math.sqrt(Math.max(1, effective)) };
}

/** Fuse frames of the same size into one picture, here and now. Frames sharpest first; `reference` keeps its brightness. */
export function fuseFrames(frames: readonly FuseFrame[], width: number, height: number, reference = 0): FuseResult {
  const statistics = fuseStatistics(frames, width, height, reference);
  return fuseResult(width, height, frames.length, statistics, [fuseRows(frames, width, height, statistics)]);
}

/** The rows [from, to) of every frame (copies), for one band. */
export function bandOf(frames: readonly FuseFrame[], width: number, from: number, to: number): FuseFrame[] {
  return frames.map((f) => ({ data: f.data.slice(from * width * 4, to * width * 4), weight: f.weight }));
}
