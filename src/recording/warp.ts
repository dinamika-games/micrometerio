// Resampling one recorded frame into the picture of the reference frame, so
// that the frames of a recording lie on top of each other on the plate's
// plane. The mapping comes from the two plate homographies:
//   reference px -> plate mm -> frame px  =  H_frame · H_reference⁻¹.
// Catmull-Rom (bicubic) interpolation: it keeps the edges sharper than
// bilinear, which matters because every frame but the reference is resampled.

import type { Mat3 } from "../geometry/homography.ts";
import type { RgbaImage } from "../markers/image.ts";

function catmullRom(t: number, w: Float64Array): void {
  const t2 = t * t;
  const t3 = t2 * t;
  w[0] = 0.5 * (-t3 + 2 * t2 - t);
  w[1] = 0.5 * (3 * t3 - 5 * t2 + 2);
  w[2] = 0.5 * (-3 * t3 + 4 * t2 + t);
  w[3] = 0.5 * (t3 - t2);
}

/**
 * The picture `source` as seen from the reference: for every pixel p of a
 * `width` x `height` picture, `source` sampled at `referenceToSource(p)`.
 * Pixels whose sample falls outside `source` get alpha 0 (no data).
 */
export function warpToReference(source: RgbaImage, referenceToSource: Mat3, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const src = source.data;
  const sw = source.width;
  const sh = source.height;
  const stride = sw * 4;
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = referenceToSource;
  const wx = new Float64Array(4);
  const wy = new Float64Array(4);
  // Pixel centres: pixel (x, y) covers [x, x + 1); its centre is x + 0.5.
  for (let y = 0; y < height; y++) {
    const py = y + 0.5;
    let X = h0 * 0.5 + h1 * py + h2;
    let Y = h3 * 0.5 + h4 * py + h5;
    let W = h6 * 0.5 + h7 * py + h8;
    let o = y * width * 4;
    for (let x = 0; x < width; x++, X += h0, Y += h3, W += h6, o += 4) {
      const u = X / W - 0.5;
      const v = Y / W - 0.5;
      // Four source pixels are needed on each axis: [iu - 1, iu + 2].
      if (!(u >= 1 && v >= 1 && u < sw - 2 && v < sh - 2)) continue;
      const iu = Math.floor(u);
      const iv = Math.floor(v);
      catmullRom(u - iu, wx);
      catmullRom(v - iv, wy);
      let r = 0;
      let g = 0;
      let b = 0;
      let row = (iv - 1) * stride + (iu - 1) * 4;
      for (let j = 0; j < 4; j++, row += stride) {
        const k = wy[j];
        const r0 = src[row] * wx[0] + src[row + 4] * wx[1] + src[row + 8] * wx[2] + src[row + 12] * wx[3];
        const g0 = src[row + 1] * wx[0] + src[row + 5] * wx[1] + src[row + 9] * wx[2] + src[row + 13] * wx[3];
        const b0 = src[row + 2] * wx[0] + src[row + 6] * wx[1] + src[row + 10] * wx[2] + src[row + 14] * wx[3];
        r += k * r0;
        g += k * g0;
        b += k * b0;
      }
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }
  return out;
}
