// A virtual camera: renders a calibration plate, lying on a table (or on
// skin), with objects of known size, as a phone camera would see it. Used by
// the tests, the synthetic experiments and to make the sample images.
//
// World coordinates: millimetres; the plate lies in the plane z = 0 with its
// centre at the origin, x to the right, y down (as printed); the camera is on
// the negative z side, looking towards +z. An object with a height h lies in
// the plane z = -h (closer to the camera).

import jpeg from "jpeg-js";
import { bitsOf } from "../../src/markers/dictionary.ts";
import type { PlateSpec, PrinterScale } from "../../src/calibration/plates.ts";

export type Rgb = readonly [number, number, number];

// region Random numbers

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(random: () => number): number {
  const u = Math.max(random(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

function hash2(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1]. */
function valueNoise(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0);
  const b = hash2(x0 + 1, y0);
  const c = hash2(x0, y0 + 1);
  const d = hash2(x0 + 1, y0 + 1);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

// endregion

// region The scene

export type Shape =
  | { readonly kind: "disc"; readonly cx: number; readonly cy: number; readonly r: number }
  | { readonly kind: "ellipse"; readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number; readonly angleDeg: number }
  | { readonly kind: "rect"; readonly cx: number; readonly cy: number; readonly w: number; readonly h: number; readonly angleDeg: number }
  | { readonly kind: "polygon"; readonly points: readonly (readonly [number, number])[] };

export interface SceneObject {
  readonly shape: Shape;
  readonly colour: Rgb;
  /** Height of the object's top above the plate, mm (it is drawn as a flat shape at that height). */
  readonly height?: number;
  /** Fuzziness of the edge in mm (a soft, blurry outline like a mole). */
  readonly softness?: number;
  /** Mottled texture strength (0..1). */
  readonly texture?: number;
}

export interface Scene {
  readonly plate: PlateSpec;
  /** How the printer scaled the plate (1 = exact). */
  readonly printerScale?: PrinterScale;
  readonly background: "table" | "skin" | "dark";
  readonly objects: readonly SceneObject[];
  /** Areas of the plate plane hidden by something (e.g. a finger), in plate mm. */
  readonly occluders?: readonly Shape[];
}

export interface CameraPose {
  /** Distance from the camera centre to the target point on the plate, mm. */
  readonly distance: number;
  /** Rotation about the plate's x axis (tilting forward), degrees. */
  readonly tiltX: number;
  /** Rotation about the plate's y axis, degrees. */
  readonly tiltY: number;
  /** Rotation about the viewing axis, degrees. */
  readonly roll: number;
  /** The point on the plate the camera looks at, mm. */
  readonly targetX?: number;
  readonly targetY?: number;
}

export interface CameraModel {
  readonly width: number;
  readonly height: number;
  /** Horizontal field of view, degrees. */
  readonly fovDeg: number;
  /** Radial distortion (negative: barrel). */
  readonly k1?: number;
}

export interface Imaging {
  /** Gaussian blur (defocus), sigma in pixels. */
  readonly blur?: number;
  /** Sensor noise, standard deviation in grey levels. */
  readonly noise?: number;
  /** Uneven light: 0 = even. */
  readonly unevenLight?: number;
  /** Samples per pixel along each axis. */
  readonly supersample?: number;
  readonly seed?: number;
}

const PAPER: Rgb = [246, 244, 238];
const TICK: Rgb = [140, 145, 150];

function insideShape(shape: Shape, x: number, y: number): number {
  // Returns a signed distance-like value in mm (negative inside) for soft edges.
  switch (shape.kind) {
    case "disc":
      return Math.hypot(x - shape.cx, y - shape.cy) - shape.r;
    case "ellipse": {
      const t = (-shape.angleDeg * Math.PI) / 180;
      const dx = x - shape.cx;
      const dy = y - shape.cy;
      const lx = dx * Math.cos(t) - dy * Math.sin(t);
      const ly = dx * Math.sin(t) + dy * Math.cos(t);
      const k = Math.hypot(lx / shape.rx, ly / shape.ry);
      return (k - 1) * Math.min(shape.rx, shape.ry);
    }
    case "rect": {
      const t = (-shape.angleDeg * Math.PI) / 180;
      const dx = x - shape.cx;
      const dy = y - shape.cy;
      const lx = Math.abs(dx * Math.cos(t) - dy * Math.sin(t)) - shape.w / 2;
      const ly = Math.abs(dx * Math.sin(t) + dy * Math.cos(t)) - shape.h / 2;
      return Math.hypot(Math.max(lx, 0), Math.max(ly, 0)) + Math.min(Math.max(lx, ly), 0);
    }
    case "polygon": {
      const pts = shape.points;
      let inside = false;
      let best = Infinity;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i];
        const [xj, yj] = pts[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        const ex = xj - xi;
        const ey = yj - yi;
        const t = Math.max(0, Math.min(1, ((x - xi) * ex + (y - yi) * ey) / (ex * ex + ey * ey)));
        best = Math.min(best, Math.hypot(x - xi - t * ex, y - yi - t * ey));
      }
      return inside ? -best : best;
    }
  }
}

function backgroundColour(kind: Scene["background"], x: number, y: number): Rgb {
  if (kind === "dark") return [40, 42, 46];
  if (kind === "skin") {
    const n = valueNoise(x * 0.8, y * 0.8) * 0.6 + valueNoise(x * 3.1, y * 3.1) * 0.4;
    const pore = valueNoise(x * 9, y * 9) > 0.82 ? -14 : 0;
    return [218 + 18 * n + pore, 172 + 16 * n + pore, 150 + 14 * n + pore];
  }
  // Wood: stripes along x with noise.
  const grain = Math.sin(y * 0.9 + valueNoise(x * 0.05, y * 0.2) * 6) * 0.5 + 0.5;
  const n = valueNoise(x * 0.3, y * 1.5);
  return [150 + 40 * grain + 20 * n, 105 + 30 * grain + 15 * n, 70 + 20 * grain + 10 * n];
}

/** The printed plate (or what lies around it) at a physical point (mm). */
function plateColour(scene: Scene, x: number, y: number): Rgb {
  const plate = scene.plate;
  const sx = scene.printerScale?.x ?? 1;
  const sy = scene.printerScale?.y ?? 1;
  // Back to the nominal (printed) coordinates.
  const px = x / sx;
  const py = y / sy;
  const outline = plate.outline;
  if (outline.kind === "square") {
    if (Math.abs(px) > outline.half || Math.abs(py) > outline.half) return backgroundColour(scene.background, x, y);
  } else {
    const r = Math.hypot(px, py);
    if (r > outline.outerRadius || r < outline.innerRadius) return backgroundColour(scene.background, x, y);
  }
  for (const marker of plate.markers) {
    const t = (-marker.rotationDeg * Math.PI) / 180;
    const dx = px - marker.center[0];
    const dy = py - marker.center[1];
    const lx = dx * Math.cos(t) - dy * Math.sin(t);
    const ly = dx * Math.sin(t) + dy * Math.cos(t);
    const h = marker.size / 2;
    if (Math.abs(lx) < h && Math.abs(ly) < h) {
      const cell = marker.size / 6;
      const col = Math.floor((lx + h) / cell);
      const row = Math.floor((ly + h) / cell);
      if (row < 1 || row > 4 || col < 1 || col > 4) return [18, 18, 20];
      return bitsOf(marker.id)[row - 1][col - 1] ? PAPER : [18, 18, 20];
    }
  }
  // The thin outline and the scale ticks along the top and left edges of the measurement area.
  const area = plate.measurementArea;
  if (outline.kind === "square") {
    if (outline.half - Math.max(Math.abs(px), Math.abs(py)) < 0.1) return TICK;
    if (area.kind === "square") {
      const a = area.half;
      const k = Math.min(1, (2 * outline.half) / 60);
      const onEdge = (u: number, v: number) => {
        if (Math.abs(v + a) < 0.06 && Math.abs(u) <= a) return true;
        if (u < -a || u > a || v < -a) return false;
        const mmPos = u + a;
        const nearest = Math.round(mmPos);
        const len = (nearest % 10 === 0 ? 2.5 : nearest % 5 === 0 ? 1.75 : 1) * k;
        return Math.abs(mmPos - nearest) < 0.06 && v + a < len;
      };
      if (onEdge(px, py) || onEdge(py, px)) return TICK;
      if (Math.abs(Math.max(Math.abs(px), Math.abs(py)) - a) < 0.06) return TICK;
    }
  }
  return outline.kind === "ring" ? [238, 237, 233] : PAPER;
}

// endregion

// region The camera

export interface Rendered {
  readonly width: number;
  readonly height: number;
  /** RGBA. */
  readonly data: Uint8ClampedArray;
  /** Where a point of the plate plane (mm, z = -height) appears in the picture (pixels, continuous). */
  project(x: number, y: number, height?: number): { u: number; v: number };
}

type Vec3 = [number, number, number];

function rotation(pose: CameraPose): number[] {
  const rad = Math.PI / 180;
  const [a, b, c] = [pose.tiltX * rad, pose.tiltY * rad, pose.roll * rad];
  const rx = [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
  const ry = [Math.cos(b), 0, Math.sin(b), 0, 1, 0, -Math.sin(b), 0, Math.cos(b)];
  const rz = [Math.cos(c), -Math.sin(c), 0, Math.sin(c), Math.cos(c), 0, 0, 0, 1];
  const mul = (m: number[], n: number[]) => {
    const r = new Array<number>(9).fill(0);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += m[i * 3 + k] * n[k * 3 + j];
    return r;
  };
  return mul(mul(rx, ry), rz);
}

export function renderScene(scene: Scene, pose: CameraPose, camera: CameraModel, imaging: Imaging = {}): Rendered {
  const { width, height } = camera;
  const f = width / 2 / Math.tan(((camera.fovDeg / 2) * Math.PI) / 180);
  const cx = width / 2;
  const cy = height / 2;
  const k1 = camera.k1 ?? 0;
  const R = rotation(pose);
  const forward: Vec3 = [R[2], R[5], R[8]];
  const target: Vec3 = [pose.targetX ?? 0, pose.targetY ?? 0, 0];
  const C: Vec3 = [target[0] - pose.distance * forward[0], target[1] - pose.distance * forward[1], target[2] - pose.distance * forward[2]];

  const objects = [...scene.objects].sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
  const ss = imaging.supersample ?? 2;
  const random = mulberry32(imaging.seed ?? 1);
  const rgb = new Float32Array(width * height * 3);

  const shade = (u: number, v: number): Rgb => {
    // Undistort: the ideal pinhole position of this pixel.
    let xd = (u - cx) / f;
    let yd = (v - cy) / f;
    if (k1 !== 0) {
      const r2 = xd * xd + yd * yd;
      xd *= 1 + k1 * r2;
      yd *= 1 + k1 * r2;
    }
    const d: Vec3 = [R[0] * xd + R[1] * yd + R[2], R[3] * xd + R[4] * yd + R[5], R[6] * xd + R[7] * yd + R[8]];
    if (d[2] <= 1e-9) return [0, 0, 0];
    for (const object of objects) {
      const z = -(object.height ?? 0);
      const t = (z - C[2]) / d[2];
      const x = C[0] + t * d[0];
      const y = C[1] + t * d[1];
      const s = insideShape(object.shape, x, y);
      const soft = object.softness ?? 0;
      if (s < (soft > 0 ? soft : 0)) {
        let alpha = soft > 0 ? Math.min(1, Math.max(0, 0.5 - s / (2 * soft))) : 1;
        if (alpha <= 0) continue;
        const tex = object.texture ?? 0;
        const n = tex > 0 ? 1 + tex * (valueNoise(x * 4, y * 4) - 0.5) : 1;
        const t0 = (0 - C[2]) / d[2];
        const base = alpha < 1 ? plateColour(scene, C[0] + t0 * d[0], C[1] + t0 * d[1]) : ([0, 0, 0] as Rgb);
        if (alpha < 1) alpha = alpha * alpha * (3 - 2 * alpha);
        return [
          object.colour[0] * n * alpha + base[0] * (1 - alpha),
          object.colour[1] * n * alpha + base[1] * (1 - alpha),
          object.colour[2] * n * alpha + base[2] * (1 - alpha),
        ];
      }
    }
    const t = (0 - C[2]) / d[2];
    const x = C[0] + t * d[0];
    const y = C[1] + t * d[1];
    for (const occluder of scene.occluders ?? []) {
      if (insideShape(occluder, x, y) < 0) return [205, 150, 125];
    }
    return plateColour(scene, x, y);
  };

  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let a = 0; a < ss; a++) {
        for (let c = 0; c < ss; c++) {
          const s = shade(i + (c + 0.5) / ss, j + (a + 0.5) / ss);
          r += s[0];
          g += s[1];
          b += s[2];
        }
      }
      const k = (j * width + i) * 3;
      const n = ss * ss;
      rgb[k] = r / n;
      rgb[k + 1] = g / n;
      rgb[k + 2] = b / n;
    }
  }

  const blurred = imaging.blur ? gaussianBlur(rgb, width, height, imaging.blur) : rgb;
  const out = new Uint8ClampedArray(width * height * 4);
  const uneven = imaging.unevenLight ?? 0;
  const noise = imaging.noise ?? 0;
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const k = j * width + i;
      const nx = i / width - 0.5;
      const ny = j / height - 0.5;
      const light = 1 - uneven * (0.6 * (nx + 0.3 * ny) + 0.8 * (nx * nx + ny * ny));
      for (let ch = 0; ch < 3; ch++) {
        const value = blurred[k * 3 + ch] * light + (noise > 0 ? noise * gaussian(random) : 0);
        out[k * 4 + ch] = value;
      }
      out[k * 4 + 3] = 255;
    }
  }

  const project = (x: number, y: number, h = 0) => {
    const p: Vec3 = [x - C[0], y - C[1], -h - C[2]];
    // R^T p
    const X = R[0] * p[0] + R[3] * p[1] + R[6] * p[2];
    const Y = R[1] * p[0] + R[4] * p[1] + R[7] * p[2];
    const Z = R[2] * p[0] + R[5] * p[1] + R[8] * p[2];
    let xu = X / Z;
    let yu = Y / Z;
    if (k1 !== 0) {
      // Invert xu = xd (1 + k1 |xd|^2) by fixed-point iteration.
      let xd = xu;
      let yd = yu;
      for (let it = 0; it < 20; it++) {
        const r2 = xd * xd + yd * yd;
        xd = xu / (1 + k1 * r2);
        yd = yu / (1 + k1 * r2);
      }
      xu = xd;
      yu = yd;
    }
    return { u: cx + f * xu, v: cy + f * yu };
  };
  return { width, height, data: out, project };
}

