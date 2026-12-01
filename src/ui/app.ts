// The application: connects the camera, the vision workers, the renderers and
// the controls. Two modes:
//
// * Record: the live camera, with only the markers it reads drawn on it.
//   There is no button: the markers seen by the camera take the picture.
//   Where the camera can take photos, as soon as every marker of the plate
//   is read, a photo at full resolution, focused on the plate, with the flash
//   as chosen (much sharper than the video). Without photos (Safari,
//   Firefox), as soon as a marker is read, a recording starts: sharp frames
//   of the plate (src/recording) are collected until there are enough, then
//   combined into one picture with less noise.
// * Measure: that picture (or a sample, or an opened photo), still, with the
//   grid, rulers dragged with a finger and, on request (the "Auto measure"
//   button), the objects found on the plate measured by themselves.
//
// All measuring happens in plate millimetres; the screen is only where
// points are picked and results shown.

import { Camera, type FlashMode } from "../camera/camera.ts";
import { PLATES, plateById, plateSize, type PlateSpec } from "../calibration/plates.ts";
import { PlaneMapping, applyMat3 } from "../geometry/homography.ts";
import { platePoint, type PlatePoint } from "../geometry/types.ts";
import { GRID_SPACINGS, autoSpacing, majorSpacing, opticalLimit } from "../measurement/grid.ts";
import { HINT_TEXT, assessQuality, type QualityAssessment } from "../measurement/quality.ts";
import { distanceTool, type Measurement } from "../measurement/tools.ts";
import { ENDPOINT_PIXELS, lengthUncertaintyMm, type UncertaintyContext } from "../measurement/uncertainty.ts";
import { formatLength, formatSpacing } from "../measurement/units.ts";
import { CanvasRenderer, drawPictureForExport, plateToScreen } from "../rendering/canvas-renderer.ts";
import { PALETTE, burst, drawOverlay, stepSparkles, type LineLabel, type OverlayBlob, type OverlayScene, type Sparkle } from "../rendering/overlay.ts";
import { fromScreen, type DetectionView, type Loupe, type MarkerView, type PictureRenderer, type RenderScene, type SourceImage, type ViewMode, type ViewTransform, type Xy } from "../rendering/scene.ts";
import { WebGpuRenderer } from "../rendering/webgpu-renderer.ts";
import { DetectionTracker } from "../rendering/detections.ts";
import { Recorder } from "../recording/recorder.ts";
import { DEFAULT_SETTINGS, GRID_COLOURS, SettingsStore, printerCalibrated, printerScale, type Settings } from "../storage/settings.ts";
import { LIVE_OPTIONS, STILL_OPTIONS, type Analysis, type BlobData } from "../workers/analyse.ts";
import { VisionClient } from "../workers/client.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Keep the last plate for this long when it is lost for a moment (live). */
const PLATE_GRACE_S = 0.5;
const HANDLE_RADIUS_CSS = 26;
/** How close to a ruler's line a tap selects it, CSS px. */
const LINE_HIT_CSS = 14;
const LOUPE_RADIUS_CSS = 70;
const LOUPE_MAGNIFICATION = 3;
/** Extra vision workers for recording (besides the main one), at most. */
const MAX_HELPERS = 2;
/** Photos taken at most before keeping the sharpest. */
const AUTO_PHOTO_ATTEMPTS = 3;
/** A photo is sharp enough when its edges are at most this much wider (in mm) than the live picture's. */
const AUTO_PHOTO_SHARP_FACTOR = 1.25;
/** Wait this long before trying again after a photo without the plate, or a recording without sharp pictures, seconds. */
const AUTO_PHOTO_RETRY_S = 2;
const FLASH_LABEL: Record<FlashMode, string> = { off: "Flash off", auto: "Flash auto", flash: "Flash on" };

type AppMode = "welcome" | "record" | "measure";
/** Where the still picture came from: a photo, a recording combined, or a sample / file. */
type StillKind = "photo" | "recording" | "other";

interface ShownBlob {
  readonly data: BlobData;
  readonly since: number;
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
  | { kind: "point"; measurement: Measurement; index: number; created: boolean; moved: boolean };

/** How sharp a picture is: the width of the marker edges on the plate, mm. */
function edgeBlurMm(a: Analysis | null): number {
  return a && a.plateToImage && Number.isFinite(a.edgeWidth) && a.pixelsPerMm > 0 ? a.edgeWidth / a.pixelsPerMm : NaN;
}

/** How many markers of the plate were read (whether they agree with the fit or not). */
function recognised(a: Analysis): number {
  return new Set(a.markers.filter((m) => m.inlier !== null).map((m) => m.id)).size;
}

/** How the picture in measure mode was made. */
interface Combination {
  readonly frames: number;
  readonly noiseReduction: number;
}

export class App {
  private readonly app = $<HTMLElement>("app");
  private readonly stage = $<HTMLElement>("stage");
  private pictureCanvas = $<HTMLCanvasElement>("picture");
  private readonly overlayCanvas = $<HTMLCanvasElement>("overlay");
  private readonly overlay = this.overlayCanvas.getContext("2d")!;
  private readonly camera = new Camera($<HTMLVideoElement>("video"));
  private readonly vision = new VisionClient();
  /** More workers while recording, made when first needed. */
  private helpers: VisionClient[] | null = null;
  private readonly settingsStore = new SettingsStore();
  /** Chosen in init(): a canvas can only ever have one kind of context, so nothing may touch it before. */
  private renderer: PictureRenderer | null = null;
  private settings: Settings = { ...DEFAULT_SETTINGS };

