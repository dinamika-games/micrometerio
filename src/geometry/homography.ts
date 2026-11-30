// Planar homographies: the projective mapping between the camera picture and
// the calibration plane. Estimated with the normalized direct linear
// transform, then refined by Levenberg-Marquardt on the reprojection error in
// the picture (where the measurement noise is).

import { symmetricEigen, solveLinear } from "./linalg.ts";
import { imagePoint, platePoint, type ImagePoint, type PlatePoint } from "./types.ts";

/** A 3 x 3 matrix, row by row. */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

export interface Xy {
  readonly x: number;
  readonly y: number;
}

export function applyMat3(h: Mat3, x: number, y: number): Xy {
  const w = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

export function multiplyMat3(a: Mat3, b: Mat3): Mat3 {
  const r = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r as unknown as Mat3;
}

export function invertMat3(h: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, i, j] = h;
  const det = a * (e * j - f * i) - b * (d * j - f * g) + c * (d * i - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-300) return null;
  return [
    (e * j - f * i) / det, (c * i - b * j) / det, (b * f - c * e) / det,
    (f * g - d * j) / det, (a * j - c * g) / det, (c * d - a * f) / det,
    (d * i - e * g) / det, (b * g - a * i) / det, (a * e - b * d) / det,
  ];
}

export function normalizeMat3(h: Mat3): Mat3 {
  const n = Math.hypot(...h);
  const s = h[8] < 0 ? -n : n;
  return h.map((v) => v / s) as unknown as Mat3;
}

/** Translate and scale so that the points are centred with mean distance sqrt(2) (Hartley). */
function normalizer(points: readonly Xy[]): Mat3 {
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  const spread = points.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / points.length || 1;
  const k = Math.SQRT2 / spread;
  return [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1];
}

/** The homography with H(from[i]) ≈ to[i] by the normalized DLT (algebraic least squares). */
export function fitHomographyDlt(from: readonly Xy[], to: readonly Xy[]): Mat3 | null {
  if (from.length !== to.length || from.length < 4) return null;
  const nf = normalizer(from);
  const nt = normalizer(to);
  const ata = Array.from({ length: 9 }, () => new Array<number>(9).fill(0));
  for (let i = 0; i < from.length; i++) {
    const p = applyMat3(nf, from[i].x, from[i].y);
    const q = applyMat3(nt, to[i].x, to[i].y);
    const rows = [
      [-p.x, -p.y, -1, 0, 0, 0, q.x * p.x, q.x * p.y, q.x],
      [0, 0, 0, -p.x, -p.y, -1, q.y * p.x, q.y * p.y, q.y],
    ];
    for (const r of rows) for (let a = 0; a < 9; a++) for (let b = 0; b < 9; b++) ata[a][b] += r[a] * r[b];
  }
  const { values, vectors } = symmetricEigen(ata);
  // A configuration that does not determine the homography (e.g. collinear points).
  if (values[1] < 1e-10 * Math.max(1e-300, values[8])) return null;
  const h = vectors[0] as unknown as Mat3;
  const ntInv = invertMat3(nt);
  if (ntInv === null) return null;
  const result = normalizeMat3(multiplyMat3(ntInv, multiplyMat3(h, nf)));
  return result.every(Number.isFinite) ? result : null;
}

/** Root mean square of |H(from) - to|. */
export function rmsError(h: Mat3, from: readonly Xy[], to: readonly Xy[]): number {
  let sum = 0;
  for (let i = 0; i < from.length; i++) {
    const p = applyMat3(h, from[i].x, from[i].y);
    sum += (p.x - to[i].x) ** 2 + (p.y - to[i].y) ** 2;
  }
  return Math.sqrt(sum / Math.max(1, from.length));
}

/**
 * Refine H (from -> to) by Levenberg-Marquardt on the geometric error in the
 * "to" plane. The parametrization fixes h8 = 1 after normalization (the
 * plate's centre is never at infinity in a usable picture).
 */
