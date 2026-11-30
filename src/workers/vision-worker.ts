// The computer vision runs here, off the main thread, so that the camera
// picture and the animations stay smooth.

import { analyseImage, type AnalyseOptions, type Analysis } from "./analyse.ts";

export interface VisionRequest {
  readonly id: number;
  readonly bitmap: ImageBitmap;
  readonly options: AnalyseOptions;
}

export type VisionResponse =
  | { readonly id: number; readonly analysis: Analysis; readonly error?: undefined }
  | { readonly id: number; readonly analysis?: undefined; readonly error: string };

let canvas: OffscreenCanvas | null = null;

self.onmessage = (event: MessageEvent<VisionRequest>) => {
  const { id, bitmap, options } = event.data;
  try {
    if (canvas === null || canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
      canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    }
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const analysis = analyseImage(image, options);
    self.postMessage({ id, analysis } satisfies VisionResponse);
  } catch (error) {
    self.postMessage({ id, error: String(error) } satisfies VisionResponse);
  }
};
