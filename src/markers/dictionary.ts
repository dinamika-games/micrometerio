// DICT_4X4_50: the 50 4x4 ArUco codes of OpenCV (identical to the first 50 of
// js-aruco2's ARUCO_4X4_1000; checked against OpenCV by the unit tests).

import dictionaryData from "./dict-4x4-50.json" with { type: "json" };

export const DICTIONARY_NAME = dictionaryData.name;
export const MARKER_BITS = 4;
/** Like OpenCV, at most one wrong cell is corrected. */
export const MAX_CORRECTION_BITS = dictionaryData.maxCorrectionBits;

/** Codes as 16-bit numbers: bit 15 is the top left cell, row by row; 1 = white. */
export const CODES: readonly number[] = dictionaryData.codes.map((bits) => parseInt(bits, 2));

export function bitsOf(id: number): number[][] {
  const code = CODES[id];
  return [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => (code >> (15 - (r * 4 + c))) & 1));
}

export function toCode(bits: readonly (readonly number[])[]): number {
  let code = 0;
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) code = (code << 1) | (bits[r][c] ? 1 : 0);
  return code;
}

/** Rotate a 4x4 code a quarter turn counterclockwise (as seen on paper). */
export function rotateCounterclockwise(code: number): number {
  let out = 0;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      // The new cell (r, c) is the old cell (c, 3 - r).
      const bit = (code >> (15 - (c * 4 + (3 - r)))) & 1;
      out = (out << 1) | bit;
    }
  }
  return out;
}

function popcount16(x: number): number {
  x = x - ((x >> 1) & 0x5555);
  x = (x & 0x3333) + ((x >> 2) & 0x3333);
  x = (x + (x >> 4)) & 0x0f0f;
  return (x + (x >> 8)) & 0x1f;
}

export function hamming(a: number, b: number): number {
  return popcount16((a ^ b) & 0xffff);
}

export interface CodeMatch {
  readonly id: number;
  /** How many quarter turns counterclockwise turn the read code into the dictionary's. */
  readonly rotation: number;
  readonly distance: number;
}

/** The closest code over all four rotations, or null if none is within MAX_CORRECTION_BITS. */
export function matchCode(read: number, maxDistance = MAX_CORRECTION_BITS): CodeMatch | null {
  let best: CodeMatch | null = null;
  let rotated = read;
  for (let rotation = 0; rotation < 4; rotation++) {
    for (let id = 0; id < CODES.length; id++) {
      const distance = hamming(rotated, CODES[id]);
      if (best === null || distance < best.distance) best = { id, rotation, distance };
    }
    rotated = rotateCounterclockwise(rotated);
  }
  return best !== null && best.distance <= maxDistance ? best : null;
}