  // The picture.
  private source: SourceImage | null = null;
  private sourceKind: "none" | "camera" | "still" = "none";
  private still: ImageBitmap | null = null;
  private stillVersion = 0;
  private combination: Combination | null = null;
  /** Where the still picture came from. */
  private stillKind: StillKind = "other";

  // Recording.
  private recorder: Recorder | null = null;
  private combining = false;
  /** How many sharp pictures are being combined (for the ring). */
  private combiningFrames = 0;

  // The automatic photo.
  private takingPhoto = false;
  /** Where the automatic photo is, while it is taken (for the ring). */
  private photoStep: { readonly attempt: number; readonly step: "focus" | "shoot" | "look" } | null = null;
  /** No automatic photo or recording before this time, s (this.now()): after one that missed the plate. */
  private autoPhotoFrom = 0;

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
  private blobs: ShownBlob[] = [];
  /** Whether the objects on the plate are looked for and measured (the "Auto measure" button): off for every new picture. */
  private objectsShown = false;
  /** Looking for the objects right now. */
  private findingObjects = false;

  // The view.
  private mode: ViewMode = "image";
  private zoom = 1;
  private pan: { x: number; y: number } = { x: 0, y: 0 };
  private width = 1;
  private height = 1;
  private dpr = 1;

  // Measuring.
  private measurements: Measurement[] = [];
  private nextMeasurementId = 1;
  /** The ruler tapped on: highlighted, with the delete button beside it. */
  private selected: Measurement | null = null;
  private loupe: Loupe | null = null;
  private sparkles: Sparkle[] = [];
  private readonly pointers = new Map<number, Pointer>();
  private drag: Drag | null = null;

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

  private get appMode(): AppMode {
    return this.sourceKind === "camera" ? "record" : this.sourceKind === "still" ? "measure" : "welcome";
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
      $("switch-camera").hidden = !(this.appMode === "record" && this.camera.cameras.length > 1);
      $("flat-view").hidden = !(this.appMode === "measure" && this.mapping);
      $("flat-view").querySelector("span")!.textContent = this.mode === "flat" ? "Photo view" : "Straight-down view";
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
    $("back").addEventListener("click", () => this.backToWelcome());
    $("record-again").addEventListener("click", () => void this.backToRecording());
    $("flash").addEventListener("click", () => void this.toggleFlash());
    $("save").addEventListener("click", () => void this.exportPicture());
    $("flat-view").addEventListener("click", () => {
      ($("menu-sheet") as HTMLDialogElement).close();
      this.setMode(this.mode === "flat" ? "image" : "flat");
    });
    $("find-objects").addEventListener("click", () => void this.toggleObjects());
    $("clear-measurements").addEventListener("click", () => {
      this.measurements = [];
      this.selected = null;
      this.objectsShown = false;
      this.updateControls();
    });
    $("delete-ruler").addEventListener("click", () => this.deleteSelected());
    window.addEventListener("keydown", (e) => {
      if ((e.key === "Delete" || e.key === "Backspace") && this.selected && !(e.target instanceof HTMLInputElement) && !document.querySelector("dialog[open]")) {
        e.preventDefault();
        this.deleteSelected();
      }
    });
    $("switch-camera").addEventListener("click", () => {
      ($("menu-sheet") as HTMLDialogElement).close();
      this.cancelRecording();
      void this.camera.switchCamera().then(() => this.useCameraSource());
    });
    ($("printer-sheet") as HTMLDialogElement).addEventListener("close", () => this.savePrinterSheet());

    const o = this.overlayCanvas;
    o.addEventListener("pointerdown", (e) => this.pointerDown(e));
    o.addEventListener("pointermove", (e) => this.pointerMove(e));
    o.addEventListener("pointerup", (e) => this.pointerUp(e));
    o.addEventListener("pointercancel", (e) => this.pointerUp(e));
    o.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    o.addEventListener("dblclick", () => (this.zoom > 1.05 ? this.resetView() : this.zoomToPlate()));
  }

