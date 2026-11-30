// The markers the detector reads, followed from frame to frame for the
// effects (src/rendering/picture-shader.ts): a marker keeps its age while it
// is seen, so that the reveal of its code plays once, its corners glide to
// where it was last found, and it fades out when it is lost for a while (the
// detector may miss it in a frame or two).

import { CODES } from "../markers/dictionary.ts";
import type { DetectionView, Xy } from "./scene.ts";

export interface Detected {
  readonly id: number;
  /** Image px, the marker's own TL, TR, BR, BL. */
  readonly corners: readonly Xy[];
  readonly rejected: boolean;
}

/** A marker not seen for this long starts to fade (s). */
export const GRACE_S = 0.5;
export const FADE_S = 0.35;
/** How quickly the drawn corners follow the found ones (1/s). */
const FOLLOW_RATE = 18;

interface Tracked {
  readonly id: number;
  rejected: boolean;
  corners: Xy[];
  target: Xy[];
  readonly firstSeen: number;
  lastSeen: number;
}

function centre(points: readonly Xy[]): Xy {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
}

export class DetectionTracker {
  private tracked: Tracked[] = [];

  /** The markers found in a new frame at time t (s). */
  update(found: readonly Detected[], t: number): void {
    const free = new Set(this.tracked);
    for (const marker of found) {
      if (marker.corners.length !== 4) continue;
      const corners = [...marker.corners];
      const c = centre(corners);
      const size = Math.hypot(corners[0].x - corners[2].x, corners[0].y - corners[2].y);
      // The same marker as before: the same id, near where it was.
      let match: Tracked | null = null;
      let best = Math.max(size, 30);
      for (const candidate of free) {
        if (candidate.id !== marker.id) continue;
        const was = centre(candidate.target);
        const distance = Math.hypot(was.x - c.x, was.y - c.y);
        if (distance < best) {
          best = distance;
          match = candidate;
        }
      }
      if (match !== null && t - match.lastSeen < GRACE_S + FADE_S) {
        free.delete(match);
        match.target = corners;
        match.lastSeen = t;
        match.rejected = marker.rejected;
      } else {
        if (match !== null) free.delete(match);
        this.tracked.push({ id: marker.id, rejected: marker.rejected, corners, target: corners, firstSeen: t, lastSeen: t });
      }
    }
  }

  /** Forget every marker at once (a new picture). */
  reset(): void {
    this.tracked = [];
  }

  /**
   * What to draw at time t, dt after the previous call. While holding (a still
   * picture), nothing fades: the markers stay as they were found.
   */
  views(t: number, dt: number, holding: boolean): DetectionView[] {
    if (holding) for (const m of this.tracked) m.lastSeen = Math.max(m.lastSeen, t);
    this.tracked = this.tracked.filter((m) => t - m.lastSeen < GRACE_S + FADE_S);
    const follow = 1 - Math.exp(-Math.max(0, dt) * FOLLOW_RATE);
    return this.tracked.map((m) => {
      m.corners = m.corners.map((p, i) => ({ x: p.x + (m.target[i].x - p.x) * follow, y: p.y + (m.target[i].y - p.y) * follow }));
      const unseen = t - m.lastSeen - GRACE_S;
      return {
        corners: m.corners,
        code: CODES[m.id] ?? 0,
        rejected: m.rejected,
        age: Math.max(0, t - m.firstSeen),
        fade: unseen <= 0 ? 1 : Math.max(0, 1 - unseen / FADE_S),
      };
    });
  }
}
