// Showing lengths: the unit is chosen automatically (µm, mm or cm; never nm),
// and the number is rounded so that it shows no more digits than its
// uncertainty justifies.

import type { Millimetres } from "../geometry/types.ts";

export type LengthUnit = "µm" | "mm" | "cm";

const FACTOR: Record<LengthUnit, number> = { "µm": 1000, mm: 1, cm: 0.1 };

export function chooseUnit(lengthMm: number): LengthUnit {
  const a = Math.abs(lengthMm);
  if (a < 1) return "µm";
  if (a >= 100) return "cm";
  return "mm";
}

/** The rounding step (mm) for a value with this uncertainty: one significant digit of the uncertainty. */
/** The uncertainty rounded up to one significant digit (0.083 -> 0.09, 0.099 -> 0.1). */
export function roundUncertainty(uncertaintyMm: number): number {
  const exponent = Math.floor(Math.log10(uncertaintyMm));
  const unit = 10 ** exponent;
  return Math.ceil(uncertaintyMm / unit - 1e-9) * unit;
}

/** The rounding step (mm) for a value with this uncertainty: the decade of its one significant digit, at least 10 µm. */
export function roundingStep(uncertaintyMm: number): number {
  if (!(uncertaintyMm > 0) || !Number.isFinite(uncertaintyMm)) return 0.01;
  const rounded = roundUncertainty(uncertaintyMm);
  return Math.max(10 ** Math.floor(Math.log10(rounded) + 1e-9), 0.01);
}

export interface FormattedLength {
  readonly value: string;
  readonly unit: LengthUnit;
  /** "2.4 mm" */
  readonly text: string;
  /** "± 0.2 mm" (in the same unit), or "" if unknown. */
  readonly uncertainty: string;
}

function fixed(value: number, step: number): string {
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return (Math.round(value / step) * step).toFixed(decimals);
}

export function formatLength(lengthMm: Millimetres | number, uncertaintyMm?: number): FormattedLength {
  const step = roundingStep(uncertaintyMm ?? NaN);
  const unit = chooseUnit(lengthMm);
  const k = FACTOR[unit];
  const value = fixed(lengthMm * k, step * k);
  const uncertainty = uncertaintyMm !== undefined && Number.isFinite(uncertaintyMm) && uncertaintyMm > 0 ? `± ${fixed(Math.max(roundUncertainty(uncertaintyMm), step) * k, step * k)} ${unit}` : "";
  return { value, unit, text: `${value} ${unit}`, uncertainty };
}

/** A grid spacing or coordinate, e.g. "0.1 mm", "50 µm", "1 cm". */
export function formatSpacing(mmValue: number): string {
  const unit = mmValue < 0.1 ? "µm" : mmValue >= 10 ? "cm" : "mm";
  const v = mmValue * FACTOR[unit];
  return `${Number(v.toPrecision(3))} ${unit}`;
}

export function formatArea(areaMm2: number, uncertaintyMm2?: number): string {
  if (areaMm2 >= 100) {
    const step = roundingStep((uncertaintyMm2 ?? areaMm2 * 0.05) / 100);
    return `${fixed(areaMm2 / 100, step)} cm²`;
  }
  const step = roundingStep(uncertaintyMm2 ?? areaMm2 * 0.05);
  return `${fixed(areaMm2, step)} mm²`;
}

export function formatAngle(deg: number): string {
  return `${deg.toFixed(deg < 10 ? 1 : 0)}°`;
}