  /** Show the buttons of the current mode. */
  private updateControls(): void {
    this.app.dataset.mode = this.appMode;
    $("welcome").hidden = this.appMode !== "welcome";
    $("back").hidden = this.appMode === "welcome";
    const live = this.appMode === "record";
    const flash = $<HTMLButtonElement>("flash");
    const photoFlash = this.photoFlash();
    flash.hidden = !(live && (photoFlash !== null || this.camera.hasTorch));
    flash.classList.toggle("active", photoFlash !== null ? photoFlash !== "off" : this.camera.torch);
    const flashLabel = photoFlash !== null ? FLASH_LABEL[photoFlash] : "Flash";
    if (flash.querySelector("span")!.textContent !== flashLabel) flash.querySelector("span")!.textContent = flashLabel;
    this.updatePhotoStatus();
    const objects = $<HTMLButtonElement>("find-objects");
    objects.classList.toggle("active", this.objectsShown);
    objects.setAttribute("aria-pressed", String(this.objectsShown));
    objects.disabled = this.findingObjects || this.analysingStill;
  }

  /** The "Auto measure" button: find and measure the objects on the plate, or hide them again. */
  private async toggleObjects(): Promise<void> {
    if (this.appMode !== "measure" || this.findingObjects) return;
    if (this.objectsShown) {
      this.objectsShown = false;
      this.updateControls();
      return;
    }
    if (!this.mapping || !this.still) {
      this.showHint("Auto measure needs the plate in the picture", 2500);
      return;
    }
    this.objectsShown = true;
    if (this.blobs.length > 0) {
      this.updateControls();
      return;
    }
    const still = this.still;
    const version = this.stillVersion;
    this.findingObjects = true;
    this.updateControls();
    this.showHint("Looking for objects on the plate…", 15_000);
    try {
      const analysis = await this.vision.analyse(await createImageBitmap(still), this.analyseOptions(false));
      if (this.stillVersion !== version || !this.objectsShown) return;
      // The same picture: only the objects are new.
      if (analysis.plateToImage !== null) this.analysis = analysis;
      const t = this.now();
      this.blobs = analysis.blobs.map((data) => ({ data, since: t }));
      this.showHint(
        this.blobs.length === 0
          ? "No objects found on the plate. Drag on the picture to measure."
          : `${this.blobs.length} ${this.blobs.length === 1 ? "object" : "objects"} measured`,
        3000,
      );
    } catch (error) {
      console.error(error);
      this.showHint("Could not look for objects", 3000);
    } finally {
      this.findingObjects = false;
      this.updateControls();
    }
  }

  /**
   * The flash of the photos, where the camera has one but no torch; null
   * otherwise. With a torch the button turns the light on and off: it is
   * seen at once, helps reading the markers, and lights the photo too
   * (the photo flash of many Android cameras does nothing in the browser).
   */
  private photoFlash(): FlashMode | null {
    if (this.camera.hasTorch) return null;
    const modes = this.camera.canTakePhotos ? this.camera.flashModes : [];
    if (modes.length < 2) return null;
    return modes.includes(this.settings.flashMode) ? this.settings.flashMode : "off";
  }

  private async toggleFlash(): Promise<void> {
    const current = this.photoFlash();
    if (current !== null) {
      const modes = this.camera.flashModes;
      this.settings.flashMode = modes[(modes.indexOf(current) + 1) % modes.length];
      void this.settingsStore.save(this.settings);
    } else {
      const want = !this.camera.torch;
      if ((await this.camera.setTorch(want)) !== want) this.showHint("The light could not be switched", 2500);
    }
    this.updateControls();
  }

