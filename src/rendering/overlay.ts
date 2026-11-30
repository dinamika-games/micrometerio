// The overlay: everything with text or handles, drawn with Canvas 2D over the
// picture layer: measurements, the lines of the objects found automatically,
// axis labels, the scale bar, the crosshair and sparkles. The same functions
// draw onto exported pictures.

import { formatLength, formatSpacing } from "../measurement/units.ts";
import type { Xy } from "./scene.ts";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface LineLabel {
  readonly a: Xy;
  readonly b: Xy;
  /** mm */
  readonly length: number;
  readonly uncertainty: number;
  readonly colour: string;
  /** "long", "wide"... (empty for plain distances) */
  readonly word: string;
  /** Seconds since it appeared (for the animation). */
  readonly age: number;
}

export interface OverlayMeasurement {
  readonly points: readonly Xy[];
  readonly selected: boolean;
  readonly label: LineLabel | null;
}

/** The photo ruler: two markers the user drags anywhere on the photo. */
export interface OverlayRuler {
  /** The two markers, device px. */
  readonly a: Xy;
  readonly b: Xy;
  /** The marker being dragged (0 or 1), if any. */
  readonly active: number | null;
  /** "23.4 mm", or a short note when there is no length. */
  readonly text: string;
  /** "± 0.2" or "". */
  readonly sub: string;
}

export interface OverlayBlob {
  readonly hull: readonly Xy[];
  readonly lines: readonly LineLabel[];
  readonly number: number;
  readonly age: number;
}

export interface OverlayScene {
  readonly width: number;
  readonly height: number;
  /** Device pixel ratio (sizes of text and lines). */
  readonly unit: number;
  readonly time: number;
  /** Plate mm -> device px. */
  readonly toScreen: (p: Xy) => Xy | null;
  readonly plateValid: boolean;
  readonly measurements: readonly OverlayMeasurement[];
  readonly blobs: readonly OverlayBlob[];
  readonly ruler: OverlayRuler | null;
  readonly axisLabels: { readonly major: number; readonly extent: number; readonly colour: readonly [number, number, number] } | null;
  /** Device px per mm at the centre of the view. */
  readonly scaleBar: number | null;
  readonly crosshair: { readonly at: Xy; readonly plate: Xy | null } | null;
  readonly loupe: { readonly centre: Xy; readonly source: Xy; readonly radius: number; readonly magnification: number } | null;
  readonly sparkles: readonly Sparkle[];
}

export interface Sparkle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  hue: number;
  size: number;
}

export const PALETTE = {
  distance: "#ffd23f",
  ruler: "#ff5caa",
  long: "#ff9f1c",
  wide: "#2ec4b6",
  thin: "#b388ff",
  outline: "rgba(255,255,255,0.85)",
};

function springOut(t0: number): number {
  const t = Math.max(0, Math.min(1, t0));
  const s = 2;
  return 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2;
}

function roundedRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** A label pill: "5.0 mm" with a small "± 0.2" and an optional word. */
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The labels already placed in this drawing (to keep them from overlapping). */
let placed: Rect[] = [];
/** Pills are drawn after all lines, so that no line crosses a label. */
let pills: (() => void)[] = [];

function pillSize(ctx: Ctx, text: string, sub: string, unit: number): { w: number; h: number; w1: number } {
  ctx.font = `700 ${13 * unit}px "Nunito", system-ui, sans-serif`;
  const w1 = ctx.measureText(text).width;
  ctx.font = `600 ${9.5 * unit}px "Nunito", system-ui, sans-serif`;
  const w2 = sub ? ctx.measureText(sub).width + 4 * unit : 0;
  return { w: w1 + w2 + 14 * unit, h: 22 * unit, w1 };
}

function overlaps(r: Rect): boolean {
  return placed.some((q) => r.x < q.x + q.w && q.x < r.x + r.w && r.y < q.y + q.h && q.y < r.y + r.h);
}

function pill(ctx: Ctx, at: Xy, text: string, sub: string, colour: string, unit: number, scale: number): void {
  if (scale <= 0.01) return;
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.scale(scale, scale);
  const big = 13 * unit;
  const small = 9.5 * unit;
  const { w, h, w1 } = pillSize(ctx, text, sub, unit);
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = 8 * unit;
  ctx.shadowOffsetY = 2 * unit;
  roundedRect(ctx, -w / 2, -h / 2, w, h, h / 2);
  ctx.fillStyle = "rgba(18,24,28,0.86)";
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.lineWidth = 2 * unit;
  ctx.strokeStyle = colour;
  ctx.stroke();
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#fff";
  ctx.font = `700 ${big}px "Nunito", system-ui, sans-serif`;
  ctx.fillText(text, -w / 2 + 7 * unit, 1 * unit);
  if (sub) {
    ctx.fillStyle = "rgba(255,255,255,0.65)";
    ctx.font = `600 ${small}px "Nunito", system-ui, sans-serif`;
    ctx.fillText(sub, -w / 2 + 7 * unit + w1 + 4 * unit, 1.5 * unit);
  }
  ctx.restore();
}

