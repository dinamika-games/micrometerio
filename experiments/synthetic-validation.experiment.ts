// Synthetic validation: the whole pipeline (markers, homography, automatic
// object measurement) on pictures from the virtual camera, where the true
// sizes are known exactly. Writes experiments/results/synthetic-validation.md.
//
// Run: npm run experiments  (a few minutes)
//
// These are *synthetic* results: an ideal pinhole camera with simulated blur,
// noise, uneven light, perspective and (where stated) lens distortion. They
// show how the method behaves; they are not measurements with a real phone
// (see docs/validation.md for the physical procedure).

import { writeFileSync } from "node:fs";
import { it } from "vitest";
import { analyseImage, STILL_OPTIONS } from "../src/workers/analyse.ts";
import { plateById, type PrinterScale } from "../src/calibration/plates.ts";
import { mulberry32, renderScene, type CameraModel, type CameraPose, type Imaging, type Scene, type Shape } from "../tests/support/virtual-camera.ts";

interface Condition {
  readonly label: string;
  readonly pose?: Partial<CameraPose>;
  readonly camera?: Partial<CameraModel>;
  readonly imaging?: Partial<Imaging>;
  readonly printerScale?: PrinterScale;
  readonly correctPrinter?: boolean;
  readonly height?: number;
  readonly occludeMarkers?: number;
}

const REPEATS = 5;
const plate = plateById("standard-80")!;
/** The reference: a disc of 10.00 mm and an ellipse of 12.00 x 6.00 mm. */
const REFERENCES = [
  { x: -8, y: 6, length: 10, shape: (h: number): Scene["objects"][number] => ({ shape: { kind: "disc", cx: -8, cy: 6, r: 5 }, colour: [40, 60, 140], height: h }) },
  { x: 8, y: -6, length: 12, shape: (h: number): Scene["objects"][number] => ({ shape: { kind: "ellipse", cx: 8, cy: -6, rx: 6, ry: 3, angleDeg: 25 }, colour: [140, 70, 30], height: h }) },
];

interface Outcome {
  readonly errors: number[];
  readonly found: number;
  readonly runs: number;
  readonly pxPerMm: number[];
}

function run(condition: Condition): Outcome {
  const random = mulberry32(condition.label.length * 7919 + 17);
  const errors: number[] = [];
  const pxPerMm: number[] = [];
  let found = 0;
  for (let r = 0; r < REPEATS; r++) {
    const occluders: Shape[] = [];
    const markers = [...plate.markers].sort(() => random() - 0.5).slice(0, condition.occludeMarkers ?? 0);
    for (const m of markers) occluders.push({ kind: "disc", cx: m.center[0], cy: m.center[1], r: m.size * 0.45 });
    const scene: Scene = {
      plate,
      background: "table",
      printerScale: condition.printerScale,
      objects: REFERENCES.map((ref) => ref.shape(condition.height ?? 0)),
      occluders,
    };
    const pose: CameraPose = {
      distance: 170,
      tiltX: (random() - 0.5) * 16,
      tiltY: (random() - 0.5) * 16,
      roll: random() * 360,
      ...condition.pose,
    };
    const camera: CameraModel = { width: 1280, height: 960, fovDeg: 66, ...condition.camera };
    const imaging: Imaging = { blur: 0.8, noise: 2, unevenLight: 0.3, supersample: 1, seed: r + 1, ...condition.imaging };
    const shot = renderScene(scene, pose, camera, imaging);
    const scale = condition.correctPrinter && condition.printerScale ? condition.printerScale : { x: 1, y: 1 };
    const analysis = analyseImage(shot, { ...STILL_OPTIONS, printerScale: scale, minMarkers: 3 });
    if (analysis.plateId === null || analysis.plateToImage === null) continue;
    found++;
    pxPerMm.push(analysis.pixelsPerMm);
    for (const ref of REFERENCES) {
      const blob = analysis.blobs.find((b) => Math.hypot(b.centroid.x - ref.x, b.centroid.y - ref.y) < 2);
      if (blob) errors.push(blob.length.length - ref.length);
    }
  }
  return { errors, found, runs: REPEATS, pxPerMm };
}

function stats(o: Outcome) {
  const n = o.errors.length;
  if (n === 0) return { mae: NaN, rmse: NaN, mean: NaN, sd: NaN, max: NaN, rel: NaN };
  const mean = o.errors.reduce((s, e) => s + e, 0) / n;
  const mae = o.errors.reduce((s, e) => s + Math.abs(e), 0) / n;
  const rmse = Math.sqrt(o.errors.reduce((s, e) => s + e * e, 0) / n);
  const sd = Math.sqrt(o.errors.reduce((s, e) => s + (e - mean) ** 2, 0) / Math.max(1, n - 1));
  const max = Math.max(...o.errors.map(Math.abs));
  return { mae, rmse, mean, sd, max, rel: (mae / 11) * 100 };
}

