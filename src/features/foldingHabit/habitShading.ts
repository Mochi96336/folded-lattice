import {
  clamp,
  hash01,
  parseColor,
  smoothstep,
  type Rgb,
} from "../../core/math";
import type { HabitPaletteConfig, MiuraConfig } from "./config";
import { miuraFacetNormal, miuraStep, type MiuraStep } from "./miura";
import type { FoldingHabitRuntime } from "./state";

/**
 * Light and colour shared by the Canvas fallback and mirrored line for line
 * in the WebGL shader. A flat facet is exactly the paper colour: light and
 * shadow only exist where the sheet is folded, which is the whole reveal.
 */
export interface HabitPalette {
  paper: Rgb;
  paperLit: Rgb;
  paperShadow: Rgb;
  crease: Rgb;
  foldFront: Rgb;
  light: { x: number; y: number; z: number };
  halfVector: { x: number; y: number; z: number };
  flatLambert: number;
  flatSheen: number;
  reliefGain: number;
  frontWarmth: number;
}

export const SHEEN_POWER = 36;
export const SHEEN_STRENGTH = 0.22;
/** Hand-folded paper is never perfect: each facet leans a little its own way. */
export const FACET_JITTER = 0.22;
/** The moon lights the sheet unevenly: relief is stronger toward the light. */
export const LIGHT_FALLOFF = 0.45;

