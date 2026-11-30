// The application: connects the camera, the vision worker, the renderers and
// the controls. All measuring happens in plate millimetres; the screen is
// only where points are picked and results shown.

import { Camera } from "../camera/camera.ts";
import { PLATES, plateById, plateSize, type PlateSpec } from "../calibration/plates.ts";
import { PlaneMapping, applyMat3 } from "../geometry/homography.ts";
import { imagePoint, platePoint, type PlatePoint } from "../geometry/types.ts";
import { GRID_SPACINGS, autoSpacing, majorSpacing, opticalLimit } from "../measurement/grid.ts";
import { HINT_TEXT, assessQuality, type QualityAssessment } from "../measurement/quality.ts";
import { distanceTool, type Measurement } from "../measurement/tools.ts";
import { ENDPOINT_PIXELS, lengthUncertaintyMm, type UncertaintyContext } from "../measurement/uncertainty.ts";
import { formatLength, formatSpacing } from "../measurement/units.ts";
import { CanvasRenderer, drawPictureForExport, plateToScreen } from "../rendering/canvas-renderer.ts";
import { PALETTE, burst, drawOverlay, stepSparkles, type LineLabel, type OverlayBlob, type OverlayRuler, type OverlayScene, type Sparkle } from "../rendering/overlay.ts";
import { fromScreen, toScreen, type DetectionView, type Loupe, type MarkerView, type PictureRenderer, type RenderScene, type SourceImage, type ViewMode, type ViewTransform, type Xy } from "../rendering/scene.ts";
import { WebGpuRenderer } from "../rendering/webgpu-renderer.ts";
import { DetectionTracker } from "../rendering/detections.ts";
import { DEFAULT_SETTINGS, GRID_COLOURS, SettingsStore, printerCalibrated, printerScale, type Settings } from "../storage/settings.ts";
import { LIVE_OPTIONS, STILL_OPTIONS, type Analysis, type BlobData } from "../workers/analyse.ts";
import { VisionClient } from "../workers/client.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Keep the last plate for this long when it is lost for a moment (live). */
const PLATE_GRACE_S = 0.5;
const HANDLE_RADIUS_CSS = 26;
const LOUPE_RADIUS_CSS = 70;
const LOUPE_MAGNIFICATION = 3;
/** The ruler's markers are bigger than the measuring handles: they are made for fingers. */
const RULER_HANDLE_RADIUS_CSS = 34;

interface TrackedBlob {
  data: BlobData;
  since: number;
  seen: number;
}

interface Pointer {
  id: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
}

type Drag =
  | { kind: "pan"; lastX: number; lastY: number }
  | { kind: "pinch"; distance: number; centre: Xy; zoom: number; anchor: Xy }
  | { kind: "point"; measurement: Measurement; index: number; created: boolean; moved: boolean }
  | { kind: "ruler"; index: number; grab: Xy };

/** The photo ruler's length: in mm with the plate, otherwise unknown. */
interface RulerReading {
  readonly lengthMm: number | null;
  readonly uncertaintyMm: number;
}

export class App {
  private readonly stage = $<HTMLElement>("stage");
  private pictureCanvas = $<HTMLCanvasElement>("picture");
  private readonly overlayCanvas = $<HTMLCanvasElement>("overlay");
  private readonly overlay = this.overlayCanvas.getContext("2d")!;
  private readonly camera = new Camera($<HTMLVideoElement>("video"));
  private readonly vision = new VisionClient();
  private readonly settingsStore = new SettingsStore();
  /** Chosen in init(): a canvas can only ever have one kind of context, so nothing may touch it before. */
  private renderer: PictureRenderer | null = null;
  private settings: Settings = { ...DEFAULT_SETTINGS };

  // The picture.
  private source: SourceImage | null = null;
  private sourceKind: "none" | "camera" | "still" = "none";
  private still: ImageBitmap | null = null;
  private stillVersion = 0;
  private frozen = false;

  // What the vision found.
  private analysis: Analysis | null = null;
  private mapping: PlaneMapping | null = null;
  private plate: PlateSpec | null = null;
  private plateSeenAt = -Infinity;
  private lockStart = -Infinity;
  private readonly markerSince = new Map<number, { state: MarkerView["state"]; since: number }>();
  /** The markers as the detector reads them, followed for the effects. */
  private readonly detections = new DetectionTracker();
  private detectionViews: DetectionView[] = [];
  private jitterMm = NaN;
  private lastCentre: Xy | null = null;
  private quality: QualityAssessment = { level: "red", hints: ["show-plate"], score: 0 };
  private blobs: TrackedBlob[] = [];

  // The view.
  private mode: ViewMode = "image";
  private zoom = 1;
  private pan: { x: number; y: number } = { x: 0, y: 0 };
  private width = 1;
  private height = 1;
  private dpr = 1;

  // Measuring.
  private tool: "none" | "distance" = "none";
  private measurements: Measurement[] = [];
  private measurementAges = new Map<number, number>();
  private nextMeasurementId = 1;
  private selected: Measurement | null = null;
  private loupe: Loupe | null = null;
  private sparkles: Sparkle[] = [];
  private readonly pointers = new Map<number, Pointer>();
  private drag: Drag | null = null;

  // The photo ruler: take a photo, then drag two markers. They live in the
  // photo (image px), so they can go anywhere, even off the plate.
  private ruler = false;
  private rulerPoints: [Xy, Xy] | null = null;
  private takingPhoto = false;

  private lastFrameTime = performance.now();
  private readonly start = performance.now();
  private analysingStill = false;

  async init(): Promise<void> {
    // Controls first: a tap during the start-up must not be lost.
    this.bindControls();
    this.buildGridSheet();
    this.buildPlatesList();
    new ResizeObserver(() => this.resize()).observe(this.stage);
    this.resize();

    this.settings = { ...this.settings, ...(await this.settingsStore.load()) };
    this.renderer = (await WebGpuRenderer.create(this.pictureCanvas)) ?? new CanvasRenderer(this.pictureCanvas);
    $("renderer-info").textContent = `Drawing with ${this.renderer.kind === "webgpu" ? "WebGPU" : "Canvas 2D"}. Markers: ArUco DICT_4X4_50.`;
    document.documentElement.dataset.renderer = this.renderer.kind;
    this.resize();
    requestAnimationFrame((t) => this.frame(t));

    const sample = new URLSearchParams(location.search).get("sample");
    if (sample) void this.loadSample(sample);
  }

  // region Controls

