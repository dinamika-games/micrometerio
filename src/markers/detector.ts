// Finding DICT_4X4_50 markers in a picture.
//
// 1. Candidates: js-aruco2 (adaptive threshold, contours, convex
//    quadrilaterals) on a copy of the picture shrunk to a manageable width.
// 2. Refinement at full resolution: every edge of a candidate is located
//    between the pixels (where the grey value crosses halfway between the
//    black border and the white paper, at several points along the edge), a
//    line is fitted to each edge and the corners are where the lines meet.
//    The width of the edges also tells how sharp the picture is.
// 3. Decoding: the cells are read through the homography of the refined
//    quad, against the black of the border and the white of the quiet zone
//    around the marker; one wrong cell is corrected (like OpenCV).

import { CV, createCandidateFinder, type RawPoint } from "./aruco.ts";
import { matchCode } from "./dictionary.ts";
import { downsample, sampleGrey, type GreyImage } from "./image.ts";
import { applyMat3, fitHomographyDlt, type Mat3 } from "../geometry/homography.ts";
import { imagePoint, type ImagePoint } from "../geometry/types.ts";

export interface DetectedMarker {
  readonly id: number;
  /** The marker's own top left, top right, bottom right, bottom left, in image pixels (subpixel). */
  readonly corners: readonly [ImagePoint, ImagePoint, ImagePoint, ImagePoint];
  /** Corrected cells (0 or 1). */
  readonly hamming: number;
  /** The mean edge length in pixels. */
  readonly sizePixels: number;
  /** The width of the black-to-white transition across the edges (25 % to 75 %), in pixels; NaN if unknown. */
  readonly edgeWidth: number;
  /** Whether the corners were refined between the pixels. */
  readonly refined: boolean;
}

export interface DetectionOptions {
  /** The candidates are looked for in a copy shrunk to this width (the corners are refined at full size). */
  readonly maxDetectionWidth: number;
  /** The smallest edge of a candidate, in pixels of the shrunk copy. */
  readonly minEdge: number;
}

export const DEFAULT_DETECTION: DetectionOptions = { maxDetectionWidth: 1280, minEdge: 9 };

interface Line {
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
}

function fitLine(points: readonly RawPoint[]): Line | null {
  if (points.length < 3) return null;
  const mx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const my = points.reduce((s, p) => s + p.y, 0) / points.length;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of points) {
    sxx += (p.x - mx) ** 2;
    sxy += (p.x - mx) * (p.y - my);
    syy += (p.y - my) ** 2;
  }
  const angle = Math.atan2(2 * sxy, sxx - syy) / 2;
  return { x: mx, y: my, dx: Math.cos(angle), dy: Math.sin(angle) };
}

function intersect(a: Line, b: Line): RawPoint | null {
  const den = a.dx * b.dy - a.dy * b.dx;
  if (Math.abs(den) < 1e-6) return null;
  const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / den;
  return { x: a.x + t * a.dx, y: a.y + t * a.dy };
}

function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

interface Refinement {
  readonly corners: RawPoint[];
  readonly edgeWidth: number;
}

