// The whole analysis of one picture: markers, plate, homography, quality
// indicators and (optionally) the objects on the plate. Pure: runs in the
// worker (src/workers/vision-worker.ts) and directly in the tests.

import { MarkerDetector, type DetectedMarker } from "../markers/detector.ts";
import { toGrey, type RgbaImage } from "../markers/image.ts";
import { estimatePose, type PoseFailureReason } from "../calibration/pose.ts";
import { findBlobs, type Blob } from "../measurement/blobs.ts";
import type { PrinterScale } from "../calibration/plates.ts";
import type { Mat3, Xy } from "../geometry/homography.ts";

export interface AnalyseOptions {
  readonly maxDetectionWidth: number;
  readonly minMarkers: number;
  readonly printerScale: PrinterScale;
  /** Look for objects on the plate. */
  readonly blobs: boolean;
  readonly blobSamples: number;
}

export const LIVE_OPTIONS: AnalyseOptions = { maxDetectionWidth: 1280, minMarkers: 3, printerScale: { x: 1, y: 1 }, blobs: true, blobSamples: 160 };
export const STILL_OPTIONS: AnalyseOptions = { maxDetectionWidth: 2048, minMarkers: 3, printerScale: { x: 1, y: 1 }, blobs: true, blobSamples: 320 };

export interface MarkerData {
  readonly id: number;
  /** [u, v] x 4, the marker's own TL, TR, BR, BL. */
  readonly corners: readonly (readonly [number, number])[];
  /** true: used; false: rejected as inconsistent; null: not of the plate. */
  readonly inlier: boolean | null;
}

export interface BlobData {
  readonly centroid: Xy;
  readonly hull: readonly Xy[];
  readonly length: { a: Xy; b: Xy; length: number };
  readonly width: { a: Xy; b: Xy; length: number } | null;
  readonly thinnest: { a: Xy; b: Xy; length: number } | null;
  readonly areaMm2: number;
}

export interface Analysis {
  readonly width: number;
  readonly height: number;
  readonly markers: readonly MarkerData[];
  readonly plateId: string | null;
  readonly failure: PoseFailureReason | null;
  /** Plate mm -> image px, row by row; null without a pose. */
  readonly plateToImage: Mat3 | null;
  readonly rmsPixels: number;
  readonly coverage: number;
  readonly pixelsPerMm: number;
  readonly obliquenessDeg: number;
  readonly corners: number;
  readonly outliers: number;
  /** Median width of the marker edges, px. */
  readonly edgeWidth: number;
  readonly blobs: readonly BlobData[];
  readonly blobsUniform: boolean;
  readonly blobsCutOff: number;
  readonly blobStepMm: number;
  readonly milliseconds: { readonly detect: number; readonly pose: number; readonly blobs: number };
}

function median(values: number[]): number {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

const detectors = new Map<number, MarkerDetector>();

function toBlobData(blob: Blob): BlobData {
  return {
    centroid: blob.centroid,
    hull: blob.hull,
    length: blob.length,
    width: blob.width,
    thinnest: blob.thinnest,
    areaMm2: blob.areaMm2,
  };
}

export function analyseImage(image: RgbaImage, options: AnalyseOptions): Analysis {
  const t0 = performance.now();
  let detector = detectors.get(options.maxDetectionWidth);
  if (detector === undefined) {
    detector = new MarkerDetector({ maxDetectionWidth: options.maxDetectionWidth });
    detectors.set(options.maxDetectionWidth, detector);
  }
  const markers: DetectedMarker[] = detector.detect(toGrey(image));
  const t1 = performance.now();
  const result = estimatePose(markers, { minMarkers: options.minMarkers, printerScale: options.printerScale });
  const t2 = performance.now();
  const pose = result.pose;
  const inliers = new Set(pose?.inlierIds ?? []);
  const plateMarkers = new Set(result.plate?.markers.map((m) => m.id) ?? []);

  let blobs: BlobData[] = [];
  let uniform = false;
  let cutOff = 0;
  let step = NaN;
  if (pose !== null && options.blobs) {
    const area = pose.plate.objectArea;
    const s = (options.printerScale.x + options.printerScale.y) / 2;
    const region = area.kind === "square" ? { kind: "square" as const, half: area.half * s } : { kind: "circle" as const, radius: area.radius * s };
    const found = findBlobs(image, pose.mapping.plateToImage, region, pose.pixelsPerMm, { maxSamples: options.blobSamples, maxBlobs: 6, minAreaMm2: 0.04, minContrast: 22 });
    blobs = found.blobs.map(toBlobData);
    uniform = found.uniform;
    cutOff = found.cutOff;
    step = found.stepMm;
  }
  const t3 = performance.now();

  return {
    width: image.width,
    height: image.height,
    markers: markers.map((m) => ({
      id: m.id,
      corners: m.corners.map((c) => [c.u, c.v] as const),
      inlier: plateMarkers.has(m.id) ? inliers.has(m.id) : null,
    })),
    plateId: result.plate?.id ?? null,
    failure: result.failure,
    plateToImage: pose?.mapping.plateToImage ?? null,
    rmsPixels: pose?.rmsPixels ?? NaN,
    coverage: pose?.coverage ?? 0,
    pixelsPerMm: pose?.pixelsPerMm ?? NaN,
    obliquenessDeg: pose?.obliquenessDeg ?? NaN,
    corners: (pose?.inlierIds.length ?? 0) * 4,
    outliers: pose?.outlierIds.length ?? 0,
    edgeWidth: median(markers.filter((m) => inliers.has(m.id)).map((m) => m.edgeWidth)),
    blobs,
    blobsUniform: uniform,
    blobsCutOff: cutOff,
    blobStepMm: step,
    milliseconds: { detect: t1 - t0, pose: t2 - t1, blobs: t3 - t2 },
  };
}