  private setMode(mode: ViewMode): void {
    if (mode === "flat" && !this.mapping) {
      this.showHint("The straight-down view needs the plate", 2000);
      return;
    }
    this.mode = mode;
    this.resetView();
    if (mode === "image" && this.appMode === "measure") this.zoomToPlate();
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
    for (const [id, key] of [["grid-visible", "gridVisible"], ["crosshair", "crosshair"]] as const) {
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
        : "Record the plate to see which lines the camera can resolve.";
    $<HTMLInputElement>("grid-opacity").value = String(this.settings.gridOpacity);
    $<HTMLInputElement>("grid-visible").checked = this.settings.gridVisible;
    $<HTMLInputElement>("crosshair").checked = this.settings.crosshair;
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
      if (this.combination) {
        rows.push(["Pictures combined", String(this.combination.frames)]);
        rows.push(["Noise", `${this.combination.noiseReduction.toFixed(1)}× less than one picture`]);
      }
      rows.push(["Markers used", `${a.markers.filter((m) => m.inlier).length} of ${this.plate.markers.length}`]);
      rows.push(["Spread of markers", `${Math.round(a.coverage * 100)} %`]);
      rows.push(["Camera pixels per mm", a.pixelsPerMm.toFixed(1)]);
      rows.push(["Finest grid it can show", formatSpacing(opticalLimit(a.pixelsPerMm))]);
      rows.push(["Viewing angle", `${Math.round(a.obliquenessDeg)}°`]);
      rows.push(["Marker fit (reprojection)", `${a.rmsPixels.toFixed(2)} px`]);
      rows.push(["Edge sharpness", Number.isFinite(a.edgeWidth) ? `${a.edgeWidth.toFixed(1)} px` : "?"]);
      if (this.appMode === "record") rows.push(["Steadiness", Number.isFinite(this.jitterMm) ? `${this.jitterMm.toFixed(2)} mm` : "?"]);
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

  /** Record mode: the live camera. */
  private useCameraSource(): void {
    const video = this.camera.video;
    this.still?.close();
    this.still = null;
    this.combination = null;
    this.stillKind = "other";
    this.sourceKind = "camera";
    this.objectsShown = false;
    this.autoPhotoFrom = 0;
    this.source = { element: video, width: video.videoWidth || 1280, height: video.videoHeight || 720, version: 0, live: true };
    this.mode = "image";
    this.resetView();
    this.resetAnalysis();
    this.measurements = [];
    this.selected = null;
    this.updateControls();
  }

  /** The back button: leave the sample, the picture or the camera for the start screen. */
  private backToWelcome(): void {
    if (this.combining || this.takingPhoto) return;
    this.cancelRecording();
    this.camera.stop();
    this.still?.close();
    this.still = null;
    this.stillVersion++;
    this.combination = null;
    this.stillKind = "other";
    this.sourceKind = "none";
    this.source = null;
    this.objectsShown = false;
    this.mode = "image";
    this.resetView();
    this.resetAnalysis();
    this.plate = null;
    this.measurements = [];
    this.selected = null;
    this.quality = { level: "red", hints: ["show-plate"], score: 0 };
    this.updateStatus();
    $("hint").hidden = true;
    if (new URLSearchParams(location.search).has("sample")) history.replaceState(null, "", location.pathname);
    this.updateControls();
  }

  private async backToRecording(): Promise<void> {
    if (this.camera.active) this.useCameraSource();
    else await this.startCamera();
  }

  private resetAnalysis(): void {
    this.analysis = null;
    this.detections.reset();
    this.mapping = null;
    this.blobs = [];
    this.lastCentre = null;
    this.jitterMm = NaN;
  }

  /** Measure mode: a still picture. */
  /** `analysis`: of this very picture, when it has been analysed already. */
  private async setStill(bitmap: ImageBitmap, kind: StillKind, combination: Combination | null, analysis?: Analysis): Promise<void> {
    if (this.still && this.still !== bitmap) this.still.close();
    this.still = bitmap;
    this.stillVersion++;
    this.combination = combination;
    this.stillKind = kind;
    this.sourceKind = "still";
    this.objectsShown = false;
    this.detections.reset();
    this.source = { element: bitmap, width: bitmap.width, height: bitmap.height, version: this.stillVersion, live: false };
    this.mode = "image";
    this.resetView();
    this.updateControls();
    await this.analyseStill(analysis);
  }

  private async analyseStill(given?: Analysis): Promise<void> {
    if (!this.still) return;
    this.analysingStill = true;
    this.updateControls();
    if (!given) this.showHint("Looking closely…", 1500);
    try {
      const still = this.still;
      const analysis = given ?? (await this.vision.analyse(await createImageBitmap(still), this.analyseOptions(false)));
      // Left in the meantime (back to the start, another picture).
      if (this.still !== still) return;
      this.applyAnalysis(analysis, false);
      if (!this.mapping) this.showHint("No plate found in this picture", 3000);
      else {
        this.zoomToPlate();
        const ripple = this.mapping.toImage(platePoint(0, 0));
        this.sparkles.push(...burst(this.toDevice(ripple), this.dpr, 14));
        this.showHint(
          this.combination
            ? `${this.combination.frames} pictures combined: ${this.combination.noiseReduction.toFixed(1)}× less noise. Drag to measure.`
            : this.stillKind === "photo"
              ? `Photo of ${this.still.width} × ${this.still.height} pixels. Drag to measure.`
              : "Drag on the picture to measure, or press Auto measure",
          3500,
        );
      }
    } catch (error) {
      console.error(error);
      this.showHint("Could not read this picture", 3000);
    } finally {
      this.analysingStill = false;
      this.updateControls();
    }
  }

  private async loadSample(name: string): Promise<void> {
    try {
      const response = await fetch(`samples/${name}.jpg`);
      if (!response.ok) throw new Error(String(response.status));
      const bitmap = await createImageBitmap(await response.blob());
      this.cancelRecording();
      this.camera.stop();
      this.measurements = [];
      await this.setStill(bitmap, "other", null);
    } catch (error) {
      console.error(error);
      this.showHint("The sample could not be loaded", 3000);
    }
  }

  private async loadFile(file: File): Promise<void> {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      this.cancelRecording();
      this.camera.stop();
      this.measurements = [];
      await this.setStill(bitmap, "other", null);
    } catch (error) {
      console.error(error);
      this.showHint("This file is not a picture I can open", 3000);
    }
  }

  private analyseOptions(live: boolean) {
    // Live, only the markers and the plate: the objects are looked for in the still picture, on request.
    const base = live ? { ...LIVE_OPTIONS, blobs: false } : { ...STILL_OPTIONS, blobs: this.objectsShown };
    return { ...base, minMarkers: this.settings.minMarkers, printerScale: printerScale(this.settings) };
  }

  /** Live analysis while not recording: the markers, the quality light, and what starts the picture. */
  private pumpCamera(): void {
    if (this.sourceKind !== "camera" || this.recorder || this.combining || this.takingPhoto || this.vision.busy || this.analysingStill) return;
    const video = this.camera.video;
    if (video.readyState < 2 || video.videoWidth === 0) return;
    this.followVideoSize();
    void createImageBitmap(video)
      .then((bitmap) => this.vision.analyse(bitmap, this.analyseOptions(true)))
      .then((analysis) => {
        if (this.sourceKind !== "camera" || this.takingPhoto || this.recorder || this.combining) return;
        this.applyAnalysis(analysis, true);
        this.considerAutoPicture(analysis);
      })
      .catch(() => undefined);
  }

  private followVideoSize(): void {
    const video = this.camera.video;
    if (this.source && (this.source.width !== video.videoWidth || this.source.height !== video.videoHeight)) {
      this.source = { ...this.source, width: video.videoWidth, height: video.videoHeight };
    }
  }

  // endregion

  // region Recording

  /** The vision workers for a recording: the main one and, on devices with the cores, helpers. */
  private recordingClients(): VisionClient[] {
    if (this.helpers === null) {
      const cores = navigator.hardwareConcurrency || 2;
      const count = Math.max(0, Math.min(MAX_HELPERS, cores - 2));
      this.helpers = Array.from({ length: count }, () => new VisionClient());
    }
    return [this.vision, ...this.helpers];
  }

  private startRecording(): void {
    this.recorder = new Recorder(this.recordingClients(), () => this.analyseOptions(true), (analysis) => {
      if (this.sourceKind === "camera") this.applyAnalysis(analysis, true);
    });
    navigator.vibrate?.(30);
    $("hint").hidden = true;
    this.updateControls();
  }

  private cancelRecording(): void {
    this.recorder?.cancel();
    this.recorder = null;
    this.updateControls();
  }

  /** Every animation frame while recording: feed the workers, show the progress, stop when done. */
  private stepRecording(): void {
    const recorder = this.recorder;
    if (!recorder || this.combining) return;
    this.followVideoSize();
    recorder.pump(this.camera.video);
    this.updatePhotoStatus();
    if (recorder.done) void this.finishRecording();
    else if (recorder.failed) {
      this.cancelRecording();
      this.autoPhotoFrom = this.now() + AUTO_PHOTO_RETRY_S;
      this.showHint("No sharp pictures of the plate. More light, hold still: trying again.", 5000);
    }
  }

  private async finishRecording(): Promise<void> {
    const recorder = this.recorder;
    if (!recorder || this.combining) return;
    this.combining = true;
    this.combiningFrames = recorder.frames;
    this.updateControls();
    navigator.vibrate?.([60, 60, 140]);
    try {
      const fused = await recorder.finish();
      if (fused === null) {
        this.autoPhotoFrom = this.now() + AUTO_PHOTO_RETRY_S;
        this.showHint("Not enough sharp pictures: trying again.", 4000);
        return;
      }
      const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray(fused.data.buffer as ArrayBuffer), fused.width, fused.height));
      this.recorder = null;
      this.combining = false;
      await this.setStill(bitmap, "recording", { frames: fused.frames, noiseReduction: fused.noiseReduction });
    } catch (error) {
      console.error(error);
      this.autoPhotoFrom = this.now() + AUTO_PHOTO_RETRY_S;
      this.showHint("The pictures could not be combined: trying again.", 4000);
    } finally {
      this.recorder = null;
      this.combining = false;
      this.updateControls();
    }
  }