/** A measured line with end ticks, drawn growing from its middle when new. */
function measuredLine(ctx: Ctx, scene: OverlayScene, line: LineLabel, labelOffset: number, withLabel = true): void {
  const a = scene.toScreen(line.a);
  const b = scene.toScreen(line.b);
  if (a === null || b === null) return;
  const u = scene.unit;
  const grow = Math.min(1, line.age / 0.35);
  const ease = 1 - (1 - grow) ** 3;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const pa = { x: mx + (a.x - mx) * ease, y: my + (a.y - my) * ease };
  const pb = { x: mx + (b.x - mx) * ease, y: my + (b.y - my) * ease };
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = -(b.y - a.y) / len;
  const ny = (b.x - a.x) / len;

  ctx.save();
  ctx.lineCap = "round";
  // Glow under the line.
  ctx.strokeStyle = line.colour;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = 7 * u;
  ctx.beginPath();
  ctx.moveTo(pa.x, pa.y);
  ctx.lineTo(pb.x, pb.y);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineWidth = 2.4 * u;
  ctx.beginPath();
  ctx.moveTo(pa.x, pa.y);
  ctx.lineTo(pb.x, pb.y);
  const t = 7 * u * ease;
  for (const p of [pa, pb]) {
    ctx.moveTo(p.x - nx * t, p.y - ny * t);
    ctx.lineTo(p.x + nx * t, p.y + ny * t);
  }
  ctx.stroke();
  ctx.restore();

  if (!withLabel || len < 26 * u) return;
  const f = formatLength(line.length, line.uncertainty);
  const text = line.word ? `${line.word} ${f.text}` : f.text;
  const sub = f.uncertainty ? f.uncertainty.replace(` ${f.unit}`, "") : "";
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const off = labelOffset * u;
  const candidates: Xy[] = [];
  for (const side of [1, -1, 2, -2]) {
    for (const along of [0, 0.3, -0.3]) candidates.push({ x: mx + nx * off * side + ux * len * along, y: my + ny * off * side + uy * len * along });
  }
  placeLabel(ctx, scene, candidates, null, text, sub, line.colour, springOut((line.age - 0.15) / 0.45));
}

/** Put a pill at the first free candidate that is on screen; with a leader line to `anchor`. */
function placeLabel(ctx: Ctx, scene: OverlayScene, candidates: readonly Xy[], anchor: Xy | null, text: string, sub: string, colour: string, scale: number): void {
  const u = scene.unit;
  const size = pillSize(ctx, text, sub, u);
  for (const at of candidates) {
    const rect = { x: at.x - size.w / 2, y: at.y - size.h / 2, w: size.w, h: size.h };
    if (rect.x < 2 || rect.y < 2 || rect.x + rect.w > scene.width - 2 || rect.y + rect.h > scene.height - 2) continue;
    if (overlaps(rect)) continue;
    placed.push(rect);
    pills.push(() => {
      if (anchor) {
        ctx.save();
        ctx.strokeStyle = colour;
        ctx.globalAlpha = Math.min(1, scale);
        ctx.lineWidth = 1.5 * u;
        ctx.beginPath();
        ctx.moveTo(anchor.x, anchor.y);
        ctx.lineTo(at.x, at.y);
        ctx.stroke();
        ctx.restore();
      }
      pill(ctx, at, text, sub, colour, u, scale);
    });
    return;
  }
}

