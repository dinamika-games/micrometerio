// A recording with a shaking hand, through the same code as in the app: each
// frame analysed and, if good, resampled into the reference picture; the
// sharpest frames kept; combined; the combination analysed like a photo.
// The combination must have much less noise than a single frame, be at least
// as sharp, and measure the seeds as exactly.

import { describe, expect, it } from "vitest";
import { analyseImage, LIVE_OPTIONS, STILL_OPTIONS } from "../../src/workers/analyse.ts";
import { plateCrop, prepareFrame } from "../../src/recording/frame.ts";
import { fuseFrames } from "../../src/recording/fuse.ts";
import { FRAME_GATE, FrameSelection, blurWeight, frameBlur } from "../../src/recording/selection.ts";
import { gaussian, mulberry32, renderScene, type CameraModel, type CameraPose } from "../support/virtual-camera.ts";
import { SAMPLES } from "../../scripts/generate-sample-images/scenes.ts";
import type { ReferencePicture } from "../../src/recording/frame.ts";

const sample = SAMPLES[0];
const camera: CameraModel = { width: 1280, height: 720, fovDeg: 66 };
const base: CameraPose = { distance: 150, tiltX: 8, tiltY: -6, roll: 4 };
const NOISE = 7;
const FRAMES = 16;

function shaken(i: number, random: () => number): { pose: CameraPose; blur: number } {
  const pose = {
    distance: base.distance + 3 * gaussian(random),
    tiltX: base.tiltX + 1.2 * gaussian(random),
    tiltY: base.tiltY + 1.2 * gaussian(random),
    roll: base.roll + 1 * gaussian(random),
    targetX: 1.5 * gaussian(random),
    targetY: 1.5 * gaussian(random),
  };
  // Every fourth frame shaken during the exposure.
  return { pose, blur: i % 4 === 3 ? 3.2 : 0.9 + 0.3 * random() };
}

/** Noise in the flat white paper: the RMS difference to the noise-free picture, where it is flat. */
function flatNoise(picture: Uint8ClampedArray, clean: Uint8ClampedArray, width: number, height: number): number {
  let sum = 0;
  let count = 0;
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const o = (y * width + x) * 4;
      // Flat and bright: paper, away from any edge.
      let flat = true;
      for (const d of [-8, 8, -width * 8, width * 8]) if (Math.abs(clean[o + d + 1] - clean[o + 1]) > 3) flat = false;
      if (!flat || clean[o + 1] < 200 || picture[o + 3] === 0) continue;
      const e = picture[o + 1] - clean[o + 1];
      sum += e * e;
      count++;
    }
  }
  return Math.sqrt(sum / count);
}

