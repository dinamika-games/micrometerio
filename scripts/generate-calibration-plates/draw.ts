// Draws the A4 sheets of the calibration plates from plates.json.

import dictionary from "../../src/markers/dict-4x4-50.json" with { type: "json" };
import type { PlateSpec, PlatesConfig, PlateMarker } from "../../src/calibration/plates.ts";
import { A4, Page, buildPdf } from "./pdf.ts";
import { MAJOR_TICK, MINOR_TICK, tickScale } from "./layout.ts";

/** The 100 mm test bars for the optional check (and correction) of the printer's scale. */
export const TEST_BAR_MM = 100;
const INK = 0;
const GREY: [number, number, number] = [0.55, 0.57, 0.6];
const ACCENT: [number, number, number] = [0.07, 0.45, 0.42];

/** The bits of a marker (1 = white), row by row from its top left. */
export function markerBits(id: number): number[][] {
  const code = dictionary.codes[id];
  if (code === undefined) throw new Error(`No marker ${id} in ${dictionary.name}.`);
  return [0, 1, 2, 3].map((row) => [0, 1, 2, 3].map((col) => Number(code[row * 4 + col])));
}

function drawMarker(page: Page, marker: PlateMarker): void {
  const m = marker.size;
  const cell = m / 6;
  const bits = markerBits(marker.id);
  page.transformed(marker.center[0], marker.center[1], marker.rotationDeg, () => {
    page.fillRect(-m / 2, -m / 2, m, m, INK);
    for (let row = 0; row < 4; row++) {
      // Runs of white cells, so that viewers draw no seams between them.
      let col = 0;
      while (col < 4) {
        if (bits[row][col] !== 1) {
          col++;
          continue;
        }
        let end = col;
        while (end + 1 < 4 && bits[row][end + 1] === 1) end++;
        page.fillRect(-m / 2 + (col + 1) * cell, -m / 2 + (row + 1) * cell, (end - col + 1) * cell, cell, 1);
        col = end + 1;
      }
    }
  });
}

/** Ticks every millimetre along the top and left edges of the square measurement area. */
function drawScaleTicks(page: Page, cx: number, cy: number, half: number, size: number): void {
  const k = tickScale(size);
  const width = 0.12;
  for (let mm = 0; mm <= 2 * half + 1e-9; mm += 1) {
    const major = Math.round(mm) % 10 === 0;
    const mid = Math.round(mm) % 5 === 0;
    const length = (major ? MAJOR_TICK : mid ? (MAJOR_TICK + MINOR_TICK) / 2 : MINOR_TICK) * k;
    page.line(cx - half + mm, cy - half, cx - half + mm, cy - half + length, width, GREY);
    page.line(cx - half, cy - half + mm, cx - half + length, cy - half + mm, width, GREY);
  }
  page.strokeRect(cx - half, cy - half, 2 * half, 2 * half, 0.12, GREY);
}

function drawTestBars(page: Page, top: number): void {
  // Horizontal bar.
  const x0 = (A4.width - TEST_BAR_MM) / 2;
  page.fillRect(x0, top, TEST_BAR_MM, 1.2, INK);
  for (let mm = 0; mm <= TEST_BAR_MM; mm += 1) {
    const length = mm % 10 === 0 ? 3 : mm % 5 === 0 ? 2.2 : 1.4;
    page.line(x0 + mm, top + 1.2, x0 + mm, top + 1.2 + length, 0.15, INK);
  }
  page.text(A4.width / 2, top + 8.5, 3, `X: ${TEST_BAR_MM} mm test bar (optional printer check)`, { align: "center" });
  // Vertical bar, along the left margin.
  const y0 = 50;
  const x = 14;
  page.fillRect(x, y0, 1.2, TEST_BAR_MM, INK);
  for (let mm = 0; mm <= TEST_BAR_MM; mm += 1) {
    const length = mm % 10 === 0 ? 3 : mm % 5 === 0 ? 2.2 : 1.4;
    page.line(x + 1.2, y0 + mm, x + 1.2 + length, y0 + mm, 0.15, INK);
  }
  page.transformed(x - 1.8, y0 + TEST_BAR_MM / 2, -90, () => page.text(0, 0, 3, `Y: ${TEST_BAR_MM} mm`, { align: "center" }));
}

function drawSquarePlate(page: Page, plate: PlateSpec, cx: number, cy: number): void {
  if (plate.outline.kind !== "square" || plate.measurementArea.kind !== "square") throw new Error("Not a square plate.");
  const half = plate.outline.half;
  const size = 2 * half;
  page.strokeRect(cx - half, cy - half, size, size, 0.2, GREY);
  for (const marker of plate.markers) {
    drawMarker(page, { ...marker, center: [cx + marker.center[0], cy + marker.center[1]] });
  }
  const area = plate.measurementArea.half;
  drawScaleTicks(page, cx, cy, area, size);

  // Labels in the gaps of the marker band, where they fit.
  const m = plate.markers[0].size;
  const gap = half - m / 2 - (half - area) - m / 6;
  if (gap >= 10) {
    const band = (half + area) / 2;
    const gx = (area + m / 2 + m / 6) / 2 + m / 12;
    const h = Math.min(2.8, gap / 6);
    page.text(cx - gx, cy + band + h / 3, h, plate.name.toUpperCase(), { align: "center", font: "bold", grey: ACCENT });
    page.text(cx + gx, cy + band + h / 3, h, `${size} × ${size} mm`, { align: "center" });
    page.text(cx + gx, cy - band + h / 3, h * 0.8, plate.id, { align: "center", grey: GREY });
    // A 10 mm scale bar.
    page.fillRect(cx - gx - 5, cy - band - 0.4, 10, 0.8, INK);
    page.line(cx - gx - 5, cy - band - 1.4, cx - gx - 5, cy - band + 1.4, 0.15, INK);
    page.line(cx - gx + 5, cy - band - 1.4, cx - gx + 5, cy - band + 1.4, 0.15, INK);
    page.text(cx - gx, cy - band + 3.2, h * 0.75, "10 mm", { align: "center" });
  }
}