function normalize(vector: { x: number; y: number; z: number }): {
  x: number;
  y: number;
  z: number;
} {
  const length = Math.hypot(vector.x, vector.y, vector.z) || 1;
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

export function createHabitPalette(
  palette: Readonly<HabitPaletteConfig>,
): HabitPalette {
  const light = normalize(palette.light);
  const halfVector = normalize({ x: light.x, y: light.y, z: light.z + 1 });
  return {
    paper: parseColor(palette.paper),
    paperLit: parseColor(palette.paperLit),
    paperShadow: parseColor(palette.paperShadow),
    crease: parseColor(palette.crease),
    foldFront: parseColor(palette.foldFront),
    light,
    halfVector,
    flatLambert: light.z,
    flatSheen: Math.pow(Math.max(0, halfVector.z), SHEEN_POWER),
    reliefGain: palette.reliefGain,
    frontWarmth: palette.frontWarmth,
  };
}

/** The same palette under another light (the light moves; colours do not). */
export function relight(
  palette: Readonly<HabitPalette>,
  light: { x: number; y: number; z: number },
): HabitPalette {
  const unit = normalize(light);
  const halfVector = normalize({ x: unit.x, y: unit.y, z: unit.z + 1 });
  return {
    ...palette,
    light: unit,
    halfVector,
    flatLambert: unit.z,
    flatSheen: Math.pow(Math.max(0, halfVector.z), SHEEN_POWER),
  };
}

export function paletteKey(palette: Readonly<HabitPaletteConfig>): string {
  const light = palette.light;
  return [
    palette.paper,
    palette.paperLit,
    palette.paperShadow,
    palette.crease,
    palette.foldFront,
    light.x,
    light.y,
    light.z,
    palette.reliefGain,
    palette.frontWarmth,
  ].join("|");
}

/**
 * 0-1 across the screen, highest toward the light. Mirrors the shader's
 * dot((uv - 0.5) * aspect, -light.xy).
 */
export function lightFalloff(
  palette: Readonly<HabitPalette>,
  x: number,
  y: number,
  width: number,
  height: number,
): number {
  const aspect = width / Math.max(1, height);
  const u = (x / Math.max(1, width) - 0.5) * aspect;
  const v = y / Math.max(1, height) - 0.5;
  const length = Math.hypot(palette.light.x, palette.light.y) || 1;
  return clamp(
    0.5 - ((u * palette.light.x + v * palette.light.y) / length) * 0.8,
  );
}

/** Colour of one facet, given its unit normal and how hard it is folding now. */
export function shadeFacet(
  palette: Readonly<HabitPalette>,
  normal: { x: number; y: number; z: number },
  excitation: number,
  out: Rgb = { r: 0, g: 0, b: 0 },
  falloff = 0.5,
): Rgb {
  const lambert =
    normal.x * palette.light.x +
    normal.y * palette.light.y +
    normal.z * palette.light.z;
  const relief =
    (lambert - palette.flatLambert) *
    palette.reliefGain *
    (1 - LIGHT_FALLOFF * 0.5 + LIGHT_FALLOFF * falloff);
  const target = relief >= 0 ? palette.paperLit : palette.paperShadow;
  const amount = clamp(Math.abs(relief));
  let r = palette.paper.r + (target.r - palette.paper.r) * amount;
  let g = palette.paper.g + (target.g - palette.paper.g) * amount;
  let b = palette.paper.b + (target.b - palette.paper.b) * amount;

  const facing =
    normal.x * palette.halfVector.x +
    normal.y * palette.halfVector.y +
    normal.z * palette.halfVector.z;
  const sheen =
    Math.max(
      0,
      Math.pow(Math.max(0, facing), SHEEN_POWER) - palette.flatSheen,
    ) *
    SHEEN_STRENGTH *
    255;
  r += sheen;
  g += sheen;
  b += sheen * 1.04;

  // Warmth belongs only to a fold that is happening now, and mostly to the
  // facets it turns toward the light.
  const warm =
    palette.frontWarmth *
    smoothstep(0.15, 0.85, excitation) *
    (0.12 + 0.88 * clamp(relief));
  r += (palette.foldFront.r - r) * warm;
  g += (palette.foldFront.g - g) * warm;
  b += (palette.foldFront.b - b) * warm;

  out.r = clamp(r, 0, 255);
  out.g = clamp(g, 0, 255);
  out.b = clamp(b, 0, 255);
  return out;
}

export interface FacetSample {
  fold: number;
  excitation: number;
  memory: number;
  normal: { x: number; y: number; z: number };
}

const facetStep: MiuraStep = { s: 0, v: 0, l: 0, h: 0 };

/** Fold, excitation, memory and rigid normal of facet (i, j). */
export function sampleFacet(
  runtime: Readonly<FoldingHabitRuntime>,
  miura: Readonly<MiuraConfig>,
  i: number,
  j: number,
  out: FacetSample,
): FacetSample {
  const columns = runtime.columns;
  const a = j * columns + i;
  const b = a + 1;
  const c = a + columns;
  const d = c + 1;
  out.fold =
    (runtime.fold[a]! +
      runtime.fold[b]! +
      runtime.fold[c]! +
      runtime.fold[d]!) *
    0.25;
  out.excitation =
    (runtime.excitation[a]! +
      runtime.excitation[b]! +
      runtime.excitation[c]! +
      runtime.excitation[d]!) *
    0.25;
  out.memory =
    (runtime.memory[a]! +
      runtime.memory[b]! +
      runtime.memory[c]! +
      runtime.memory[d]!) *
    0.25;
  const sectorAngle = (miura.sectorAngleDegrees * Math.PI) / 180;
  miuraStep(
    runtime.rowHeight,
    runtime.columnWidth / Math.sin(sectorAngle),
    sectorAngle,
    out.fold,
    facetStep,
  );
  miuraFacetNormal(facetStep, i % 2, j % 2, out.normal);
  // Lean grows with the fold, so a flat facet stays exactly flat.
  const lean = Math.sin(out.fold) * FACET_JITTER;
  const seed = Math.imul(i, 73_856_093) ^ Math.imul(j, 19_349_663);
  out.normal.x += (hash01(seed) - 0.5) * lean;
  out.normal.y += (hash01(seed ^ 0x2c1b3c6d) - 0.5) * lean;
  const length = Math.hypot(out.normal.x, out.normal.y, out.normal.z) || 1;
  out.normal.x /= length;
  out.normal.y /= length;
  out.normal.z /= length;
  return out;
}

/**
 * Opacity of a remembered crease line. Dyed paper whitens where its fibres
 * are stretched - on the outside of a fold - so only the mountain zigzags
 * (odd rows) show it, and only once the fold has become a habit.
 */
export const CREASE_MEMORY_START = 0.22;
export const CREASE_MEMORY_FULL = 0.8;

export function creaseVisibility(memory: number, opacity: number): number {
  return opacity * smoothstep(CREASE_MEMORY_START, CREASE_MEMORY_FULL, memory);
}

export function isMountainRow(row: number): boolean {
  return row % 2 === 1;
}
