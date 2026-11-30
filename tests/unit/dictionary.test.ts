import { describe, expect, it } from "vitest";
import opencv from "../fixtures/opencv-dict-4x4-50.json" with { type: "json" };
import dict from "../../src/markers/dict-4x4-50.json" with { type: "json" };
import { CODES, hamming, matchCode, rotateCounterclockwise, MAX_CORRECTION_BITS } from "../../src/markers/dictionary.ts";

describe("DICT_4X4_50", () => {
  it("is identical to OpenCV's (fixture written by scripts/verify-opencv.py)", () => {
    expect(opencv.codes).toHaveLength(50);
    expect(dict.codes).toEqual(opencv.codes);
  });

  it("tells every code from every other code and their rotations by at least 3 cells", () => {
    let min = Infinity;
    for (let a = 0; a < CODES.length; a++) {
      let rotated = CODES[a];
      for (let r = 0; r < 4; r++) {
        for (let b = 0; b < CODES.length; b++) {
          if (a === b && r === 0) continue;
          min = Math.min(min, hamming(rotated, CODES[b]));
        }
        rotated = rotateCounterclockwise(rotated);
      }
    }
    // With a distance of 3, one wrong cell can be corrected without mistaking a marker for another.
    expect(min).toBeGreaterThanOrEqual(2 * MAX_CORRECTION_BITS + 1);
  });

  it("finds codes in any rotation and corrects one wrong cell", () => {
    for (let id = 0; id < 50; id++) {
      let rotated = CODES[id];
      for (let r = 0; r < 4; r++) {
        // `rotated` is the code turned r times counterclockwise; turning it back needs 4 - r more turns.
        expect(matchCode(rotated)).toEqual({ id, rotation: (4 - r) % 4, distance: 0 });
        expect(matchCode(rotated ^ (1 << (id % 16)))?.id).toBe(id);
        rotated = rotateCounterclockwise(rotated);
      }
    }
  });

  it("turns a code four times back to itself", () => {
    for (const code of CODES) {
      let c = code;
      for (let r = 0; r < 4; r++) c = rotateCounterclockwise(c);
      expect(c).toBe(code);
    }
  });
});
