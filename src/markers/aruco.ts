// Loading js-aruco2 (pure JavaScript, no WebAssembly: it runs in every
// browser, in workers and in Node). It is a classic script that puts its
// objects CV and AR on `this` and has no ES exports, so its two files are
// loaded as text and run with a `this` of our own (same trick as Tactile Turtle).

import arucoSource from "js-aruco2/src/aruco.js?raw";
import cvSource from "js-aruco2/src/cv.js?raw";

const scope: { CV?: unknown; AR?: unknown } = {};
new Function("require", cvSource).call(scope, () => ({}));
new Function("require", arucoSource).call(scope, () => ({ CV: scope.CV }));

if (scope.AR === undefined || scope.CV === undefined) throw new Error("js-aruco2 did not load.");

export interface ArImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray | number[];
}

export interface RawPoint {
  x: number;
  y: number;
}

export const CV = scope.CV as {
  adaptiveThreshold(src: ArImage, dst: ArImage, kernelSize: number, threshold: number): ArImage;
  findContours(image: ArImage, binary: number[]): RawPoint[][];
};

interface ArDetector {
  findCandidates(contours: RawPoint[][], minSize: number, epsilon: number, minLength: number): RawPoint[][];
  clockwiseCorners(candidates: RawPoint[][]): RawPoint[][];
  notTooNear(candidates: RawPoint[][], minDistance: number): RawPoint[][];
}

const AR = scope.AR as { Detector: new (config?: { dictionaryName: string }) => ArDetector };

/** The candidate-finding part of js-aruco2 (contours that are convex quadrilaterals). */
export function createCandidateFinder(): ArDetector {
  return new AR.Detector({ dictionaryName: "ARUCO" });
}
