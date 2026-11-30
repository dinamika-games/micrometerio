# Architecture

```text
src/
├── geometry/      typed coordinates (ImagePoint, PlatePoint, mm), homography (DLT + Levenberg-Marquardt),
│                  robust fit over markers, convex hulls and Feret diameters. No DOM, no camera.
├── markers/       DICT_4X4_50, js-aruco2 candidates, subpixel edge refinement, decoding.
├── calibration/   the plates (plates.json) and the pose: plate identification, robust homography, checks.
├── measurement/   tools (distance), blobs (automatic objects), grid spacings, quality, uncertainty, units.
├── recording/     a recording: frames chosen (selection), resampled into the reference picture
│                  (warp, frame), combined into one picture with less noise (fuse); the recorder.
├── workers/       analyse.ts (the whole analysis, pure), the Web Worker and its client.
├── camera/        getUserMedia, torch, autofocus, camera switching; full-resolution photos (ImageCapture),
│                  focus on a point, photo flash.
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

## Recording

A hand-held device never stands still, and a single frame is noisy and often
blurred. So the app has two modes: **record** (the live camera; only markers
and plate pose are computed, no objects, no grid) and **measure** (one still
picture with everything).

```text
camera frame ──► idle vision worker (2-3 workers on devices with the cores)
   │  analysis without objects: markers, plate, pose, edge width, reprojection error
   ▼
gate: plate found, markers spread over it, edges ≤ 6 px, fit ≤ 1.5 px
   │  the first good frame becomes the reference picture: its plate with a margin
   │  every later one: resampled into it (Catmull-Rom) via H_frame · H_reference⁻¹
   ▼
selection (main thread): blur = hypot(edge width, 2 · rms), in reference px;
   keep the sharpest, drop those > max(1.35 × best, best + 0.5 px)
   │  16 kept: done (or stopped by hand with ≥ 3; or 30 s)
   ▼
fusion, in bands of rows on all workers at once:
   brightness matched per frame and channel; noise per frame from the MAD
   to the per-pixel median; per pixel: start at the median of the 5 sharpest,
   two rounds of Tukey's biweight, weights sharpness / noise²
   │
   ▼
the combined picture is analysed like any photo (markers, pose, objects) ──► measure mode
```

`tests/integration/recording.test.ts` runs this on a shaking virtual camera:
3.3× less noise on the paper with 12 frames, edges as sharp, every reference
object within 0.07 mm.

## Automatic photo

Where the browser can take photos (`ImageCapture`, Chrome on Android), the
live view does not need the record button:

```text
live analysis: plate found, every marker of the plate an inlier,
   plate moved ≤ 0.25 mm since the last analysis; 3 in a row
   (and the live view running for ≥ 1.5 s, not recording)
   │
   ▼
focus: pointsOfInterest = the plate centre, focusMode single-shot (where offered), 0.7 s
   │
   ▼
takePhoto: imageWidth/imageHeight = the largest offered (≤ 8192 px a side, the WebGPU texture limit),
   fillLightMode = off / auto / flash (the Flash button, where the camera has one)
   │
   ▼
analysed like any photo; edge blur in mm = edge width / px per mm
   ≤ 1.25 × the live picture's: keep it; else up to 3 photos, the sharpest with the plate
   │  no plate in any: back to the live view, again after 2 s
   ▼
measure mode
```

Without `ImageCapture` (Safari, Firefox) a video frame is taken instead:

```text
live analysis: plate found, every marker an inlier, plate moved ≤ 0.25 mm
   │   each such analysis keeps a copy of its frame if its edge blur (mm) is the lowest so far
   │   the record ring fills: min(analyses / 4, seconds held / 1.5)
   │   the hold breaks: the ring empties, the kept frame is dropped
   ▼ ring full
the sharpest kept frame, analysed like any photo ──► measure mode
```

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