/** One label per object: "length × width", beside the end of its longest line. */
function blobLabel(ctx: Ctx, scene: OverlayScene, blob: OverlayBlob): void {
  const long = blob.lines[0];
  const wide = blob.lines.find((l) => l.word === "wide");
  const a = scene.toScreen(long.a);
  const b = scene.toScreen(long.b);
  if (!a || !b) return;
  const u = scene.unit;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 8 * u) return;
  const fl = formatLength(long.length, Math.max(long.uncertainty, wide?.uncertainty ?? 0));
  let text = fl.text;
  if (wide) {
    // Both numbers with the same rounding (the larger uncertainty).
    const fw = formatLength(wide.length, Math.max(wide.uncertainty, long.uncertainty));
    text = fw.unit === fl.unit ? `${fl.value} × ${fw.value} ${fl.unit}` : `${fl.text} × ${fw.text}`;
  }
  const sub = fl.uncertainty ? fl.uncertainty.replace(` ${fl.unit}`, "") : "";
  const size = pillSize(ctx, text, sub, u);
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const candidates: Xy[] = [];
  for (const [p, sign] of [[b, 1], [a, -1]] as const) {
    const dx = sign * ux;
    const dy = sign * uy;
    // Just beyond the end, then a little to either side of that.
    const reach = Math.abs(dx) * size.w / 2 + Math.abs(dy) * size.h / 2 + 10 * u;
    for (const k of [1, 1.6, 2.4]) {
      candidates.push({ x: p.x + dx * reach * k, y: p.y + dy * reach * k });
      candidates.push({ x: p.x + dx * reach * k - dy * size.h, y: p.y + dy * reach * k + dx * size.h });
      candidates.push({ x: p.x + dx * reach * k + dy * size.h, y: p.y + dy * reach * k - dx * size.h });
    }
  }
  const anchor = b;
  placeLabel(ctx, scene, candidates, anchor, text, sub, PALETTE.long, springOut((blob.age - 0.2) / 0.45));
}

function handle(ctx: Ctx, p: Xy, unit: number, colour: string, selected: boolean, time: number): void {
  ctx.save();
  const r = (selected ? 11 : 9) * unit;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r + (selected ? 2 * Math.sin(time * 6) * unit : 0), 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.18)";
  ctx.fill();
  ctx.lineWidth = 2.5 * unit;
  ctx.strokeStyle = colour;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(p.x, p.y, 2.2 * unit, 0, Math.PI * 2);
  ctx.fillStyle = colour;
  ctx.fill();
  ctx.restore();
}

function niceLength(target: number): number {
  const exponent = Math.floor(Math.log10(target));
  const base = target / 10 ** exponent;
  const nice = base >= 5 ? 5 : base >= 2 ? 2 : 1;
  return nice * 10 ** exponent;
}

function drawMeasurementsAndBlobs(ctx: Ctx, scene: OverlayScene): void {
  const u = scene.unit;
  for (const m of scene.measurements) if (m.label) measuredLine(ctx, scene, m.label, -20);
  for (const blob of scene.blobs) {
    const pts = blob.hull.map((p) => scene.toScreen(p)).filter((p): p is Xy => p !== null);
    if (pts.length >= 3) {
      ctx.save();
      ctx.setLineDash([4 * u, 5 * u]);
      ctx.lineDashOffset = -scene.time * 12 * u;
      ctx.lineWidth = 1.6 * u;
      ctx.strokeStyle = PALETTE.outline;
      ctx.globalAlpha = Math.min(1, blob.age / 0.3);
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }
    blob.lines.forEach((line) => measuredLine(ctx, scene, line, 0, false));
    if (blob.lines.length > 0) blobLabel(ctx, scene, blob);
  }
  for (const m of scene.measurements) {
    for (const p of m.points) {
      const s = scene.toScreen(p);
      if (s) handle(ctx, s, u, PALETTE.distance, m.selected, scene.time);
    }
  }
  for (const draw of pills) draw();
  pills = [];
}

