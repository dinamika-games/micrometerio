// Strongly typed coordinates and units, so that pixels and millimetres cannot
// be mixed up by accident.
//
// * ImagePoint: a position in the camera picture, in pixels (u to the right,
//   v down; the centre of the top left pixel is (0.5, 0.5)).
// * PlatePoint: a position on the calibration plane, in millimetres (x to the
//   right, y down as printed; the origin is the centre of the plate).
//
// The two have different field names (u, v vs. x, y) and a brand, so a
// function that wants one cannot be given the other.

declare const imageBrand: unique symbol;
declare const plateBrand: unique symbol;
declare const mmBrand: unique symbol;
declare const pxBrand: unique symbol;

export type Millimetres = number & { readonly [mmBrand]: true };
export type Pixels = number & { readonly [pxBrand]: true };

export interface ImagePoint {
  readonly u: number;
  readonly v: number;
  readonly [imageBrand]: true;
}

export interface PlatePoint {
  readonly x: number;
  readonly y: number;
  readonly [plateBrand]: true;
}

export function mm(value: number): Millimetres {
  return value as Millimetres;
}

export function px(value: number): Pixels {
  return value as Pixels;
}

export function imagePoint(u: number, v: number): ImagePoint {
  return { u, v } as ImagePoint;
}

export function platePoint(x: number, y: number): PlatePoint {
  return { x, y } as PlatePoint;
}

/** The Euclidean distance between two points on the plate. */
export function plateDistance(a: PlatePoint, b: PlatePoint): Millimetres {
  return mm(Math.hypot(b.x - a.x, b.y - a.y));
}

export function imageDistance(a: ImagePoint, b: ImagePoint): Pixels {
  return px(Math.hypot(b.u - a.u, b.v - a.v));
}
