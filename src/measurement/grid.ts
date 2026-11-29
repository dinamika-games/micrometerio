// The virtual measurement grid: the spacings children can choose, which
// lines are major, and which spacing is the finest that can be told apart
// both in the captured picture (optical sampling) and on the screen.

/** Selectable spacings in millimetres (no nanometres). */
export const GRID_SPACINGS = [10, 5, 1, 0.5, 0.2, 0.1, 0.05, 0.01] as const;
export type GridSpacing = (typeof GRID_SPACINGS)[number];

/** Grid cells smaller than this many pixels of the *camera picture* cannot be told apart: they are not drawn. */
export const MIN_OPTICAL_PIXELS_PER_CELL = 3;
/** Cells smaller than this many *screen* pixels are too dense to look at. */
export const MIN_SCREEN_PIXELS_PER_CELL = 7;

/** Every how many minor lines a major line is drawn (10 for 1 mm, 5 for 0.5 mm...). */
export function majorEvery(spacing: number): number {
  const leading = Math.round(spacing / 10 ** Math.floor(Math.log10(spacing) + 1e-9));
  return leading === 5 ? 2 : leading === 2 ? 5 : 10;
}

export function majorSpacing(spacing: number): number {
  return spacing * majorEvery(spacing);
}

/** Whether a spacing can be shown meaningfully. */
export function isResolvable(spacing: number, opticalPixelsPerMm: number, screenPixelsPerMm: number): boolean {
  return spacing * opticalPixelsPerMm >= MIN_OPTICAL_PIXELS_PER_CELL && spacing * screenPixelsPerMm >= MIN_SCREEN_PIXELS_PER_CELL;
}

/** The finest selectable spacing that can be shown, or the coarsest one if none can. */
export function autoSpacing(opticalPixelsPerMm: number, screenPixelsPerMm: number): GridSpacing {
  let best: GridSpacing = GRID_SPACINGS[0];
  for (const spacing of GRID_SPACINGS) {
    if (isResolvable(spacing, opticalPixelsPerMm, screenPixelsPerMm)) best = spacing;
  }
  return best;
}

/** The finest spacing the picture itself can support (independent of zoom). */
export function opticalLimit(opticalPixelsPerMm: number): GridSpacing {
  let best: GridSpacing = GRID_SPACINGS[0];
  for (const spacing of GRID_SPACINGS) if (spacing * opticalPixelsPerMm >= MIN_OPTICAL_PIXELS_PER_CELL) best = spacing;
  return best;
}
