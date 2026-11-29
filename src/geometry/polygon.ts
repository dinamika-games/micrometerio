// Convex hulls, areas and Feret (caliper) diameters of point sets.

import type { Xy } from "./homography.ts";

export function cross(o: Xy, a: Xy, b: Xy): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** The convex hull (Andrew's monotone chain), counterclockwise in a y-up frame, without collinear points. */
export function convexHull<P extends Xy>(points: readonly P[]): P[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const lower: P[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: P[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** The area of a simple polygon (absolute value of the shoelace formula). */
export function polygonArea(points: readonly Xy[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

export function polygonPerimeter(points: readonly Xy[], closed = true): number {
  let s = 0;
  const n = closed ? points.length : points.length - 1;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return s;
}

export interface Segment {
  readonly a: Xy;
  readonly b: Xy;
  readonly length: number;
}

/** The longest distance between two points of a convex hull (maximum Feret diameter). */
export function maxFeret(hull: readonly Xy[]): Segment | null {
  if (hull.length < 2) return null;
  let best: Segment = { a: hull[0], b: hull[0], length: 0 };
  for (let i = 0; i < hull.length; i++) {
    for (let j = i + 1; j < hull.length; j++) {
      const length = Math.hypot(hull[j].x - hull[i].x, hull[j].y - hull[i].y);
      if (length > best.length) best = { a: hull[i], b: hull[j], length };
    }
  }
  return best;
}

/**
 * The smallest caliper width of a convex hull (minimum Feret diameter): over
 * every edge, the farthest point from its line. The segment runs from that
 * point perpendicular onto the edge's line.
 */
export function minFeret(hull: readonly Xy[]): Segment | null {
  if (hull.length < 3) return null;
  let best: Segment | null = null;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i];
    const q = hull[(i + 1) % hull.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (len < 1e-12) continue;
    const nx = -(q.y - p.y) / len;
    const ny = (q.x - p.x) / len;
    let far = hull[0];
    let farDistance = -1;
    for (const r of hull) {
      const d = Math.abs((r.x - p.x) * nx + (r.y - p.y) * ny);
      if (d > farDistance) {
        farDistance = d;
        far = r;
      }
    }
    if (best === null || farDistance < best.length) {
      const signed = (far.x - p.x) * nx + (far.y - p.y) * ny;
      best = { a: far, b: { x: far.x - signed * nx, y: far.y - signed * ny }, length: farDistance };
    }
  }
  return best;
}

/** The chord of a convex polygon along the line through `point` in direction `dir` (unit), or null. */
export function chord(hull: readonly Xy[], point: Xy, dir: Xy): Segment | null {
  let tMin = Infinity;
  let tMax = -Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const den = dir.x * ey - dir.y * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((a.x - point.x) * ey - (a.y - point.y) * ex) / den;
    const s = ((a.x - point.x) * dir.y - (a.y - point.y) * dir.x) / den;
    if (s >= -1e-9 && s <= 1 + 1e-9) {
      tMin = Math.min(tMin, t);
      tMax = Math.max(tMax, t);
    }
  }
  if (!(tMax > tMin)) return null;
  const a = { x: point.x + tMin * dir.x, y: point.y + tMin * dir.y };
  const b = { x: point.x + tMax * dir.x, y: point.y + tMax * dir.y };
  return { a, b, length: tMax - tMin };
}

/** The longest chord perpendicular to `axis` (the widest place across the object). */
export function widestAcross(hull: readonly Xy[], axis: Segment, samples = 64): Segment | null {
  const len = axis.length;
  if (len < 1e-12 || hull.length < 3) return null;
  const ux = (axis.b.x - axis.a.x) / len;
  const uy = (axis.b.y - axis.a.y) / len;
  const normal = { x: -uy, y: ux };
  let best: Segment | null = null;
  for (let k = 1; k < samples; k++) {
    const t = (len * k) / samples;
    const c = chord(hull, { x: axis.a.x + t * ux, y: axis.a.y + t * uy }, normal);
    if (c !== null && (best === null || c.length > best.length)) best = c;
  }
  return best;
}
