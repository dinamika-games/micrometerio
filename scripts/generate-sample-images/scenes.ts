// The sample pictures: a calibration plate with objects of exactly known
// size, photographed by the virtual camera (tests/support/virtual-camera.ts).
// They let anyone try Micrometerio without printing or a camera, and the
// integration tests check the measurements against the known sizes.

import { plateById } from "../../src/calibration/plates.ts";
import type { CameraModel, CameraPose, Imaging, Scene } from "../../tests/support/virtual-camera.ts";

export interface ReferenceObject {
  readonly name: string;
  /** Centre on the plate (mm). */
  readonly x: number;
  readonly y: number;
  /** The true longest line across it and the widest place across that (mm). */
  readonly length: number;
  readonly width: number;
}

export interface Sample {
  readonly name: string;
  readonly title: string;
  readonly scene: Scene;
  readonly pose: CameraPose;
  readonly camera: CameraModel;
  readonly imaging: Imaging;
  readonly references: readonly ReferenceObject[];
}

export const SAMPLES: readonly Sample[] = [
  {
    name: "sample-standard-80",
    title: "Seeds and reference shapes on the Standard plate",
    scene: {
      plate: plateById("standard-80")!,
      background: "table",
      objects: [
        { shape: { kind: "disc", cx: 10, cy: -9, r: 7.5 }, colour: [214, 150, 40], texture: 0.15 },
        { shape: { kind: "ellipse", cx: -9.5, cy: 9.5, rx: 6, ry: 3.5, angleDeg: -30 }, colour: [150, 112, 60], texture: 0.25 },
        { shape: { kind: "ellipse", cx: 9.5, cy: 10.5, rx: 4.5, ry: 2.2, angleDeg: 50 }, colour: [52, 46, 42], texture: 0.35 },
        { shape: { kind: "ellipse", cx: 0.5, cy: 1, rx: 1.5, ry: 1, angleDeg: 10 }, colour: [120, 40, 30], texture: 0.2 },
      ],
    },
    pose: { distance: 135, tiltX: 12, tiltY: -9, roll: 8, targetX: 1, targetY: 2 },
    camera: { width: 2400, height: 1800, fovDeg: 66, k1: 0 },
    imaging: { blur: 0.9, noise: 2.5, unevenLight: 0.3, supersample: 2, seed: 7 },
    references: [
      { name: "Round disc", x: 10, y: -9, length: 15, width: 15 },
      { name: "Pumpkin seed", x: -9.5, y: 9.5, length: 12, width: 7 },
      { name: "Sunflower seed", x: 9.5, y: 10.5, length: 9, width: 4.4 },
      { name: "Lentil", x: 0.5, y: 1, length: 3, width: 2 },
    ],
  },
  {
    name: "sample-ring-30",
    title: "A spot on the skin inside the 3 cm ring",
    scene: {
      plate: plateById("ring-30")!,
      background: "skin",
      objects: [
        { shape: { kind: "ellipse", cx: 0.6, cy: -0.5, rx: 2.4, ry: 1.8, angleDeg: 35 }, colour: [96, 58, 42], softness: 0.25, texture: 0.35 },
        { shape: { kind: "disc", cx: -2.6, cy: 3.2, r: 0.6 }, colour: [170, 112, 85], softness: 0.12 },
      ],
    },
    pose: { distance: 78, tiltX: -10, tiltY: 7, roll: 28 },
    camera: { width: 2400, height: 1800, fovDeg: 66, k1: 0 },
    imaging: { blur: 1.0, noise: 2.5, unevenLight: 0.25, supersample: 2, seed: 11 },
    references: [
      { name: "Spot", x: 0.6, y: -0.5, length: 4.8, width: 3.6 },
      { name: "Freckle", x: -2.6, y: 3.2, length: 1.2, width: 1.2 },
    ],
  },
];