/** Locate the four edges between the pixels; see the comment at the top. */
function refineQuad(grey: GreyImage, quad: readonly RawPoint[], reach: number): Refinement | null {
  const cx = quad.reduce((s, c) => s + c.x, 0) / 4;
  const cy = quad.reduce((s, c) => s + c.y, 0) / 4;
  const lines: Line[] = [];
  const widths: number[] = [];
  for (let side = 0; side < 4; side++) {
    const a = quad[side];
    const b = quad[(side + 1) % 4];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 4) return null;
    const ux = (b.x - a.x) / length;
    const uy = (b.y - a.y) / length;
    let nx = -uy;
    let ny = ux;
    if (nx * ((a.x + b.x) / 2 - cx) + ny * ((a.y + b.y) / 2 - cy) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const count = Math.max(8, Math.min(40, Math.round(length / 3)));
    const steps = Math.max(16, Math.round(8 * reach));
    const points: RawPoint[] = [];
    for (let k = 0; k < count; k++) {
      // Away from the corners, where the neighbouring edge is in the way.
      const t = 0.18 + (0.64 * k) / (count - 1);
      const px = a.x + (b.x - a.x) * t;
      const py = a.y + (b.y - a.y) * t;
      const profile: number[] = [];
      for (let s = 0; s <= steps; s++) {
        const offset = -reach + (2 * reach * s) / steps;
        profile.push(sampleGrey(grey, px + nx * offset, py + ny * offset));
      }
      const dark = Math.min(...profile);
      const light = Math.max(...profile);
      if (light - dark < 20) continue;
      const crossing = (level: number): number | null => {
        let found: number | null = null;
        for (let s = 0; s < steps; s++) {
          if (profile[s] < level && profile[s + 1] >= level) {
            const f = (level - profile[s]) / (profile[s + 1] - profile[s]);
            found = -reach + (2 * reach * (s + f)) / steps;
          }
        }
        return found;
      };
      const half = crossing((dark + light) / 2);
      if (half === null) continue;
      points.push({ x: px + nx * half, y: py + ny * half });
      const q1 = crossing(dark + 0.25 * (light - dark));
      const q3 = crossing(dark + 0.75 * (light - dark));
      if (q1 !== null && q3 !== null && q3 > q1) widths.push(q3 - q1);
    }
    let line = fitLine(points);
    if (line === null) return null;
    const fitted = line;
    const distance = (p: RawPoint) => Math.abs((p.x - fitted.x) * fitted.dy - (p.y - fitted.y) * fitted.dx);
    const kept = [...points].sort((p, q) => distance(p) - distance(q)).slice(0, Math.max(3, Math.ceil(points.length * 0.75)));
    line = fitLine(kept);
    if (line === null) return null;
    lines.push(line);
  }
  const corners: RawPoint[] = [];
  for (let k = 0; k < 4; k++) {
    const p = intersect(lines[(k + 3) % 4], lines[k]);
    if (p === null) return null;
    const edge = Math.hypot(quad[(k + 1) % 4].x - quad[k].x, quad[(k + 1) % 4].y - quad[k].y);
    if (Math.hypot(p.x - quad[k].x, p.y - quad[k].y) > 0.15 * edge + reach) return null;
    corners.push(p);
  }
  return { corners, edgeWidth: median(widths) };
}

const LOCAL: RawPoint[] = [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 6 }, { x: 0, y: 6 }];

interface Decoded {
  readonly id: number;
  readonly rotation: number;
  readonly distance: number;
}

/** Read the cells of the quad (corners clockwise in the picture). */
function decodeQuad(grey: GreyImage, quad: readonly RawPoint[], maxDistance: number): Decoded | null {
  const h = fitHomographyDlt(LOCAL, quad);
  if (h === null) return null;
  const at = (x: number, y: number) => {
    const p = applyMat3(h as Mat3, x, y);
    return sampleGrey(grey, p.x, p.y);
  };
  const cell = (row: number, col: number) => {
    let sum = 0;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) sum += at(col + 0.3 + 0.2 * b, row + 0.3 + 0.2 * a);
    return sum / 9;
  };
  const means: number[][] = [];
  for (let r = 0; r < 6; r++) {
    const row: number[] = [];
    for (let c = 0; c < 6; c++) row.push(cell(r, c));
    means.push(row);
  }
  const border: number[] = [];
  for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) if (r === 0 || c === 0 || r === 5 || c === 5) border.push(means[r][c]);
  // The quiet zone: white paper half a cell outside the marker.
  const quiet: number[] = [];
  for (let k = 0; k < 6; k++) {
    const t = k + 0.5;
    quiet.push(at(t, -0.45), at(t, 6.45), at(-0.45, t), at(6.45, t));
  }
  const black = median(border);
  const white = median(quiet);
  if (!(white - black > 25)) return null;
  const threshold = (black + white) / 2;
  if (border.filter((v) => v > threshold).length > 2) return null;
  let code = 0;
  for (let r = 1; r <= 4; r++) for (let c = 1; c <= 4; c++) code = (code << 1) | (means[r][c] > threshold ? 1 : 0);
  // An all-black inside is not a marker of this dictionary (and is common: any dark square).
  if (code === 0) return null;
  const match = matchCode(code, maxDistance);
  return match === null ? null : { id: match.id, rotation: match.rotation, distance: match.distance };
}