describe("a recording with a shaking hand", () => {
  it("combines the sharp frames into a picture with far less noise", () => {
    const random = mulberry32(42);
    const selection = new FrameSelection<Uint8ClampedArray>();
    let reference: { picture: ReferencePicture; crop: { x: number; y: number }; pixelsPerMm: number; pose: CameraPose; blur: number } | null = null;
    let rejected = 0;
    for (let i = 0; i < FRAMES; i++) {
      const { pose, blur } = shaken(i, random);
      const shot = renderScene(sample.scene, pose, camera, { blur, noise: NOISE, unevenLight: 0.3, supersample: 1, seed: 100 + i });
      const image = { width: shot.width, height: shot.height, data: shot.data };
      const analysis = analyseImage(image, { ...LIVE_OPTIONS, blobs: false });
      const frame = prepareFrame(image, analysis, { reference: reference?.picture ?? null, gate: FRAME_GATE });
      if (frame === null) {
        rejected++;
        continue;
      }
      if (reference === null) {
        const half = sample.scene.plate.outline.kind === "square" ? sample.scene.plate.outline.half : sample.scene.plate.outline.outerRadius;
        reference = { picture: frame.reference!, crop: plateCrop(analysis.plateToImage!, half, camera.width, camera.height), pixelsPerMm: analysis.pixelsPerMm, pose, blur };
      }
      selection.offer(frame.data, frameBlur(analysis, reference.pixelsPerMm));
    }
    expect(reference).not.toBeNull();
    const kept = selection.frames();
    console.log(`recording: ${FRAMES} frames, ${rejected} failed the gate, ${kept.length} kept, blur ${kept.map((c) => c.blur.toFixed(2)).join(" ")}`);
    // The shaken frames (blur 3.2) do not make it.
    expect(kept.length).toBeGreaterThanOrEqual(10);
    expect(kept.length).toBeLessThanOrEqual(12);

    const t0 = performance.now();
    const { width, height } = reference!.picture;
    console.log(`reference picture ${width} x ${height} of ${camera.width} x ${camera.height}`);
    expect(width * height).toBeLessThan(camera.width * camera.height);
    const fused = fuseFrames(kept.map((c) => ({ data: c.frame, weight: blurWeight(c.blur) })), width, height, 0);
    console.log(`fused ${fused.frames} frames in ${(performance.now() - t0).toFixed(0)} ms: noise ${fused.noiseSingle.toFixed(1)} grey levels per frame, reduced ${fused.noiseReduction.toFixed(2)}x (estimated)`);

    // The truth: the reference pose without noise.
    const cut = (data: Uint8ClampedArray) => {
      const out = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) out.set(data.subarray(((reference!.crop.y + y) * camera.width + reference!.crop.x) * 4, ((reference!.crop.y + y) * camera.width + reference!.crop.x + width) * 4), y * width * 4);
      return out;
    };
    const clean = cut(renderScene(sample.scene, reference!.pose, camera, { blur: reference!.blur, noise: 0, unevenLight: 0.3, supersample: 1, seed: 1 }).data);
    const single = cut(renderScene(sample.scene, reference!.pose, camera, { blur: reference!.blur, noise: NOISE, unevenLight: 0.3, supersample: 1, seed: 999 }).data);
    const noiseSingle = flatNoise(single, clean, width, height);
    const noiseFused = flatNoise(fused.data, clean, width, height);
    console.log(`noise on the paper: single ${noiseSingle.toFixed(2)}, combined ${noiseFused.toFixed(2)} (${(noiseSingle / noiseFused).toFixed(2)}x less)`);
    expect(noiseSingle / noiseFused).toBeGreaterThan(2.5);
    expect(fused.noiseReduction).toBeGreaterThan(2.5);

    // The combination as a photo: the plate, sharp edges, exact sizes.
    const one = analyseImage({ width, height, data: single }, STILL_OPTIONS);
    const analysis = analyseImage({ width, height, data: fused.data }, STILL_OPTIONS);
    console.log(`edge width: single ${one.edgeWidth.toFixed(2)} px, combined ${analysis.edgeWidth.toFixed(2)} px; rms ${one.rmsPixels.toFixed(3)} / ${analysis.rmsPixels.toFixed(3)} px`);
    expect(analysis.plateId).toBe(sample.scene.plate.id);
    expect(analysis.edgeWidth).toBeLessThan(one.edgeWidth * 1.2);
    expect(analysis.rmsPixels).toBeLessThan(0.5);
    for (const ref of sample.references) {
      const blob = analysis.blobs.find((b) => Math.hypot(b.centroid.x - ref.x, b.centroid.y - ref.y) < 1.5);
      expect(blob, ref.name).toBeDefined();
      console.log(`${ref.name}: ${blob!.length.length.toFixed(2)} x ${blob!.width?.length.toFixed(2)} mm (true ${ref.length} x ${ref.width})`);
      expect(Math.abs(blob!.length.length - ref.length), `${ref.name} length`).toBeLessThan(0.25);
      expect(Math.abs(blob!.width!.length - ref.width), `${ref.name} width`).toBeLessThan(0.25);
    }
  }, 120_000);
});
