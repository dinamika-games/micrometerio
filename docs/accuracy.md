# Accuracy and limitations

Micrometerio measures things **projected onto the calibration plane**, the
printed paper. It does not measure in three dimensions. Read this before
trusting a number.

## What the numbers mean

| Term | In Micrometerio |
|---|---|
| **Optical sampling resolution** | How many camera pixels cover one millimetre of the plate where you measure (*px/mm*, in the quality details). A 0.1 mm grid needs at least 3 camera pixels per 0.1 mm cell, so grid lines finer than the picture supports are hidden, however much you zoom. |
| **Displayed precision** | The number of digits shown. It follows the estimated uncertainty: one significant digit of the "±" decides the last digit of the value (`4.8 mm ± 0.1`). Never finer than 10 µm. No nanometres. |
| **Repeatability** | How much repeated measurements of the same thing scatter. Measure several times and compare. |
| **Absolute accuracy** | How close the value is to the truth. It can only be established with reference objects of known size (see [validation.md](validation.md)). The "±" is an *estimate*, not a guarantee. |

The "±" (about 95 %) combines: the precision of the endpoints (1 camera pixel when set by hand, about 0.6 px or a third of the sampling step for objects found automatically), the reprojection error of the marker corners, a printer scale error (0.5 %, or 0.15 % after the printer check) and a lens error (0.4 %: lens distortion is not corrected yet). See `src/measurement/uncertainty.ts`.

**We do not claim sub-millimetre accuracy for real measurements** until it has been demonstrated with physical reference objects. The synthetic results in [experiments/results](../experiments/results/synthetic-validation.md) show what the method can do with ideal, simulated pictures.

## Engineering targets (experimental, not guaranteed)

| Configuration | Target accuracy |
|---|---|
| Ordinary smartphone, handheld | 0.2–0.5 mm |
| Calibrated high-resolution photograph | 0.05–0.1 mm |
| Fixed camera with macro attachment | 0.01–0.05 mm |

## Sources of error

* **Object height.** Anything above the paper looks bigger. For a camera looking straight down from a distance *D*, an object whose top is *h* above the plate appears larger by about `h / (D − h)`. Example: 5 mm high, camera 100 mm away: about 5.3 % too large. Flat things measure best; for thick ones, a raised calibration plane (a later phase) is needed.
* **Printer scaling.** The plate geometry is known exactly, so no calibration is needed to start. But printers often scale by a few tenths of a percent, differently across and down the page, and this cannot be seen in a photo: a plate printed 1 % too large looks exactly like one seen from a little closer, so every measurement is 1 % off. Printing at 100 % keeps this small ("Fit to page" makes it 3–6 %). The optional *printer check* (measure the two 100 mm bars, Menu → Printer check) removes it.
* **Paper deformation.** Curled or wavy paper is not a plane. Glue the plate onto card. On skin, press the ring flat: the skin under it is not flat either (a curved arm makes spots look slightly different).
* **Lens distortion.** Phone lenses bend straight lines a little, mostly near the edges. Intrinsic calibration is planned (phase 2); until then, keep the object near the middle of the picture and the plate fully visible. The quality details say "Lens calibration: not available yet".
* **Insufficient optical resolution, motion blur, incorrect autofocus.** Come closer (more px/mm), hold still, use more light, tap to focus. The quality indicator watches the edge sharpness of the markers and the steadiness of the plate.
* **Marker localisation errors.** Corners are refined to a fraction of a pixel; markers that disagree with the others are rejected (robust estimation).
* **Manual endpoint selection.** Use the loupe that appears while you drag a point.
* **Digital zoom** makes the picture bigger, not sharper. It never adds optical resolution.

## Never a single pixels-per-millimetre ratio

In a picture taken at an angle, one millimetre is a different number of
pixels in different places. Micrometerio maps every point through the
homography onto the plate and measures there.

## Skin spots

The ring plates let children look at spots on their skin. Micrometerio is a
toy for exploring, **not a medical device**: it cannot tell whether a spot is
harmless. If a spot changes, grows, itches or bleeds, show it to a doctor.
