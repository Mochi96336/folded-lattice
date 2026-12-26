import { createModuleConfigKey } from "../../core/moduleConfig";

/**
 * Folding Habit: a Miura-ori sheet whose folds travel as waves through a
 * sub-excitable medium. Every fold leaves a crease, and a creased sheet folds
 * more easily the next time - so over minutes the paper develops habits.
 */
export interface MiuraConfig {
  /** Sector angle of each parallelogram facet, in degrees (classic Miura: 55-70). */
  sectorAngleDegrees: number;
  /** Row height (straight crease length) relative to column width. */
  rowAspect: number;
  /** Largest fold angle a travelling front reaches, in degrees (90 = flat-folded). */
  maximumFoldDegrees: number;
  /** Fold angle a fully remembered crease keeps at rest, in degrees. */
  restingFoldDegrees: number;
  /** Extra grid cells built past every screen edge, so the sheet has no border. */
  overscanCells: number;
}

export interface FoldMediumConfig {
  /** Overall time scale; 1 = default pacing. */
  timeScale: number;
  /** Barkley excitability parameters (dimensionless). */
  excitationA: number;
  excitationB: number;
  epsilon: number;
  /** Diffusion along the pleats (i) and across them (j), in cells^2 per medium second. */
  diffusionAlong: number;
  diffusionAcross: number;
  /** How far the slowly drifting "humidity" field moves the threshold. */
  terrainVariation: number;
  /** Cells per terrain noise period, and how fast the terrain drifts (periods/s). */
  terrainScale: number;
  terrainDrift: number;
  /** Seconds between spontaneous folds, on average. */
  meanEventInterval: number;
  /** Fraction of the sheet that may be folding before the sheet tires. */
  activityBudget: number;
  /** Threshold lift when the folding fraction reaches the budget. */
  inhibition: number;
  /** How quickly a passing fold engraves a crease, and how slowly it fades (1/s). */
  memoryGain: number;
  memoryDecay: number;
  /** How much a remembered crease lowers the threshold (habit strength). */
  memoryThresholdDrop: number;
  /** Same for the faint mark a hovering pointer leaves. */
  touchThresholdDrop: number;
  touchGain: number;
  touchDecay: number;
  /** Pointer reach in grid cells, and whether pressing may start a fold. */
  pointerRadiusCells: number;
  pointerStimulus: number;
}

export interface HabitPaletteConfig {
  paper: string;
  paperLit: string;
  paperShadow: string;
  crease: string;
  foldFront: string;
  /** Light direction (towards the light), view space; z up out of the screen. */
  light: { x: number; y: number; z: number };
  /** How strongly facet tilt reads as light and shadow. */
  reliefGain: number;
  grainOpacity: number;
  creaseOpacity: number;
  frontWarmth: number;
  vignette: number;
}

export interface FoldingHabitConfig {
  miura: MiuraConfig;
  medium: FoldMediumConfig;
  palette: HabitPaletteConfig;
}

export const foldingHabitConfigKey =
  createModuleConfigKey<FoldingHabitConfig>("folding-habit");