/** A ruler marker: a ring with a see-through centre and a crosshair, so the exact point stays visible; a letter beside it. */
function rulerMarker(ctx: Ctx, p: Xy, letter: string, unit: number, active: boolean, time: number): void {
  const r = (active ? 17 : 14) * unit + (active ? 1.5 * Math.sin(time * 7) * unit : 0);
  ctx.save();
  ctx.lineWidth = 6 * unit;
  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 3 * unit;
  ctx.strokeStyle = PALETTE.ruler;
  ctx.stroke();
  ctx.lineWidth = 1.4 * unit;
  ctx.strokeStyle = "#fff";
  ctx.beginPath();
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    ctx.moveTo(p.x + dx * 3 * unit, p.y + dy * 3 * unit);
    ctx.lineTo(p.x + dx * (r - 2 * unit), p.y + dy * (r - 2 * unit));
  }
  ctx.stroke();
  // The letter on a small disc, up and to the right of the ring.
  const t = { x: p.x + r * 0.95, y: p.y - r * 0.95 };
  ctx.beginPath();
  ctx.arc(t.x, t.y, 8.5 * unit, 0, Math.PI * 2);
  ctx.fillStyle = PALETTE.ruler;
  ctx.fill();
  ctx.lineWidth = 1.5 * unit;
  ctx.strokeStyle = "#fff";
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.font = `900 ${11 * unit}px "Nunito", system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(letter, t.x, t.y + 0.5 * unit);
  ctx.restore();
}

function rulerLine(ctx: Ctx, a: Xy, b: Xy, unit: number): void {
  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(0,0,0,0.5)";
  ctx.lineWidth = 5 * unit;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.strokeStyle = PALETTE.ruler;
  ctx.lineWidth = 2.4 * unit;
  ctx.stroke();
  ctx.restore();
}

function drawRuler(ctx: Ctx, scene: OverlayScene, ruler: OverlayRuler): void {
  const u = scene.unit;
  rulerLine(ctx, ruler.a, ruler.b, u);
  rulerMarker(ctx, ruler.a, "A", u, ruler.active === 0, scene.time);
  rulerMarker(ctx, ruler.b, "B", u, ruler.active === 1, scene.time);
  // The length beside the middle of the line, on whichever side has room.
  const mx = (ruler.a.x + ruler.b.x) / 2;
  const my = (ruler.a.y + ruler.b.y) / 2;
  const len = Math.hypot(ruler.b.x - ruler.a.x, ruler.b.y - ruler.a.y) || 1;
  const nx = -(ruler.b.y - ruler.a.y) / len;
  const ny = (ruler.b.x - ruler.a.x) / len;
  // Keep the label off the markers (and their letters).
  for (const p of [ruler.a, ruler.b]) placed.push({ x: p.x - 20 * u, y: p.y - 34 * u, w: 54 * u, h: 54 * u });
  const candidates: Xy[] = [];
  for (const off of [30, -30, 52, -52, 80, -80]) {
    for (const along of [0, 0.25, -0.25]) candidates.push({ x: mx + nx * off * u + (ruler.b.x - ruler.a.x) * along, y: my + ny * off * u + (ruler.b.y - ruler.a.y) * along });
  }
  placeLabel(ctx, scene, candidates, null, ruler.text, ruler.sub, PALETTE.ruler, 1);
  for (const draw of pills) draw();
  pills = [];
}

export function drawOverlay(ctx: Ctx, scene: OverlayScene): void {
  const u = scene.unit;
  placed = [];
  pills = [];
  ctx.clearRect(0, 0, scene.width, scene.height);

  // Axis labels at the major lines along both axes.
  if (scene.plateValid && scene.axisLabels) {
    const { major, extent, colour } = scene.axisLabels;
    const count = Math.floor(extent / major);
    ctx.save();
    ctx.font = `700 ${11 * u}px "Nunito", system-ui, sans-serif`;
    ctx.fillStyle = `rgba(${colour[0]},${colour[1]},${colour[2]},0.95)`;
    ctx.shadowColor = "rgba(0,0,0,0.8)";
    ctx.shadowBlur = 3 * u;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    let lastX: Xy | null = null;
    let lastY: Xy | null = null;
    for (let k = -count; k <= count; k++) {
      if (k === 0) continue;
      const v = k * major;
      const px = scene.toScreen({ x: v, y: 0 });
      if (px && (lastX === null || Math.hypot(px.x - lastX.x, px.y - lastX.y) > 46 * u)) {
        ctx.fillText(formatSpacing(Math.abs(v)).replace(" ", " "), px.x, px.y + 4 * u);
        lastX = px;
      }
      const py = scene.toScreen({ x: 0, y: v });
      if (py && (lastY === null || Math.hypot(py.x - lastY.x, py.y - lastY.y) > 30 * u)) {
        ctx.textAlign = "left";
        ctx.fillText(formatSpacing(Math.abs(v)).replace(" ", " "), py.x + 5 * u, py.y - 6 * u);
        ctx.textAlign = "center";
        lastY = py;
      }
    }
    const o = scene.toScreen({ x: 0, y: 0 });
    if (o) {
      ctx.beginPath();
      ctx.arc(o.x, o.y, 4 * u, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawMeasurementsAndBlobs(ctx, scene);
  if (scene.ruler) drawRuler(ctx, scene, scene.ruler);

  // Inside the loupe: the measurements magnified as well.
  if (scene.loupe) {
    const l = scene.loupe;
    ctx.save();
    ctx.beginPath();
    ctx.arc(l.centre.x, l.centre.y, l.radius - 2 * u, 0, Math.PI * 2);
    ctx.clip();
    const map = (p: Xy) => {
      const s = scene.toScreen(p);
      return s === null ? null : { x: l.centre.x + (s.x - l.source.x) * l.magnification, y: l.centre.y + (s.y - l.source.y) * l.magnification };
    };
    for (const m of scene.measurements) {
      const pts = m.points.map(map);
      if (pts.length === 2 && pts[0] && pts[1]) {
        ctx.strokeStyle = PALETTE.distance;
        ctx.lineWidth = 2 * u;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[1].x, pts[1].y);
        ctx.stroke();
      }
      for (const p of pts) if (p) handle(ctx, p, u, PALETTE.distance, false, scene.time);
    }
    if (scene.ruler) {
      const r = scene.ruler;
      const zoom = (p: Xy) => ({ x: l.centre.x + (p.x - l.source.x) * l.magnification, y: l.centre.y + (p.y - l.source.y) * l.magnification });
      const a = zoom(r.a);
      const b = zoom(r.b);
      ctx.save();
      ctx.lineCap = "round";
      ctx.strokeStyle = PALETTE.ruler;
      ctx.lineWidth = 1.6 * u;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      // Fine crosshairs: the magnified marker would hide what it points at.
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.2 * u;
      for (const p of [a, b]) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 10 * u, 0, Math.PI * 2);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          ctx.moveTo(p.x + dx * 3 * u, p.y + dy * 3 * u);
          ctx.lineTo(p.x + dx * 16 * u, p.y + dy * 16 * u);
        }
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // The scale bar (valid at the centre of the view).
  if (scene.scaleBar !== null && scene.plateValid && Number.isFinite(scene.scaleBar) && scene.scaleBar > 0) {
    const length = niceLength((110 * u) / scene.scaleBar);
    const px = length * scene.scaleBar;
    const x = 16 * u;
    const y = scene.height - 22 * u;
    ctx.save();
    ctx.fillStyle = "rgba(18,24,28,0.7)";
    roundedRect(ctx, x - 8 * u, y - 24 * u, px + 16 * u, 34 * u, 10 * u);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillRect(x, y - 2 * u, px, 4 * u);
    ctx.fillRect(x, y - 8 * u, 2 * u, 12 * u);
    ctx.fillRect(x + px - 2 * u, y - 8 * u, 2 * u, 12 * u);
    ctx.font = `700 ${12 * u}px "Nunito", system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(formatSpacing(length), x + px / 2, y - 10 * u);
    ctx.restore();
  }

  // The crosshair with the plate coordinates under it.
  if (scene.crosshair) {
    const { at, plate } = scene.crosshair;
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 3 * u;
    ctx.lineWidth = 1.5 * u;
    ctx.beginPath();
    ctx.arc(at.x, at.y, 14 * u, 0, Math.PI * 2);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      ctx.moveTo(at.x + dx * 6 * u, at.y + dy * 6 * u);
      ctx.lineTo(at.x + dx * 22 * u, at.y + dy * 22 * u);
    }
    ctx.stroke();
    if (plate) {
      ctx.font = `600 ${11 * u}px "Nunito", system-ui, sans-serif`;
      ctx.fillStyle = "#fff";
      ctx.fillText(`x ${plate.x.toFixed(1)}  y ${plate.y.toFixed(1)} mm`, at.x + 20 * u, at.y + 30 * u);
    }
    ctx.restore();
  }

  // Sparkles: little stars bursting out when a measurement is finished.
  for (const s of scene.sparkles) {
    const k = s.age / s.life;
    if (k >= 1) continue;
    const alpha = (1 - k) ** 1.5;
    const r = s.size * u * (0.6 + 0.6 * Math.sin(k * Math.PI));
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.age * 6);
    ctx.fillStyle = `hsla(${s.hue}, 100%, 70%, ${alpha})`;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 === 0 ? r : r * 0.42;
      const t = (i / 10) * Math.PI * 2;
      if (i === 0) ctx.moveTo(Math.cos(t) * rr, Math.sin(t) * rr);
      else ctx.lineTo(Math.cos(t) * rr, Math.sin(t) * rr);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

/** Advance sparkles by dt seconds; returns the live ones. */
export function stepSparkles(sparkles: Sparkle[], dt: number): Sparkle[] {
  for (const s of sparkles) {
    s.age += dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.vy += 260 * dt;
    s.vx *= 1 - 1.5 * dt;
  }
  return sparkles.filter((s) => s.age < s.life);
}

export function burst(at: Xy, unit: number, count = 22): Sparkle[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2 + Math.random() * 0.4;
    const speed = (120 + Math.random() * 220) * unit;
    return { x: at.x, y: at.y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 80 * unit, age: 0, life: 0.7 + Math.random() * 0.5, hue: [45, 170, 330, 200][i % 4], size: 4 + Math.random() * 4 };
  });
}
