# Micrometerio

**Discover the tiny world around you.**

A playful optical micrometer for children: a smartphone camera and a printed
calibration plate with ArUco markers become a measuring instrument. Put a
seed, a leaf or a grain of sand on the plate (or lay a ring plate on your
skin around a freckle), point the phone at it, and Micrometerio overlays a
perspective-correct millimetre grid and measures what lies there.

Part of [Dinamika Games](https://github.com/dinamika-games).

> **▶ Open: <https://dinamika-games.github.io/micrometerio/>** (phone or computer; works offline after the first visit)
>
> **🖨 Plates to print:** in the app (Menu → Print the plates) or in [public/plates/](public/plates/). Print at **100 %**.

| Seeds on the Standard plate | A skin spot in the 3 cm ring, flat view |
|---|---|
| ![The sample picture of seeds on the Standard 80 mm plate: a glowing millimetre grid lies on the paper in perspective, each seed has its longest line and its width drawn, with labels like 12.0 × 7.0 mm ± 0.2](docs/screenshots/sample-standard-80.png) | ![The 3 cm ring on skin seen straight from above: six markers around the hole, the spot in the middle measured 4.8 × 3.6 mm](docs/screenshots/flat-ring.png) |

<sub>The pictures are the built-in samples, rendered by the virtual camera of the tests (no real skin, no real seeds), so their true sizes are known exactly.</sub>

No backend, no account, no ads, no tracking: all image processing happens on the device and pictures never leave it.

## What it does (phase 1)

* **Camera** (rear camera preferred, 1080p live, continuous autofocus and torch where available, switching cameras), **capture** of a high-resolution still where the browser can take photos, and **photo upload** as an alternative.
* **Calibration plates** generated from one configuration ([assets/calibration-plates/plates.json](assets/calibration-plates/plates.json)), as exact-size A4 PDFs:

  | Plate | Size | Markers | For |
  |---|---|---|---|
  | Large | 120 × 120 mm | 8 (ids 0–7) | leaves, larger specimens |
  | Standard | 80 × 80 mm | 8 (8–15) | general use |
  | Small | 40 × 40 mm | 8 (16–23) | small specimens |
  | Macro | 20 × 20 mm | 8 (24–31) | close-ups with a macro lens |
  | Ring 3 cm | ⌀ 30 mm, hole ⌀ 12 mm | 6 (32–37) | spots on the skin (moles, freckles) |
  | Ring 5 cm | ⌀ 50 mm, hole ⌀ 24 mm | 6 (38–43) | bites, scratches, larger spots |
  | Ring 7 cm | ⌀ 70 mm, hole ⌀ 36 mm | 6 (44–49) | anything that cannot be put on paper |

  Real `DICT_4X4_50` ArUco markers (checked against OpenCV), a white measurement area or hole, printed millimetre ticks, the plate id, the size, printing instructions, and two 100 mm bars for an optional **printer check**. The plate geometry is known exactly from the configuration, so nothing has to be calibrated before measuring. A printer's scale error, though, cannot be seen in a photo (a plate printed 1 % too large looks like one seen from a little closer). Measuring the bars with a ruler corrects it, separately along X and Y.
* **Marker detection** in a Web Worker (js-aruco2 candidates, corners refined between the pixels, one wrong cell corrected), **plate recognition** from the marker ids, a **robust homography** (all marker pairs as hypotheses, inconsistent markers rejected, Levenberg–Marquardt on the reprojection error), and checks against degenerate or mirrored configurations.
* **Perspective-correct metric grid** (10 mm … 10 µm, or automatic): exact under perspective, with major and minor lines, axis labels, origin, crosshair, scale bar, colour and opacity. Subdivisions the camera cannot resolve are hidden, whatever the digital zoom.
* **Photo and flat view**: the camera picture, or the plate rectified to a top-down view.
* **Distance measurement** by tapping or dragging two points, with a magnifying loupe under the finger. Points live on the plate, so in the live view a measurement stays on the paper as the phone moves.
* **Photo ruler**: a separate mode (the *Ruler* button, or *Photo ruler* on the start screen) with a big shutter. Take a photo, and two markers, A and B, appear on it; drag them anywhere to measure any line in the photo, with a loupe under the finger and the length (and its "±") shown large. *New photo* goes back to the camera. The markers live in the photo, so they can go beyond the plate; the length needs the plate in the photo.
* **Automatic objects**: on an even background (the paper, or skin in a ring's hole), every object is outlined and gets its **longest line** (maximum Feret diameter), its **width** at a right angle to it, and its **thinnest** caliper width where that differs, labelled "length × width".
* **Quality light** (green, yellow, red) from the markers used and their spread, reprojection error, pixels per millimetre, viewing angle, edge sharpness and steadiness, with hints ("Come a little closer", "Hold still").
* **Honest numbers**: every value has an estimated "±" and is rounded to it ([docs/accuracy.md](docs/accuracy.md)).
* **Save** an annotated PNG at the picture's full resolution, with date, plate and quality.
* **Fast and pretty**: the picture layer is a WebGPU shader (grid, rectification, lock-on brackets on the markers, a ripple when the plate is found, the loupe); browsers without WebGPU get the same drawing with Canvas 2D.

Later phases (camera calibration, area/angle/circle tools, the scientific notebook, challenges, translations) are planned and not implemented; see the [specification phases](#phases).

## Using it

1. **Print** a plate from Menu → *Print the plates* at 100 % ("Actual size", never "Fit to page"). Glue the plate onto card. *Optional:* for the most exact results, measure the two 100 mm bars with a ruler and enter the lengths in Menu → *Printer check*.
2. Put the specimen in the white area (or lay a ring flat on the skin with the spot in the hole).
3. **Start the camera** and hold the phone straight above the plate, so that the markers can be seen. Wait for the green light.
4. **Capture** for a sharp still; **Measure** to set points (drag for the loupe); **Grid** for spacing and colour; **Save** to keep the picture.
   Or use the **Ruler**: press the shutter, then drag the markers A and B to the two ends of whatever you want to measure.

No printer or camera at hand? Try the **Seeds** or **Skin spot** sample on the start screen, or open a photo.

**Ring plates and skin.** Micrometerio is a toy for exploring, **not a medical device**. If a spot on your skin changes, grows, itches or bleeds, show it to a doctor.

## How exact is it?

On the synthetic samples, every reference object is measured within 0.03 mm of its true size. These pictures are ideal: a simulated camera with no lens distortion. **No accuracy has been demonstrated with a real phone yet**, and Micrometerio does not claim sub-millimetre accuracy. Targets, sources of error (object height, printer scaling, lens distortion, blur…) and what the "±" means: [docs/accuracy.md](docs/accuracy.md). Validation procedure: [docs/validation.md](docs/validation.md). Synthetic sweeps: [experiments/results/synthetic-validation.md](experiments/results/synthetic-validation.md).

## Browsers

| | Camera | WebGPU | Notes |
|---|---|---|---|
| Android Chrome | ✓ (full-resolution photos via ImageCapture) | ✓ | torch where the phone supports it |
| iOS Safari | ✓ | ✓ on iOS 26+, else Canvas 2D | stills are frames of the video stream |
| Desktop Chrome, Edge | ✓ webcam | ✓ | |
| Firefox | ✓ webcam | depends on version and OS | Canvas 2D fallback |

Marker detection is plain JavaScript (js-aruco2) in a Web Worker: no WebAssembly and no OpenCV.js build that might lack the ArUco module. It runs in every browser that runs the page. The end-to-end tests run it in Chromium with a fake camera.

## Development

```sh
npm install
npm run dev            # http://localhost:5173
npm test               # unit, integration and synthetic tests (Vitest)
npm run test:e2e       # the built app in Chromium with a fake camera (Playwright; run `npm run build` first)
npm run build          # type-check and build into dist/
npm run plates         # regenerate plates.json and the PDFs (deterministic)
npm run samples        # re-render the sample pictures
npm run experiments    # synthetic validation sweeps -> experiments/results/
npm run screenshots    # the README pictures
npm run verify:opencv  # cross-check dictionary and printed plates with OpenCV (needs python3, opencv, pdftoppm)
```

For `test:e2e` locally with Google Chrome instead of Playwright's Chromium, set `PW_CHANNEL=chrome`. The camera API needs `https` or `localhost`. To test on a phone in your network, use `npx vite --host` behind an https tunnel, or the deployed site.

**Deployment.** Every push to `main` builds and publishes to GitHub Pages (`.github/workflows/deploy.yml`), including the PDFs and samples. Enable *Pages → Source: GitHub Actions* in the repository settings. CI (`ci.yml`) runs every test on pushes and pull requests.

### Structure

```text
src/
  geometry/      typed points (image px vs. plate mm), homography, robust fit, polygons
  markers/       DICT_4X4_50, detector (js-aruco2 candidates + subpixel refinement)
  calibration/   plate definitions, plate identification and pose
  measurement/   tools, automatic objects, grid, quality, uncertainty, units
  workers/       the analysis (pure) and its Web Worker
  camera/        camera access, torch, focus, stills
  rendering/     WebGPU shader, Canvas 2D fallback/export, overlay
  storage/       settings in IndexedDB
  ui/            app and styles
assets/calibration-plates/plates.json
scripts/         plate PDFs, samples, icons, fake camera, screenshots, OpenCV check
tests/           unit/ integration/ synthetic/ e2e/, support/virtual-camera.ts
experiments/     synthetic validation and results
docs/            accuracy, validation, architecture
```

More in [docs/architecture.md](docs/architecture.md).

## Phases

1. **Minimum viable product.** Done in this repository: camera, plates, ArUco detection, plate recognition, homography, grid, freezing, distance, quality, export, Pages deployment. Also included: the ring plates for skin, automatic object measurement, the flat view and the loupe.
2. **Scientific instrument.** Intrinsic camera calibration (ChArUco), more tools (area, perimeter, angle, circle), physical validation.
3. **Educational experience.** Notebook in IndexedDB, challenges (JSON), comparisons, translations, observation sheets.
4. **Physical explorer kit.**

## License

[MIT](LICENSE).
