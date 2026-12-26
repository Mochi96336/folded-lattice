import { createModuleConfigKey } from "../../core/moduleConfig";

/**
 * Folding Habit: one sheet of two-tone origami paper fills the screen. Now
 * and then a corner or an edge folds over, shows its pale back, and opens
 * again, leaving its crease. New folds prefer to start from the creases the
 * sheet already has, so over minutes the paper draws its own crease pattern.
 */
export interface FoldRulesConfig {
  /** Fold lines run at multiples of this angle, in degrees (origami: 22.5). */
  angleStepDegrees: number;
  /** Size of a flap the sheet folds by itself, as a fraction of the screen. */
  minimumFlap: number;
  maximumFlap: number;
  /** Largest flap a pointer fold may lift. */
  maximumPointerFlap: number;
  /** Chance that a new fold starts from a point the creases already made. */
  habit: number;
  /** Seconds between folds, on average, and the first fold's delay. */
  meanInterval: number;
  firstDelay: number;
  /** Seconds to lift a flap over, to hold it, and to open it again. */
  liftSeconds: number;
  holdSeconds: number;
  releaseSeconds: number;
  /** Highest a flap lifts, in degrees (180 = flat over the sheet). */
  maximumAngleDegrees: number;
  /** Overall pace; 1 = default. */
  timeScale: number;
}

export interface CreaseMemoryConfig {
  /** Seconds a crease made once stays visible; a refolded crease lasts longer. */
  lifetimeSeconds: number;
  /** Most creases the sheet keeps; the faintest go first. */
  maximumCreases: number;
  /** Strength a new crease starts with, and what a refold adds. */
  newStrength: number;
  refoldStrength: number;
}

export interface SheetPaletteConfig {
  front: string;
  back: string;
  under: string;
  creaseLight: string;
  creaseShadow: string;
  /** Direction toward the light (screen x right, y down, z out of the screen). */
  light: { x: number; y: number; z: number };
  /** How much the faces between creases differ in tone. */
  facetContrast: number;
  creaseOpacity: number;
  grainOpacity: number;
  vignette: number;
  /** Opacity of the shadow a lifted flap casts. */
  shadowOpacity: number;
}

export interface FoldingHabitConfig {
  folds: FoldRulesConfig;
  memory: CreaseMemoryConfig;
  palette: SheetPaletteConfig;
}

export const foldingHabitConfigKey =
  createModuleConfigKey<FoldingHabitConfig>("folding-habit");