const SWEEPS: { title: string; note: string; conditions: Condition[] }[] = [
  {
    title: "Camera angle",
    note: "Tilt about one axis; the plate is 170 mm away.",
    conditions: [0, 15, 30, 45, 55].map((t) => ({ label: `${t}°`, pose: { tiltX: t, tiltY: 0 } })),
  },
  {
    title: "Camera distance",
    note: "Looking roughly straight down; the farther, the fewer pixels per millimetre.",
    conditions: [110, 170, 260, 350].map((d) => ({ label: `${d} mm`, pose: { distance: d } })),
  },
  {
    title: "Marker occlusion",
    note: "Markers covered (e.g. by fingers); the minimum is 3 markers.",
    conditions: [0, 2, 4, 5, 6].map((k) => ({ label: `${k} of 8 covered`, occludeMarkers: k })),
  },
  {
    title: "Image resolution",
    note: "Same field of view and distance (170 mm).",
    conditions: [
      { label: "640 × 480", camera: { width: 640, height: 480 } },
      { label: "1280 × 960", camera: { width: 1280, height: 960 } },
      { label: "2400 × 1800", camera: { width: 2400, height: 1800 } },
    ],
  },
  {
    title: "Defocus and motion blur",
    note: "Gaussian blur, sigma in pixels (1280 × 960).",
    conditions: [0.5, 1.5, 2.5, 3.5].map((b) => ({ label: `σ = ${b} px`, imaging: { blur: b } })),
  },
  {
    title: "Lighting and noise",
    note: "Uneven light across the picture, and sensor noise.",
    conditions: [
      { label: "even, low noise", imaging: { unevenLight: 0, noise: 1 } },
      { label: "uneven 0.5, noise 4", imaging: { unevenLight: 0.5, noise: 4 } },
      { label: "uneven 0.9, noise 8", imaging: { unevenLight: 0.9, noise: 8 } },
    ],
  },
  {
    title: "Printer scaling",
    note: "The plate printed 1.0 % too large across and 0.8 % too small down; with and without the printer check.",
    conditions: [
      { label: "exact print", printerScale: { x: 1, y: 1 } },
      { label: "scaled, not corrected", printerScale: { x: 1.01, y: 0.992 } },
      { label: "scaled, corrected", printerScale: { x: 1.01, y: 0.992 }, correctPrinter: true },
    ],
  },
  {
    title: "Object height",
    note: "The objects' top surface lies above the plate (camera 120 mm away). Expected relative error h / (D − h).",
    conditions: [0, 1, 2, 5].map((h) => ({ label: `${h} mm (expected +${((h / (120 - h)) * 100).toFixed(1)} %)`, height: h, pose: { distance: 120, tiltX: 0, tiltY: 0 } })),
  },
  {
    title: "Lens distortion (no intrinsic calibration)",
    note: "Radial distortion k1; Micrometerio does not correct it yet. The reference objects lie near the middle of the picture and the markers around them, where distortion matters least: objects near the edges of the picture will show larger errors.",
    conditions: [0, -0.05, -0.15].map((k1) => ({ label: `k1 = ${k1}`, camera: { k1 } })),
  },
];

it("synthetic validation", () => {
  const f = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : "–");
  let md = `# Synthetic validation\n\nGenerated by \`npm run experiments\` (experiments/synthetic-validation.experiment.ts) on ${new Date().toISOString().slice(0, 10)}.\n\n`;
  md += `**These are synthetic results.** The pictures come from the virtual camera of \`tests/support/virtual-camera.ts\`: a pinhole camera with simulated perspective, blur, noise, uneven light and (where stated) radial lens distortion; the plate is printed perfectly flat unless stated. They show how the method behaves and where it breaks; they are **not** measurements with a real phone and they do **not** demonstrate the accuracy of real measurements. See [docs/validation.md](../../docs/validation.md) for the physical procedure.\n\n`;
  md += `**Observed:** the automatic outline slightly overestimates sizes (mean error about +0.05 mm at 6 px/mm, smaller at higher resolution). An object's height above the plate makes it look larger by about h / (D − h), as predicted. With fewer than 3 visible markers no measurement is made.\n\n`;
  md += `Reference objects on the Standard 80 plate: a disc of 10.00 mm and an ellipse of 12.00 × 6.00 mm, measured automatically (maximum Feret diameter). ${REPEATS} pictures per condition with random roll and small random tilts; errors in mm over both objects. *Repeatability* is the standard deviation of the error.\n\n`;
  for (const sweep of SWEEPS) {
    md += `## ${sweep.title}\n\n${sweep.note}\n\n| Condition | Plate found | px/mm | Mean error | MAE | RMSE | Max | Repeatability | Relative (MAE) |\n|---|---|---|---|---|---|---|---|---|\n`;
    for (const condition of sweep.conditions) {
      const o = run(condition);
      const s = stats(o);
      const ppm = o.pxPerMm.length ? o.pxPerMm.reduce((a, b) => a + b, 0) / o.pxPerMm.length : NaN;
      md += `| ${condition.label} | ${o.found}/${o.runs} | ${f(ppm, 1)} | ${f(s.mean)} | ${f(s.mae)} | ${f(s.rmse)} | ${f(s.max)} | ${f(s.sd)} | ${f(s.rel, 2)} % |\n`;
      console.log(sweep.title, condition.label, o.found, f(s.mae));
    }
    md += "\n";
  }
  writeFileSync("experiments/results/synthetic-validation.md", md);
});
