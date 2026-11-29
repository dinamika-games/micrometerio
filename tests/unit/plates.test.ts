import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLATES, PLATE_OF_MARKER, insideRegion } from "../../src/calibration/plates.ts";

type P = readonly [number, number];

/** Separating axis test for two convex quadrilaterals. */
function overlap(a: readonly P[], b: readonly P[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[(i + 1) % poly.length];
      const nx = y1 - y2;
      const ny = x2 - x1;
      const pa = a.map(([x, y]) => x * nx + y * ny);
      const pb = b.map(([x, y]) => x * nx + y * ny);
      if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
    }
  }
  return true;
}

/** The marker grown by one cell all around: the white quiet zone it needs. */
function withQuietZone(corners: readonly P[]): P[] {
  const cx = corners.reduce((s, c) => s + c[0], 0) / 4;
  const cy = corners.reduce((s, c) => s + c[1], 0) / 4;
  return corners.map(([x, y]) => [cx + (x - cx) * (8 / 6), cy + (y - cy) * (8 / 6)] as const);
}

describe("calibration plates", () => {
  it("are up to date with the layout code (npm run plates)", () => {
    execFileSync("node", ["scripts/generate-calibration-plates/main.ts", "--check"], { stdio: "pipe" });
  });

  it("use every DICT_4X4_50 id at most once", () => {
    const ids = PLATES.flatMap((p) => p.markers.map((m) => m.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.max(...ids)).toBeLessThan(50);
    expect(PLATE_OF_MARKER.size).toBe(ids.length);
  });

  it("have the sizes of the specification, and rings of 3, 5 and 7 cm", () => {
    const sizes = Object.fromEntries(PLATES.map((p) => [p.id, p.outline.kind === "square" ? 2 * p.outline.half : 2 * p.outline.outerRadius]));
    expect(sizes).toEqual({ "large-120": 120, "standard-80": 80, "small-40": 40, "macro-20": 20, "ring-30": 30, "ring-50": 50, "ring-70": 70 });
    for (const p of PLATES) expect(p.markers).toHaveLength(p.outline.kind === "square" ? 8 : 6);
  });

  for (const plate of PLATES) {
    it(`${plate.id}: markers with their quiet zones lie on the plate, clear of each other and of the measurement area`, () => {
      const zones = plate.markers.map((m) => withQuietZone(m.corners));
      for (let i = 0; i < zones.length; i++) {
        for (let j = i + 1; j < zones.length; j++) expect(overlap(zones[i], zones[j]), `${plate.markers[i].id}/${plate.markers[j].id}`).toBe(false);
        for (const [x, y] of zones[i]) {
          if (plate.outline.kind === "square") expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThanOrEqual(plate.outline.half + 1e-9);
          else expect(Math.hypot(x, y)).toBeLessThanOrEqual(plate.outline.outerRadius + 1e-9);
        }
        // No marker corner reaches into the measurement area (the hole of a ring).
        for (const [x, y] of plate.markers[i].corners) expect(insideRegion(plate.measurementArea, x, y)).toBe(false);
      }
      // Each marker's corners are a square of its size, clockwise as printed.
      for (const m of plate.markers) {
        const [a, b, , d] = m.corners;
        expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(m.size, 6);
        expect((b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0])).toBeGreaterThan(0);
      }
    });
  }

  it("print on A4 at exact size", () => {
    const pdf = readFileSync("public/plates/micrometerio-standard-80.pdf", "latin1");
    expect(pdf).toContain("/MediaBox [0 0 595.2756 841.8898]");
    expect(pdf).toContain("/PrintScaling /None");
  });
});