export function refineHomography(initial: Mat3, from: readonly Xy[], to: readonly Xy[], iterations = 20): Mat3 {
  let h = initial.map((v) => v / initial[8]);
  let error = rmsError(h as unknown as Mat3, from, to);
  let lambda = 1e-3;
  for (let it = 0; it < iterations; it++) {
    const jtj = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
    const jtr = new Array<number>(8).fill(0);
    for (let i = 0; i < from.length; i++) {
      const { x, y } = from[i];
      const w = h[6] * x + h[7] * y + 1;
      const px = (h[0] * x + h[1] * y + h[2]) / w;
      const py = (h[3] * x + h[4] * y + h[5]) / w;
      const rx = px - to[i].x;
      const ry = py - to[i].y;
      const jx = [x / w, y / w, 1 / w, 0, 0, 0, (-px * x) / w, (-px * y) / w];
      const jy = [0, 0, 0, x / w, y / w, 1 / w, (-py * x) / w, (-py * y) / w];
      for (let a = 0; a < 8; a++) {
        jtr[a] += jx[a] * rx + jy[a] * ry;
        for (let b = 0; b < 8; b++) jtj[a][b] += jx[a] * jx[b] + jy[a] * jy[b];
      }
    }
    let improved = false;
    for (let attempt = 0; attempt < 8 && !improved; attempt++) {
      const m = jtj.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) + 1e-12 : v)));
      const step = solveLinear(m, jtr.map((v) => -v));
      if (step === null) break;
      const candidate = [...h.slice(0, 8).map((v, k) => v + step[k]), 1];
      const candidateError = rmsError(candidate as unknown as Mat3, from, to);
      if (Number.isFinite(candidateError) && candidateError < error) {
        h = candidate;
        const gain = error - candidateError;
        error = candidateError;
        lambda = Math.max(lambda / 10, 1e-12);
        improved = true;
        if (gain < 1e-12 * (1 + error)) return normalizeMat3(h as unknown as Mat3);
      } else {
        lambda *= 10;
      }
    }
    if (!improved) break;
  }
  return normalizeMat3(h as unknown as Mat3);
}

/**
 * The mapping between the picture and the plate, both ways. Physical
 * distances are always measured after mapping points onto the plate, never
 * with a global pixels-per-millimetre ratio.
 */
export class PlaneMapping {
  readonly imageToPlate: Mat3;
  readonly plateToImage: Mat3;

  private constructor(imageToPlate: Mat3, plateToImage: Mat3) {
    this.imageToPlate = imageToPlate;
    this.plateToImage = plateToImage;
  }

  static fromPlateToImage(plateToImage: Mat3): PlaneMapping | null {
    const inverse = invertMat3(plateToImage);
    return inverse === null ? null : new PlaneMapping(normalizeMat3(inverse), normalizeMat3(plateToImage));
  }

  toPlate(p: ImagePoint): PlatePoint {
    const q = applyMat3(this.imageToPlate, p.u, p.v);
    return platePoint(q.x, q.y);
  }

  toImage(p: PlatePoint): ImagePoint {
    const q = applyMat3(this.plateToImage, p.x, p.y);
    return imagePoint(q.x, q.y);
  }

  /** The Jacobian d(image)/d(plate) at a plate point: pixels per millimetre along x and y. */
  jacobianAt(p: PlatePoint): readonly [number, number, number, number] {
    const h = this.plateToImage;
    const w = h[6] * p.x + h[7] * p.y + h[8];
    const q = applyMat3(h, p.x, p.y);
    return [(h[0] - q.x * h[6]) / w, (h[1] - q.x * h[7]) / w, (h[3] - q.y * h[6]) / w, (h[4] - q.y * h[7]) / w];
  }

  /** The local sampling density at a plate point: image pixels per millimetre (geometric mean of both axes). */
  pixelsPerMillimetreAt(p: PlatePoint): number {
    const [a, b, c, d] = this.jacobianAt(p);
    return Math.sqrt(Math.abs(a * d - b * c));
  }

  /**
   * The viewing obliqueness at a plate point, from the anisotropy of the local
   * Jacobian: the ratio of its singular values is about cos(tilt) for a
   * pinhole camera. Returns the angle in degrees (0 = looking straight down).
   */
  obliquenessAt(p: PlatePoint): number {
    const [a, b, c, d] = this.jacobianAt(p);
    const s1 = a * a + b * b + c * c + d * d;
    const det = Math.abs(a * d - b * c);
    const root = Math.sqrt(Math.max(0, s1 * s1 - 4 * det * det));
    const big = Math.sqrt((s1 + root) / 2);
    const small = Math.sqrt(Math.max(0, (s1 - root) / 2));
    return (Math.acos(Math.min(1, small / big)) * 180) / Math.PI;
  }

  /** Whether the plate is seen from the front (not mirrored) at a plate point. */
  preservesOrientationAt(p: PlatePoint): boolean {
    const [a, b, c, d] = this.jacobianAt(p);
    return a * d - b * c > 0;
  }
}