  private bindControls(): void {
    $("start-camera").addEventListener("click", () => void this.startCamera());
    document.querySelectorAll<HTMLElement>("[data-sample]").forEach((el) =>
      el.addEventListener("click", () => {
        ($("menu-sheet") as HTMLDialogElement).close();
        void this.loadSample(el.dataset.sample!);
      }),
    );
    document.querySelectorAll<HTMLElement>("[data-open]").forEach((el) =>
      el.addEventListener("click", () => {
        if (el.closest("dialog")) (el.closest("dialog") as HTMLDialogElement).close();
        const id = el.dataset.open!;
        if (id === "printer-sheet") this.fillPrinterSheet();
        if (id === "grid-sheet") this.refreshGridSheet();
        ($(id) as HTMLDialogElement).showModal();
      }),
    );
    $("menu-button").addEventListener("click", () => {
      $("switch-camera").hidden = !(this.camera.active && this.camera.cameras.length > 1);
      $("torch").hidden = !(this.camera.active && this.camera.hasTorch);
      ($("menu-sheet") as HTMLDialogElement).showModal();
    });
    $("quality").addEventListener("click", () => {
      this.fillQualitySheet();
      ($("quality-sheet") as HTMLDialogElement).showModal();
    });
    $<HTMLInputElement>("file-input").addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      ($("menu-sheet") as HTMLDialogElement).close();
      if (file) void this.loadFile(file);
      input.value = "";
    });
    $("capture").addEventListener("click", () => void this.toggleCapture());
    $("measure").addEventListener("click", () => {
      if (this.ruler) this.setRuler(false);
      this.setTool(this.tool === "distance" ? "none" : "distance");
    });
    $("ruler").addEventListener("click", () => this.setRuler(!this.ruler));
    $("start-ruler").addEventListener("click", () => this.setRuler(true));
    $("ruler-shutter").addEventListener("click", () => void this.rulerShutter());
    $("ruler-retake").addEventListener("click", () => void this.rulerRetake());
    $("save").addEventListener("click", () => void this.exportPicture());
    $("view-image").addEventListener("click", () => this.setMode("image"));
    $("view-flat").addEventListener("click", () => this.setMode("flat"));
    $("clear-measurements").addEventListener("click", () => {
      this.measurements = [];
      this.selected = null;
    });
    $("switch-camera").addEventListener("click", () => void this.camera.switchCamera().then(() => this.useCameraSource()));
    $("torch").addEventListener("click", () => void this.camera.setTorch(!this.camera.torch));
    ($("printer-sheet") as HTMLDialogElement).addEventListener("close", () => this.savePrinterSheet());

    const o = this.overlayCanvas;
    o.addEventListener("pointerdown", (e) => this.pointerDown(e));
    o.addEventListener("pointermove", (e) => this.pointerMove(e));
    o.addEventListener("pointerup", (e) => this.pointerUp(e));
    o.addEventListener("pointercancel", (e) => this.pointerUp(e));
    o.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    o.addEventListener("dblclick", () => (this.zoom > 1.05 ? this.resetView() : this.zoomToPlate()));
  }

  private setTool(tool: "none" | "distance"): void {
    this.tool = tool;
    $("measure").classList.toggle("active", tool === "distance");
    this.stage.dataset.tool = tool;
    if (tool === "distance" && !this.mapping) this.showHint("Show the plate first, then measure", 2500);
  }

  private setRuler(on: boolean): void {
    this.ruler = on;
    this.rulerPoints = null;
    if (on) {
      this.setTool("none");
      if (this.sourceKind === "still") this.placeRuler();
      else if (this.sourceKind === "none") void this.startCamera();
    }
    $("ruler").classList.toggle("active", on);
    this.stage.dataset.ruler = on ? "on" : "off";
    this.updateRulerBar();
  }

  /** The shutter of the photo ruler: start the camera, or take the photo. */
  private async rulerShutter(): Promise<void> {
    if (this.takingPhoto) return;
    if (!this.camera.active) {
      await this.startCamera();
      return;
    }
    if (this.sourceKind !== "camera") this.useCameraSource();
    await this.toggleCapture();
  }

  private async rulerRetake(): Promise<void> {
    this.rulerPoints = null;
    if (this.camera.active) this.useCameraSource();
    else await this.startCamera();
    this.updateRulerBar();
  }

  /** Two markers on the new photo: across the plate if there is one, otherwise across the middle of the view. */
  private placeRuler(): void {
    if (!this.source) return;
    let a: Xy;
    let b: Xy;
    if (this.mapping && this.plate) {
      const area = this.plate.measurementArea;
      const d = (area.kind === "square" ? area.half : area.radius) * 0.5;
      const pa = this.mapping.toImage(platePoint(-d, 0));
      const pb = this.mapping.toImage(platePoint(d, 0));
      a = { x: pa.u, y: pa.v };
      b = { x: pb.u, y: pb.v };
    } else {
      const v = this.view();
      const centre = fromScreen(v, { x: this.width / 2, y: this.height / 2 });
      const reach = Math.min(this.width, this.height) * 0.25 / v.scale;
      a = { x: centre.x - reach, y: centre.y };
      b = { x: centre.x + reach, y: centre.y };
    }
    this.rulerPoints = [this.clampToImage(a), this.clampToImage(b)];
    this.updateRulerBar();
    this.showHint("Drag A and B to the ends of what you measure", 3000);
  }

  private clampToImage(p: Xy): Xy {
    const w = this.source?.width ?? 1;
    const h = this.source?.height ?? 1;
    return { x: Math.max(0, Math.min(w, p.x)), y: Math.max(0, Math.min(h, p.y)) };
  }

  private rulerReading(): RulerReading | null {
    if (!this.rulerPoints) return null;
    if (!this.mapping || !this.analysis) return { lengthMm: null, uncertaintyMm: NaN };
    const [a, b] = this.rulerPoints.map((p) => this.mapping!.toPlate(imagePoint(p.x, p.y)));
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!Number.isFinite(length)) return { lengthMm: null, uncertaintyMm: NaN };
    const mid = platePoint((a.x + b.x) / 2, (a.y + b.y) / 2);
    return { lengthMm: length, uncertaintyMm: lengthUncertaintyMm(length, this.uncertaintyContext(mid), ENDPOINT_PIXELS.manual) };
  }

  private rulerText(): { text: string; sub: string; detail: string } | null {
    const reading = this.rulerReading();
    if (!reading) return null;
    if (reading.lengthMm === null) return { text: "? mm", sub: "", detail: "No plate in this photo" };
    const f = formatLength(reading.lengthMm, reading.uncertaintyMm);
    return { text: f.text, sub: f.uncertainty ? f.uncertainty.replace(` ${f.unit}`, "") : "", detail: f.uncertainty || "Drag A and B" };
  }

  private updateRulerBar(): void {
    const still = this.sourceKind === "still";
    $("ruler-bar").hidden = !this.ruler;
    $("ruler-shutter").hidden = still;
    ($("ruler-shutter") as HTMLButtonElement).disabled = this.takingPhoto;
    $("ruler-retake").hidden = !still;
    $("ruler-readout").hidden = !still || !this.rulerPoints;
  }

  private updateRulerReadout(): void {
    if (!this.ruler) return;
    const t = this.rulerText();
    const value = t?.text ?? "";
    const detail = t?.detail ?? "";
    if ($("ruler-value").textContent !== value) $("ruler-value").textContent = value;
    if ($("ruler-detail").textContent !== detail) $("ruler-detail").textContent = detail;
  }

  private setMode(mode: ViewMode): void {
    if (mode === "flat" && !this.mapping) {
      this.showHint("The flat view needs the plate", 2000);
      return;
    }
    this.mode = mode;
    $("view-image").classList.toggle("active", mode === "image");
    $("view-flat").classList.toggle("active", mode === "flat");
    this.resetView();
  }

  private resetView(): void {
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
  }

  /** In a still picture, fill the screen with the plate (with a margin). */
  private zoomToPlate(): void {
    if (!this.mapping || !this.plate || this.mode !== "image") return;
    const s = printerScale(this.settings);
    const half = (plateSize(this.plate) / 2) * Math.max(s.x, s.y) * 1.08;
    const corners = [[-half, -half], [half, -half], [half, half], [-half, half]].map(([x, y]) => applyMat3(this.mapping!.plateToImage, x, y));
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const b = this.contentBounds();
    const fit = Math.min(this.width / b.w, this.height / b.h);
    const want = Math.min(this.width / box.w, this.height / box.h);
    this.zoom = Math.max(1, Math.min(this.maxZoom(), want / fit));
    this.pan = { x: box.x + box.w / 2 - (b.x + b.w / 2), y: box.y + box.h / 2 - (b.y + b.h / 2) };
    this.clampPan();
  }

  private buildGridSheet(): void {
    const chips = $("grid-spacings");
    const make = (label: string, value: "auto" | number) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.dataset.value = String(value);
      b.addEventListener("click", () => {
        this.settings.gridSpacing = value;
        void this.settingsStore.save(this.settings);
        this.refreshGridSheet();
      });
      chips.append(b);
    };
    make("Auto", "auto");
    for (const s of GRID_SPACINGS) make(formatSpacing(s), s);
    const colours = $("grid-colours");
    for (const c of GRID_COLOURS) {
      const b = document.createElement("button");
      b.type = "button";
      b.title = c.name;
      b.style.background = `rgb(${c.rgb.join(",")})`;
      b.addEventListener("click", () => {
        this.settings.gridColour = c.rgb;
        void this.settingsStore.save(this.settings);
        this.refreshGridSheet();
      });
      colours.append(b);
    }
    const opacity = $<HTMLInputElement>("grid-opacity");
    opacity.addEventListener("input", () => {
      this.settings.gridOpacity = Number(opacity.value);
      void this.settingsStore.save(this.settings);
    });
    for (const [id, key] of [["grid-visible", "gridVisible"], ["crosshair", "crosshair"], ["auto-measure", "autoMeasure"]] as const) {
      const input = $<HTMLInputElement>(id);
      input.addEventListener("change", () => {
        this.settings[key] = input.checked;
        void this.settingsStore.save(this.settings);
      });
    }
  }

  private refreshGridSheet(): void {
    const optical = this.analysis && Number.isFinite(this.analysis.pixelsPerMm) ? this.analysis.pixelsPerMm : NaN;
    const limit = Number.isFinite(optical) ? opticalLimit(optical) : null;
    $("grid-spacings").querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
      const value = b.dataset.value === "auto" ? "auto" : Number(b.dataset.value);
      b.classList.toggle("active", value === this.settings.gridSpacing);
      b.classList.toggle("blurry", typeof value === "number" && limit !== null && value < limit);
    });
    $("grid-note").textContent =
      limit !== null
        ? `This picture can show lines down to ${formatSpacing(limit)}. Finer lines are hidden: the camera cannot see them.`
        : "Show the plate to see which lines the camera can resolve.";
    $<HTMLInputElement>("grid-opacity").value = String(this.settings.gridOpacity);
    $<HTMLInputElement>("grid-visible").checked = this.settings.gridVisible;
    $<HTMLInputElement>("crosshair").checked = this.settings.crosshair;
    $<HTMLInputElement>("auto-measure").checked = this.settings.autoMeasure;
    $("grid-colours").querySelectorAll<HTMLButtonElement>("button").forEach((b, i) => {
      b.classList.toggle("active", GRID_COLOURS[i].rgb.join() === this.settings.gridColour.join());
    });
  }

  private buildPlatesList(): void {
    const list = $("plates-list");
    const add = (href: string, title: string, note: string) => {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      a.innerHTML = `<span>${title}<br><small>${note}</small></span><svg viewBox="0 0 24 24"><use href="#i-print" /></svg>`;
      list.append(a);
    };
    for (const plate of PLATES) add(`plates/micrometerio-${plate.id}.pdf`, plate.label, plate.purpose);
    add("plates/micrometerio-all-plates.pdf", "All plates", "Every plate, one per A4 page");
  }

  private fillPrinterSheet(): void {
    $<HTMLInputElement>("printer-x").value = String(this.settings.printerBarX);
    $<HTMLInputElement>("printer-y").value = String(this.settings.printerBarY);
    $<HTMLInputElement>("min-markers").value = String(this.settings.minMarkers);
  }

  private savePrinterSheet(): void {
    const dialog = $("printer-sheet") as HTMLDialogElement;
    if (dialog.returnValue === "reset") {
      this.settings.printerBarX = 100;
      this.settings.printerBarY = 100;
      this.settings.minMarkers = 3;
    } else if (dialog.returnValue === "ok") {
      const read = (id: string, fallback: number, min: number, max: number) => {
        const v = Number($<HTMLInputElement>(id).value);
        return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
      };
      this.settings.printerBarX = read("printer-x", 100, 90, 110);
      this.settings.printerBarY = read("printer-y", 100, 90, 110);
      this.settings.minMarkers = Math.round(read("min-markers", 3, 1, 8));
    } else {
      return;
    }
    void this.settingsStore.save(this.settings);
    if (this.sourceKind === "still") void this.analyseStill();
  }

  private fillQualitySheet(): void {
    const a = this.analysis;
    const rows: [string, string][] = [];
    if (a && this.plate) {
      rows.push(["Plate", this.plate.label]);
      rows.push(["Markers used", `${a.markers.filter((m) => m.inlier).length} of ${this.plate.markers.length}`]);
      rows.push(["Spread of markers", `${Math.round(a.coverage * 100)} %`]);
      rows.push(["Camera pixels per mm", a.pixelsPerMm.toFixed(1)]);
      rows.push(["Finest grid it can show", formatSpacing(opticalLimit(a.pixelsPerMm))]);
      rows.push(["Viewing angle", `${Math.round(a.obliquenessDeg)}°`]);
      rows.push(["Marker fit (reprojection)", `${a.rmsPixels.toFixed(2)} px`]);
      rows.push(["Edge sharpness", Number.isFinite(a.edgeWidth) ? `${a.edgeWidth.toFixed(1)} px` : "?"]);
      rows.push(["Steadiness", Number.isFinite(this.jitterMm) ? `${this.jitterMm.toFixed(2)} mm` : "still picture"]);
      rows.push(["Printer check (optional)", printerCalibrated(this.settings) ? "done" : "not done"]);
      rows.push(["Lens calibration", "not available yet"]);
      rows.push(["Picture", `${a.width} × ${a.height}`]);
      rows.push(["Time", `${(a.milliseconds.detect + a.milliseconds.pose + a.milliseconds.blobs).toFixed(0)} ms`]);
    } else {
      rows.push(["Plate", "not found"]);
    }
    for (const hint of this.quality.hints) rows.push(["Tip", HINT_TEXT[hint]]);
    $("quality-details").innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
  }

  private hintTimer = 0;
  private hintUntil = 0;
  private showHint(text: string, ms: number): void {
    const el = $("hint");
    el.textContent = text;
    el.hidden = false;
    this.hintUntil = performance.now() + ms;
    window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => (el.hidden = true), ms);
  }

  // endregion

  // region Sources

  private async startCamera(): Promise<void> {
    if (!Camera.supported) {
      this.showHint("This browser cannot use the camera. Open a photo instead.", 4000);
      return;
    }
    try {
      await this.camera.start();
      this.useCameraSource();
    } catch (error) {
      console.warn(error);
      this.showHint("The camera did not start. Allow the camera, or open a photo.", 4000);
    }
  }

  private useCameraSource(): void {
    const video = this.camera.video;
    this.still?.close();
    this.still = null;
    this.sourceKind = "camera";
    this.frozen = false;
    this.source = { element: video, width: video.videoWidth || 1280, height: video.videoHeight || 720, version: 0, live: true };
    $("welcome").hidden = true;
    this.updateCaptureButton();
    this.resetAnalysis();
    this.rulerPoints = null;
    this.updateRulerBar();
  }

  private resetAnalysis(): void {
    this.analysis = null;
    this.detections.reset();
    this.mapping = null;
    this.blobs = [];
    this.lastCentre = null;
    this.jitterMm = NaN;
  }

  private async setStill(bitmap: ImageBitmap): Promise<void> {
    if (this.still && this.still !== bitmap) this.still.close();
    this.still = bitmap;
    this.stillVersion++;
    this.sourceKind = "still";
    this.detections.reset();
    this.source = { element: bitmap, width: bitmap.width, height: bitmap.height, version: this.stillVersion, live: false };
    $("welcome").hidden = true;
    this.updateCaptureButton();
    this.resetView();
    this.rulerPoints = null;
    this.updateRulerBar();
    await this.analyseStill();
    if (this.ruler && this.still === bitmap) this.placeRuler();
  }

  private async analyseStill(): Promise<void> {
    if (!this.still) return;
    this.analysingStill = true;
    this.showHint("Looking closely…", 1500);
    try {
      const copy = await createImageBitmap(this.still);
      const analysis = await this.vision.analyse(copy, this.analyseOptions(false));
      this.applyAnalysis(analysis, false);
      if (!this.mapping) this.showHint("No plate found in this picture", 3000);
      else {
        $("hint").hidden = true;
        this.zoomToPlate();
        const ripple = this.mapping.toImage(platePoint(0, 0));
        this.sparkles.push(...burst(this.toDevice(ripple), this.dpr, 14));
      }
    } catch (error) {
      console.error(error);
      this.showHint("Could not read this picture", 3000);
    } finally {
      this.analysingStill = false;
    }
  }

  private async loadSample(name: string): Promise<void> {
    try {
      const response = await fetch(`samples/${name}.jpg`);
      if (!response.ok) throw new Error(String(response.status));
      const bitmap = await createImageBitmap(await response.blob());
      this.camera.stop();
      this.measurements = [];
      await this.setStill(bitmap);
    } catch (error) {
      console.error(error);
      this.showHint("The sample could not be loaded", 3000);
    }
  }

  private async loadFile(file: File): Promise<void> {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      this.camera.stop();
      this.measurements = [];
      await this.setStill(bitmap);
    } catch (error) {
      console.error(error);
      this.showHint("This file is not a picture I can open", 3000);
    }
  }

  private async toggleCapture(): Promise<void> {
    if (this.sourceKind === "camera" && !this.frozen) {
      this.frozen = true;
      this.takingPhoto = true;
      this.updateCaptureButton();
      this.updateRulerBar();
      this.showHint("Capturing…", 1200);
      let photo: Awaited<ReturnType<Camera["takePhoto"]>>;
      try {
        photo = await this.camera.takePhoto();
      } catch (error) {
        console.error(error);
        this.frozen = false;
        this.showHint("The photo did not work. Try again.", 2500);
        return;
      } finally {
        this.takingPhoto = false;
        this.updateCaptureButton();
        this.updateRulerBar();
      }
      const { bitmap, highResolution } = photo;
      // Measurements stay: they are in plate millimetres.
      await this.setStill(bitmap);
      this.frozen = true;
      this.updateCaptureButton();
      if (highResolution) this.showHint(`Photo ${bitmap.width} × ${bitmap.height}`, 1800);
      return;
    }
    if (this.camera.active || this.sourceKind === "still") {
      if (!this.camera.active) {
        await this.startCamera();
        return;
      }
      this.useCameraSource();
      return;
    }
    await this.startCamera();
  }

  private updateCaptureButton(): void {
    const button = $("capture");
    const live = this.sourceKind === "camera" && !this.frozen;
    const icon = live ? "#i-capture" : "#i-live";
    const label = live ? "Capture" : this.camera.active || this.frozen ? "Live" : "Camera";
    button.innerHTML = `<svg viewBox="0 0 24 24"><use href="${icon}" /></svg><span>${label}</span>`;
    button.classList.toggle("frozen", !live && this.sourceKind !== "none");
  }

  private analyseOptions(live: boolean) {
    const base = live ? LIVE_OPTIONS : STILL_OPTIONS;
    return { ...base, minMarkers: this.settings.minMarkers, printerScale: printerScale(this.settings), blobs: this.settings.autoMeasure };
  }

  private pumpCamera(): void {
    if (this.sourceKind !== "camera" || this.frozen || this.vision.busy || this.analysingStill) return;
    const video = this.camera.video;
    if (video.readyState < 2 || video.videoWidth === 0) return;
    if (this.source && (this.source.width !== video.videoWidth || this.source.height !== video.videoHeight)) {
      this.source = { ...this.source, width: video.videoWidth, height: video.videoHeight };
    }
    void createImageBitmap(video)
      .then((bitmap) => this.vision.analyse(bitmap, this.analyseOptions(true)))
      .then((analysis) => {
        if (this.sourceKind === "camera" && !this.frozen) this.applyAnalysis(analysis, true);
      })
      .catch(() => undefined);
  }

  // endregion

  // region Analysis

  private now(): number {
    return (performance.now() - this.start) / 1000;
  }

  private applyAnalysis(analysis: Analysis, live: boolean): void {
    const t = this.now();
    // A still picture is a new picture: its markers are revealed afresh.
    if (!live) this.detections.reset();
    this.detections.update(
      analysis.markers.map((m) => ({ id: m.id, corners: m.corners.map(([x, y]) => ({ x, y })), rejected: m.inlier === false })),
      t,
    );
    const mapping = analysis.plateToImage ? PlaneMapping.fromPlateToImage(analysis.plateToImage) : null;
    const plate = analysis.plateId ? plateById(analysis.plateId) ?? null : null;
    if (mapping && plate) {
      if (this.plate?.id !== plate.id) {
        this.measurements = [];
        this.selected = null;
      }
      if (t - this.plateSeenAt > 1 || this.plate?.id !== plate.id) this.lockStart = t;
      // Steadiness: how far the plate centre moved, in mm.
      const centre = applyMat3(mapping.plateToImage, 0, 0);
      if (live && this.lastCentre && Number.isFinite(analysis.pixelsPerMm)) {
        const moved = Math.hypot(centre.x - this.lastCentre.x, centre.y - this.lastCentre.y) / analysis.pixelsPerMm;
        this.jitterMm = Number.isFinite(this.jitterMm) ? 0.7 * this.jitterMm + 0.3 * moved : moved;
      } else if (!live) {
        this.jitterMm = NaN;
      }
      this.lastCentre = centre;
      this.mapping = mapping;
      this.plate = plate;
      this.plateSeenAt = t;
      this.analysis = analysis;
      this.updateBlobs(analysis.blobs, t, live);
    } else if (!live || t - this.plateSeenAt > PLATE_GRACE_S) {
      this.mapping = null;
      this.analysis = analysis;
      this.blobs = [];
      if (!live) this.plate = null;
      this.lastCentre = null;
    }

    // Marker states for the effects.
    const shown = plate ?? this.plate;
    if (shown) {
      for (const marker of shown.markers) {
        const found = analysis.markers.find((m) => m.id === marker.id);
        const state: MarkerView["state"] = found?.inlier === true ? "seen" : found?.inlier === false ? "rejected" : "missing";
        const previous = this.markerSince.get(marker.id);
        if (!previous || previous.state !== state) this.markerSince.set(marker.id, { state, since: t });
      }
    }

    const a = this.mapping ? analysis : null;
    this.quality = assessQuality({
      posed: this.mapping !== null,
      markersSeen: a ? a.markers.filter((m) => m.inlier).length : analysis.markers.length,
      markersTotal: (plate ?? this.plate)?.markers.length ?? 8,
      coverage: a?.coverage ?? 0,
      rmsPixels: a?.rmsPixels ?? NaN,
      pixelsPerMm: a?.pixelsPerMm ?? 0,
      obliquenessDeg: a?.obliquenessDeg ?? 0,
      edgeWidthPixels: a?.edgeWidth ?? NaN,
      jitterMm: live ? this.jitterMm : NaN,
      lensCalibrated: false,
      outliers: a?.outliers ?? 0,
    });
    this.updateStatus();
  }

  private updateBlobs(found: readonly BlobData[], t: number, live: boolean): void {
    if (!live) {
      this.blobs = found.map((data) => ({ data, since: t, seen: t }));
      return;
    }
    // Follow the objects from frame to frame, smoothing their lines.
    const next: TrackedBlob[] = [];
    const smooth = (a: Xy, b: Xy) => ({ x: a.x + 0.4 * (b.x - a.x), y: a.y + 0.4 * (b.y - a.y) });
    const smoothSeg = (old: BlobData["length"] | null, now: BlobData["length"] | null) => {
      if (!old || !now) return now;
      // Endpoints may come in either order.
      const swap = Math.hypot(old.a.x - now.b.x, old.a.y - now.b.y) < Math.hypot(old.a.x - now.a.x, old.a.y - now.a.y);
      const na = swap ? now.b : now.a;
      const nb = swap ? now.a : now.b;
      const a = smooth(old.a, na);
      const b = smooth(old.b, nb);
      return { a, b, length: old.length + 0.4 * (now.length - old.length) };
    };
    for (const data of found) {
      const match = this.blobs.find((b) => Math.hypot(b.data.centroid.x - data.centroid.x, b.data.centroid.y - data.centroid.y) < Math.max(1.5, data.length.length * 0.3));
      if (match) {
        const length = smoothSeg(match.data.length, data.length)!;
        next.push({
          data: { ...data, length, width: smoothSeg(match.data.width, data.width), thinnest: smoothSeg(match.data.thinnest, data.thinnest) },
          since: match.since,
          seen: t,
        });
      } else {
        next.push({ data, since: t, seen: t });
      }
    }
    // Keep lost objects for a moment.
    for (const b of this.blobs) if (!next.some((n) => n.since === b.since) && t - b.seen < 0.4) next.push(b);
    this.blobs = next;
  }

  private updateStatus(): void {
    const q = $("quality");
    q.dataset.level = this.quality.level;
    const word = !this.mapping ? "No plate" : this.quality.level === "green" ? "Good" : this.quality.level === "yellow" ? "Careful" : "Move";
    q.querySelector(".quality-text")!.textContent = word;
    $("info-plate").textContent = this.plate && this.mapping ? this.plate.label : "No plate";
    const hint = this.quality.hints.find((h) => h !== "lens-uncalibrated");
    if (this.sourceKind === "camera" && !this.frozen && hint && performance.now() > this.hintUntil - 200) {
      const el = $("hint");
      if (el.textContent !== HINT_TEXT[hint] || el.hidden) {
        el.textContent = HINT_TEXT[hint];
        el.hidden = false;
      }
    } else if (this.sourceKind === "camera" && !hint && performance.now() > this.hintUntil) {
      $("hint").hidden = true;
    }
    const flat = $<HTMLButtonElement>("view-flat");
    flat.disabled = !this.mapping;
    if (!this.mapping && this.mode === "flat") this.setMode("image");
  }

  private uncertaintyContext(at: PlatePoint): UncertaintyContext {
    const a = this.analysis!;
    return {
      pixelsPerMm: this.mapping ? this.mapping.pixelsPerMillimetreAt(at) : a.pixelsPerMm,
      rmsPixels: Number.isFinite(a.rmsPixels) ? a.rmsPixels : 1,
      corners: a.corners,
      printerCalibrated: printerCalibrated(this.settings),
      lensCalibrated: false,
    };
  }

  // endregion

  // region View geometry

  private resize(): void {
    const rect = this.stage.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.width = Math.max(1, Math.round(rect.width * this.dpr));
    this.height = Math.max(1, Math.round(rect.height * this.dpr));
    this.renderer?.resize(this.width, this.height);
    this.overlayCanvas.width = this.width;
    this.overlayCanvas.height = this.height;
  }

  /** The content bounds: the picture (image mode) or the plate (flat mode). */
  private contentBounds(): { x: number; y: number; w: number; h: number } {
    if (this.mode === "flat" && this.plate) {
      const s = printerScale(this.settings);
      const half = (plateSize(this.plate) / 2) * Math.max(s.x, s.y) * 1.12;
      return { x: -half, y: -half, w: 2 * half, h: 2 * half };
    }
    const w = this.source?.width ?? 1280;
    const h = this.source?.height ?? 720;
    return { x: 0, y: 0, w, h };
  }

  private view(): ViewTransform {
    const b = this.contentBounds();
    const fit = Math.min(this.width / b.w, this.height / b.h);
    const scale = fit * this.zoom;
    const cx = b.x + b.w / 2 + this.pan.x;
    const cy = b.y + b.h / 2 + this.pan.y;
    return { scale, offsetX: this.width / 2 - cx * scale, offsetY: this.height / 2 - cy * scale };
  }

  private maxZoom(): number {
    // Up to 12 screen pixels per camera pixel.
    const b = this.contentBounds();
    const fit = Math.min(this.width / b.w, this.height / b.h);
    const perContent = this.mode === "flat" && this.analysis ? this.analysis.pixelsPerMm : 1;
    return Math.max(2, (12 * perContent) / fit);
  }

  private clampPan(): void {
    const b = this.contentBounds();
    this.pan.x = Math.max(-b.w / 2, Math.min(b.w / 2, this.pan.x));
    this.pan.y = Math.max(-b.h / 2, Math.min(b.h / 2, this.pan.y));
  }

  /** Image px -> device px (image mode only; flat mode uses plate mm). */
  private toDevice(p: { u: number; v: number }): Xy {
    const v = this.view();
    if (this.mode === "flat" && this.mapping) {
      const q = this.mapping.toPlate(p as never);
      return { x: q.x * v.scale + v.offsetX, y: q.y * v.scale + v.offsetY };
    }
    return { x: p.u * v.scale + v.offsetX, y: p.v * v.scale + v.offsetY };
  }

  /** Image px -> device px for any scene (the live view or an export). */
  private imageToScreen(scene: { mode: ViewMode; view: ViewTransform; mapping: PlaneMapping | null }, p: Xy): Xy | null {
    if (scene.mode === "flat") {
      if (!scene.mapping) return null;
      const q = applyMat3(scene.mapping.imageToPlate, p.x, p.y);
      return Number.isFinite(q.x) ? toScreen(scene.view, q) : null;
    }
    return toScreen(scene.view, p);
  }

  /** Device px -> image px. */
  private deviceToImage(p: Xy): Xy | null {
    const c = fromScreen(this.view(), p);
    if (this.mode !== "flat") return c;
    if (!this.mapping) return null;
    const q = applyMat3(this.mapping.plateToImage, c.x, c.y);
    return Number.isFinite(q.x) ? q : null;
  }

  /** Device px -> plate mm (null without a plate). */
  private deviceToPlate(p: Xy): PlatePoint | null {
    if (!this.mapping) return null;
    const c = fromScreen(this.view(), p);
    if (this.mode === "flat") return platePoint(c.x, c.y);
    const q = applyMat3(this.mapping.imageToPlate, c.x, c.y);
    return Number.isFinite(q.x) ? platePoint(q.x, q.y) : null;
  }

  private sceneFor(view: ViewTransform): RenderScene {
    return {
      width: this.width,
      height: this.height,
      source: this.source,
      mode: this.mode,
      view,
      mapping: this.mapping,
      plate: this.mapping ? this.plate : null,
      printerScale: printerScale(this.settings),
      markers: this.markerViews(),
      detections: this.detectionViews,
      grid: this.gridStyle(view),
      lockAge: this.now() - this.lockStart,
      searching: this.sourceKind === "camera" && !this.frozen && !this.mapping,
      time: this.now(),
      loupe: this.loupe,
    };
  }

  private markerViews(): MarkerView[] {
    if (!this.plate || !this.mapping) return [];
    const t = this.now();
    return this.plate.markers.map((marker) => {
      const s = this.markerSince.get(marker.id) ?? { state: "missing" as const, since: t };
      return { marker, state: s.state, age: t - s.since };
    });
  }

  private gridStyle(view: ViewTransform) {
    const optical = this.analysis && Number.isFinite(this.analysis.pixelsPerMm) ? this.analysis.pixelsPerMm : 5;
    const screen = this.mode === "flat" ? view.scale : optical * view.scale;
    const minor = this.settings.gridSpacing === "auto" ? autoSpacing(optical, screen / this.dpr) : this.settings.gridSpacing;
    return {
      minor,
      major: majorSpacing(minor),
      opacity: this.settings.gridOpacity,
      colour: this.settings.gridColour,
      visible: this.settings.gridVisible,
    };
  }

  // endregion

  // region Pointer input

  private eventPoint(e: PointerEvent | WheelEvent): Xy {
    const rect = this.overlayCanvas.getBoundingClientRect();
    return { x: (e.clientX - rect.left) * this.dpr, y: (e.clientY - rect.top) * this.dpr };
  }

  private hitHandle(p: Xy): { measurement: Measurement; index: number } | null {
    let best: { measurement: Measurement; index: number } | null = null;
    let bestDistance = HANDLE_RADIUS_CSS * this.dpr;
    for (const measurement of this.measurements) {
      for (let index = 0; index < measurement.points.length; index++) {
        const s = this.plateToDevice(measurement.points[index]);
        if (!s) continue;
        const d = Math.hypot(s.x - p.x, s.y - p.y);
        if (d < bestDistance) {
          best = { measurement, index };
          bestDistance = d;
        }
      }
    }
    return best;
  }

  private hitRuler(p: Xy): number | null {
    if (!this.rulerPoints) return null;
    const scene = { mode: this.mode, view: this.view(), mapping: this.mapping };
    let best: number | null = null;
    let bestDistance = RULER_HANDLE_RADIUS_CSS * this.dpr;
    this.rulerPoints.forEach((q, i) => {
      const s = this.imageToScreen(scene, q);
      const d = s ? Math.hypot(s.x - p.x, s.y - p.y) : Infinity;
      if (d < bestDistance) {
        best = i;
        bestDistance = d;
      }
    });
    return best;
  }

  private plateToDevice(p: Xy): Xy | null {
    return plateToScreen({ mode: this.mode, view: this.view(), mapping: this.mapping } as RenderScene, p);
  }

  private pointerDown(e: PointerEvent): void {
    this.overlayCanvas.setPointerCapture(e.pointerId);
    const p = this.eventPoint(e);
    this.pointers.set(e.pointerId, { id: e.pointerId, x: p.x, y: p.y, startX: p.x, startY: p.y });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const centre = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (this.drag?.kind === "point" && this.drag.created) this.removeMeasurement(this.drag.measurement);
      this.drag = { kind: "pinch", distance: Math.hypot(a.x - b.x, a.y - b.y), centre, zoom: this.zoom, anchor: fromScreen(this.view(), centre) };
      this.loupe = null;
      return;
    }
    if (this.pointers.size > 2) return;
    if (this.ruler && this.rulerPoints) {
      const hit = this.hitRuler(p);
      if (hit !== null) {
        // Keep the offset between the finger and the marker: grabbing it must not make it jump.
        const s = this.imageToScreen({ mode: this.mode, view: this.view(), mapping: this.mapping }, this.rulerPoints[hit])!;
        this.drag = { kind: "ruler", index: hit, grab: { x: s.x - p.x, y: s.y - p.y } };
        this.updateLoupe(s);
        return;
      }
    }
    if (this.tool === "distance" && this.mapping) {
      const hit = this.hitHandle(p);
      if (hit) {
        this.drag = { kind: "point", measurement: hit.measurement, index: hit.index, created: false, moved: false };
        this.selected = hit.measurement;
      } else {
        const at = this.deviceToPlate(p);
        if (!at) return;
        const pending = this.measurements.find((m) => m.points.length === 1);
        if (pending) {
          pending.points.push(at);
          this.drag = { kind: "point", measurement: pending, index: 1, created: false, moved: false };
        } else {
          const m: Measurement = { id: this.nextMeasurementId++, tool: distanceTool, points: [at, at] };
          this.measurements.push(m);
          this.drag = { kind: "point", measurement: m, index: 1, created: true, moved: false };
        }
        this.selected = this.drag.measurement;
      }
      this.updateLoupe(p);
      return;
    }
    this.drag = { kind: "pan", lastX: p.x, lastY: p.y };
  }

  private pointerMove(e: PointerEvent): void {
    const pointer = this.pointers.get(e.pointerId);
    if (!pointer) return;
    const p = this.eventPoint(e);
    pointer.x = p.x;
    pointer.y = p.y;
    const drag = this.drag;
    if (!drag) return;
    if (drag.kind === "pinch" && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const centre = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      this.zoom = Math.max(1, Math.min(this.maxZoom(), (drag.zoom * distance) / Math.max(drag.distance, 1)));
      // Keep the content point under the fingers' centre.
      const bnds = this.contentBounds();
      const fit = Math.min(this.width / bnds.w, this.height / bnds.h);
      const scale = fit * this.zoom;
      this.pan.x = drag.anchor.x - (centre.x - this.width / 2) / scale - (bnds.x + bnds.w / 2);
      this.pan.y = drag.anchor.y - (centre.y - this.height / 2) / scale - (bnds.y + bnds.h / 2);
      this.clampPan();
    } else if (drag.kind === "pan") {
      const scale = this.view().scale;
      this.pan.x -= (p.x - drag.lastX) / scale;
      this.pan.y -= (p.y - drag.lastY) / scale;
      drag.lastX = p.x;
      drag.lastY = p.y;
      this.clampPan();
    } else if (drag.kind === "ruler" && this.rulerPoints) {
      const at = { x: p.x + drag.grab.x, y: p.y + drag.grab.y };
      const q = this.deviceToImage(at);
      if (q) this.rulerPoints[drag.index] = this.clampToImage(q);
      this.updateLoupe(at);
    } else if (drag.kind === "point") {
      const at = this.deviceToPlate(p);
      if (at) drag.measurement.points[drag.index] = at;
      if (Math.hypot(p.x - pointer.startX, p.y - pointer.startY) > 6 * this.dpr) drag.moved = true;
      this.updateLoupe(p);
    }
  }

  private pointerUp(e: PointerEvent): void {
    this.pointers.delete(e.pointerId);
    const drag = this.drag;
    if (drag?.kind === "point") {
      const m = drag.measurement;
      if (drag.created && !drag.moved) {
        // A tap: the first point; the next tap sets the second.
        m.points = [m.points[0]];
      } else if (m.points.length === 2) {
        this.measurementAges.set(m.id, this.now());
        const mid = this.plateToDevice({ x: (m.points[0].x + m.points[1].x) / 2, y: (m.points[0].y + m.points[1].y) / 2 });
        if (mid && (drag.created || !drag.moved || drag.index === 1)) this.sparkles.push(...burst(mid, this.dpr));
      }
    }
    if (this.pointers.size === 0) {
      this.drag = null;
      this.loupe = null;
    } else if (this.pointers.size === 1 && drag?.kind === "pinch") {
      const rest = [...this.pointers.values()][0];
      this.drag = { kind: "pan", lastX: rest.x, lastY: rest.y };
    }
  }

  private removeMeasurement(m: Measurement): void {
    this.measurements = this.measurements.filter((x) => x !== m);
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    const p = this.eventPoint(e);
    const anchor = fromScreen(this.view(), p);
    this.zoom = Math.max(1, Math.min(this.maxZoom(), this.zoom * Math.exp(-e.deltaY * 0.0015)));
    const b = this.contentBounds();
    const scale = Math.min(this.width / b.w, this.height / b.h) * this.zoom;
    this.pan.x = anchor.x - (p.x - this.width / 2) / scale - (b.x + b.w / 2);
    this.pan.y = anchor.y - (p.y - this.height / 2) / scale - (b.y + b.h / 2);
    this.clampPan();
  }

  private updateLoupe(p: Xy): void {
    const radius = LOUPE_RADIUS_CSS * this.dpr;
    // Above the finger, or below it near the top edge.
    const above = p.y - radius * 1.6 > radius * 0.5;
    const centre = { x: Math.max(radius, Math.min(this.width - radius, p.x)), y: above ? p.y - radius * 1.6 : p.y + radius * 1.6 };
    this.loupe = { centre, source: p, radius, magnification: LOUPE_MAGNIFICATION };
  }

  // endregion

  // region Drawing

  private frame(time: number): void {
    const dt = Math.min(0.1, (time - this.lastFrameTime) / 1000);
    this.lastFrameTime = time;
    this.pumpCamera();
    this.detectionViews = this.detections.views(this.now(), dt, this.sourceKind !== "camera" || this.frozen);
    const view = this.view();
    const scene = this.sceneFor(view);
    try {
      this.renderer?.render(scene);
    } catch (error) {
      console.error("Renderer failed, falling back to Canvas 2D", error);
      this.renderer = new CanvasRenderer(this.replacePictureCanvas());
    }
    this.sparkles = stepSparkles(this.sparkles, dt);
    drawOverlay(this.overlay, this.overlayScene(scene));
    this.updateInfo(scene);
    $("clear-measurements").hidden = this.measurements.length === 0;
    this.updateRulerReadout();
    requestAnimationFrame((t) => this.frame(t));
  }

  /** A WebGPU canvas cannot get a 2D context: swap in a fresh canvas. */
  private replacePictureCanvas(): HTMLCanvasElement {
    const fresh = document.createElement("canvas");
    fresh.id = "picture";
    fresh.className = "layer";
    this.pictureCanvas.replaceWith(fresh);
    this.pictureCanvas = fresh;
    document.documentElement.dataset.renderer = "canvas";
    return fresh;
  }

  private lineLabel(a: Xy, b: Xy, colour: string, word: string, age: number, endpointPixels: number): LineLabel {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const mid = platePoint((a.x + b.x) / 2, (a.y + b.y) / 2);
    const uncertainty = this.analysis ? lengthUncertaintyMm(length, this.uncertaintyContext(mid), endpointPixels) : NaN;
    return { a, b, length, uncertainty, colour, word, age };
  }

  private overlayScene(scene: RenderScene): OverlayScene {
    const t = this.now();
    const valid = this.mapping !== null;
    const toScreen = (p: Xy) => plateToScreen(scene, p);
    const blobs: OverlayBlob[] =
      valid && this.settings.autoMeasure
        ? this.blobs.map((b, i) => {
            const age = t - b.since;
            const step = this.analysis?.blobStepMm ?? 0.1;
            const ppm = this.analysis?.pixelsPerMm ?? 5;
            const auto = Math.max(ENDPOINT_PIXELS.automatic, 0.35 * step * ppm);
            const lines: LineLabel[] = [this.lineLabel(b.data.length.a, b.data.length.b, PALETTE.long, "long", age, auto)];
            if (b.data.width) lines.push(this.lineLabel(b.data.width.a, b.data.width.b, PALETTE.wide, "wide", age - 0.12, auto));
            if (b.data.thinnest) lines.push(this.lineLabel(b.data.thinnest.a, b.data.thinnest.b, PALETTE.thin, "thin", age - 0.24, auto));
            return { hull: b.data.hull, lines, number: i + 1, age };
          })
        : [];
    const measurements = valid
      ? this.measurements.map((m) => ({
          points: m.points,
          selected: m === this.selected && this.drag?.kind === "point",
          label: m.points.length === 2 ? this.lineLabel(m.points[0], m.points[1], PALETTE.distance, "", t - (this.measurementAges.get(m.id) ?? t - 1), ENDPOINT_PIXELS.manual) : null,
        }))
      : [];
    let ruler: OverlayRuler | null = null;
    if (this.ruler && this.rulerPoints) {
      const a = this.imageToScreen(scene, this.rulerPoints[0]);
      const b = this.imageToScreen(scene, this.rulerPoints[1]);
      const t = this.rulerText();
      if (a && b && t) ruler = { a, b, active: this.drag?.kind === "ruler" ? this.drag.index : null, text: t.text, sub: t.sub };
    }
    let crosshair: OverlayScene["crosshair"] = null;
    if (this.settings.crosshair) {
      const at = { x: this.width / 2, y: this.height / 2 };
      crosshair = { at, plate: this.deviceToPlate(at) };
    }
    const centrePlate = this.deviceToPlate({ x: this.width / 2, y: this.height / 2 });
    let scaleBar: number | null = null;
    if (centrePlate && this.mapping) {
      const a = toScreen(centrePlate);
      const b = toScreen({ x: centrePlate.x + 1, y: centrePlate.y });
      const c = toScreen({ x: centrePlate.x, y: centrePlate.y + 1 });
      if (a && b && c) scaleBar = Math.sqrt(Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)));
    }
    const s = printerScale(this.settings);
    return {
      width: this.width,
      height: this.height,
      unit: this.dpr,
      time: t,
      toScreen,
      plateValid: valid,
      measurements: this.ruler ? [] : measurements,
      blobs: this.ruler ? [] : blobs,
      ruler,
      axisLabels: valid && this.settings.gridVisible && this.plate ? { major: scene.grid.major, extent: (this.plate.measurementArea.kind === "square" ? this.plate.measurementArea.half : this.plate.measurementArea.radius) * Math.max(s.x, s.y), colour: this.settings.gridColour } : null,
      scaleBar,
      crosshair,
      loupe: this.loupe,
      sparkles: this.sparkles,
    };
  }

  private updateInfo(scene: RenderScene): void {
    const grid = this.settings.gridVisible ? `Grid: ${formatSpacing(scene.grid.minor)}` : "Grid: off";
    const info = $("info-grid");
    if (info.textContent !== grid) info.textContent = grid;
    const zoom = `Zoom: ${this.zoom < 9.95 ? this.zoom.toFixed(1).replace(/\.0$/, "") : Math.round(this.zoom)}×`;
    const z = $("info-zoom");
    if (z.textContent !== zoom) z.textContent = zoom;
  }

  // endregion

  // region Test hooks

  /** For the end-to-end tests: what the app currently knows (read only). */
  testState() {
    const rect = this.overlayCanvas.getBoundingClientRect();
    return {
      plate: this.mapping ? this.plate?.id ?? null : null,
      quality: this.quality.level,
      renderer: this.renderer?.kind ?? "none",
      markers: this.analysis?.markers.length ?? -1,
      video: `${this.camera.video.videoWidth}x${this.camera.video.videoHeight}`,
      source: this.sourceKind,
      blobs: this.blobs.map((b) => ({ x: b.data.centroid.x, y: b.data.centroid.y, length: b.data.length.length, width: b.data.width?.length ?? null })),
      measurements: this.measurements.filter((m) => m.points.length === 2).map((m) => Math.hypot(m.points[1].x - m.points[0].x, m.points[1].y - m.points[0].y)),
      rect: { left: rect.left, top: rect.top },
      ruler: this.ruler ? { length: this.rulerReading()?.lengthMm ?? null, placed: this.rulerPoints !== null } : null,
    };
  }

  /** Page coordinates (CSS px) of the ruler's markers A and B. */
  rulerHandles(): Xy[] {
    if (!this.rulerPoints) return [];
    const rect = this.overlayCanvas.getBoundingClientRect();
    const scene = { mode: this.mode, view: this.view(), mapping: this.mapping };
    return this.rulerPoints.map((p) => this.imageToScreen(scene, p)).filter((p): p is Xy => p !== null).map((p) => ({ x: rect.left + p.x / this.dpr, y: rect.top + p.y / this.dpr }));
  }

  /** Page coordinates (CSS px) of a plate point. */
  pagePointOf(x: number, y: number): Xy | null {
    const p = this.plateToDevice({ x, y });
    if (!p) return null;
    const rect = this.overlayCanvas.getBoundingClientRect();
    return { x: rect.left + p.x / this.dpr, y: rect.top + p.y / this.dpr };
  }

  // endregion

  // region Export

  private async exportPicture(): Promise<void> {
    if (!this.source) {
      this.showHint("Take a picture first", 2000);
      return;
    }
    let element: ImageBitmap | HTMLCanvasElement | HTMLVideoElement = this.source.element;
    let grabbed: ImageBitmap | null = null;
    if (this.source.live) {
      grabbed = await this.camera.grabFrame();
      element = grabbed;
    }
    const w = this.source.width;
    const h = this.source.height;
    let width: number;
    let height: number;
    let view: ViewTransform;
    if (this.mode === "flat" && this.mapping && this.plate) {
      const ppm = Math.min(this.analysis?.pixelsPerMm ?? 8, 40);
      const b = this.contentBounds();
      const k = Math.min(ppm, 4000 / b.w);
      width = Math.round(b.w * k);
      height = Math.round(b.h * k);
      view = { scale: k, offsetX: -b.x * k, offsetY: -b.y * k };
    } else {
      width = w;
      height = h;
      view = { scale: 1, offsetX: 0, offsetY: 0 };
    }
    const unit = Math.max(1, Math.max(width, height) / 1100);
    const footer = Math.round(44 * unit);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height + footer;
    const ctx = canvas.getContext("2d")!;
    const scene: RenderScene = {
      ...this.sceneFor(view),
      width,
      height,
      view,
      source: { ...this.source, element, live: false },
      loupe: null,
      searching: false,
      lockAge: 10,
      markers: [],
      detections: [],
    };
    drawPictureForExport(ctx, scene, unit);
    const overlayCanvas = document.createElement("canvas");
    overlayCanvas.width = width;
    overlayCanvas.height = height;
    const base = this.overlayScene(scene);
    drawOverlay(overlayCanvas.getContext("2d")!, {
      ...base,
      width,
      height,
      unit,
      time: this.now() + 10,
      toScreen: (p) => plateToScreen(scene, p),
      measurements: base.measurements.map((m) => ({ ...m, selected: false, label: m.label ? { ...m.label, age: 10 } : null })),
      blobs: base.blobs.map((b) => ({ ...b, age: 10, lines: b.lines.map((l) => ({ ...l, age: 10 })) })),
      ruler: base.ruler ? { ...base.ruler, active: null } : null,
      crosshair: null,
      loupe: null,
      sparkles: [],
      scaleBar: null,
    });
    ctx.drawImage(overlayCanvas, 0, 0);
    // The footer: what, when, how good.
    ctx.fillStyle = "#14302f";
    ctx.fillRect(0, height, width, footer);
    ctx.fillStyle = "#e9fff8";
    ctx.font = `700 ${Math.round(17 * unit)}px system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    const date = new Date();
    const stamp = `${date.toISOString().slice(0, 10)} ${date.toTimeString().slice(0, 5)}`;
    const quality = this.mapping ? { green: "good", yellow: "careful", red: "poor" }[this.quality.level] : "no plate";
    const plate = this.plate && this.mapping ? this.plate.id : "no plate";
    const reading = this.ruler ? this.rulerReading() : null;
    const values = this.ruler
      ? reading?.lengthMm != null
        ? [`ruler ${formatLength(reading.lengthMm, reading.uncertaintyMm).text}`]
        : []
      : this.measurements
          .filter((m) => m.points.length === 2)
          .map((m) => formatLength(Math.hypot(m.points[1].x - m.points[0].x, m.points[1].y - m.points[0].y)).text);
    ctx.fillText(`MICROMETERIO · ${stamp} · plate ${plate} · quality ${quality} · grid ${formatSpacing(scene.grid.minor)}${values.length ? " · " + values.join(", ") : ""}`, 12 * unit, height + footer / 2);
    grabbed?.close();

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return;
    const name = `micrometerio-${date.toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    this.showHint("Saved!", 1500);
  }

  // endregion
}
