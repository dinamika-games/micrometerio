import { describe, expect, it } from "vitest";
import { DetectionTracker, FADE_S, GRACE_S } from "../../src/rendering/detections.ts";
import { CODES } from "../../src/markers/dictionary.ts";

function square(x: number, y: number, size = 40) {
  return [
    { x, y },
    { x: x + size, y },
    { x: x + size, y: y + size },
    { x, y: y + size },
  ];
}

describe("DetectionTracker", () => {
  it("keeps the age of a marker seen again near where it was", () => {
    const tracker = new DetectionTracker();
    tracker.update([{ id: 3, corners: square(100, 100), rejected: false }], 0);
    tracker.update([{ id: 3, corners: square(105, 102), rejected: false }], 0.1);
    const [view] = tracker.views(0.2, 0.1, false);
    expect(view.age).toBeCloseTo(0.2);
    expect(view.code).toBe(CODES[3]);
    expect(view.fade).toBe(1);
  });

  it("starts afresh for a marker of the same id far away", () => {
    const tracker = new DetectionTracker();
    tracker.update([{ id: 3, corners: square(100, 100), rejected: false }], 0);
    tracker.update([{ id: 3, corners: square(600, 400), rejected: false }], 0.1);
    const views = tracker.views(0.1, 0, false);
    expect(views.map((v) => v.age).sort()).toEqual([0, 0.1].map((a) => expect.closeTo(a)));
  });

  it("glides the corners towards where the marker was found", () => {
    const tracker = new DetectionTracker();
    tracker.update([{ id: 1, corners: square(0, 0), rejected: false }], 0);
    tracker.update([{ id: 1, corners: square(10, 0), rejected: false }], 0.05);
    const x = tracker.views(0.05, 1 / 60, false)[0].corners[0].x;
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(10);
  });

  it("fades a lost marker, then forgets it", () => {
    const tracker = new DetectionTracker();
    tracker.update([{ id: 1, corners: square(0, 0), rejected: true }], 0);
    expect(tracker.views(GRACE_S, 0, false)[0].fade).toBe(1);
    const fading = tracker.views(GRACE_S + FADE_S / 2, 0, false)[0];
    expect(fading.fade).toBeCloseTo(0.5);
    expect(fading.rejected).toBe(true);
    expect(tracker.views(GRACE_S + FADE_S + 0.01, 0, false)).toEqual([]);
  });

  it("holds the markers of a still picture", () => {
    const tracker = new DetectionTracker();
    tracker.update([{ id: 1, corners: square(0, 0), rejected: false }], 0);
    const view = tracker.views(10, 0.016, true)[0];
    expect(view.fade).toBe(1);
    expect(view.age).toBeCloseTo(10);
  });
});
