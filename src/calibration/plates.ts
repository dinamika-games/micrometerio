// The calibration plates: their geometry in millimetres, as stored in
// assets/calibration-plates/plates.json. The same file is used to print the
// plates (scripts/generate-calibration-plates) and to measure with them.
//
// Plate coordinates: millimetres, origin at the centre of the plate, x to the
// right and y down as printed.

import platesData from "../../assets/calibration-plates/plates.json" with { type: "json" };

export type Pair = readonly [number, number];

export interface PlateMarker {
  /** The ArUco id (DICT_4X4_50). */
  readonly id: number;
  readonly center: Pair;
  /** The outer edge of the marker (its black border included), in mm. */
  readonly size: number;
  /** The marker is turned clockwise by this angle (as printed). */
  readonly rotationDeg: number;
  /** Its corners: the marker's own top left, top right, bottom right, bottom left (as in OpenCV). */
  readonly corners: readonly [Pair, Pair, Pair, Pair];
}

export type Region =
  | { readonly kind: "square"; readonly half: number }
  | { readonly kind: "circle"; readonly radius: number };

export type Outline =
  | { readonly kind: "square"; readonly half: number }
  | { readonly kind: "ring"; readonly outerRadius: number; readonly innerRadius: number };

export interface PlateSpec {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly purpose: string;
  readonly outline: Outline;
  /** The white area (or the hole) where the specimen goes. */
  readonly measurementArea: Region;
  /** Where objects are looked for automatically (inside the measurement area, clear of printed ticks and edges). */
  readonly objectArea: Region;
  readonly markers: readonly PlateMarker[];
}

export interface PlatesConfig {
  readonly dictionary: string;
  readonly plates: readonly PlateSpec[];
}

export const PLATES_CONFIG = platesData as unknown as PlatesConfig;
export const PLATES: readonly PlateSpec[] = PLATES_CONFIG.plates;

export function plateById(id: string): PlateSpec | undefined {
  return PLATES.find((plate) => plate.id === id);
}

/** Which plate a marker id belongs to. */
export const PLATE_OF_MARKER: ReadonlyMap<number, PlateSpec> = new Map(
  PLATES.flatMap((plate) => plate.markers.map((marker) => [marker.id, plate] as const)),
);

/** The radius of a circle around the plate's centre that holds the whole plate. */
export function plateRadius(plate: PlateSpec): number {
  return plate.outline.kind === "square" ? plate.outline.half * Math.SQRT2 : plate.outline.outerRadius;
}

/** The nominal outer size (edge or diameter) in mm. */
export function plateSize(plate: PlateSpec): number {
  return plate.outline.kind === "square" ? plate.outline.half * 2 : plate.outline.outerRadius * 2;
}

export function insideRegion(region: Region, x: number, y: number): boolean {
  return region.kind === "square" ? Math.abs(x) <= region.half && Math.abs(y) <= region.half : x * x + y * y <= region.radius ** 2;
}

/**
 * Printer scaling: a printer may print a few tenths of a percent too large or
 * too small, differently along the paper's two axes. The children measure the
 * 100 mm test bars of the printed sheet; the plate's coordinates are scaled by
 * measured / nominal.
 */
export interface PrinterScale {
  readonly x: number;
  readonly y: number;
}

export const UNIT_SCALE: PrinterScale = { x: 1, y: 1 };

export function scaledCorners(marker: PlateMarker, scale: PrinterScale): Pair[] {
  return marker.corners.map(([x, y]) => [x * scale.x, y * scale.y] as const);
}