function centreOf(marker: DetectedMarker): { x: number; y: number } {
  return {
    x: marker.corners.reduce((s, c) => s + c.u, 0) / 4,
    y: marker.corners.reduce((s, c) => s + c.v, 0) / 4,
  };
}

/**
 * One marker may give two candidates (the outer contour of its border and an
 * inner one). Of overlapping detections with the same id, keep the largest.
 */
function dedupe(markers: DetectedMarker[]): DetectedMarker[] {
  const sorted = [...markers].sort((a, b) => b.sizePixels - a.sizePixels);
  const kept: DetectedMarker[] = [];
  for (const marker of sorted) {
    const c = centreOf(marker);
    const overlaps = kept.some((k) => {
      const d = centreOf(k);
      return k.id === marker.id && Math.hypot(c.x - d.x, c.y - d.y) < k.sizePixels / 2;
    });
    if (!overlaps) kept.push(marker);
  }
  return kept;
}

export class MarkerDetector {
  private readonly finder = createCandidateFinder();
  private readonly options: DetectionOptions;

  constructor(options: Partial<DetectionOptions> = {}) {
    this.options = { ...DEFAULT_DETECTION, ...options };
  }

  detect(grey: GreyImage): DetectedMarker[] {
    const { image: small, factor } = downsample(grey, this.options.maxDetectionWidth);
    const kernel = Math.max(2, Math.round(small.width / 320));
    const thres = { width: small.width, height: small.height, data: new Uint8Array(small.width * small.height) };
    CV.adaptiveThreshold({ width: small.width, height: small.height, data: small.data }, thres, kernel, 7);
    const contours = CV.findContours(thres, []);
    let candidates = this.finder.findCandidates(contours, Math.max(16, small.width * 0.012), 0.05, this.options.minEdge);
    candidates = this.finder.clockwiseCorners(candidates);
    candidates = this.finder.notTooNear(candidates, 6);

    const reach = Math.max(2.5, 1.6 * factor);
    const markers: DetectedMarker[] = [];
    for (const candidate of candidates) {
      // Contour pixels are on the dark side; continuous coordinates of their centres, at full size.
      const quad = candidate.map((p) => ({ x: (p.x + 0.5) * factor, y: (p.y + 0.5) * factor }));
      const marker = this.decodeCandidate(grey, quad, reach);
      if (marker !== null) markers.push(marker);
    }
    return dedupe(markers);
  }

  private decodeCandidate(grey: GreyImage, quad: RawPoint[], reach: number): DetectedMarker | null {
    const refinement = refineQuad(grey, quad, reach);
    const attempts: { corners: RawPoint[]; refined: boolean; maxDistance: number }[] = [];
    if (refinement !== null) attempts.push({ corners: refinement.corners, refined: true, maxDistance: 1 });
    attempts.push({ corners: quad, refined: false, maxDistance: 1 });
    // The contour may be a pixel off: try it slightly grown and shrunk (only exact codes then).
    const cx = quad.reduce((s, c) => s + c.x, 0) / 4;
    const cy = quad.reduce((s, c) => s + c.y, 0) / 4;
    for (const scale of [1.04, 0.96, 1.08]) {
      attempts.push({ corners: quad.map((c) => ({ x: cx + (c.x - cx) * scale, y: cy + (c.y - cy) * scale })), refined: false, maxDistance: 0 });
    }
    for (const attempt of attempts) {
      const decoded = decodeQuad(grey, attempt.corners, attempt.maxDistance);
      if (decoded === null) continue;
      // The read code turned `rotation` times counterclockwise is the dictionary's:
      // the marker's own top left is at candidate corner `rotation`.
      const ordered = [0, 1, 2, 3].map((k) => attempt.corners[(k + decoded.rotation) % 4]);
      const corners = ordered.map((p) => imagePoint(p.x, p.y)) as unknown as DetectedMarker["corners"];
      let perimeter = 0;
      for (let k = 0; k < 4; k++) perimeter += Math.hypot(ordered[(k + 1) % 4].x - ordered[k].x, ordered[(k + 1) % 4].y - ordered[k].y);
      return {
        id: decoded.id,
        corners,
        hamming: decoded.distance,
        sizePixels: perimeter / 4,
        edgeWidth: refinement?.edgeWidth ?? NaN,
        refined: attempt.refined,
      };
    }
    return null;
  }
}