function gaussianBlur(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel: number[] = [];
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel.push(v);
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let s = 0;
        for (let k = -radius; k <= radius; k++) {
          const xx = Math.min(width - 1, Math.max(0, x + k));
          s += src[(y * width + xx) * 3 + ch] * kernel[k + radius];
        }
        tmp[(y * width + x) * 3 + ch] = s;
      }
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let s = 0;
        for (let k = -radius; k <= radius; k++) {
          const yy = Math.min(height - 1, Math.max(0, y + k));
          s += tmp[(yy * width + x) * 3 + ch] * kernel[k + radius];
        }
        out[(y * width + x) * 3 + ch] = s;
      }
    }
  }
  return out;
}

export function encodeJpeg(image: { width: number; height: number; data: Uint8ClampedArray | Uint8Array }, quality = 90): Uint8Array {
  return new Uint8Array(jpeg.encode({ width: image.width, height: image.height, data: Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength) }, quality).data);
}

export function decodeJpeg(bytes: Uint8Array): { width: number; height: number; data: Uint8ClampedArray } {
  const decoded = jpeg.decode(Buffer.from(bytes), { useTArray: true, formatAsRGBA: true });
  return { width: decoded.width, height: decoded.height, data: new Uint8ClampedArray(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength) };
}

// endregion
