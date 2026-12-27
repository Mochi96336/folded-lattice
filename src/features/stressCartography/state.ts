import { createResourceKey } from "../../core/resources";
import type { SimulationState } from "../../core/state";

export interface StressAnchor {
  homeX: number;
  homeY: number;
  phase: number;
  /** 0-1: how often loads run to it. The first anchor matters most. */
  weight: number;
}

/** A place loads tend to land. */
export interface StressHotspot {
  x: number;
  y: number;
  weight: number;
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
  /** Load time at which a pointer press was let go, or null. */
  releasedAt: number | null;
  /** How hard it was pressing when let go. */
  releaseStrength: number;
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
  hotspots: StressHotspot[];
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
  /** Per edge, 0-1: long-term stiffness, kept by trunks and roads walked again. */
  memory: Float32Array;
  /** Per edge, 0-1: short-term trace that every path leaves and soon loses. */
  trace: Float32Array;
  /** Per edge, 0-1: how familiar the edge was when the current load began. */
  recall: Float32Array;
  /** Per edge, 1 on the one or two paths of the current load the lattice keeps. */
  keep: Uint8Array;
  /** True while any edge still holds a short-term trace. */
  traceActive: boolean;
  elapsed: number;
  nextLoadAt: number;
  random: () => number;
  pointerWasDown: boolean;
  /** True while any edge still shows force. */
  liveActive: boolean;
  /** Seconds of memory fading not yet applied while the lattice is idle. */
  pendingDecay: number;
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
