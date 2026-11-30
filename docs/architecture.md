# Architecture

```text
src/
├── geometry/      typed coordinates (ImagePoint, PlatePoint, mm), homography (DLT + Levenberg-Marquardt),
│                  robust fit over markers, convex hulls and Feret diameters. No DOM, no camera.
├── markers/       DICT_4X4_50, js-aruco2 candidates, subpixel edge refinement, decoding.
├── calibration/   the plates (plates.json) and the pose: plate identification, robust homography, checks.
├── measurement/   tools (distance), blobs (automatic objects), grid spacings, quality, uncertainty, units.
├── workers/       analyse.ts (the whole analysis, pure), the Web Worker and its client.
├── camera/        getUserMedia, torch, autofocus, camera switching, high-resolution stills.
├── rendering/     the picture layer (WebGPU shader, Canvas 2D fallback) and the overlay (labels, lines).
├── storage/       settings in IndexedDB.
├── ui/            the app (state, gestures, sheets) and styles.
└── main.ts
assets/calibration-plates/plates.json    the plates' geometry (generated)
scripts/generate-calibration-plates/      plates.json and the PDFs from the same code
scripts/generate-sample-images/           the sample pictures (virtual camera)
tests/{unit,integration,synthetic,e2e}/   see README
experiments/                              synthetic validation sweeps and results
```

## The pipeline

```text
camera frame / photo
      │  (Web Worker)
      ▼
grey image ──► js-aruco2 candidates on a copy ≤ 1280 px wide (adaptive threshold, contours, quads)
      │
      ▼
subpixel edges at full resolution ─► corners (+ edge width = sharpness)
      │
      ▼
decode cells against border black and quiet-zone white; DICT_4X4_50, 1 bit corrected
      │
      ▼
plate identification (majority of marker ids) ─► robust homography:
   all pairs of markers as hypotheses, consensus per marker, refit on inliers,
   Levenberg-Marquardt on the reprojection error in the picture
      │
      ▼
checks: enough markers, whole plate in front of the camera, not mirrored, coverage
      │
      ▼
quality indicators ─ coverage, reprojection error, px/mm, obliqueness, edge width, (steadiness)
      │
      ▼
objects: the object area sampled on a millimetre grid through the homography,
   background colour model from the edge band, half-contrast outlines, hull, Feret lines
```

Lens distortion correction (intrinsic calibration) slots in before the
homography; it is planned for phase 2.

## Rendering

The picture layer is one WebGPU fragment shader (`src/rendering/picture-shader.ts`):
the camera frame is copied to a GPU texture (`copyExternalImageToTexture`, no
JavaScript pixel copies) and every screen pixel is mapped through the
homography, both ways. That gives, per pixel and in one pass: the photo or the
rectified (flat) view, an antialiased metric grid exact under perspective, the
fading of subdivisions that the screen or the *camera* cannot resolve (the
ratio of the screen-space derivatives of image and plate coordinates), marker
lock-on effects, the ripple when a plate is found, the loupe, and a vignette.

Without WebGPU (older iOS, Firefox on Linux, headless test browsers) the
Canvas 2D renderer draws the same picture with lines and an affine triangle
mesh; it also produces the exported PNGs at full resolution.

## Adding a measurement tool

Implement `MeasurementTool` (`src/measurement/tools.ts`): it receives points in
plate millimetres and an uncertainty context, and returns values. It never
sees pixels, cameras or markers.
