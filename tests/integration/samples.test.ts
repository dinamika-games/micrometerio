// The sample pictures of public/samples go through the whole analysis (the
// same code as in the worker); the objects found must have their true sizes.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyseImage, STILL_OPTIONS } from "../../src/workers/analyse.ts";
import { decodeJpeg } from "../support/virtual-camera.ts";
import { SAMPLES } from "../../scripts/generate-sample-images/scenes.ts";

describe("sample pictures", () => {
  for (const sample of SAMPLES) {
    it(`${sample.name}: finds the plate and measures every reference object`, () => {
      const image = decodeJpeg(readFileSync(`public/samples/${sample.name}.jpg`));
      const analysis = analyseImage(image, STILL_OPTIONS);
      expect(analysis.plateId).toBe(sample.scene.plate.id);
      expect(analysis.failure).toBeNull();
      expect(analysis.markers.filter((m) => m.inlier).length).toBe(sample.scene.plate.markers.length);
      expect(analysis.rmsPixels).toBeLessThan(0.5);
      expect(analysis.blobsUniform).toBe(true);
      expect(analysis.blobs).toHaveLength(sample.references.length);
      for (const ref of sample.references) {
        const blob = analysis.blobs.find((b) => Math.hypot(b.centroid.x - ref.x, b.centroid.y - ref.y) < 1)!;
        expect(blob, ref.name).toBeDefined();
        const dl = blob.length.length - ref.length;
        const dw = (blob.width?.length ?? NaN) - ref.width;
        console.log(`${sample.name} ${ref.name}: length ${blob.length.length.toFixed(3)} (${dl >= 0 ? "+" : ""}${dl.toFixed(3)}), width ${blob.width?.length.toFixed(3)} (${dw >= 0 ? "+" : ""}${dw.toFixed(3)}) mm`);
        expect(Math.abs(dl), `${ref.name} length`).toBeLessThan(0.15);
        expect(Math.abs(dw), `${ref.name} width`).toBeLessThan(0.15);
      }
      console.log(`${sample.name}: ${analysis.pixelsPerMm.toFixed(1)} px/mm, ${analysis.milliseconds.detect.toFixed(0)} + ${analysis.milliseconds.pose.toFixed(0)} + ${analysis.milliseconds.blobs.toFixed(0)} ms`);
    });
  }
});
