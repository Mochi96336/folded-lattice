import { createModuleConfigKey } from "../../core/moduleConfig";

/**
 * Stress Cartography: a dark lattice holds a few anchors. Now and then a
 * load presses on it somewhere, and the force runs through the lattice to
 * one anchor along a fan of paths that gather into trunks, like the force
 * lines in a loaded beam. The whole fan leaves only a short trace; one or
 * two of its paths get stiffer and are taken again (as bone grows where it
 * is loaded), so the lattice slowly draws a sparse map of the loads it has
 * carried.
 */
export interface StressLoadConfig {
  /** Mean seconds between loads the lattice gets by itself. */
  meanInterval: number;
  /** Seconds before the first load. */
  firstDelay: number;
  riseSeconds: number;
  holdSeconds: number;
  fallSeconds: number;
  /** How fast the force runs out along its paths, in short sides per second. */
  growSpeedRatio: number;
  /** Number of force paths leaving a load. */
  seeds: number;
  /** Total angle, in degrees, of the fan the paths leave the load in. */
  spreadDegrees: number;
  /** Preference for an edge another path of the same load already takes. */
  merge: number;
  /** Preference for an edge that has carried force before. */
  habit: number;
  /** Load-to-anchor distance, as a fraction of the screen diagonal. */
  minimumReachRatio: number;
  maximumReachRatio: number;
  /** Places where loads tend to land, so some regions get busy and others stay quiet. */
  hotspots: number;
  /** How far loads scatter around a hotspot, as a fraction of the diagonal. */
  hotspotSpreadRatio: number;
  /** Chance that a load lands anywhere instead, now and then redrawing the map. */
  wanderChance: number;
  timeScale: number;
}

export interface StressAnchorConfig {
  count: number;
  /** Each anchor matters this much less than the one before it (0-1). */
  importanceFalloff: number;
  /** How far anchors wander from home, as a fraction of the screen. */
  driftRatio: number;
  driftPeriodSeconds: number;
}

export interface StressMemoryConfig {
  /** Seconds for a carried path to lose half its long-term stiffness. */
  halfLifeSeconds: number;
  /** How quickly carrying force stiffens a path for the long term. */
  gain: number;
  /** Seconds for the short-term trace of a load to fade by half. */
  traceHalfLifeSeconds: number;
  /** How bright the short-term trace is next to long-term memory, 0-1. */
  traceOpacity: number;
  /** Loads the lattice is given before it is shown, so it opens with a faint history. */
  prewarmLoads: number;
}

export interface StressPaletteConfig {
  background: string;
  lattice: string;
  latticeOpacity: number;
  memory: string;
  memoryOpacity: number;
  memoryWidth: number;
  live: string;
  liveHot: string;
  liveWidth: number;
  anchor: string;
  anchorOpacity: number;
  vignette: number;
}

export interface StressCartographyConfig {
  loads: StressLoadConfig;
  anchors: StressAnchorConfig;
  memory: StressMemoryConfig;
  palette: StressPaletteConfig;
}

export const stressCartographyConfigKey =
  createModuleConfigKey<StressCartographyConfig>("stress-cartography");
