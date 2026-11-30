// Measurement quality, shown to children as a traffic light. The rules use
// several indicators; none of them alone is the accuracy (a small
// reprojection error does not prove an accurate measurement).

export type QualityLevel = "green" | "yellow" | "red";

export type Hint =
  | "show-plate"
  | "show-more-markers"
  | "come-closer"
  | "hold-flatter"
  | "hold-still"
  | "too-blurry"
  | "markers-disagree"
  | "lens-uncalibrated";

export interface QualityInputs {
  /** Was a plate pose found at all? */
  readonly posed: boolean;
  readonly markersSeen: number;
  readonly markersTotal: number;
  /** Area spanned by the markers used, as a share of all markers (0..1). */
  readonly coverage: number;
  readonly rmsPixels: number;
  readonly pixelsPerMm: number;
  readonly obliquenessDeg: number;
  /** Width of the marker edges, pixels (25-75 %); NaN if unknown. */
  readonly edgeWidthPixels: number;
  /** How much the plate jumps between frames, mm (NaN for a single picture). */
  readonly jitterMm: number;
  readonly lensCalibrated: boolean;
  readonly outliers: number;
}

export interface QualityAssessment {
  readonly level: QualityLevel;
  /** What to do, most important first. */
  readonly hints: readonly Hint[];
  /** 0..1, for the indicator's fill. */
  readonly score: number;
}

export const QUALITY_LIMITS = {
  minPixelsPerMm: { red: 2, yellow: 5 },
  obliqueness: { red: 55, yellow: 30 },
  // A wide lens alone leaves 1–3 px over a plate filling the picture (the uncertainty grows with it).
  rmsPixels: { red: 5, yellow: 2 },
  edgeWidth: { red: 6, yellow: 3 },
  coverage: { red: 0.12, yellow: 0.45 },
  jitterMm: { yellow: 0.15 },
};

export function assessQuality(q: QualityInputs): QualityAssessment {
  if (!q.posed) return { level: "red", hints: [q.markersSeen > 0 ? "show-more-markers" : "show-plate"], score: 0 };
  const red: Hint[] = [];
  const yellow: Hint[] = [];
  const L = QUALITY_LIMITS;
  if (q.pixelsPerMm < L.minPixelsPerMm.red) red.push("come-closer");
  else if (q.pixelsPerMm < L.minPixelsPerMm.yellow) yellow.push("come-closer");
  if (q.obliquenessDeg > L.obliqueness.red) red.push("hold-flatter");
  else if (q.obliquenessDeg > L.obliqueness.yellow) yellow.push("hold-flatter");
  if (q.rmsPixels > L.rmsPixels.red) red.push("markers-disagree");
  // One marker left out (a finger, a crease) does not matter: the others carry the plate.
  else if (q.rmsPixels > L.rmsPixels.yellow || q.outliers > 1) yellow.push("markers-disagree");
  if (q.edgeWidthPixels > L.edgeWidth.red) red.push("too-blurry");
  else if (q.edgeWidthPixels > L.edgeWidth.yellow) yellow.push("too-blurry");
  if (q.coverage < L.coverage.red) red.push("show-more-markers");
  else if (q.coverage < L.coverage.yellow || q.markersSeen < q.markersTotal / 2) yellow.push("show-more-markers");
  if (q.jitterMm > L.jitterMm.yellow) yellow.push("hold-still");

  const level: QualityLevel = red.length > 0 ? "red" : yellow.length > 0 ? "yellow" : "green";
  const hints = [...red, ...yellow];
  if (!q.lensCalibrated) hints.push("lens-uncalibrated");
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const score =
    0.25 * clamp(q.coverage) +
    0.2 * clamp(q.pixelsPerMm / 15) +
    0.2 * clamp(1 - q.obliquenessDeg / 60) +
    0.15 * clamp(1 - q.rmsPixels / 3) +
    0.1 * (Number.isFinite(q.edgeWidthPixels) ? clamp(1 - (q.edgeWidthPixels - 1) / 5) : 0.5) +
    0.1 * (Number.isFinite(q.jitterMm) ? clamp(1 - q.jitterMm / 0.5) : 1);
  return { level, hints, score: level === "red" ? Math.min(score, 0.33) : level === "yellow" ? Math.min(score, 0.66) : Math.max(score, 0.67) };
}

export const HINT_TEXT: Record<Hint, string> = {
  "show-plate": "Show the plate to the camera",
  "show-more-markers": "Show more of the black-and-white squares",
  "come-closer": "Come a little closer",
  "hold-flatter": "Hold the phone flatter, straight above",
  "hold-still": "Hold still",
  "too-blurry": "Too blurry: tap to focus, or more light",
  "markers-disagree": "Is the paper flat? Some squares disagree",
  "lens-uncalibrated": "Lens not calibrated: small errors possible",
};