  // endregion

  // region Automatic photo

  /** Whether the live view may start the picture by itself now (all but the markers). */
  private autoPhotoArmed(): boolean {
    return (
      this.appMode === "record" &&
      this.recorder === null &&
      !this.combining &&
      !this.takingPhoto &&
      this.now() >= this.autoPhotoFrom
    );
  }

  /**
   * After every live analysis. Where the camera can take photos, as soon as
   * every marker of the plate is read (agreeing with the fit or not: the
   * photo is fitted again), the photo is taken. Without photos, as soon as a
   * single marker is read, the recording starts.
   */
  private considerAutoPicture(analysis: Analysis): void {
    if (!this.autoPhotoArmed()) return;
    if (!this.camera.canTakePhotos) {
      if (analysis.markers.length > 0) this.startRecording();
      return;
    }
    const plate = this.plate;
    const all = plate !== null && analysis.plateId === plate.id && analysis.plateToImage !== null && recognised(analysis) >= plate.markers.length;
    if (all) void this.takeAutoPhoto();
  }

  /** Whether the ring is shown: live, while the picture is on its way. */
  private photoStatusShown(): boolean {
    return this.appMode === "record";
  }

  /**
   * The ring of the automatic picture: how far it is. With photos: up to
   * 60 % while the markers are read (the photo is taken when all are), then
   * the steps of taking it: focusing, the photo, looking at it. Without
   * photos: the sharp pictures recorded, then combining them.
   */
  private updatePhotoStatus(): void {
    const el = $("photo-status");
    const shown = this.photoStatusShown();
    if (el.hidden !== !shown) el.hidden = !shown;
    if (!shown) return;
    let progress: number;
    let count: string;
    let detail: string;
    const step = this.photoStep;
    if (step !== null) {
      const index = { focus: 0, shoot: 1, look: 2 }[step.step];
      progress = 0.6 + (0.38 * (index + 1)) / 3;
      count = { focus: "Focusing…", shoot: step.attempt === 0 ? "Click!" : "Once more…", look: "Looking…" }[step.step];
      detail = step.step === "look" ? "Almost done" : "Hold still";
    } else if (this.takingPhoto) {
      progress = 0.98;
      count = "Done!";
      detail = "";
    } else if (this.combining) {
      progress = 1;
      count = "Combining…";
      detail = `${this.combiningFrames} sharp pictures into one`;
    } else if (this.recorder) {
      // Without photos: the ring fills with sharp pictures.
      const r = this.recorder.status();
      progress = r.good / r.target;
      count = `${r.good} / ${r.target} pictures`;
      const hint = this.mapping ? this.quality.hints.find((h) => h !== "lens-uncalibrated") : "show-plate";
      detail = hint ? HINT_TEXT[hint] : r.good === 0 ? "Hold still over the plate" : "Sharp pictures: keep holding still";
    } else if (!this.camera.canTakePhotos) {
      // The recording starts as soon as a marker is read.
      progress = 0;
      count = "No plate yet";
      detail = HINT_TEXT["show-plate"];
    } else {
      const total = this.plate?.markers.length ?? 0;
      const seen = this.mapping && this.analysis && total > 0 ? Math.min(total, recognised(this.analysis)) : 0;
      progress = total > 0 ? (0.6 * seen) / total : 0;
      count = total > 0 && this.mapping ? `${seen} / ${total} markers` : "No plate yet";
      const hint = this.quality.hints.find((h) => h !== "lens-uncalibrated");
      detail = hint
        ? HINT_TEXT[hint]
        : seen < total
          ? "Show all the markers for the photo"
          : "All seen: taking the photo…";
    }
    el.classList.toggle("busy", this.takingPhoto || this.combining);
    $("photo-progress").style.strokeDashoffset = String(100 * (1 - Math.max(0, Math.min(1, progress))));
    if ($("photo-count").textContent !== count) $("photo-count").textContent = count;
    if ($("photo-detail").textContent !== detail) $("photo-detail").textContent = detail;
  }

