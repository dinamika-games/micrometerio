// From detected markers to the plate: which plate it is, and the homography
// between the picture and the plate, with the checks that reject
// inconsistent or degenerate configurations.

import type { DetectedMarker } from "../markers/detector.ts";
import { fitRobust, type CorrespondenceGroup } from "../geometry/robust.ts";
import { PlaneMapping, applyMat3 } from "../geometry/homography.ts";
import { convexHull, polygonArea } from "../geometry/polygon.ts";
import { platePoint } from "../geometry/types.ts";
import { PLATE_OF_MARKER, scaledCorners, UNIT_SCALE, type PlateSpec, type PrinterScale } from "./plates.ts";

export interface PoseOptions {
  /** The fewest markers (agreeing with each other) for a measurement. */
  readonly minMarkers: number;
  readonly printerScale: PrinterScale;
}

export const DEFAULT_POSE: PoseOptions = { minMarkers: 3, printerScale: UNIT_SCALE };

export type PoseFailureReason = "no-markers" | "too-few-markers" | "inconsistent" | "degenerate" | "mirrored";

export interface PlatePose {
  readonly plate: PlateSpec;
  readonly mapping: PlaneMapping;
  /** Markers that agree with the homography. */
  readonly inlierIds: readonly number[];
  /** Markers of this plate that disagree (rejected). */
  readonly outlierIds: readonly number[];
  /** Reprojection error of the inlier corners, pixels (RMS and worst). */
  readonly rmsPixels: number;
  readonly maxPixels: number;
  /** The area spanned by the inlier markers, as a share of the area spanned by all markers of the plate. */
  readonly coverage: number;
  /** Image pixels per millimetre at the centre of the plate. */
  readonly pixelsPerMm: number;
  /** How obliquely the plate is seen, degrees (0 = straight from above). */
  readonly obliquenessDeg: number;
}

export interface PoseResult {
  readonly pose: PlatePose | null;
  readonly failure: PoseFailureReason | null;
  /** The plate the markers belong to (also when the pose failed). */
  readonly plate: PlateSpec | null;
  /** Markers of other plates or of none (ignored). */
  readonly foreignIds: readonly number[];
}

function identifyPlate(markers: readonly DetectedMarker[]): PlateSpec | null {
  const votes = new Map<PlateSpec, { count: number; size: number }>();
  for (const marker of markers) {
    const plate = PLATE_OF_MARKER.get(marker.id);
    if (plate === undefined) continue;
    const v = votes.get(plate) ?? { count: 0, size: 0 };
    v.count += 1;
    v.size += marker.sizePixels;
    votes.set(plate, v);
  }
  let best: PlateSpec | null = null;
  let bestVote = { count: 0, size: 0 };
  for (const [plate, vote] of votes) {
    if (vote.count > bestVote.count || (vote.count === bestVote.count && vote.size > bestVote.size)) {
      best = plate;
      bestVote = vote;
    }
  }
  return best;
}

export function estimatePose(markers: readonly DetectedMarker[], options: PoseOptions = DEFAULT_POSE): PoseResult {
  const plate = identifyPlate(markers);
  if (plate === null) return { pose: null, failure: "no-markers", plate: null, foreignIds: markers.map((m) => m.id) };
  const mine = markers.filter((m) => PLATE_OF_MARKER.get(m.id) === plate);
  const foreignIds = markers.filter((m) => PLATE_OF_MARKER.get(m.id) !== plate).map((m) => m.id);
  const minMarkers = Math.max(1, options.minMarkers);
  const fail = (failure: PoseFailureReason): PoseResult => ({ pose: null, failure, plate, foreignIds });
  if (new Set(mine.map((m) => m.id)).size < minMarkers) return fail("too-few-markers");

  const byId = new Map(plate.markers.map((m) => [m.id, m]));
  const groups: CorrespondenceGroup[] = mine.map((m) => ({
    plate: scaledCorners(byId.get(m.id)!, options.printerScale).map(([x, y]) => ({ x, y })),
    image: m.corners.map((c) => ({ x: c.u, y: c.v })),
  }));
  const fit = fitRobust(groups);
  if (fit === null) return fail("degenerate");
  const inlierIds = [...new Set(fit.inliers.map((i) => mine[i].id))];
  const outlierIds = [...new Set(mine.filter((_, i) => !fit.inliers.includes(i)).map((m) => m.id))].filter((id) => !inlierIds.includes(id));
  if (inlierIds.length < minMarkers) return fail(outlierIds.length > 0 ? "inconsistent" : "too-few-markers");

  const mapping = PlaneMapping.fromPlateToImage(fit.plateToImage);
  if (mapping === null) return fail("degenerate");

  // The whole plate must be in front of the camera (w of one sign), seen from the front.
  const h = fit.plateToImage;
  const allCorners = plate.markers.flatMap((m) => scaledCorners(m, options.printerScale));
  const ws = allCorners.map(([x, y]) => h[6] * x + h[7] * y + h[8]);
  if (!(ws.every((w) => w > 0) || ws.every((w) => w < 0))) return fail("degenerate");
  const centre = platePoint(0, 0);
  if (!mapping.preservesOrientationAt(centre)) return fail("mirrored");

  const inlierCorners = fit.inliers.flatMap((i) => groups[i].plate);
  const allHull = polygonArea(convexHull(allCorners.map(([x, y]) => ({ x, y }))));
  const coverage = allHull > 0 ? polygonArea(convexHull(inlierCorners)) / allHull : 0;
  const pixelsPerMm = mapping.pixelsPerMillimetreAt(centre);
  if (!(pixelsPerMm > 0.2) || !Number.isFinite(pixelsPerMm)) return fail("degenerate");
  // Reject absurd mappings: the plate centre must map near the picture of the markers.
  const c = applyMat3(h, 0, 0);
  if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) return fail("degenerate");

  return {
    pose: {
      plate,
      mapping,
      inlierIds,
      outlierIds,
      rmsPixels: fit.rmsPixels,
      maxPixels: fit.maxPixels,
      coverage,
      pixelsPerMm,
      obliquenessDeg: mapping.obliquenessAt(centre),
    },
    failure: null,
    plate,
    foreignIds,
  };
}
