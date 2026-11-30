// The picture layer with Canvas 2D: where WebGPU is not available, and to
// export annotated pictures at full resolution. It draws the same things as
// the WebGPU shader, with lines instead of per-pixel work: grid lines are
// mapped through the homography (a straight line on the plate is a straight
// line in the picture), and the rectified view is drawn as a mesh of small
// affine triangles.

import { applyMat3, fitHomographyDlt } from "../geometry/homography.ts";
import { platePoint } from "../geometry/types.ts";
import { MIN_OPTICAL_PIXELS_PER_CELL } from "../measurement/grid.ts";
import { toScreen, type PictureRenderer, type RenderScene, type Xy } from "./scene.ts";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Plate mm -> device px for this scene (null if behind the camera). */
export function plateToScreen(scene: RenderScene, p: Xy): Xy | null {
  if (scene.mode === "flat") return toScreen(scene.view, p);
  if (scene.mapping === null) return null;
  const h = scene.mapping.plateToImage;
  const w = h[6] * p.x + h[7] * p.y + h[8];
  if (w <= 0) return null;
  return toScreen(scene.view, applyMat3(h, p.x, p.y));
}

function plateExtent(scene: RenderScene): number {
  const plate = scene.plate;
  if (plate === null) return 0;
  const s = (scene.printerScale.x + scene.printerScale.y) / 2;
  return (plate.outline.kind === "ring" ? plate.outline.outerRadius : plate.outline.half) * s;
}

function drawImageWarped(ctx: Ctx, scene: RenderScene): void {
  const source = scene.source;
  if (source === null) return;
  if (scene.mode === "image") {
    ctx.setTransform(scene.view.scale, 0, 0, scene.view.scale, scene.view.offsetX, scene.view.offsetY);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source.element, 0, 0, source.width, source.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return;
  }
  if (scene.mapping === null) return;
  // The rectified view: a mesh of triangles, each drawn with its own affine transform.
  const extent = plateExtent(scene) * 1.3;
  const n = 24;
  const step = (2 * extent) / n;
  const h = scene.mapping.plateToImage;
  const vertex = (i: number, j: number) => {
    const x = -extent + i * step;
    const y = -extent + j * step;
    return { plate: { x, y }, image: applyMat3(h, x, y), screen: toScreen(scene.view, { x, y }) };
  };
  const grid: ReturnType<typeof vertex>[][] = [];
  for (let j = 0; j <= n; j++) {
    const row = [];
    for (let i = 0; i <= n; i++) row.push(vertex(i, j));
    grid.push(row);
  }
  const triangle = (a: ReturnType<typeof vertex>, b: ReturnType<typeof vertex>, c: ReturnType<typeof vertex>) => {
    const [s0, s1, s2] = [a.image, b.image, c.image];
    const [d0, d1, d2] = [a.screen, b.screen, c.screen];
    const den = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
    if (Math.abs(den) < 1e-9) return;
    // The affine map taking the source triangle onto the destination one.
    const m11 = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / den;
    const m12 = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / den;
    const m21 = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / den;
    const m22 = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / den;
    const dx = d0.x - m11 * s0.x - m12 * s0.y;
    const dy = d0.y - m21 * s0.x - m22 * s0.y;
    // Grow the clip by half a pixel so that the triangles leave no seams.
    const cx = (d0.x + d1.x + d2.x) / 3;
    const cy = (d0.y + d1.y + d2.y) / 3;
    const grow = (p: Xy) => {
      const l = Math.hypot(p.x - cx, p.y - cy) || 1;
      return { x: p.x + ((p.x - cx) / l) * 0.6, y: p.y + ((p.y - cy) / l) * 0.6 };
    };
    ctx.save();
    ctx.beginPath();
    const [g0, g1, g2] = [grow(d0), grow(d1), grow(d2)];
    ctx.moveTo(g0.x, g0.y);
    ctx.lineTo(g1.x, g1.y);
    ctx.lineTo(g2.x, g2.y);
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(m11, m21, m12, m22, dx, dy);
    ctx.drawImage(source.element, 0, 0, source.width, source.height);
    ctx.restore();
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      triangle(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1]);
      triangle(grid[j][i], grid[j + 1][i + 1], grid[j + 1][i]);
    }
  }
}

