// Automatic measurement of objects ("blobs") lying on an even background:
// white paper inside a square plate, or skin inside the hole of a ring plate.
//
// The object area of the plate is sampled on a regular grid *in millimetres*
// (through the homography), so everything here is already perspective
// corrected. Each sample's colour is compared with the background (a smooth
// colour model fitted to the samples along the edge of the area, so uneven
// light is tolerated); samples that differ clearly form the objects. Each
// object's outline is found between the samples, where the colour difference
// crosses half of the object's own contrast.
//
// For every object we give the lines that a naturalist would draw:
//   length    the longest line across it (maximum Feret diameter);
//   width     the widest place at a right angle to the length;
//   thinnest  the narrowest caliper width (minimum Feret diameter), only if it
//             differs clearly from the width (e.g. for a curved seed).

import type { RgbaImage } from "../markers/image.ts";
import { applyMat3, type Mat3, type Xy } from "../geometry/homography.ts";
import { convexHull, maxFeret, minFeret, widestAcross, type Segment } from "../geometry/polygon.ts";
import type { Region } from "../calibration/plates.ts";

export interface BlobOptions {
  /** The most samples along one side of the area. */
  readonly maxSamples: number;
  /** At most this many objects (the largest). */
  readonly maxBlobs: number;
  /** Ignore objects smaller than this (mm²). */
  readonly minAreaMm2: number;
  /** The smallest colour difference that counts as an object (0..~440). */
  readonly minContrast: number;
}

export const DEFAULT_BLOBS: BlobOptions = { maxSamples: 240, maxBlobs: 6, minAreaMm2: 0.04, minContrast: 22 };

export interface Blob {
  readonly centroid: Xy;
  /** The outline (convex hull), in plate mm. */
  readonly hull: readonly Xy[];
  readonly length: Segment;
  readonly width: Segment | null;
  readonly thinnest: Segment | null;
  readonly areaMm2: number;
  /** The colour difference to the background (median inside). */
  readonly contrast: number;
}

export interface BlobResult {
  /** False if the background is not even enough to find objects reliably. */
  readonly uniform: boolean;
  readonly blobs: readonly Blob[];
  /** The sampling step, mm. */
  readonly stepMm: number;
  /** Objects cut by the edge of the area (not measured). */
  readonly cutOff: number;
}

