// The geometry of every calibration plate, computed from a few parameters.
// `npm run plates` writes it to assets/calibration-plates/plates.json, from
// which both the PDFs and the app take it (tests/unit/plates.test.ts checks
// that the file is up to date and that the layouts are sound).
//
// Square plates: eight markers in a ring (four corners and four edge
// midpoints) around a white measurement area. A marker is 15 % of the plate;
// it keeps one cell (a sixth of the marker) of white around it.
//
// Ring plates (for spots on the skin): a printed ring with a hole in the
// middle, six markers around it, each turned so that its top faces outward.

import type { PlateMarker, PlateSpec, Pair } from "../../src/calibration/plates.ts";

const round = (value: number) => Math.round(value * 1e6) / 1e6;

function markerAt(id: number, cx: number, cy: number, size: number, rotationDeg: number): PlateMarker {
  const t = (rotationDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const h = size / 2;
  const local: Pair[] = [[-h, -h], [h, -h], [h, h], [-h, h]];
  const corners = local.map(([x, y]) => [round(cx + x * c - y * s), round(cy + x * s + y * c)] as const);
  return {
    id,
    center: [round(cx), round(cy)],
    size: round(size),
    rotationDeg: round(rotationDeg),
    corners: corners as unknown as PlateMarker["corners"],
  };
}

interface SquareParams {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly size: number;
  readonly firstMarker: number;
}

/** Printed scale ticks inside the measurement area: lengths scale down on small plates. */
export function tickScale(size: number): number {
  return Math.min(1, size / 60);
}
export const MAJOR_TICK = 2.5;
export const MINOR_TICK = 1;

function squarePlate(p: SquareParams): PlateSpec {
  const half = p.size / 2;
  const m = p.size * 0.15;
  const quiet = m / 6;
  const c = half - quiet - m / 2;
  // Clockwise from the top left corner.
  const centres: Pair[] = [[-c, -c], [0, -c], [c, -c], [c, 0], [c, c], [0, c], [-c, c], [-c, 0]];
  const measurementHalf = half - 2 * quiet - m;
  const objectHalf = measurementHalf - (MAJOR_TICK + 1.5) * tickScale(p.size);
  return {
    id: p.id,
    name: p.name,
    label: `${p.name} ${p.size} × ${p.size} mm`,
    purpose: p.purpose,
    outline: { kind: "square", half },
    measurementArea: { kind: "square", half: round(measurementHalf) },
    objectArea: { kind: "square", half: round(objectHalf) },
    markers: centres.map(([x, y], k) => markerAt(p.firstMarker + k, x, y, m, 0)),
  };
}

interface RingParams {
  readonly id: string;
  readonly diameter: number;
  readonly hole: number;
  readonly firstMarker: number;
}

export const RING_MARKERS = 6;
/** Paper left between the quiet zones and the cut edges, mm. */
const RING_MARGIN = 0.3;

type Quad = readonly (readonly [number, number])[];

function quadsOverlap(a: Quad, b: Quad): boolean {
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

function ringMarkers(firstMarker: number, radius: number, size: number): PlateMarker[] {
  return Array.from({ length: RING_MARKERS }, (_, k) => {
    const angle = (360 / RING_MARKERS) * k;
    const t = (angle * Math.PI) / 180;
    // Position on the circle, starting at the top, clockwise; the marker's top faces outward.
    return markerAt(firstMarker + k, radius * Math.sin(t), -radius * Math.cos(t), size, angle);
  });
}

/** Does a ring of markers fit: every quiet zone (one cell around) on the paper, off the hole, and apart? */
function ringFits(outer: number, inner: number, radius: number, size: number): boolean {
  const markers = ringMarkers(0, radius, size);
  const zones = markers.map((m) => markerAt(0, m.center[0], m.center[1], (size * 8) / 6, m.rotationDeg).corners);
  for (const zone of zones) {
    for (const [x, y] of zone) if (Math.hypot(x, y) > outer - RING_MARGIN) return false;
  }
  // The nearest point of a zone to the centre is the middle of its inner edge.
  if (radius - (size * 4) / 6 < inner + RING_MARGIN) return false;
  for (let i = 0; i < zones.length; i++) if (quadsOverlap(zones[i], zones[(i + 1) % zones.length])) return false;
  return true;
}

function ringPlate(p: RingParams): PlateSpec {
  const outer = p.diameter / 2;
  const inner = p.hole / 2;
  // The largest markers that fit (in steps of 0.25 mm), at the best radius.
  let best = { size: 0, radius: (outer + inner) / 2 };
  for (let radius = inner; radius <= outer; radius += 0.05) {
    for (let size = best.size + 0.25; size < outer; size += 0.25) {
      if (!ringFits(outer, inner, radius, size)) break;
      best = { size, radius: Math.round(radius * 100) / 100 };
    }
  }
  if (best.size === 0) throw new Error(`No markers fit on ${p.id}.`);
  return {
    id: p.id,
    name: `Ring ${p.diameter / 10} cm`,
    label: `Ring ⌀ ${p.diameter} mm, hole ⌀ ${p.hole} mm`,
    purpose: "Spots on the skin (moles, freckles), bites and other things that cannot be put on paper",
    outline: { kind: "ring", outerRadius: outer, innerRadius: inner },
    measurementArea: { kind: "circle", radius: inner },
    // Clear of the cut edge of the hole and the shadow of the paper.
    objectArea: { kind: "circle", radius: round(inner - Math.max(0.8, inner * 0.12)) },
    markers: ringMarkers(p.firstMarker, best.radius, best.size),
  };
}

export function buildPlates(): PlateSpec[] {
  return [
    squarePlate({ id: "large-120", name: "Large", size: 120, firstMarker: 0, purpose: "Leaves and larger specimens" }),
    squarePlate({ id: "standard-80", name: "Standard", size: 80, firstMarker: 8, purpose: "General-purpose measurements" }),
    squarePlate({ id: "small-40", name: "Small", size: 40, firstMarker: 16, purpose: "Small specimens" }),
    squarePlate({ id: "macro-20", name: "Macro", size: 20, firstMarker: 24, purpose: "Close-up measurements with compatible optics" }),
    ringPlate({ id: "ring-30", diameter: 30, hole: 12, firstMarker: 32 }),
    ringPlate({ id: "ring-50", diameter: 50, hole: 24, firstMarker: 38 }),
    ringPlate({ id: "ring-70", diameter: 70, hole: 36, firstMarker: 44 }),
  ];
}

export function buildConfig() {
  return {
    $comment:
      "Generated by scripts/generate-calibration-plates (npm run plates). Millimetres; origin at the plate centre, x right, y down as printed. Marker corners: the marker's own top left, top right, bottom right, bottom left.",
    dictionary: "DICT_4X4_50",
    plates: buildPlates(),
  };
}
