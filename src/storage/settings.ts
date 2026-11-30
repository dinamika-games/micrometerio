// The settings the children (or their parents) can change; kept on the device.

import type { PrinterScale } from "../calibration/plates.ts";
import type { FlashMode } from "../camera/camera.ts";
import { KeyValueStore } from "./store.ts";

export type GridChoice = "auto" | number;

export interface Settings {
  /** Measured lengths of the 100 mm test bars (mm). */
  printerBarX: number;
  printerBarY: number;
  minMarkers: number;
  gridSpacing: GridChoice;
  gridOpacity: number;
  gridColour: [number, number, number];
  gridVisible: boolean;
  crosshair: boolean;
  autoMeasure: boolean;
  /** Take a photo by itself as soon as every marker of the plate is seen (cameras that take photos). */
  autoPhoto: boolean;
  /** The flash of those photos. */
  flashMode: FlashMode;
}

export const DEFAULT_SETTINGS: Settings = {
  printerBarX: 100,
  printerBarY: 100,
  minMarkers: 3,
  gridSpacing: "auto",
  gridOpacity: 0.8,
  gridColour: [80, 255, 214],
  gridVisible: true,
  crosshair: false,
  autoMeasure: true,
  autoPhoto: true,
  flashMode: "auto",
};

export const GRID_COLOURS: readonly { name: string; rgb: [number, number, number] }[] = [
  { name: "Mint", rgb: [80, 255, 214] },
  { name: "Sun", rgb: [255, 214, 64] },
  { name: "Berry", rgb: [255, 92, 170] },
  { name: "Sky", rgb: [96, 180, 255] },
  { name: "Snow", rgb: [255, 255, 255] },
  { name: "Ink", rgb: [20, 24, 28] },
];

export function printerScale(settings: Settings): PrinterScale {
  const sane = (v: number) => (Number.isFinite(v) && v > 90 && v < 110 ? v / 100 : 1);
  return { x: sane(settings.printerBarX), y: sane(settings.printerBarY) };
}

export function printerCalibrated(settings: Settings): boolean {
  return settings.printerBarX !== 100 || settings.printerBarY !== 100;
}

const KEY = "settings";

export class SettingsStore {
  private readonly store = new KeyValueStore();

  async load(): Promise<Settings> {
    const saved = await this.store.get<Partial<Settings>>(KEY).catch(() => undefined);
    return { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
  }

  async save(settings: Settings): Promise<void> {
    await this.store.set(KEY, settings);
  }
}
