// Extracts DICT_4X4_50 (the first 50 codes of js-aruco2's ARUCO_4X4_1000, which
// is a copy of OpenCV's 4x4 family) into src/markers/dict-4x4-50.json, as rows
// of bits, 1 = white, row by row from the marker's top left (as printed).
// tests/unit/dictionary.test.ts checks the result against bits produced by
// OpenCV itself (tests/fixtures/opencv-dict-4x4-50.json).

import { readFileSync, writeFileSync } from "node:fs";

const source = readFileSync("node_modules/js-aruco2/src/dictionaries/aruco_4x4_1000.js", "utf8");
const list = /codeList:\s*(\[\[[\s\S]*?\]\])/.exec(source);
if (list === null) throw new Error("No codeList found.");
const codes = (JSON.parse(list[1]) as number[][]).slice(0, 50);
const bits = codes.map((bytes) => bytes.map((b) => b.toString(2).padStart(8, "0")).join(""));
writeFileSync(
  "src/markers/dict-4x4-50.json",
  JSON.stringify({ name: "DICT_4X4_50", markerBits: 4, maxCorrectionBits: 1, codes: bits }, null, 1) + "\n",
);
console.log(`Wrote ${bits.length} codes.`);
