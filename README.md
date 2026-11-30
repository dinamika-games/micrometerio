# Micrometerio

> **▶ Open: <https://dinamika-games.github.io/micrometerio/>**
>
> Open it on a phone (or any computer with a camera) and allow the camera. Nothing to install; it works offline after the first visit.
>
> **🖨 Plates to print: <https://dinamika-games.github.io/micrometerio/plates/micrometerio-all-plates.pdf>** (every plate, one per A4 page; each plate on its own in the app under Menu → *Print the plates*; also attached to every [release](https://github.com/dinamika-games/micrometerio/releases))

| Seeds on the Standard plate | A skin spot in the 3 cm ring, flat view |
|---|---|
| ![The sample picture of seeds on the Standard 80 mm plate: a glowing millimetre grid lies on the paper in perspective, each seed has its longest line and its width drawn, with labels like 12.0 × 7.0 mm ± 0.2](docs/screenshots/sample-standard-80.png) | ![The 3 cm ring on skin seen straight from above: six markers around the hole, the spot in the middle measured 4.8 × 3.6 mm](docs/screenshots/flat-ring.png) |

<sub>The pictures are the built-in samples, rendered by the virtual camera of the tests (no real skin, no real seeds), so their true sizes are known exactly.</sub>

**Discover the tiny world around you.** A playful optical micrometer for children: a smartphone camera and a **printed plate with square markers** become a measuring instrument. Put a seed, a leaf or a grain of sand on the plate (or lay a ring plate on your skin around a freckle), point the phone at it, and Micrometerio lays a **perspective-correct millimetre grid** over the picture and **measures** what lies there.

