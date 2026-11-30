// Robust estimation of the plate homography from marker corners.
//
// The correspondences come in groups (the four corners of one marker), and a
// wrong marker spoils all four. So the hypotheses are drawn from pairs of
// markers (eight corners, well spread), and the consensus is counted per
// marker: a marker is an inlier when all its corners reproject within the
// threshold. With at most a few dozen markers all pairs are tried, which
// makes this RANSAC exhaustive and deterministic.

import { fitHomographyDlt, refineHomography, applyMat3, rmsError, type Mat3, type Xy } from "./homography.ts";

export interface CorrespondenceGroup {
  /** Positions on the plate, in millimetres. */
  readonly plate: readonly Xy[];
  /** The same points in the picture, in pixels. */
  readonly image: readonly Xy[];
}

export interface RobustFit {
  /** Plate (mm) to image (px). */
  readonly plateToImage: Mat3;
  /** Indices of the groups that agree with the fit. */
  readonly inliers: readonly number[];
  /** Reprojection error over the inlier points, in pixels (root mean square). */
  readonly rmsPixels: number;
  /** The largest reprojection error of one inlier point, in pixels. */
  readonly maxPixels: number;
}

export interface RobustOptions {
  /** A group is an inlier if its worst corner reprojects within this many pixels... */
  readonly thresholdPixels: number;
  /** ...or within this share of its own size in the picture (for big markers seen close up). */
  readonly thresholdShare: number;
}

// Generous enough for what a flat-plane fit cannot follow (an uncalibrated
// wide lens, slightly curled paper, rolling shutter of a moving hand: a few
// pixels at the edges of the picture), still far below a marker misread
// elsewhere or turned (a whole marker size off).
export const DEFAULT_ROBUST: RobustOptions = { thresholdPixels: 4, thresholdShare: 0.12 };

function groupSize(group: CorrespondenceGroup): number {
  const pts = group.image;
  let perimeter = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return perimeter / Math.max(1, pts.length);
}

function worstError(h: Mat3, group: CorrespondenceGroup): number {
  let worst = 0;
  for (let i = 0; i < group.plate.length; i++) {
    const p = applyMat3(h, group.plate[i].x, group.plate[i].y);
    worst = Math.max(worst, Math.hypot(p.x - group.image[i].x, p.y - group.image[i].y));
  }
  return Number.isFinite(worst) ? worst : Infinity;
}

function fitGroups(groups: readonly CorrespondenceGroup[], indices: readonly number[], refine: boolean): Mat3 | null {
  const from = indices.flatMap((i) => groups[i].plate);
  const to = indices.flatMap((i) => groups[i].image);
  const h = fitHomographyDlt(from, to);
  if (h === null) return null;
  return refine ? refineHomography(h, from, to) : h;
}

export function fitRobust(groups: readonly CorrespondenceGroup[], options: RobustOptions = DEFAULT_ROBUST): RobustFit | null {
  if (groups.length === 0) return null;
  const thresholds = groups.map((g) => Math.max(options.thresholdPixels, options.thresholdShare * groupSize(g)));
  const consensus = (h: Mat3) => groups.map((_, i) => i).filter((i) => worstError(h, groups[i]) <= thresholds[i]);

  let best: number[] = [];
  let bestScore = Infinity;
  const consider = (h: Mat3 | null) => {
    if (h === null) return;
    const inliers = consensus(h);
    if (inliers.length === 0) return;
    const score = rmsError(h, inliers.flatMap((i) => groups[i].plate), inliers.flatMap((i) => groups[i].image));
    if (inliers.length > best.length || (inliers.length === best.length && score < bestScore)) {
      best = inliers;
      bestScore = score;
    }
  };

  if (groups.length === 1) {
    consider(fitGroups(groups, [0], false));
  } else {
    for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) consider(fitGroups(groups, [i, j], false));
  }
  if (best.length === 0) return null;

  // Refit on the consensus, and once more on the consensus of the refit.
  let h = fitGroups(groups, best, true);
  if (h === null) return null;
  const again = consensus(h);
  if (again.length >= best.length) {
    const refit = fitGroups(groups, again, true);
    if (refit !== null) {
      h = refit;
      best = again;
    }
  }
  const from = best.flatMap((i) => groups[i].plate);
  const to = best.flatMap((i) => groups[i].image);
  let maxPixels = 0;
  for (let k = 0; k < from.length; k++) {
    const p = applyMat3(h, from[k].x, from[k].y);
    maxPixels = Math.max(maxPixels, Math.hypot(p.x - to[k].x, p.y - to[k].y));
  }
  return { plateToImage: h, inliers: best, rmsPixels: rmsError(h, from, to), maxPixels };
}
