// One frame of a recording, in the worker: after the analysis, a frame that
// passes the gate is resampled into the reference picture. While there is no
// reference yet, the frame becomes it: the reference picture is the part of
// that frame around the plate (the plate with a margin), so that every later
// frame is resampled and combined only where it matters.

import { invertMat3, multiplyMat3, applyMat3, type Mat3 } from "../geometry/homography.ts";
import type { RgbaImage } from "../markers/image.ts";
import { plateById } from "../calibration/plates.ts";
import type { Analysis } from "../workers/analyse.ts";
import { passesGate, type FrameGate } from "./selection.ts";
import { warpToReference } from "./warp.ts";

/** The reference picture reaches this much beyond the plate (as a share of its half size). */
const MARGIN = 1.35;

export interface ReferencePicture {
  /** Plate mm -> reference px. */
  readonly plateToImage: Mat3;
  readonly width: number;
  readonly height: number;
}

export interface RecordRequest {
  /** The reference picture; null: none yet, this frame may become it. */
  readonly reference: ReferencePicture | null;
  readonly gate: FrameGate;
}

export interface PreparedFrame {
  /** RGBA in the reference picture; alpha 0 where the frame saw nothing. */
  readonly data: Uint8ClampedArray;
  /** Set when this frame made the reference picture. */
  readonly reference: ReferencePicture | null;
}

/** The rectangle of the frame (integer px) that holds the plate with a margin. */
export function plateCrop(plateToImage: Mat3, halfMm: number, width: number, height: number): { x: number; y: number; width: number; height: number } {
  const r = halfMm * MARGIN;
  const corners = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, y]) => applyMat3(plateToImage, x, y));
  const finite = corners.every((c) => Number.isFinite(c.x) && Number.isFinite(c.y));
  if (!finite) return { x: 0, y: 0, width, height };
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.x))));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.y))));
  const x1 = Math.min(width, Math.ceil(Math.max(...corners.map((c) => c.x))));
  const y1 = Math.min(height, Math.ceil(Math.max(...corners.map((c) => c.y))));
  if (x1 - x0 < 16 || y1 - y0 < 16) return { x: 0, y: 0, width, height };
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function crop(image: RgbaImage, x: number, y: number, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    const from = ((y + row) * image.width + x) * 4;
    out.set(image.data.subarray(from, from + width * 4), row * width * 4);
  }
  return out;
}

/** The frame in the reference picture, or null if it is not good enough. */
export function prepareFrame(image: RgbaImage, analysis: Analysis, request: RecordRequest): PreparedFrame | null {
  const plateToImage = analysis.plateToImage;
  if (plateToImage === null || !passesGate(analysis, request.gate)) return null;
  if (request.reference === null) {
    const plate = analysis.plateId ? plateById(analysis.plateId) : undefined;
    const half = plate ? (plate.outline.kind === "square" ? plate.outline.half : plate.outline.outerRadius) : Infinity;
    const c = Number.isFinite(half) ? plateCrop(plateToImage, half, image.width, image.height) : { x: 0, y: 0, width: image.width, height: image.height };
    const shift: Mat3 = [1, 0, -c.x, 0, 1, -c.y, 0, 0, 1];
    return {
      data: crop(image, c.x, c.y, c.width, c.height),
      reference: { plateToImage: multiplyMat3(shift, plateToImage), width: c.width, height: c.height },
    };
  }
  const plateFromReference = invertMat3(request.reference.plateToImage);
  if (plateFromReference === null) return null;
  const data = warpToReference(image, multiplyMat3(plateToImage, plateFromReference), request.reference.width, request.reference.height);
  return { data, reference: null };
}
