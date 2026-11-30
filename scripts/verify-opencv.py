"""Independent check of the calibration plates and the dictionary with OpenCV.

1. Writes the bits of DICT_4X4_50 as produced by OpenCV itself to
   tests/fixtures/opencv-dict-4x4-50.json (compared with ours by the unit tests).
2. Renders every plate PDF at 300 dpi (pdftoppm) and detects its markers with
   cv2.aruco: every marker of plates.json must be found with the right id, and
   its corners must lie where plates.json says (within 0.15 mm).

Needs: python3 with opencv-python-headless and numpy, and pdftoppm (poppler-utils).
Usage: python3 scripts/verify-opencv.py
"""

import json
import pathlib
import subprocess
import sys
import tempfile

import cv2
import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent
DPI = 300
MM_PER_PX = 25.4 / DPI
# Where the drawing code puts the plate centre on the A4 page (scripts/generate-calibration-plates/draw.ts).
SQUARE_CENTRE = (105.0, 105.0)
RING_CENTRE = (80.0, 105.0)

dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)

fixture = []
for marker_id in range(50):
    image = cv2.aruco.generateImageMarker(dictionary, marker_id, 6)
    fixture.append("".join("1" if image[r][c] > 127 else "0" for r in range(1, 5) for c in range(1, 5)))
(ROOT / "tests/fixtures/opencv-dict-4x4-50.json").write_text(
    json.dumps({"source": "cv2.aruco DICT_4X4_50 (scripts/verify-opencv.py)", "codes": fixture}, indent=1) + "\n"
)
print(f"OpenCV {cv2.__version__}: wrote tests/fixtures/opencv-dict-4x4-50.json")

config = json.loads((ROOT / "assets/calibration-plates/plates.json").read_text())
params = cv2.aruco.DetectorParameters()
params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
detector = cv2.aruco.ArucoDetector(dictionary, params)

failures = 0
with tempfile.TemporaryDirectory() as tmp:
    for plate in config["plates"]:
        pdf = ROOT / f"public/plates/micrometerio-{plate['id']}.pdf"
        prefix = pathlib.Path(tmp) / plate["id"]
        subprocess.run(["pdftoppm", "-r", str(DPI), "-gray", "-png", "-singlefile", str(pdf), str(prefix)], check=True)
        image = cv2.imread(str(prefix) + ".png", cv2.IMREAD_GRAYSCALE)
        corners, ids, _ = detector.detectMarkers(image)
        found = {int(i): c.reshape(4, 2) for i, c in zip((ids.flatten() if ids is not None else []), corners)}
        cx, cy = SQUARE_CENTRE if plate["outline"]["kind"] == "square" else RING_CENTRE
        worst = 0.0
        for marker in plate["markers"]:
            if marker["id"] not in found:
                print(f"  {plate['id']}: marker {marker['id']} NOT found")
                failures += 1
                continue
            # Pixel centres: OpenCV's pixel (0, 0) covers 0..1, so add half a pixel.
            got = (found[marker["id"]] + 0.5) * MM_PER_PX - np.array([cx, cy])
            want = np.array(marker["corners"])
            worst = max(worst, float(np.max(np.linalg.norm(got - want, axis=1))))
        extra = set(found) - {m["id"] for m in plate["markers"]}
        if extra:
            print(f"  {plate['id']}: unexpected markers {sorted(extra)}")
            failures += 1
        ok = worst < 0.15
        failures += 0 if ok else 1
        print(f"{'ok ' if ok else 'BAD'} {plate['id']}: {len(found)}/{len(plate['markers'])} markers, worst corner error {worst:.3f} mm")

sys.exit(1 if failures else 0)
