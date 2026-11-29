// Generates the calibration plates:
//
//   assets/calibration-plates/plates.json   the geometry (used by the app)
//   public/plates/micrometerio-<id>.pdf     one A4 page per plate
//   public/plates/micrometerio-all-plates.pdf
//
// Usage: node scripts/generate-calibration-plates/main.ts [--check]
// With --check nothing is written; the exit code says whether the files are up to date.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { buildConfig } from "./layout.ts";
import { renderPlatePdfs } from "./draw.ts";
import type { PlatesConfig } from "../../src/calibration/plates.ts";

const check = process.argv.includes("--check");
const configText = JSON.stringify(buildConfig(), null, 1) + "\n";
const config = JSON.parse(configText) as PlatesConfig;
const files: [string, string | Uint8Array][] = [["assets/calibration-plates/plates.json", configText]];
for (const [name, bytes] of renderPlatePdfs(config)) files.push([`public/plates/${name}`, bytes]);

let stale = 0;
for (const [path, content] of files) {
  let current: Buffer | null = null;
  try {
    current = readFileSync(path);
  } catch {
    current = null;
  }
  const next = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
  if (current !== null && current.equals(next)) continue;
  stale++;
  if (check) {
    console.error(`Out of date: ${path}`);
  } else {
    mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    writeFileSync(path, next);
    console.log(`Wrote ${path}`);
  }
}
if (check && stale > 0) {
  console.error("Run `npm run plates`.");
  process.exit(1);
}
if (!check && stale === 0) console.log("Everything is up to date.");
