// The parts of a recording: resampling into the reference, choosing the
// frames, combining them.

import { describe, expect, it } from "vitest";
import { warpToReference } from "../../src/recording/warp.ts";
import { bandOf, fuseFrames, fuseResult, fuseRows, fuseStatistics } from "../../src/recording/fuse.ts";
import { FRAME_GATE, FrameSelection, frameBlur, passesGate } from "../../src/recording/selection.ts";
import { gaussian, mulberry32 } from "../support/virtual-camera.ts";

const W = 40;
const H = 30;

function picture(f: (x: number, y: number) => number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      d[o] = d[o + 1] = d[o + 2] = f(x, y);
      d[o + 3] = 255;
    }
  }
  return d;
}

const pattern = (x: number, y: number) => (x * 37 + y * 91 + ((x * y) % 7) * 13) % 256;

describe("warpToReference", () => {
  it("copies the picture exactly under the identity and integer shifts", () => {
    const source = { width: W, height: H, data: picture(pattern) };
    const same = warpToReference(source, [1, 0, 0, 0, 1, 0, 0, 0, 1], W, H);
    const shifted = warpToReference(source, [1, 0, 3, 0, 1, 2, 0, 0, 1], W - 6, H - 6);
    for (let y = 2; y < H - 3; y++) {
      for (let x = 2; x < W - 3; x++) expect(same[(y * W + x) * 4]).toBe(pattern(x, y));
    }
    for (let y = 0; y < H - 8; y++) {
      for (let x = 0; x < W - 8; x++) expect(shifted[(y * (W - 6) + x) * 4]).toBe(pattern(x + 3, y + 2));
    }
  });

  it("marks what the source did not see", () => {
    const source = { width: W, height: H, data: picture(() => 200) };
    const out = warpToReference(source, [1, 0, -20, 0, 1, 0, 0, 0, 1], W, H);
    expect(out[(10 * W + 5) * 4 + 3]).toBe(0);
    expect(out[(10 * W + 30) * 4 + 3]).toBe(255);
    expect(out[(10 * W + 30) * 4]).toBe(200);
  });

  it("interpolates a smooth ramp between the pixels", () => {
    const source = { width: W, height: H, data: picture((x) => 4 * x + 20) };
    const out = warpToReference(source, [1, 0, 0.5, 0, 1, 0, 0, 0, 1], W, H);
    // Half a pixel to the right: half a step brighter.
    expect(out[(10 * W + 10) * 4]).toBe(4 * 10.5 + 20);
  });
});

describe("fuseFrames", () => {
  it("averages away the noise", () => {
    const random = mulberry32(3);
    const frames = Array.from({ length: 16 }, () => ({ data: picture(() => 128 + 8 * gaussian(random)), weight: 1 }));
    const fused = fuseFrames(frames, W, H);
    let sum = 0;
    for (let i = 0; i < W * H; i++) sum += (fused.data[i * 4] - 128) ** 2;
    const rms = Math.sqrt(sum / (W * H));
    expect(rms).toBeLessThan(8 / 3);
    expect(fused.noiseReduction).toBeGreaterThan(3.5);
    expect(fused.noiseSingle).toBeGreaterThan(5);
    expect(fused.noiseSingle).toBeLessThan(11);
  });

  it("ignores what only one frame shows (a moving finger, a misaligned edge)", () => {
    const random = mulberry32(4);
    const frames = Array.from({ length: 8 }, (_, k) => ({
      data: picture((x, y) => (k === 2 && x > 10 && x < 20 && y > 10 && y < 20 ? 20 : 180 + 3 * gaussian(random))),
      weight: 1,
    }));
    const fused = fuseFrames(frames, W, H);
    expect(Math.abs(fused.data[(15 * W + 15) * 4] - 180)).toBeLessThan(4);
  });

  it("matches the brightness of the frames to the first", () => {
    const frames = [
      { data: picture(() => 100), weight: 1 },
      { data: picture(() => 120), weight: 1 },
      { data: picture(() => 80), weight: 1 },
    ];
    const fused = fuseFrames(frames, W, H, 0);
    expect(fused.data[(5 * W + 5) * 4]).toBe(100);
  });

  it("uses only the frames that saw a pixel", () => {
    const seen = picture(() => 90);
    const unseen = picture(() => 250);
    for (let i = 3; i < unseen.length; i += 4) unseen[i] = 0;
    const fused = fuseFrames([{ data: seen, weight: 1 }, { data: unseen, weight: 1 }], W, H);
    expect(fused.data[0]).toBe(90);
  });

  it("gives the same picture in bands as in one piece", () => {
    const random = mulberry32(5);
    const frames = Array.from({ length: 6 }, () => ({ data: picture((x, y) => pattern(x, y) * 0.5 + 60 + 5 * gaussian(random)), weight: 1 + random() }));
    const whole = fuseFrames(frames, W, H);
    const statistics = fuseStatistics(frames, W, H);
    const bands = [[0, 11], [11, 23], [23, H]].map(([a, b]) => fuseRows(bandOf(frames, W, a, b), W, b - a, statistics));
    const banded = fuseResult(W, H, frames.length, statistics, bands);
    expect(banded.data).toEqual(whole.data);
    expect(banded.noiseReduction).toBeCloseTo(whole.noiseReduction, 10);
  });
});

describe("FrameSelection", () => {
  it("keeps only frames about as sharp as the sharpest, and says when there are enough", () => {
    const selection = new FrameSelection<string>(3, 4);
    expect(selection.offer("a", 2.0)).toEqual([]);
    expect(selection.offer("blurry", 6.0)).toEqual(["blurry"]);
    expect(selection.progress()).toEqual({ good: 1, target: 3, enough: false });
    selection.offer("b", 1.8);
    selection.offer("c", 2.2);
    expect(selection.progress().enough).toBe(true);
    // A much sharper frame raises the bar (to 1.5): the others no longer count.
    const released = [...selection.offer("good", 1.4), ...selection.offer("sharp", 1.0)];
    expect(released.sort()).toEqual(["a", "b", "c"]);
    expect(selection.frames().map((c) => c.frame)).toEqual(["sharp", "good"]);
  });

  it("keeps at most so many, the sharpest", () => {
    const selection = new FrameSelection<number>(10, 3);
    for (const blur of [1.5, 1.2, 1.4, 1.1, 1.3]) selection.offer(blur, blur);
    expect(selection.frames().map((c) => c.blur)).toEqual([1.1, 1.2, 1.3]);
  });

  it("judges a frame by its edges and its fit, in the reference's pixels", () => {
    const stats = { edgeWidth: 1.5, rmsPixels: 0.2, pixelsPerMm: 10, coverage: 0.9 };
    expect(passesGate(stats, FRAME_GATE)).toBe(true);
    expect(passesGate({ ...stats, edgeWidth: 8 }, FRAME_GATE)).toBe(false);
    expect(passesGate({ ...stats, coverage: 0.2 }, FRAME_GATE)).toBe(false);
    // Closer (more px per mm): the same edge in px is less blur on the plate.
    expect(frameBlur({ ...stats, pixelsPerMm: 20 }, 10)).toBeCloseTo(frameBlur(stats, 10) / 2, 10);
  });
});
