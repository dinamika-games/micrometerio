// What the picture layer draws, independent of how (WebGPU or Canvas 2D).

import type { PlaneMapping } from "../geometry/homography.ts";
import type { PlateMarker, PlateSpec } from "../calibration/plates.ts";

export type ViewMode = "image" | "flat";

/** Content to device pixels: screen = content * scale + offset. Content is image px ("image") or plate mm ("flat"). */
export interface ViewTransform {
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

export interface Xy {
  readonly x: number;
  readonly y: number;
}

export function toScreen(view: ViewTransform, p: Xy): Xy {
  return { x: p.x * view.scale + view.offsetX, y: p.y * view.scale + view.offsetY };
}

export function fromScreen(view: ViewTransform, p: Xy): Xy {
  return { x: (p.x - view.offsetX) / view.scale, y: (p.y - view.offsetY) / view.scale };
}

export type MarkerState = "seen" | "missing" | "rejected";

export interface MarkerView {
  readonly marker: PlateMarker;
  readonly state: MarkerState;
  /** Seconds since it entered this state. */
  readonly age: number;
}

/** A marker as the detector read it this moment (not through the plate model). */
export interface DetectionView {
  /** Image px, the marker's own TL, TR, BR, BL (as printed). */
  readonly corners: readonly Xy[];
  /** The 16 bits read, bit 15 the top left cell, row by row; 1 = white. */
  readonly code: number;
  /** Read, but rejected as inconsistent with the plate. */
  readonly rejected: boolean;
  /** Seconds since it was first found. */
  readonly age: number;
  /** 1 while seen, down to 0 as it fades out after being lost. */
  readonly fade: number;
}

export interface GridStyle {
  /** Minor spacing, mm. */
  readonly minor: number;
  readonly major: number;
  readonly opacity: number;
  readonly colour: readonly [number, number, number];
  readonly visible: boolean;
}

export interface Loupe {
  /** Where the loupe is drawn (device px). */
  readonly centre: Xy;
  /** The point it magnifies (device px). */
  readonly source: Xy;
  readonly radius: number;
  readonly magnification: number;
}

export interface SourceImage {
  readonly element: HTMLVideoElement | ImageBitmap | HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
  /** Changes whenever a still picture is replaced (a video is uploaded every frame). */
  readonly version: number;
  readonly live: boolean;
}

export interface RenderScene {
  readonly width: number;
  readonly height: number;
  readonly source: SourceImage | null;
  readonly mode: ViewMode;
  readonly view: ViewTransform;
  readonly mapping: PlaneMapping | null;
  readonly plate: PlateSpec | null;
  readonly printerScale: Xy;
  readonly markers: readonly MarkerView[];
  readonly detections: readonly DetectionView[];
  readonly grid: GridStyle;
  /** Seconds since the plate was found (for the ripple). */
  readonly lockAge: number;
  /** No plate yet: show the scanning sweep. */
  readonly searching: boolean;
  readonly time: number;
  readonly loupe: Loupe | null;
}

export interface PictureRenderer {
  readonly kind: "webgpu" | "canvas";
  render(scene: RenderScene): void;
  resize(width: number, height: number): void;
}
