// Measurement tools. A tool takes points on the plate (millimetres) and
// computes its result; it knows nothing of cameras or markers, so new tools
// can be added without touching the computer vision pipeline. Phase 1 has the
// two-point distance; the interface already fits polylines, areas, angles...

import { plateDistance, type PlatePoint } from "../geometry/types.ts";
import { lengthUncertaintyMm, type UncertaintyContext } from "./uncertainty.ts";
import { formatLength } from "./units.ts";

export interface MeasurementValue {
  readonly label: string;
  /** In mm (lengths) */
  readonly value: number;
  readonly uncertainty: number;
  readonly text: string;
}

export interface MeasurementTool {
  readonly id: string;
  readonly name: string;
  /** How many points the tool needs (a fixed number for now). */
  readonly points: number;
  compute(points: readonly PlatePoint[], context: UncertaintyContext): MeasurementValue[];
}

export const distanceTool: MeasurementTool = {
  id: "distance",
  name: "Distance",
  points: 2,
  compute(points, context) {
    const length = plateDistance(points[0], points[1]);
    const u = lengthUncertaintyMm(length, context);
    const f = formatLength(length, u);
    return [{ label: "Distance", value: length, uncertainty: u, text: f.text }];
  },
};

export const TOOLS: readonly MeasurementTool[] = [distanceTool];

export interface Measurement {
  readonly id: number;
  readonly tool: MeasurementTool;
  points: PlatePoint[];
}
