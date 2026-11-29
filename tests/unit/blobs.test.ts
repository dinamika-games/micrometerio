import { describe, expect, it } from "vitest";
import { findBlobs } from "../../src/measurement/blobs.ts";
import { plateById } from "../../src/calibration/plates.ts";
import { MarkerDetector } from "../../src/markers/detector.ts";
import { toGrey } from "../../src/markers/image.ts";
import { estimatePose } from "../../src/calibration/pose.ts";
import { renderScene, type SceneObject } from "../support/virtual-camera.ts";

function measure(plateId: string, objects: SceneObject[], background: "table" | "skin", distance: number) {
  const plate = plateById(plateId)!;
  const shot = renderScene({ plate, background, objects }, { distance, tiltX: 14, tiltY: 9, roll: -20 }, { width: 1280, height: 960, fovDeg: 66 }, { blur: 0.8, noise: 2, unevenLight: 0.35 });
  const result = estimatePose(new MarkerDetector().detect(toGrey(shot)));
  expect(result.pose).not.toBeNull();
  const pose = result.pose!;
  return findBlobs(shot, pose.mapping.plateToImage, plate.objectArea, pose.pixelsPerMm);
}

describe("automatic object measurement", () => {
  it("measures a rectangle on paper: length, width, area", () => {
    const r = measure("standard-80", [{ shape: { kind: "rect", cx: -3, cy: 4, w: 20, h: 6, angleDeg: 30 }, colour: [60, 90, 40] }], "table", 190);
    expect(r.uniform).toBe(true);
    expect(r.blobs).toHaveLength(1);
    const b = r.blobs[0];
    console.log(`rect: length ${b.length.length.toFixed(3)} (diag ${Math.hypot(20, 6).toFixed(3)}), width ${b.width?.length.toFixed(3)}, area ${b.areaMm2.toFixed(2)}`);
    // The longest line of a rectangle is its diagonal.
    expect(Math.abs(b.length.length - Math.hypot(20, 6))).toBeLessThan(0.25);
    expect(Math.abs(b.areaMm2 - 120)).toBeLessThan(8);
  });

  it("measures several seeds (ellipses)", () => {
    const seeds: SceneObject[] = [
      { shape: { kind: "ellipse", cx: -10, cy: -8, rx: 4, ry: 2.5, angleDeg: 20 }, colour: [120, 70, 30] },
      { shape: { kind: "ellipse", cx: 9, cy: 7, rx: 3, ry: 1.5, angleDeg: -50 }, colour: [40, 30, 25] },
      { shape: { kind: "disc", cx: 8, cy: -10, r: 2 }, colour: [200, 160, 60] },
    ];
    const r = measure("standard-80", seeds, "table", 190);
    expect(r.blobs).toHaveLength(3);
    const byX = [...r.blobs].sort((a, b) => a.centroid.x - b.centroid.x);
    const sorted = [...seeds].sort((a, b) => ((a.shape as { cx: number }).cx - (b.shape as { cx: number }).cx));
    const expected = sorted.map((s) => (s.shape.kind === "ellipse" ? [2 * s.shape.rx, 2 * s.shape.ry] : s.shape.kind === "disc" ? [2 * s.shape.r, 2 * s.shape.r] : [0, 0]));
    byX.forEach((b, i) => {
      console.log(`seed ${i}: length ${b.length.length.toFixed(3)} / ${expected[i][0]}, width ${b.width?.length.toFixed(3)} / ${expected[i][1]}`);
      expect(Math.abs(b.length.length - expected[i][0])).toBeLessThan(0.2);
      expect(Math.abs(b.width!.length - expected[i][1])).toBeLessThan(0.25);
    });
  });

  it("measures a soft-edged spot on skin inside a ring", () => {
    const mole: SceneObject = { shape: { kind: "ellipse", cx: 0.5, cy: -0.4, rx: 2.5, ry: 1.8, angleDeg: 35 }, colour: [95, 55, 40], softness: 0.25, texture: 0.3 };
    const r = measure("ring-30", [mole], "skin", 105);
    expect(r.uniform).toBe(true);
    expect(r.blobs).toHaveLength(1);
    const b = r.blobs[0];
    console.log(`mole: length ${b.length.length.toFixed(3)} / 5, width ${b.width?.length.toFixed(3)} / 3.6`);
    expect(Math.abs(b.length.length - 5)).toBeLessThan(0.25);
    expect(Math.abs(b.width!.length - 3.6)).toBeLessThan(0.25);
  });

  it("finds nothing on an empty plate", () => {
    const r = measure("standard-80", [], "table", 190);
    expect(r.uniform).toBe(true);
    expect(r.blobs).toHaveLength(0);
  });
});
