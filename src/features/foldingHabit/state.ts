import { createResourceKey } from "../../core/resources";
import type { SimulationState } from "../../core/state";

/**
 * The Miura grid and the excitable medium that folds it. Every array is
 * indexed by vertex: index = j * columns + i. All arrays are rebuilt with the
 * topology, so they never outlive the grid they describe.
 */
export interface FoldingHabitRuntime {
  columns: number;
  rows: number;
  /** Screen position of vertex (0, 0) and the flat cell size, in CSS pixels. */
  originX: number;
  originY: number;
  columnWidth: number;
  rowHeight: number;
  /** Flat zigzag offset of odd columns, in CSS pixels. */
  flatZigzag: number;

  /** Barkley activator (the fold wave) and its slow recovery. */
  excitation: Float32Array;
  recovery: Float32Array;
  /** Engraved crease memory, 0-1: the sheet's habits. */
  memory: Float32Array;
  /** Faint mark left by a hovering pointer; makes later folds start there. */
  touch: Float32Array;
  /** Slowly drifting stiffness of the paper, 0-1 (cached each medium step). */
  terrain: Float32Array;
  /** Displayed fold angle per vertex (radians), eased toward the medium. */
  fold: Float32Array;
  /** Scratch for the diffusion step. */
  scratch: Float32Array;

  /** Medium clock (seconds of medium time) and wall clock since build. */
  mediumTime: number;
  elapsed: number;
  nextEventAt: number;
  /** Slow average of the folding fraction; a tired sheet resists folding. */
  fatigue: number;
  activeFraction: number;
  /** Current light direction (towards the light), unit length. */
  light: { x: number; y: number; z: number };
  /** Per-vertex scratch for the contraction layout. */
  stepS: Float32Array;
  stepL: Float32Array;
  stepV: Float32Array;
  /** Deterministic random stream for event placement. */
  random: () => number;

  /** Pointer gesture memory, in grid units. */
  pointerWasDown: boolean;
  lastStimulusI: number;
  lastStimulusJ: number;
  lastStimulusAt: number;
  /** Count of folds started, by whom - useful for tests and debugging. */
  spontaneousEvents: number;
  pointerEvents: number;
}

export const foldingHabitRuntimeKey = createResourceKey<FoldingHabitRuntime>(
  "folding-habit-runtime",
);

export function getFoldingHabitRuntime(
  state: Readonly<SimulationState>,
): FoldingHabitRuntime | undefined {
  return state.resources.get(foldingHabitRuntimeKey);
}