/** Grid, markers and ripple: shared by the live fallback and the export. */
export function drawPlateDecorations(ctx: Ctx, scene: RenderScene, lineScale: number): void {
  if (scene.mapping === null || scene.plate === null) return;
  const extent = plateExtent(scene);
  const centre = platePoint(0, 0);
  const opticalPxPerMm = scene.mapping.pixelsPerMillimetreAt(centre);
  const screenPxPerMm = scene.mode === "flat" ? scene.view.scale : opticalPxPerMm * scene.view.scale;
  const [r, g, b] = scene.grid.colour;
  const reach = extent;

  if (scene.grid.visible) {
    // Only on the plate: clip to its outline.
    ctx.save();
    ctx.beginPath();
    const ring = scene.plate.outline.kind === "ring";
    for (let k = 0; k <= 96; k++) {
      const t = (k / 96) * Math.PI * 2;
      let p: Xy;
      if (ring) p = { x: extent * Math.cos(t), y: extent * Math.sin(t) };
      else {
        // Around the square, as 96 points (k / 24 sides).
        const side = Math.floor(k / 24) % 4;
        const f = (k % 24) / 24;
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        const [ax, ay] = corners[side];
        const [bx, by] = corners[(side + 1) % 4];
        p = { x: extent * (ax + (bx - ax) * f), y: extent * (ay + (by - ay) * f) };
      }
      const q = plateToScreen(scene, p);
      if (!q) continue;
      if (k === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    }
    ctx.closePath();
    ctx.clip();
    const levels: [number, number, number][] = [
      [scene.grid.minor, 0.55, 1],
      [scene.grid.major, 1, 1.7],
    ];
    for (const [spacing, strength, width] of levels) {
      const fade =
        smoothstep(5 * lineScale, 14 * lineScale, spacing * screenPxPerMm) * smoothstep(MIN_OPTICAL_PIXELS_PER_CELL - 1, MIN_OPTICAL_PIXELS_PER_CELL + 1, spacing * opticalPxPerMm);
      const count = Math.floor(reach / spacing);
      if (fade <= 0.01 || count > 600) continue;
      ctx.strokeStyle = `rgba(${r},${g},${b},${(scene.grid.opacity * strength * fade).toFixed(3)})`;
      ctx.lineWidth = 1.1 * width * lineScale;
      ctx.beginPath();
      for (let k = -count; k <= count; k++) {
        const v = k * spacing;
        for (const [a, c] of [
          [{ x: v, y: -reach }, { x: v, y: reach }],
          [{ x: -reach, y: v }, { x: reach, y: v }],
        ]) {
          const p = plateToScreen(scene, a);
          const q = plateToScreen(scene, c);
          if (p === null || q === null) continue;
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x, q.y);
        }
      }
      ctx.stroke();
    }
    // The axes through the origin.
    ctx.strokeStyle = `rgba(${r},${g},${b},${(scene.grid.opacity * 0.9).toFixed(3)})`;
    ctx.lineWidth = 2.2 * lineScale;
    ctx.beginPath();
    for (const [a, c] of [
      [{ x: 0, y: -reach }, { x: 0, y: reach }],
      [{ x: -reach, y: 0 }, { x: reach, y: 0 }],
    ]) {
      const p = plateToScreen(scene, a);
      const q = plateToScreen(scene, c);
      if (p && q) {
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // The plate's markers that are not read (the ones read are drawn as detections).
  for (const view of scene.markers) {
    if (view.state === "seen") continue;
    const corners = view.marker.corners.map(([x, y]) => plateToScreen(scene, { x: x * scene.printerScale.x, y: y * scene.printerScale.y }));
    if (corners.some((c) => c === null)) continue;
    const pts = corners as Xy[];
    const cx = pts.reduce((a, p) => a + p.x, 0) / 4;
    const cy = pts.reduce((a, p) => a + p.y, 0) / 4;
    const grow = 1.08;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = cx + (p.x - cx) * grow;
      const y = cy + (p.y - cy) * grow;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.lineWidth = 2.5 * lineScale;
    ctx.setLineDash([6 * lineScale, 5 * lineScale]);
    ctx.strokeStyle = view.state === "missing" ? `rgba(255,140,64,${0.55 + 0.45 * Math.sin(scene.time * 4)})` : "rgba(255,77,90,0.9)";
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // The ripple when the plate is found.
  if (scene.lockAge < 1.6) {
    const radius = scene.lockAge * extent * 1.8;
    const alpha = 0.55 * (1 - smoothstep(0.6, 1.6, scene.lockAge));
    ctx.beginPath();
    for (let k = 0; k <= 72; k++) {
      const t = (k / 72) * Math.PI * 2;
      const p = plateToScreen(scene, { x: radius * Math.cos(t), y: radius * Math.sin(t) });
      if (p === null) continue;
      if (k === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.strokeStyle = `rgba(140,255,230,${alpha})`;
    ctx.lineWidth = 4 * lineScale;
    ctx.stroke();
  }
}

/** Image px -> device px for this scene (null where it cannot be shown). */
function imageToScreen(scene: RenderScene, p: Xy): Xy | null {
  if (scene.mode === "image") return toScreen(scene.view, p);
  if (scene.mapping === null) return null;
  const h = scene.mapping.imageToPlate;
  if (h[6] * p.x + h[7] * p.y + h[8] <= 0) return null;
  return toScreen(scene.view, applyMat3(h, p.x, p.y));
}

/** The markers as read: a simpler take on the shader's effect (outline, then the code revealed cell by cell). */
function drawDetections(ctx: Ctx, scene: RenderScene, lineScale: number): void {
  for (const detection of scene.detections) {
    const toImage = fitHomographyDlt([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], detection.corners);
    if (toImage === null) continue;
    const at = (u: number, v: number) => imageToScreen(scene, applyMat3(toImage, u, v));
    const [r, g, b] = detection.rejected ? [255, 77, 90] : [51, 255, 190];
    const strength = (0.3 + 0.62 * (1 - smoothstep(0.6, 1.6, detection.age))) * detection.fade;
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const index = row * 4 + col;
        const shown = smoothstep(0.06 + index * 0.02, 0.12 + index * 0.02, detection.age);
        if (shown <= 0) continue;
        const quad = [at((col + 1) / 6, (row + 1) / 6), at((col + 2) / 6, (row + 1) / 6), at((col + 2) / 6, (row + 2) / 6), at((col + 1) / 6, (row + 2) / 6)];
        if (quad.some((q) => q === null)) continue;
        const white = ((detection.code >> (15 - index)) & 1) === 1;
        ctx.fillStyle = white ? `rgba(${r},${g},${b},${(strength * shown).toFixed(3)})` : `rgba(5,18,31,${(0.85 * strength * shown).toFixed(3)})`;
        ctx.beginPath();
        (quad as Xy[]).forEach((q, i) => (i === 0 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y)));
        ctx.closePath();
        ctx.fill();
      }
    }
    const outline = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
    if (outline.some((q) => q === null)) continue;
    ctx.beginPath();
    (outline as Xy[]).forEach((q, i) => (i === 0 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y)));
    ctx.closePath();
    ctx.strokeStyle = `rgba(${r},${g},${b},${(0.95 * detection.fade).toFixed(3)})`;
    ctx.lineWidth = 2.5 * lineScale;
    ctx.stroke();
  }
}

export class CanvasRenderer implements PictureRenderer {
  readonly kind = "canvas" as const;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scratch = document.createElement("canvas");

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
  }

  resize(width: number, height: number): void {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  render(scene: RenderScene): void {
    this.resize(scene.width, scene.height);
    const ctx = this.ctx;
    const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#0f1416";
    ctx.fillRect(0, 0, scene.width, scene.height);
    if (scene.source && (!scene.source.live || (scene.source.element as HTMLVideoElement).readyState >= 2)) drawImageWarped(ctx, scene);
    drawPlateDecorations(ctx, scene, dpr);
    drawDetections(ctx, scene, dpr);

    if (scene.searching) {
      const y = ((scene.time * 0.35) % 1) * 1.3 - 0.15;
      const gradient = ctx.createLinearGradient(0, (y - 0.06) * scene.height, 0, (y + 0.06) * scene.height);
      gradient.addColorStop(0, "rgba(64,230,204,0)");
      gradient.addColorStop(0.5, "rgba(64,230,204,0.18)");
      gradient.addColorStop(1, "rgba(64,230,204,0)");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, (y - 0.06) * scene.height, scene.width, 0.12 * scene.height);
    }
    const vignette = ctx.createRadialGradient(scene.width / 2, scene.height / 2, Math.min(scene.width, scene.height) * 0.35, scene.width / 2, scene.height / 2, Math.hypot(scene.width, scene.height) * 0.6);
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(1, "rgba(0,0,0,0.35)");
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, scene.width, scene.height);

    const loupe = scene.loupe;
    if (loupe) {
      const size = Math.ceil((2 * loupe.radius) / loupe.magnification) + 2;
      this.scratch.width = size;
      this.scratch.height = size;
      const sctx = this.scratch.getContext("2d")!;
      sctx.drawImage(this.canvas, loupe.source.x - size / 2, loupe.source.y - size / 2, size, size, 0, 0, size, size);
      ctx.save();
      ctx.beginPath();
      ctx.arc(loupe.centre.x, loupe.centre.y, loupe.radius, 0, Math.PI * 2);
      ctx.shadowColor = "rgba(0,0,0,0.5)";
      ctx.shadowBlur = 14 * dpr;
      ctx.fillStyle = "#000";
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      const drawn = size * loupe.magnification;
      ctx.drawImage(this.scratch, loupe.centre.x - drawn / 2, loupe.centre.y - drawn / 2, drawn, drawn);
      ctx.strokeStyle = "rgba(255,64,102,0.9)";
      ctx.lineWidth = 1.2 * dpr;
      ctx.beginPath();
      const gap = 7 * dpr;
      ctx.moveTo(loupe.centre.x - loupe.radius, loupe.centre.y);
      ctx.lineTo(loupe.centre.x - gap, loupe.centre.y);
      ctx.moveTo(loupe.centre.x + gap, loupe.centre.y);
      ctx.lineTo(loupe.centre.x + loupe.radius, loupe.centre.y);
      ctx.moveTo(loupe.centre.x, loupe.centre.y - loupe.radius);
      ctx.lineTo(loupe.centre.x, loupe.centre.y - gap);
      ctx.moveTo(loupe.centre.x, loupe.centre.y + gap);
      ctx.lineTo(loupe.centre.x, loupe.centre.y + loupe.radius);
      ctx.stroke();
      ctx.restore();
      ctx.beginPath();
      ctx.arc(loupe.centre.x, loupe.centre.y, loupe.radius, 0, Math.PI * 2);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 3 * dpr;
      ctx.stroke();
    }
  }
}

/** Draws the picture of a scene into any 2D context (used by the export). */
export function drawPictureForExport(ctx: Ctx, scene: RenderScene, lineScale: number): void {
  ctx.fillStyle = "#0f1416";
  ctx.fillRect(0, 0, scene.width, scene.height);
  drawImageWarped(ctx, scene);
  drawPlateDecorations(ctx, scene, lineScale);
}
