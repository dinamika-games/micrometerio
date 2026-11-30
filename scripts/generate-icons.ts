// Renders the PNG app icons (public/icons/icon-192.png, icon-512.png) from
// the same shapes as public/icons/icon.svg, with a tiny PNG encoder.
// Usage: node scripts/generate-icons.ts

import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const png = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    png.set(p, o);
    o += p.length;
  }
  return png;
}

type Rgb = [number, number, number];
const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const ex = bx - ax, ey = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / (ex * ex + ey * ey)));
  return Math.hypot(px - ax - t * ex, py - ay - t * ey);
}

function renderIcon(size: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const s = 512 / size;
  const ss = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let acc: [number, number, number, number] = [0, 0, 0, 0];
      for (let a = 0; a < ss; a++) {
        for (let b = 0; b < ss; b++) {
          const X = (x + (b + 0.5) / ss) * s;
          const Y = (y + (a + 0.5) / ss) * s;
          // Rounded square background.
          const qx = Math.max(Math.abs(X - 256) - (256 - 112), 0);
          const qy = Math.max(Math.abs(Y - 256) - (256 - 112), 0);
          if (Math.hypot(qx, qy) > 112) continue;
          let c: Rgb = hex("#14302f");
          if (segmentDistance(X, Y, 312, 312, 420, 420) < 29) c = hex("#ffd23f");
          const r = Math.hypot(X - 220, Y - 220);
          if (r < 128 + 17) c = hex("#ffd23f");
          if (r < 128 - 17) {
            c = hex("#e9fff8");
            const ticks: [number, number, number, number][] = [[150, 220, 290, 220], [170, 190, 170, 250], [200, 205, 200, 235], [230, 190, 230, 250], [260, 205, 260, 235]];
            if (ticks.some(([ax, ay, bx, by]) => segmentDistance(X, Y, ax, ay, bx, by) < 8)) c = hex("#0f766e");
          }
          acc = [acc[0] + c[0], acc[1] + c[1], acc[2] + c[2], acc[3] + 255];
        }
      }
      const n = ss * ss;
      const alpha = acc[3] / n;
      const k = (y * size + x) * 4;
      const cover = acc[3] / 255;
      out[k] = cover > 0 ? acc[0] / cover : 0;
      out[k + 1] = cover > 0 ? acc[1] / cover : 0;
      out[k + 2] = cover > 0 ? acc[2] / cover : 0;
      out[k + 3] = alpha;
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const size of [192, 512]) {
    writeFileSync(`public/icons/icon-${size}.png`, encodePng(size, size, renderIcon(size)));
    console.log(`Wrote public/icons/icon-${size}.png`);
  }
}
