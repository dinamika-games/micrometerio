// A rough, honest estimate of how uncertain a length is. It is not an
// accuracy guarantee: it combines the known sources (where the endpoints were
// put, how well the homography fits the markers, the printer's and the lens'
// scale errors) and is shown as "±" next to the value. See
// docs/accuracy.md.

export interface UncertaintyContext {
  /** Image pixels per millimetre where the measurement is. */
  readonly pixelsPerMm: number;
  /** Reprojection error of the marker corners, pixels (RMS). */
  readonly rmsPixels: number;
  /** Number of marker corners used. */
  readonly corners: number;
  /** Whether the printer's scale was checked and corrected. */
  readonly printerCalibrated: boolean;
  /** Whether the lens distortion is known (intrinsic calibration). */
  readonly lensCalibrated: boolean;
}

/** How precisely an endpoint can be put, in image pixels: by hand, or found automatically at an edge. */
export const ENDPOINT_PIXELS = { manual: 1.0, automatic: 0.6 } as const;

/** Relative scale error: printer (unchecked ~0.5 %, checked ~0.15 %) and lens (uncalibrated phone lens ~0.4 % over the plate). */
export function relativeScaleError(context: UncertaintyContext): number {
  const printer = context.printerCalibrated ? 0.0015 : 0.005;
  const lens = context.lensCalibrated ? 0.001 : 0.004;
  return Math.hypot(printer, lens);
}

/** The standard uncertainty (1 sigma) of the position of one point on the plate, in mm. */
export function pointSigmaMm(context: UncertaintyContext, endpointPixels: number): number {
  const ppm = Math.max(context.pixelsPerMm, 1e-6);
  const homography = context.rmsPixels * Math.sqrt(8 / Math.max(context.corners, 8));
  return Math.hypot(endpointPixels, homography) / ppm;
}

/** The expanded uncertainty (about 95 %, k = 2) of a length between two points, in mm. */
export function lengthUncertaintyMm(lengthMm: number, context: UncertaintyContext, endpointPixels: number = ENDPOINT_PIXELS.manual): number {
  const point = pointSigmaMm(context, endpointPixels);
  const scale = relativeScaleError(context) * lengthMm;
  return 2 * Math.hypot(Math.SQRT2 * point, scale);
}