No backend, no account, no ads, no tracking: all image processing happens on the device and pictures never leave it. Part of [Dinamika Games](https://github.com/dinamika-games).

## Set up

1. **Print** the plates at **100 %** ("Actual size", never "Fit to page"). Glue them onto card so that they lie flat.
2. *Optional, for the most exact results:* measure the two 100 mm bars on the sheet with a ruler and enter the lengths in Menu → *Printer check*. A printer that scales by 1 % cannot be seen in a photo (the plate just looks a little closer); the check corrects it, separately along X and Y.
3. **Put the specimen** in the white area, or lay a ring flat on the skin with the spot in the hole.
4. **Take the picture:** start the camera and hold the phone or tablet straight above the plate so that the markers are outlined.
   * **Automatic photo** (where the browser can take photos, e.g. Chrome on Android): as soon as *every* marker of the plate is seen, the camera focuses on the plate and takes a photo at its full resolution by itself; no button to press. The **Flash** button turns the camera's light (torch) on and off, which also lights the photo; on a camera with a photo flash but no torch it switches that flash between *off*, *auto* and *on*. **Auto photo** turns the automatic photo off.
   * **Automatic picture from the video** (where the browser cannot take photos, e.g. Safari, Firefox): as soon as *every* marker of the plate is seen, that video frame is measured; no button to press. A ring at the bottom fills as the markers are read, then while the picture is taken, so it is clear how much longer to hold still. **Auto photo** turns it off.
   * **Record** (everywhere): press the big **record** button and hold still until the ring is full (16 sharp pictures; the phone vibrates). **Flash** turns on the torch where there is one.
5. **Measure:** the photo, or the sharp pictures combined into one with much less noise, with the grid. Press **Auto measure** to have the objects on the plate found and measured by themselves (press again to hide them). Drag on it with one finger to lay a ruler (a loupe appears under the finger; drag its ends to adjust), pinch to zoom, **Save** to keep the annotated picture, **Camera** for a new one. Grid spacing and colour, and the straight-down view, are in the menu.

No printer or camera at hand? Try the **Seeds** or **Skin spot** sample on the start screen, or open a photo.

| Plate | Size | Markers | For |
|---|---|---|---|
| Large | 120 × 120 mm | 8 (ids 0–7) | leaves, larger specimens |
| Standard | 80 × 80 mm | 8 (8–15) | general use |
| Small | 40 × 40 mm | 8 (16–23) | small specimens |
| Macro | 20 × 20 mm | 8 (24–31) | close-ups with a macro lens |
| Ring 3 cm | ⌀ 30 mm, hole ⌀ 12 mm | 6 (32–37) | spots on the skin (moles, freckles) |
| Ring 5 cm | ⌀ 50 mm, hole ⌀ 24 mm | 6 (38–43) | bites, scratches, larger spots |
| Ring 7 cm | ⌀ 70 mm, hole ⌀ 36 mm | 6 (44–49) | anything that cannot be put on paper |

The plates are recognised by their marker ids, so any plate can be used at any time; their geometry is known exactly, so nothing has to be calibrated before measuring.

**Ring plates and skin.** Micrometerio is a toy for exploring, **not a medical device**. If a spot on your skin changes, grows, itches or bleeds, show it to a doctor.

## How it works

```mermaid
flowchart LR
    R["Recording<br/>sharp frames, lined up<br/>and combined"] --> A
    A["Combined picture<br/>or photo"] --> B["Markers<br/>js-aruco2 in a worker,<br/>corners between pixels"]
    B --> C["Plate<br/>from the marker ids"]
    C --> D["Homography<br/>robust over marker pairs,<br/>Levenberg–Marquardt"]
    D -->|degenerate / mirrored| A
    D --> E["Quality<br/>markers, spread, angle,<br/>px/mm, sharpness, steadiness"]
    E --> F["Grid<br/>exact under perspective"]
    E --> G["Measuring<br/>points on the plate,<br/>automatic objects"]
    F --> H["Picture<br/>WebGPU shader,<br/>Canvas 2D fallback"]
    G --> H
    H --> I["Save<br/>annotated PNG"]
```

| The start screen | The 3 cm ring on skin, measured |
|---|---|
| ![The start screen: a plate with a leaf and a magnifier, the buttons Start the camera, Seeds sample, Skin spot sample, Open a photo and Print plates](docs/screenshots/welcome.png) | ![The 3 cm ring on skin in perspective, every marker bracketed, the grid in the hole, the spot labelled 4.8 × 3.6 mm ± 0.1 and a smaller one 1.21 × 1.20 mm ± 0.08, the light says Good](docs/screenshots/sample-ring-30.png) |

* **Automatic photo:** where the browser offers `ImageCapture`, the live view waits until every marker of the plate is read, focuses once on the plate's centre, and takes a photo at the sensor's full resolution (at most 8192 px a side) with the chosen flash. The photo is analysed; if its marker edges are blurrier (in mm) than the live picture's, up to two more are taken and the sharpest with the plate is kept. Without `ImageCapture`, the first video frame in which every marker is read becomes the picture.
* **Record, then measure:** a hand never holds still, so instead of one photo, Micrometerio records: every camera frame where the markers are read is lined up with the first through the plate (the plate's homography in both frames), the blurry ones are dropped, and the sharpest 16 are combined per pixel with a robust mean (frames that disagree at a pixel, like a passing finger, are ignored there). About 4× less noise than a single frame, and edges at least as sharp. While recording, only the markers read are shown; the objects, the grid and the rulers are for the still picture.
* **Automatic objects** (the *Auto measure* button, never by itself): on an even background (the paper, or skin in a ring's hole) every object is outlined and gets its **longest line** (maximum Feret diameter) and its **width** at a right angle to it, labelled "length × width".
* **Photo and straight-down view:** the picture, or the plate rectified to a top-down view.
* **Rulers on the paper:** their ends live on the plate, in millimetres.
* **Grid** from 10 mm down to 10 µm (or automatic); subdivisions the camera cannot resolve are hidden, whatever the digital zoom.
* **Quality light** (green, yellow, red) with hints like "Come a little closer" or "Hold still".

Details in [docs/architecture.md](docs/architecture.md).

## How exact is it?

Every value carries an estimated "±" and is rounded to it. On the synthetic samples, every reference object is measured within 0.03 mm of its true size, but these pictures are ideal: a simulated camera with no lens distortion. **No accuracy has been demonstrated with a real phone yet.**

* What the "±" means and the sources of error (object height, printer scaling, lens distortion, blur…): [docs/accuracy.md](docs/accuracy.md)
* How to validate a phone by hand: [docs/validation.md](docs/validation.md)
* Synthetic sweeps over angle, distance, occlusion, blur, lighting…: [experiments/results/synthetic-validation.md](experiments/results/synthetic-validation.md)

## Browsers

| | Camera | WebGPU | Notes |
|---|---|---|---|
| Android Chrome | ✓ | ✓ | flash (torch) where the phone supports it; vibrates when a recording is done |
| iOS Safari | ✓ | ✓ on iOS 26+, else Canvas 2D | |
| Desktop Chrome, Edge | ✓ webcam | ✓ | |
| Firefox | ✓ webcam | depends on version and OS | Canvas 2D fallback |

The pictures are recorded from the video stream (up to 1920 × 1080). Marker detection is plain JavaScript (js-aruco2) in Web Workers, with no WebAssembly and no OpenCV.js, so it runs in every browser that runs the page.

## Development

```
npm install
npm run dev            # http://localhost:5173
npm test               # unit, integration and synthetic tests (Vitest)
npm run build          # type-check and build into dist/
npm run test:e2e       # the built app in Chromium with a fake camera (Playwright; build first)
npm run plates         # regenerate plates.json and the PDFs in public/plates/ (deterministic)
npm run samples        # re-render the sample pictures
npm run experiments    # synthetic validation sweeps -> experiments/results/
npm run screenshots    # the pictures of this README
npm run verify:opencv  # cross-check the dictionary and the printed plates with OpenCV (needs python3, opencv, pdftoppm)
```

For `test:e2e` with Google Chrome instead of Playwright's Chromium, set `PW_CHANNEL=chrome`. The camera needs `https` or `localhost`; to try it on a phone, use `npx vite --host` behind an https tunnel, or the deployed site.

For now, every push (to any branch) builds the app and deploys it, with the plates and the samples, to GitHub Pages (`deploy.yml`), so that a change can be tried on a phone right away. CI (`ci.yml`) runs every test on pushes and pull requests. Pushing a tag `v*` runs the tests, checks that the plates are up to date, and attaches the plate PDFs and the built web app to the GitHub Release of that tag (`release.yml`).

## Phases

1. **Minimum viable product.** Done: camera, plates, marker detection, plate recognition, homography, grid, distance, recording with frame combination, automatic objects, flat view, loupe, quality, export, Pages deployment.
2. **Scientific instrument.** Intrinsic camera calibration (ChArUco), more tools (area, perimeter, angle, circle), physical validation.
3. **Educational experience.** Notebook, challenges, comparisons, translations, observation sheets.
4. **Physical explorer kit.**

## License

[MIT](LICENSE).
