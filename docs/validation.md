# Experimental validation

## 1. Synthetic tests (automated)

* `tests/synthetic/homography.test.ts`: 1000 random projective transformations (pinhole cameras at random poses) are recovered exactly from point correspondences; forward and inverse mappings agree; lengths on the plate survive the round trip; degenerate (collinear) input is rejected; a displaced marker is rejected by the robust fit.
* `tests/unit/detector.test.ts`, `tests/unit/blobs.test.ts`, `tests/integration/samples.test.ts`: rendered pictures with known geometry through the whole pipeline.
* `npm run experiments` sweeps angle, distance, occlusion, resolution, blur, lighting, printer scaling, object height and lens distortion and writes [experiments/results/synthetic-validation.md](../experiments/results/synthetic-validation.md).
* `npm run verify:opencv` checks, with OpenCV, that the dictionary is OpenCV's `DICT_4X4_50` and that every marker of every printed PDF is found where `plates.json` says.

## 2. Physical validation (by hand; results go to `experiments/results/`)

Synthetic tests do not replace measurements of real objects. To validate a
phone:

**Reference objects** with independently known size, measured with a digital
caliper (resolution 0.01 mm), three times each, by the mean:

* a steel ruler's 10 mm and 50 mm marks (or a precision calibration target),
* gauge blocks or drill bits of known diameter (lying down: mind their height!),
* printed squares of 10.00 mm on the plate itself (check them with the caliper),
* a flat washer or coin (height about 1–2 mm).

**Procedure**

1. Print the Standard 80 plate; do the printer check; glue it onto card.
2. For each condition below take 10 pictures, moving the phone away and back between pictures. Measure each reference object (automatic lines and by hand).
3. Record in a CSV: date, phone model, resolution, plate, condition, object, true size, measured size, quality level, px/mm.
4. Compute per condition: absolute error, relative error, mean absolute error (MAE), root mean square error (RMSE), repeatability (standard deviation).

**Conditions**

| Factor | Levels |
|---|---|
| Camera angle | straight above, ~20°, ~40° |
| Camera distance | 10, 15, 25 cm |
| Marker occlusion | none, 2 markers covered, 4 covered |
| Picture | one opened photo, a recording (combined frames) |
| Lighting | daylight, lamp from one side, dim room |
| Printer scaling | with and without the printer check |
| Object height | flat paper square, 1 mm washer, 5 mm block |

**Reporting.** Put the CSV and a short summary (`experiments/results/physical-<date>-<phone>.md`) in the repository. Only claim an accuracy that the data show, for the configuration in which it was measured.

Status: no physical validation has been published yet.
