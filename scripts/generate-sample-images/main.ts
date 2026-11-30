// Renders the sample pictures into public/samples/ (JPEG, like a phone
// photo) with a JSON file of the true sizes next to each.
// Usage: node scripts/generate-sample-images/main.ts

import { mkdirSync, writeFileSync } from "node:fs";
import { encodeJpeg, renderScene } from "../../tests/support/virtual-camera.ts";
import { SAMPLES } from "./scenes.ts";

mkdirSync("public/samples", { recursive: true });
for (const sample of SAMPLES) {
  const started = Date.now();
  const shot = renderScene(sample.scene, sample.pose, sample.camera, sample.imaging);
  const jpeg = encodeJpeg(shot, 90);
  writeFileSync(`public/samples/${sample.name}.jpg`, jpeg);
  writeFileSync(
    `public/samples/${sample.name}.json`,
    JSON.stringify({ title: sample.title, plate: sample.scene.plate.id, synthetic: true, references: sample.references }, null, 1) + "\n",
  );
  console.log(`${sample.name}: ${shot.width} x ${shot.height}, ${(jpeg.length / 1024).toFixed(0)} KiB, ${((Date.now() - started) / 1000).toFixed(1)} s`);
}
