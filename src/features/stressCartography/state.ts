import { createResourceKey } from "../../core/resources";
import type { SimulationState } from "../../core/state";

export interface StressAnchor {
  homeX: number;
  homeY: number;
  phase: number;
}

/** One load pressing on the lattice, and where its force runs to. */
export interface StressLoad {
  x: number;
  y: number;
  /** Index of the anchor the force runs to. */
  anchor: number;
  targetX: number;
  targetY: number;
  time: number;
  rise: number;
  hold: number;
  fall: number;
  /** 0-1: how hard it presses now. */
  strength: number;
  /** How far, in pixels along its paths, the force has run. */
  front: number;
  /** Length of its longest path, where the front stops. */
  reach: number;
  /** Seconds the front takes to run its whole reach. */
  travel: number;
  byPointer: boolean;
  /** A pointer load holds while the press lasts. */
  held: boolean;
}

/** One force path of the current load, as lattice nodes from the load out. */
export interface StressPath {
  nodes: number[];
  edges: number[];
  /** Length along the lattice, in pixels. */
  length: number;
  /** True when the path ends at the anchor. */
  reached: boolean;
}

export interface StressCartographyRuntime {
  width: number;
  height: number;
  /** Median lattice edge length, in pixels. */
  spacing: number;
  anchors: StressAnchor[];
  load: StressLoad | null;
  /** Counts loads, so a renderer can tell a new one from the last. */
  loadSerial: number;
  /** The current load's force paths, longest detours already left out. */
  paths: StressPath[];
  /** Per edge: how many of the current load's paths use it. */
  flux: Float32Array;
  /** Per edge: path length from the load to it, for the running front. */
  arrive: Float32Array;
  /** Per edge, 0-1: force carried right now. */
  live: Float32Array;
  /** Per edge, 0-1: stiffness from force carried before. */
  memory: Float32Array;
  elapsed: number;
  nextLoadAt: number;
  random: () => number;
  pointerWasDown: boolean;
  /** Bumped whenever memory changes enough to redraw it. */
  memoryVersion: number;
  loads: number;
  pointerLoads: number;
}

export const stressCartographyRuntimeKey =
  createResourceKey<StressCartographyRuntime>("stress-cartography-runtime");

export function getStressCartographyRuntime(
  state: Readonly<SimulationState>,
): StressCartographyRuntime | undefined {
  return state.resources.get(stressCartographyRuntimeKey);
}
