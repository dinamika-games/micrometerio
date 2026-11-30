// The computer vision runs here, off the main thread, so that the camera
// picture and the animations stay smooth: the analysis of a picture, the
// preparation of a recorded frame and the combination of a recording.

import { analyseImage, type AnalyseOptions, type Analysis } from "./analyse.ts";
import { prepareFrame, type PreparedFrame, type RecordRequest } from "../recording/frame.ts";
import { fuseRows, type FuseFrame, type FusedRows, type FuseStatistics } from "../recording/fuse.ts";

export type VisionRequest =
  | { readonly kind: "analyse"; readonly id: number; readonly bitmap: ImageBitmap; readonly options: AnalyseOptions; readonly record?: RecordRequest }
  | { readonly kind: "fuse"; readonly id: number; readonly frames: readonly FuseFrame[]; readonly width: number; readonly rows: number; readonly statistics: FuseStatistics };

export type VisionResponse =
  | { readonly id: number; readonly analysis: Analysis; readonly frame: PreparedFrame | null }
  | { readonly id: number; readonly fused: FusedRows }
  | { readonly id: number; readonly error: string };

let canvas: OffscreenCanvas | null = null;

function pixels(bitmap: ImageBitmap): ImageData {
  if (canvas === null || canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
    canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  }
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

self.onmessage = (event: MessageEvent<VisionRequest>) => {
  const request = event.data;
  try {
    if (request.kind === "fuse") {
      const fused = fuseRows(request.frames, request.width, request.rows, request.statistics);
      self.postMessage({ id: request.id, fused } satisfies VisionResponse, { transfer: [fused.data.buffer] });
      return;
    }
    const image = pixels(request.bitmap);
    const analysis = analyseImage(image, request.options);
    const frame = request.record ? prepareFrame(image, analysis, request.record) : null;
    self.postMessage({ id: request.id, analysis, frame } satisfies VisionResponse, { transfer: frame ? [frame.data.buffer] : [] });
  } catch (error) {
    self.postMessage({ id: request.id, error: String(error) } satisfies VisionResponse);
  }
};
