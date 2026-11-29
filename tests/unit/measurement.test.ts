import { describe, expect, it } from "vitest";
import { chooseUnit, formatLength, formatSpacing, roundingStep, roundUncertainty } from "../../src/measurement/units.ts";
import { GRID_SPACINGS, autoSpacing, isResolvable, majorSpacing, opticalLimit } from "../../src/measurement/grid.ts";
import { assessQuality, type QualityInputs } from "../../src/measurement/quality.ts";
import { lengthUncertaintyMm } from "../../src/measurement/uncertainty.ts";
import { distanceTool } from "../../src/measurement/tools.ts";
import { platePoint } from "../../src/geometry/types.ts";
import { chord, convexHull, maxFeret, minFeret, polygonArea, widestAcross } from "../../src/geometry/polygon.ts";

describe("units and honest rounding", () => {
  it("chooses µm, mm or cm, never nm", () => {
    expect(chooseUnit(0.0005)).toBe("µm");
    expect(chooseUnit(0.25)).toBe("µm");
    expect(chooseUnit(2.4)).toBe("mm");
    expect(chooseUnit(150)).toBe("cm");
  });

  it("shows no more digits than the uncertainty justifies", () => {
    expect(formatLength(2.4321, 0.2).text).toBe("2.4 mm");
    expect(formatLength(2.4321, 0.2).uncertainty).toBe("± 0.2 mm");
    expect(formatLength(2.4321, 0.03).text).toBe("2.43 mm");
    expect(formatLength(4.8173, 0.099).text).toBe("4.8 mm");
    expect(formatLength(4.8173, 0.099).uncertainty).toBe("± 0.1 mm");
    expect(formatLength(0.2349, 0.02).text).toBe("230 µm");
    expect(formatLength(123.4, 0.5).text).toBe("12.34 cm");
    // Never finer than 10 µm.
    expect(formatLength(1.23456, 0.0001).text).toBe("1.23 mm");
    expect(roundingStep(0.083)).toBeCloseTo(0.01);
    expect(roundUncertainty(0.083)).toBeCloseTo(0.09);
  });

  it("formats grid spacings", () => {
    expect(GRID_SPACINGS.map(formatSpacing)).toEqual(["1 cm", "5 mm", "1 mm", "0.5 mm", "0.2 mm", "0.1 mm", "50 µm", "10 µm"]);
  });
});

describe("grid", () => {
  it("has major lines at the next round size", () => {
    expect(majorSpacing(1)).toBe(10);
    expect(majorSpacing(0.5)).toBeCloseTo(1);
    expect(majorSpacing(0.2)).toBeCloseTo(1);
    expect(majorSpacing(0.05)).toBeCloseTo(0.1);
  });

  it("hides spacings the camera cannot resolve, however much one zooms", () => {
    // 10 camera pixels per mm: 0.5 mm cells are 5 px, 0.2 mm are 2 px (too small).
    expect(opticalLimit(10)).toBe(0.5);
    expect(isResolvable(0.2, 10, 1000)).toBe(false);
    expect(autoSpacing(10, 1000)).toBe(0.5);
    // On a small screen the coarser grid is chosen.
    expect(autoSpacing(10, 3)).toBe(5);
  });
});

describe("quality", () => {
  const good: QualityInputs = { posed: true, markersSeen: 8, markersTotal: 8, coverage: 1, rmsPixels: 0.3, pixelsPerMm: 12, obliquenessDeg: 8, edgeWidthPixels: 1.5, jitterMm: 0.02, lensCalibrated: false, outliers: 0 };
  it("is green in good conditions (with a note about the lens)", () => {
    const q = assessQuality(good);
    expect(q.level).toBe("green");
    expect(q.hints).toEqual(["lens-uncalibrated"]);
  });
  it("asks to come closer, hold flatter, hold still", () => {
    expect(assessQuality({ ...good, pixelsPerMm: 3 }).hints[0]).toBe("come-closer");
    expect(assessQuality({ ...good, pixelsPerMm: 1 }).level).toBe("red");
    expect(assessQuality({ ...good, obliquenessDeg: 40 }).hints[0]).toBe("hold-flatter");
    expect(assessQuality({ ...good, jitterMm: 0.5 }).hints[0]).toBe("hold-still");
    expect(assessQuality({ ...good, posed: false }).level).toBe("red");
  });
});

describe("tools and uncertainty", () => {
  const context = { pixelsPerMm: 10, rmsPixels: 0.3, corners: 32, printerCalibrated: false, lensCalibrated: false };
  it("measures a distance in millimetres with an uncertainty", () => {
    const [value] = distanceTool.compute([platePoint(0, 0), platePoint(3, 4)], context);
    expect(value.value).toBeCloseTo(5);
    expect(value.uncertainty).toBeGreaterThan(0.1);
    expect(value.uncertainty).toBeLessThan(0.5);
  });
  it("grows with the length (scale errors) and with coarser pictures", () => {
    expect(lengthUncertaintyMm(100, context)).toBeGreaterThan(lengthUncertaintyMm(1, context));
    expect(lengthUncertaintyMm(5, { ...context, pixelsPerMm: 3 })).toBeGreaterThan(lengthUncertaintyMm(5, context));
    expect(lengthUncertaintyMm(100, { ...context, printerCalibrated: true })).toBeLessThan(lengthUncertaintyMm(100, context));
  });
});

describe("polygons", () => {
  const rect = convexHull([
    { x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }, { x: 0, y: 2 }, { x: 2, y: 1 },
  ]);
  it("hull, area, Feret diameters", () => {
    expect(rect).toHaveLength(4);
    expect(polygonArea(rect)).toBeCloseTo(8);
    expect(maxFeret(rect)!.length).toBeCloseTo(Math.hypot(4, 2));
    expect(minFeret(rect)!.length).toBeCloseTo(2);
    expect(chord(rect, { x: 2, y: 1 }, { x: 1, y: 0 })!.length).toBeCloseTo(4);
    const axis = { a: { x: 0, y: 1 }, b: { x: 4, y: 1 }, length: 4 };
    expect(widestAcross(rect, axis)!.length).toBeCloseTo(2);
  });
});
