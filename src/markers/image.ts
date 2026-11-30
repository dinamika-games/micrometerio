// Grey images and sampling between pixels.

export interface GreyImage {
  readonly width: number;
  readonly height: number;
  /** One byte per pixel, row by row. */
  readonly data: Uint8Array;
}

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  /** RGBA, four bytes per pixel, as in ImageData. */
  readonly data: Uint8Array | Uint8ClampedArray;
}

/** Luma (Rec. 601) of an RGBA image. */
export function toGrey(image: RgbaImage): GreyImage {
  const n = image.width * image.height;
  const out = new Uint8Array(n);
  const d = image.data;
  for (let i = 0, j = 0; i < n; i++, j += 4) out[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return { width: image.width, height: image.height, data: out };
}

/** Shrink by an area average so that the width is at most `maxWidth`. Returns the image and the factor (small = full / factor). */
export function downsample(image: GreyImage, maxWidth: number): { image: GreyImage; factor: number } {
  if (image.width <= maxWidth) return { image, factor: 1 };
  const factor = image.width / maxWidth;
  const w = Math.max(1, Math.floor(image.width / factor));
  const h = Math.max(1, Math.floor(image.height / factor));
  const out = new Uint8Array(w * h);
  const sums = new Float64Array(w);
  const counts = new Float64Array(w);
  const xMap = new Int32Array(image.width);
  for (let x = 0; x < image.width; x++) xMap[x] = Math.min(w - 1, Math.floor(x / factor));
  let row = 0;
  for (let y = 0; y < image.height; y++) {
    const target = Math.min(h - 1, Math.floor(y / factor));
    if (target !== row) {
      for (let x = 0; x < w; x++) out[row * w + x] = counts[x] > 0 ? Math.round(sums[x] / counts[x]) : 0;
      sums.fill(0);
      counts.fill(0);
      row = target;
    }
    const base = y * image.width;
    for (let x = 0; x < image.width; x++) {
      sums[xMap[x]] += image.data[base + x];
      counts[xMap[x]]++;
    }
  }
  for (let x = 0; x < w; x++) out[row * w + x] = counts[x] > 0 ? Math.round(sums[x] / counts[x]) : 0;
  return { image: { width: w, height: h, data: out }, factor: image.width / w };
}

/**
 * The grey value at a point (bilinear). Coordinates are continuous: the
 * centre of pixel (i, j) is at (i + 0.5, j + 0.5).
 */
export function sampleGrey(image: GreyImage, u: number, v: number): number {
  const x = u - 0.5;
  const y = v - 0.5;
  const x0 = Math.max(0, Math.min(image.width - 2, Math.floor(x)));
  const y0 = Math.max(0, Math.min(image.height - 2, Math.floor(y)));
  const fx = Math.max(0, Math.min(1, x - x0));
  const fy = Math.max(0, Math.min(1, y - y0));
  const i = y0 * image.width + x0;
  const d = image.data;
  return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + image.width] * (1 - fx) + d[i + image.width + 1] * fx) * fy;
}