  private setPhotoStep(attempt: number, step: "focus" | "shoot" | "look"): void {
    this.photoStep = { attempt, step };
    this.updatePhotoStatus();
  }

  /**
   * Focus on the plate, take photos at full resolution (up to a few, until
   * one is about as sharp as the live picture), keep the sharpest with the
   * plate and measure it.
   */
  private async takeAutoPhoto(): Promise<void> {
    if (this.takingPhoto) return;
    this.takingPhoto = true;
    this.updateControls();
    const wanted = () => this.appMode === "record" && this.recorder === null && this.camera.active;
    const liveBlur = edgeBlurMm(this.analysis);
    // With the torch on, the photo is lit by it; without, no flash unless chosen.
    const flash = this.photoFlash() ?? (this.camera.torch ? null : "off");
    let best: { bitmap: ImageBitmap; analysis: Analysis; blur: number } | null = null;
    try {
      for (let attempt = 0; attempt < AUTO_PHOTO_ATTEMPTS && wanted(); attempt++) {
        const video = this.camera.video;
        if (this.mapping && video.videoWidth > 0) {
          this.setPhotoStep(attempt, "focus");
          const centre = applyMat3(this.mapping.plateToImage, 0, 0);
          await this.camera.focusAt(centre.x / video.videoWidth, centre.y / video.videoHeight);
        }
        if (!wanted()) break;
        this.setPhotoStep(attempt, "shoot");
        navigator.vibrate?.(30);
        const bitmap = await this.camera.takePhoto(flash);
        this.setPhotoStep(attempt, "look");
        const analysis = await this.vision.analyse(await createImageBitmap(bitmap), this.analyseOptions(false));
        const blur = edgeBlurMm(analysis);
        if (analysis.plateToImage !== null && (best === null || !(blur >= best.blur))) {
          best?.bitmap.close();
          best = { bitmap, analysis, blur };
        } else {
          bitmap.close();
        }
        // Sharp enough (or no way to tell): done.
        if (best !== null && !(best.blur > AUTO_PHOTO_SHARP_FACTOR * liveBlur)) break;
      }
    } catch (error) {
      console.warn("The photo failed", error);
    } finally {
      this.takingPhoto = false;
      this.photoStep = null;
    }
    if (!wanted()) {
      best?.bitmap.close();
      this.updateControls();
      return;
    }
    if (best !== null) {
      navigator.vibrate?.([60, 60, 140]);
      this.measurements = [];
      await this.setStill(best.bitmap, "photo", null, best.analysis);
    } else {
      this.autoPhotoFrom = this.now() + AUTO_PHOTO_RETRY_S;
      this.showHint("The photo missed the plate. Hold still over it: trying again.", 3000);
      this.updateControls();
    }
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
      this.blobs = analysis.blobs.map((data) => ({ data, since: t }));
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

  private updateStatus(): void {
    const q = $("quality");
    q.dataset.level = this.quality.level;
    const word = !this.mapping ? "No plate" : this.quality.level === "green" ? "Good" : this.quality.level === "yellow" ? "Careful" : "Move";
    q.querySelector(".quality-text")!.textContent = word;
    // Live: the most important tip (in the ring).
    if (this.appMode !== "record") return;
    this.updatePhotoStatus();
    // The automatic photo's ring shows the tips itself.
    if (this.photoStatusShown()) {
      if (performance.now() > this.hintUntil) $("hint").hidden = true;
      return;
    }
    const hint = this.quality.hints.find((h) => h !== "lens-uncalibrated");
    const text = hint ? HINT_TEXT[hint] : null;
    if (text && performance.now() > this.hintUntil - 200) {
      const el = $("hint");
      if (el.textContent !== text || el.hidden) {
        el.textContent = text;
        el.hidden = false;
      }
    } else if (!text && performance.now() > this.hintUntil) {
      $("hint").hidden = true;
    }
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

  /** Device px -> plate mm (null without a plate). */
  private deviceToPlate(p: Xy): PlatePoint | null {
    if (!this.mapping) return null;
    const c = fromScreen(this.view(), p);
    if (this.mode === "flat") return platePoint(c.x, c.y);
    const q = applyMat3(this.mapping.imageToPlate, c.x, c.y);
    return Number.isFinite(q.x) ? platePoint(q.x, q.y) : null;
  }

  private sceneFor(view: ViewTransform): RenderScene {
    // Live, only the picture and the markers read: the grid and the plate's effects are for measuring.
    const measuring = this.appMode === "measure";
    const mapping = measuring ? this.mapping : null;
    return {
      width: this.width,
      height: this.height,
      source: this.source,
      mode: this.mode,
      view,
      mapping,
      plate: mapping ? this.plate : null,
      printerScale: printerScale(this.settings),
      markers: measuring ? this.markerViews() : [],
      detections: this.detectionViews,
      grid: this.gridStyle(view, measuring),
      lockAge: this.now() - this.lockStart,
      searching: false,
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

  private gridStyle(view: ViewTransform, visible: boolean) {
    const optical = this.analysis && Number.isFinite(this.analysis.pixelsPerMm) ? this.analysis.pixelsPerMm : 5;
    const screen = this.mode === "flat" ? view.scale : optical * view.scale;
    const minor = this.settings.gridSpacing === "auto" ? autoSpacing(optical, screen / this.dpr) : this.settings.gridSpacing;
    return {
      minor,
      major: majorSpacing(minor),
      opacity: this.settings.gridOpacity,
      colour: this.settings.gridColour,
      visible: visible && this.settings.gridVisible,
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

  /** The ruler whose line passes close to `p` (device px). */
  private hitLine(p: Xy): Measurement | null {
    let best: Measurement | null = null;
    let bestDistance = LINE_HIT_CSS * this.dpr;
    for (const measurement of this.measurements) {
      if (measurement.points.length !== 2) continue;
      const a = this.plateToDevice(measurement.points[0]);
      const b = this.plateToDevice(measurement.points[1]);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / Math.max(dx * dx + dy * dy, 1e-9)));
      const d = Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
      if (d < bestDistance) {
        best = measurement;
        bestDistance = d;
      }
    }
    return best;
  }

  private plateToDevice(p: Xy): Xy | null {
    return plateToScreen({ mode: this.mode, view: this.view(), mapping: this.mapping } as RenderScene, p);
  }

  /** One finger: rulers in measure mode, otherwise panning. Two fingers: zoom and pan. */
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
    if (this.appMode === "measure" && this.mapping) {
      const hit = this.hitHandle(p);
      const line = hit ? null : this.hitLine(p);
      if (hit) {
        this.drag = { kind: "point", measurement: hit.measurement, index: hit.index, created: false, moved: false };
        this.selected = hit.measurement;
      } else if (line || this.selected) {
        // On a ruler: select it (the delete button shows). Elsewhere with one selected: only unselect.
        this.selected = line;
        this.drag = { kind: "pan", lastX: p.x, lastY: p.y };
        return;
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
        // Done: sparkles. The ruler stays as it was dragged (no growing in again, no label popping in late).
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
    if (this.selected === m) this.selected = null;
  }

  private deleteSelected(): void {
    if (!this.selected) return;
    this.removeMeasurement(this.selected);
    this.drag = null;
    this.loupe = null;
  }

  /** The delete button beside the selected ruler, away from its label; hidden while dragging. */
  private placeDeleteButton(): void {
    const button = $<HTMLButtonElement>("delete-ruler");
    // Gone with the rulers (a new picture, Clear...): nothing selected any more.
    if (this.selected && !this.measurements.includes(this.selected)) this.selected = null;
    const m = this.selected;
    let at: Xy | null = null;
    if (m && this.appMode === "measure" && this.mapping && this.drag?.kind !== "point") {
      const a = this.plateToDevice(m.points[0]);
      const b = m.points.length === 2 ? this.plateToDevice(m.points[1]) : a;
      if (a && b) {
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        // The label sits on the -normal side: the button on the other, past the handles.
        const off = 40 * this.dpr;
        const [nx, ny] = len > 1 ? [-(b.y - a.y) / len, (b.x - a.x) / len] : [0, -1];
        const r = 26 * this.dpr;
        at = {
          x: Math.max(r, Math.min(this.width - r, (a.x + b.x) / 2 + nx * off)),
          y: Math.max(r, Math.min(this.height - r, (a.y + b.y) / 2 + ny * off)),
        };
      }
    }
    if (!at) {
      button.hidden = true;
      return;
    }
    button.hidden = false;
    button.style.transform = `translate(${at.x / this.dpr}px, ${at.y / this.dpr}px)`;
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
    this.stepRecording();
    this.pumpCamera();
    this.detectionViews = this.detections.views(this.now(), dt, this.sourceKind !== "camera");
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
    this.placeDeleteButton();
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
    // Only in measure mode: live, the picture shows nothing but the markers read.
    const valid = this.appMode === "measure" && this.mapping !== null;
    const toScreen = (p: Xy) => plateToScreen(scene, p);
    const blobs: OverlayBlob[] =
      valid && this.objectsShown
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
          selected: m === this.selected || (this.drag?.kind === "point" && this.drag.measurement === m),
          label: m.points.length === 2 ? this.lineLabel(m.points[0], m.points[1], PALETTE.distance, "", 1, ENDPOINT_PIXELS.manual) : null,
        }))
      : [];
    let crosshair: OverlayScene["crosshair"] = null;
    if (valid && this.settings.crosshair) {
      const at = { x: this.width / 2, y: this.height / 2 };
      crosshair = { at, plate: this.deviceToPlate(at) };
    }
    const centrePlate = valid ? this.deviceToPlate({ x: this.width / 2, y: this.height / 2 }) : null;
    let scaleBar: number | null = null;
    if (centrePlate) {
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
      measurements,
      blobs,
      axisLabels: valid && this.settings.gridVisible && this.plate ? { major: scene.grid.major, extent: (this.plate.measurementArea.kind === "square" ? this.plate.measurementArea.half : this.plate.measurementArea.radius) * Math.max(s.x, s.y), colour: this.settings.gridColour } : null,
      scaleBar,
      crosshair,
      loupe: this.loupe,
      sparkles: this.sparkles,
    };
  }

  // endregion

  // region Test hooks

  /** For the end-to-end tests: what the app currently knows (read only). */
  testState() {
    const rect = this.overlayCanvas.getBoundingClientRect();
    const recording = this.recorder?.status() ?? null;
    return {
      mode: this.appMode,
      plate: this.mapping ? this.plate?.id ?? null : null,
      quality: this.quality.level,
      renderer: this.renderer?.kind ?? "none",
      markers: this.analysis?.markers.length ?? -1,
      video: `${this.camera.video.videoWidth}x${this.camera.video.videoHeight}`,
      source: this.sourceKind,
      recording: recording ? { good: recording.good, target: recording.target, analysed: recording.analysed } : null,
      combining: this.combining,
      combined: this.combination?.frames ?? 0,
      takingPhoto: this.takingPhoto,
      canTakePhotos: this.camera.canTakePhotos,
      still: this.sourceKind === "still" ? { kind: this.stillKind, width: this.source?.width ?? 0, height: this.source?.height ?? 0 } : null,
      blobs: this.blobs.map((b) => ({ x: b.data.centroid.x, y: b.data.centroid.y, length: b.data.length.length, width: b.data.width?.length ?? null })),
      measurements: this.measurements.filter((m) => m.points.length === 2).map((m) => Math.hypot(m.points[1].x - m.points[0].x, m.points[1].y - m.points[0].y)),
      rect: { left: rect.left, top: rect.top },
    };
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

  /** Save the picture of measure mode with its grid, objects and rulers, at full resolution. */
  private async exportPicture(): Promise<void> {
    if (!this.source || this.source.live) {
      this.showHint("Record a picture first", 2000);
      return;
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
    const combined = this.combination ? ` · ${this.combination.frames} pictures combined` : this.stillKind === "photo" ? " · photo" : "";
    const values = this.measurements
      .filter((m) => m.points.length === 2)
      .map((m) => formatLength(Math.hypot(m.points[1].x - m.points[0].x, m.points[1].y - m.points[0].y)).text);
    ctx.fillText(`MICROMETERIO · ${stamp} · plate ${plate} · quality ${quality}${combined} · grid ${formatSpacing(scene.grid.minor)}${values.length ? " · " + values.join(", ") : ""}`, 12 * unit, height + footer / 2);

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
