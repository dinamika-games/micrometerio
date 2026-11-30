// Renders a short MJPEG video of the Standard plate with seeds, moving a
// little as if held by hand, for Chrome's fake camera in the end-to-end tests
// (--use-file-for-fake-video-capture). Usage: node scripts/make-fake-camera.ts [out]

import { mkdirSync, writeFileSync } from "node:fs";
import { encodeJpeg, renderScene } from "../tests/support/virtual-camera.ts";
import { SAMPLES } from "./generate-sample-images/scenes.ts";

const out = process.argv[2] ?? "build/fake-camera.mjpeg";
mkdirSync(out.slice(0, out.lastIndexOf("/")) || ".", { recursive: true });
const sample = SAMPLES[0];
const frames: Uint8Array[] = [];
const count = 12;
for (let i = 0; i < count; i++) {
  const t = (i / count) * Math.PI * 2;
  const shot = renderScene(
    sample.scene,
    { distance: 150 + 4 * Math.sin(t), tiltX: 10 + 2 * Math.sin(t), tiltY: -6 + 2 * Math.cos(t), roll: 5 + 1.5 * Math.sin(2 * t) },
    { width: 1280, height: 720, fovDeg: 66 },
    { blur: 0.8, noise: 2, unevenLight: 0.3, supersample: 1, seed: i },
  );
  frames.push(encodeJpeg(shot, 85));
}
const total = frames.reduce((s, f) => s + f.length, 0);
const video = new Uint8Array(total);
let offset = 0;
for (const f of frames) {
  video.set(f, offset);
  offset += f.length;
}
writeFileSync(out, video);
console.log(`Wrote ${out}: ${count} frames, ${(total / 1024).toFixed(0)} KiB`);