function drawRingPlate(page: Page, plate: PlateSpec, cx: number, cy: number): void {
  if (plate.outline.kind !== "ring") throw new Error("Not a ring plate.");
  const { outerRadius, innerRadius } = plate.outline;
  // A faint tint shows what to cut out.
  page.fillRing(cx, cy, outerRadius, innerRadius, [0.97, 0.97, 0.97]);
  for (const marker of plate.markers) {
    drawMarker(page, { ...marker, center: [cx + marker.center[0], cy + marker.center[1]] });
  }
  page.strokeCircle(cx, cy, outerRadius, 0.2, GREY);
  page.strokeCircle(cx, cy, innerRadius, 0.2, GREY);
  // Cutting hints: a dashed circle just outside the outline and a cross in the hole.
  page.strokeCircle(cx, cy, outerRadius + 1.5, 0.15, GREY, [1, 1]);
  page.line(cx - innerRadius * 0.5, cy, cx + innerRadius * 0.5, cy, 0.12, GREY, [0.6, 0.6]);
  page.line(cx, cy - innerRadius * 0.5, cx, cy + innerRadius * 0.5, 0.12, GREY, [0.6, 0.6]);
  // Labels beside the ring.
  page.text(cx + outerRadius + 6, cy - 3, 4, plate.name.toUpperCase(), { font: "bold", grey: ACCENT });
  page.text(cx + outerRadius + 6, cy + 2.5, 3, `outer ⌀ ${2 * outerRadius} mm`);
  page.text(cx + outerRadius + 6, cy + 7, 3, `hole ⌀ ${2 * innerRadius} mm`);
  page.text(cx + outerRadius + 6, cy + 11.5, 2.4, plate.id, { grey: GREY });
}

function instructions(plate: PlateSpec): string[] {
  const common = [
    "1. Print at 100 % (\"Actual size\"). Switch OFF \"Fit to page\" or \"Scale to fit\".",
    "    Matte paper works best.",
    `2. Optional, for the most exact results: measure both black bars with a ruler (${TEST_BAR_MM} mm).`,
    "    If they are off, enter the lengths in Micrometerio (Menu > Printer check).",
    "3. Keep the black-and-white squares (markers) clean, flat and uncovered.",
  ];
  if (plate.outline.kind === "ring") {
    return [
      ...common,
      "4. Glue the sheet onto thin card. Cut along the outer circle, and cut out the hole",
      "    (ask an adult to help with the hole: a craft knife works best).",
      "5. Lay the ring flat on the skin with the spot in the middle of the hole.",
      "    Hold the phone straight above it, about 10-15 cm away, in good light.",
      "",
      "Micrometerio is a toy for exploring, not a medical device. If a spot on your skin",
      "changes, grows, itches or bleeds, show it to a doctor.",
    ];
  }
  return [
    ...common,
    "4. Glue the sheet onto card to keep it flat. Cut along the thin grey square.",
    "5. Put the specimen in the white area. Hold the phone straight above it, so that",
    "    all eight markers can be seen. Flat specimens are measured best: an object",
    "    that sticks up out of the paper looks a little bigger than it is.",
  ];
}

export function drawPlatePage(plate: PlateSpec): Page {
  const page = new Page();
  page.text(20, 20, 7, "MICROMETERIO", { font: "bold", grey: ACCENT });
  page.text(20, 27, 3.6, "Discover the tiny world around you", { grey: GREY });
  page.text(190, 20, 4.2, plate.label, { align: "right", font: "bold" });
  page.text(190, 26, 3, `Plate id: ${plate.id}`, { align: "right" });
  page.text(190, 30.5, 2.6, `ArUco DICT_4X4_50, markers ${plate.markers[0].id}-${plate.markers[plate.markers.length - 1].id}`, { align: "right", grey: GREY });
  page.line(20, 34, 190, 34, 0.2, GREY);

  const cy = 105;
  if (plate.outline.kind === "square") drawSquarePlate(page, plate, A4.width / 2, cy);
  else drawRingPlate(page, plate, A4.width / 2 - 25, cy);

  drawTestBars(page, 176);
  let y = 198;
  page.text(20, y, 3.6, "How to print and use", { font: "bold" });
  y += 6;
  for (const line of instructions(plate)) {
    page.text(20, y, 3.1, line);
    y += 4.6;
  }
  page.text(20, 282, 2.6, "Micrometerio, part of Dinamika Games: github.com/dinamika-games/micrometerio", { grey: GREY });
  page.text(20, 286, 2.6, "Generated from assets/calibration-plates/plates.json. Sizes are exact when printed at 100 %.", { grey: GREY });
  return page;
}

export function renderPlatePdfs(config: PlatesConfig): [string, Uint8Array][] {
  const files: [string, Uint8Array][] = [];
  for (const plate of config.plates) {
    files.push([`micrometerio-${plate.id}.pdf`, buildPdf([drawPlatePage(plate)], `Micrometerio calibration plate ${plate.id}`)]);
  }
  files.push(["micrometerio-all-plates.pdf", buildPdf(config.plates.map(drawPlatePage), "Micrometerio calibration plates")]);
  return files;
}