function median(values: Float64Array | number[]): number {
  if (values.length === 0) return NaN;
  const s = Float64Array.from(values).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function sampleRgb(image: RgbaImage, u: number, v: number, out: Float64Array): boolean {
  const x = u - 0.5;
  const y = v - 0.5;
  if (x < 0 || y < 0 || x > image.width - 1 || y > image.height - 1) return false;
  const x0 = Math.min(image.width - 2, Math.floor(x));
  const y0 = Math.min(image.height - 2, Math.floor(y));
  const fx = x - x0;
  const fy = y - y0;
  const d = image.data;
  const i = (y0 * image.width + x0) * 4;
  const j = i + image.width * 4;
  for (let c = 0; c < 3; c++) {
    out[c] = (d[i + c] * (1 - fx) + d[i + 4 + c] * fx) * (1 - fy) + (d[j + c] * (1 - fx) + d[j + 4 + c] * fx) * fy;
  }
  return true;
}

/** Least squares a + b x + c y over the given samples. */
function fitPlane(xs: number[], ys: number[], vs: number[]): [number, number, number] {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, sv = 0, sxv = 0, syv = 0;
  for (let i = 0; i < vs.length; i++) {
    const x = xs[i], y = ys[i], v = vs[i];
    n++; sx += x; sy += y; sxx += x * x; sxy += x * y; syy += y * y; sv += v; sxv += x * v; syv += y * v;
  }
  const m = [[n, sx, sy], [sx, sxx, sxy], [sy, sxy, syy]];
  const r = [sv, sxv, syv];
  // Cramer's rule (3 x 3).
  const det = (a: number[][]) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const d = det(m);
  if (Math.abs(d) < 1e-9) return [n > 0 ? sv / n : 0, 0, 0];
  const col = (k: number) => m.map((row, i) => row.map((v, j) => (j === k ? r[i] : v)));
  return [det(col(0)) / d, det(col(1)) / d, det(col(2)) / d];
}

/**
 * Find and measure the objects in `region` (plate mm).
 * `plateToImage` maps plate millimetres to picture pixels.
 */
export function findBlobs(image: RgbaImage, plateToImage: Mat3, region: Region, pixelsPerMm: number, options: BlobOptions = DEFAULT_BLOBS): BlobResult {
  const extent = region.kind === "square" ? region.half : region.radius;
  // No finer than the picture's own pixels, no more samples than allowed.
  const step = Math.max(1 / Math.max(pixelsPerMm, 1e-6), (2 * extent) / options.maxSamples);
  const n = Math.max(8, Math.floor((2 * extent) / step));
  const origin = -((n - 1) * step) / 2;
  const total = n * n;
  const inside = new Uint8Array(total);
  const L = new Float64Array(total);
  const A = new Float64Array(total);
  const B = new Float64Array(total);
  const rgb = new Float64Array(3);
  const band = extent * 0.14;
  const edgeX: number[] = [], edgeY: number[] = [], edgeL: number[] = [], edgeA: number[] = [], edgeB: number[] = [];

  for (let j = 0; j < n; j++) {
    const y = origin + j * step;
    for (let i = 0; i < n; i++) {
      const x = origin + i * step;
      const k = j * n + i;
      const within = region.kind === "square" ? Math.max(Math.abs(x), Math.abs(y)) <= region.half : x * x + y * y <= region.radius ** 2;
      if (!within) continue;
      const p = applyMat3(plateToImage, x, y);
      if (!sampleRgb(image, p.x, p.y, rgb)) continue;
      inside[k] = 1;
      // Brightness and two colour-opponent axes.
      L[k] = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
      A[k] = rgb[0] - rgb[1];
      B[k] = (rgb[0] + rgb[1]) / 2 - rgb[2];
      const fromEdge = region.kind === "square" ? region.half - Math.max(Math.abs(x), Math.abs(y)) : region.radius - Math.hypot(x, y);
      if (fromEdge < band) {
        edgeX.push(x); edgeY.push(y); edgeL.push(L[k]); edgeA.push(A[k]); edgeB.push(B[k]);
      }
    }
  }
  const empty: BlobResult = { uniform: false, blobs: [], stepMm: step, cutOff: 0 };
  if (edgeL.length < 20) return empty;

  // The background model; fitted twice, the second time without the samples that differ most (objects at the edge).
  const fitModel = (keep: (i: number) => boolean) => {
    const xs: number[] = [], ys: number[] = [], ls: number[] = [], as: number[] = [], bs: number[] = [];
    for (let i = 0; i < edgeL.length; i++) if (keep(i)) { xs.push(edgeX[i]); ys.push(edgeY[i]); ls.push(edgeL[i]); as.push(edgeA[i]); bs.push(edgeB[i]); }
    return [fitPlane(xs, ys, ls), fitPlane(xs, ys, as), fitPlane(xs, ys, bs)];
  };
  const distanceTo = (model: [number, number, number][], x: number, y: number, l: number, a: number, b: number) => {
    const [ml, ma, mb] = model;
    return Math.hypot(l - (ml[0] + ml[1] * x + ml[2] * y), 1.3 * (a - (ma[0] + ma[1] * x + ma[2] * y)), 1.3 * (b - (mb[0] + mb[1] * x + mb[2] * y)));
  };
  let model = fitModel(() => true);
  let edgeD = edgeL.map((_, i) => distanceTo(model, edgeX[i], edgeY[i], edgeL[i], edgeA[i], edgeB[i]));
  const cut = median(edgeD) * 3 + 5;
  model = fitModel((i) => edgeD[i] <= cut);
  edgeD = edgeL.map((_, i) => distanceTo(model, edgeX[i], edgeY[i], edgeL[i], edgeA[i], edgeB[i]));
  const edgeMedian = median(edgeD);
  const mad = median(edgeD.map((d) => Math.abs(d - edgeMedian))) * 1.4826;
  const threshold = Math.max(options.minContrast, edgeMedian + 6 * mad);
  // Even background: most of the edge band is like the model.
  const differing = edgeD.filter((d) => d > threshold).length / edgeD.length;
  if (edgeMedian > 30 || differing > 0.3) return empty;

  const D = new Float64Array(total);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      if (inside[k]) D[k] = distanceTo(model, origin + i * step, origin + j * step, L[k], A[k], B[k]);
    }
  }

  // Mask, cleaned by an opening (drops specks of noise) and a closing (fills cracks).
  let mask = new Uint8Array(total);
  for (let k = 0; k < total; k++) mask[k] = inside[k] && D[k] > threshold ? 1 : 0;
  const morph = (src: Uint8Array, erode: boolean) => {
    const out = new Uint8Array(total);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        let v = erode ? 1 : 0;
        for (let dj = -1; dj <= 1 && (erode ? v === 1 : v === 0); dj++) {
          for (let di = -1; di <= 1; di++) {
            const ii = i + di, jj = j + dj;
            const s = ii >= 0 && jj >= 0 && ii < n && jj < n ? src[jj * n + ii] : 0;
            if (erode && !s) { v = 0; break; }
            if (!erode && s) { v = 1; break; }
          }
        }
        out[j * n + i] = v;
      }
    }
    return out;
  };
  mask = morph(morph(mask, true), false);
  mask = morph(morph(mask, false), true);

  // Connected components (8-neighbourhood).
  const label = new Int32Array(total).fill(-1);
  const components: number[][] = [];
  const touches: boolean[] = [];
  for (let start = 0; start < total; start++) {
    if (!mask[start] || label[start] >= 0) continue;
    const id = components.length;
    const members: number[] = [];
    let touchesEdge = false;
    const stack = [start];
    label[start] = id;
    while (stack.length > 0) {
      const k = stack.pop()!;
      members.push(k);
      const i = k % n, j = (k - i) / n;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= n || jj >= n) { touchesEdge = true; continue; }
          const q = jj * n + ii;
          if (!inside[q]) { touchesEdge = true; continue; }
          if (mask[q] && label[q] < 0) { label[q] = id; stack.push(q); }
        }
      }
    }
    components.push(members);
    touches.push(touchesEdge);
  }

  const minCount = Math.max(5, options.minAreaMm2 / (step * step));
  let cutOff = 0;
  const blobs: Blob[] = [];
  const order = components.map((_, i) => i).sort((a, b) => components[b].length - components[a].length);
  for (const id of order) {
    const members = components[id];
    if (members.length < minCount) continue;
    if (touches[id]) { cutOff++; continue; }
    if (blobs.length >= options.maxBlobs) break;
    const contrast = median(members.map((k) => D[k]));
    const level = Math.max(threshold * 0.6, contrast / 2);
    // The outline between the samples: where the difference crosses `level`.
    const outline: Xy[] = [];
    let cx = 0, cy = 0, core = 0;
    for (const k of members) {
      const dp = D[k];
      if (dp < level) continue;
      const i = k % n, j = (k - i) / n;
      const x = origin + i * step, y = origin + j * step;
      cx += x; cy += y; core++;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
        const q = jj * n + ii;
        const dq = inside[q] ? D[q] : 0;
        if (dq >= level) continue;
        const t = (dp - level) / (dp - dq);
        outline.push({ x: x + di * step * t, y: y + dj * step * t });
      }
    }
    if (core < 3) continue;
    const hull = convexHull(outline);
    const length = maxFeret(hull);
    if (length === null || length.length <= 0) continue;
    const width = widestAcross(hull, length);
    const thin = minFeret(hull);
    const thinnest = thin !== null && width !== null && thin.length < width.length * 0.9 ? thin : null;
    blobs.push({
      centroid: { x: cx / core, y: cy / core },
      hull,
      length,
      width,
      thinnest,
      areaMm2: core * step * step,
      contrast,
    });
  }
  return { uniform: true, blobs, stepMm: step, cutOff };
}
