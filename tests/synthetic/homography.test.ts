// The transformation pipeline against known projective transformations.

import { describe, expect, it } from "vitest";
import { PlaneMapping, applyMat3, fitHomographyDlt, invertMat3, refineHomography, type Mat3 } from "../../src/geometry/homography.ts";
import { fitRobust, type CorrespondenceGroup } from "../../src/geometry/robust.ts";
import { imagePoint, platePoint, plateDistance } from "../../src/geometry/types.ts";
import { plateById } from "../../src/calibration/plates.ts";
import { gaussian, mulberry32 } from "../support/virtual-camera.ts";

/** A plausible plate -> image homography: a pinhole camera looking at the plate. */
function randomCamera(random: () => number): Mat3 {
  const f = 900 + 600 * random();
  const tilt = (random() - 0.5) * 1.0;
  const tiltY = (random() - 0.5) * 1.0;
  const roll = random() * Math.PI * 2;
  const d = 120 + 200 * random();
  const [ca, sa, cb, sb, cr, sr] = [Math.cos(tilt), Math.sin(tilt), Math.cos(tiltY), Math.sin(tiltY), Math.cos(roll), Math.sin(roll)];
  // R = Rx Ry Rz; columns r1, r2 and the translation t.
  const r = [cb * cr, -cb * sr, sb, sa * sb * cr + ca * sr, -sa * sb * sr + ca * cr, -sa * cb, -ca * sb * cr + sa * sr, ca * sb * sr + sa * cr, ca * cb];
  const t = [(random() - 0.5) * 20, (random() - 0.5) * 20, d];
  const K = [f, 0, 960, 0, f, 540, 0, 0, 1];
  const M = [r[0], r[1], t[0], r[3], r[4], t[1], r[6], r[7], t[2]];
  const h = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) h[i * 3 + j] += K[i * 3 + k] * M[k * 3 + j];
  return h as unknown as Mat3;
}

describe("homography estimation", () => {
  it("recovers exact projective transformations from 4+ points (1000 random cameras)", () => {
    const random = mulberry32(1);
    let worst = 0;
    for (let trial = 0; trial < 1000; trial++) {
      const H = randomCamera(random);
      const plate = Array.from({ length: 4 + Math.floor(random() * 20) }, () => ({ x: (random() - 0.5) * 80, y: (random() - 0.5) * 80 }));
      const image = plate.map((p) => applyMat3(H, p.x, p.y));
      const fit = fitHomographyDlt(plate, image)!;
      for (const p of plate) {
        const a = applyMat3(fit, p.x, p.y);
        const b = applyMat3(H, p.x, p.y);
        worst = Math.max(worst, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    expect(worst).toBeLessThan(1e-6);
  });

  it("maps both ways (forward and inverse agree)", () => {
    const random = mulberry32(2);
    for (let trial = 0; trial < 100; trial++) {
      const mapping = PlaneMapping.fromPlateToImage(randomCamera(random))!;
      const p = platePoint((random() - 0.5) * 60, (random() - 0.5) * 60);
      const back = mapping.toPlate(mapping.toImage(p));
      expect(plateDistance(p, back)).toBeLessThan(1e-9);
      expect(mapping.preservesOrientationAt(p)).toBe(true);
    }
  });

  it("measures lengths on the plate correctly under strong perspective", () => {
    const random = mulberry32(3);
    const mapping = PlaneMapping.fromPlateToImage(randomCamera(random))!;
    // Two points 10 mm apart on the plate, in the picture, then back.
    const a = mapping.toImage(platePoint(-5, 3));
    const b = mapping.toImage(platePoint(5, 3));
    expect(plateDistance(mapping.toPlate(imagePoint(a.u, a.v)), mapping.toPlate(imagePoint(b.u, b.v)))).toBeCloseTo(10, 9);
  });

  it("rejects degenerate configurations (collinear points)", () => {
    const plate = [0, 1, 2, 3, 4].map((k) => ({ x: k * 10, y: k * 5 }));
    const image = plate.map((p) => ({ x: p.x * 3 + 100, y: p.y * 3 + 50 }));
    expect(fitHomographyDlt(plate, image)).toBeNull();
  });

  it("refinement lowers the geometric error with noisy corners", () => {
    const random = mulberry32(4);
    const H = randomCamera(random);
    const plate = Array.from({ length: 32 }, () => ({ x: (random() - 0.5) * 80, y: (random() - 0.5) * 80 }));
    const image = plate.map((p) => {
      const q = applyMat3(H, p.x, p.y);
      return { x: q.x + 0.5 * gaussian(random), y: q.y + 0.5 * gaussian(random) };
    });
    const dlt = fitHomographyDlt(plate, image)!;
    const refined = refineHomography(dlt, plate, image);
    const err = (h: Mat3) => plate.reduce((s, p) => {
      const a = applyMat3(h, p.x, p.y);
      const b = applyMat3(H, p.x, p.y);
      return s + Math.hypot(a.x - b.x, a.y - b.y);
    }, 0) / plate.length;
    expect(err(refined)).toBeLessThanOrEqual(err(dlt) + 1e-9);
    expect(invertMat3(refined)).not.toBeNull();
  });
});

describe("robust fit over markers", () => {
  const plate = plateById("standard-80")!;

  it("rejects a wrong marker and keeps the others", () => {
    const random = mulberry32(5);
    for (let trial = 0; trial < 50; trial++) {
      const H = randomCamera(random);
      const groups: CorrespondenceGroup[] = plate.markers.map((m) => ({
        plate: m.corners.map(([x, y]) => ({ x, y })),
        image: m.corners.map(([x, y]) => {
          const q = applyMat3(H, x, y);
          return { x: q.x + 0.3 * gaussian(random), y: q.y + 0.3 * gaussian(random) };
        }),
      }));
      // One marker read in the wrong place (e.g. a misread id elsewhere in the picture).
      const bad = Math.floor(random() * groups.length);
      groups[bad] = { plate: groups[bad].plate, image: groups[bad].image.map((p) => ({ x: p.x + 60, y: p.y - 40 })) };
      const fit = fitRobust(groups)!;
      expect(fit.inliers).not.toContain(bad);
      expect(fit.inliers).toHaveLength(groups.length - 1);
      expect(fit.rmsPixels).toBeLessThan(1);
    }
  });
  it("keeps every marker through the distortion of a wide uncalibrated lens", () => {
    // Straight down, 1280×720 video, 70° wide, the plate filling 85 % of the height, strong barrel distortion.
    const f = 640 / Math.tan((35 * Math.PI) / 180);
    const k1 = -0.15;
    const xs = plate.markers.flatMap((m) => m.corners.map(([x]) => Math.abs(x)));
    const s = (0.85 * 360) / Math.max(...xs);
    const groups: CorrespondenceGroup[] = plate.markers.map((m) => ({
      plate: m.corners.map(([x, y]) => ({ x, y })),
      image: m.corners.map(([x, y]) => {
        const xn = (s * x) / f;
        const yn = (s * y) / f;
        const r2 = xn * xn + yn * yn;
        return { x: 640 + f * xn * (1 + k1 * r2), y: 360 + f * yn * (1 + k1 * r2) };
      }),
    }));
    const fit = fitRobust(groups)!;
    expect(fit.inliers).toHaveLength(groups.length);
    expect(fit.maxPixels).toBeGreaterThan(3);
  });
});
