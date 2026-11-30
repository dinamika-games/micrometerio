import { describe, expect, it } from "vitest";
import { MarkerDetector } from "../../src/markers/detector.ts";
import { toGrey } from "../../src/markers/image.ts";
import { plateById } from "../../src/calibration/plates.ts";
import { estimatePose } from "../../src/calibration/pose.ts";
import { renderScene } from "../support/virtual-camera.ts";

describe("marker detection on a rendered plate", () => {
  for (const id of ["standard-80", "ring-30"]) {
    it(`finds every marker of ${id} with subpixel corners in the right order`, () => {
      const plate = plateById(id)!;
      const distance = id === "ring-30" ? 110 : 190;
      const shot = renderScene(
        { plate, background: id === "ring-30" ? "skin" : "table", objects: [] },
        { distance, tiltX: 18, tiltY: -12, roll: 25 },
        { width: 1280, height: 960, fovDeg: 66 },
        { blur: 0.7, noise: 2, unevenLight: 0.3 },
      );
      const t0 = performance.now();
      const markers = new MarkerDetector().detect(toGrey(shot));
      const ms = performance.now() - t0;
      expect(markers.map((m) => m.id).sort((a, b) => a - b)).toEqual(plate.markers.map((m) => m.id));
      let worst = 0;
      for (const m of markers) {
        const spec = plate.markers.find((s) => s.id === m.id)!;
        m.corners.forEach((c, k) => {
          const want = shot.project(spec.corners[k][0], spec.corners[k][1]);
          worst = Math.max(worst, Math.hypot(c.u - want.u, c.v - want.v));
        });
      }
      console.log(`${id}: ${markers.length} markers in ${ms.toFixed(0)} ms, worst corner error ${worst.toFixed(3)} px`);
      expect(worst).toBeLessThan(0.5);

      const result = estimatePose(markers);
      expect(result.failure).toBeNull();
      expect(result.pose!.plate.id).toBe(id);
      expect(result.pose!.rmsPixels).toBeLessThan(0.3);
    });
  }
});
