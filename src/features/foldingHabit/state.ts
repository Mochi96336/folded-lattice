import { createResourceKey } from "../../core/resources";
import type { SimulationState } from "../../core/state";
import type { FoldLine } from "./geometry";

/** A crease left by a fold, stored as its full line across the sheet. */
export interface Crease {
  id: number;
  line: FoldLine;
  /** 0-1: how deeply it is creased. A refold strengthens it. */
  strength: number;
  /** Seconds since it was last folded. */
  age: number;
}

/** The fold in progress, if any. The flap is the side where (p - P) . n < 0. */
export interface ActiveFold {
  line: FoldLine;
  /** Seconds since the fold began. */
  time: number;
  lift: number;
  hold: number;
  release: number;
  /** Lift angle now, radians (0 = flat, pi = folded over). */
  angle: number;
  maximumAngle: number;
  byPointer: boolean;
}

export interface FoldingHabitRuntime {
  width: number;
  height: number;
  creases: Crease[];
  fold: ActiveFold | null;
  /** A fold drawn by the pointer while another was still open. */
  pendingFold: FoldLine | null;
  /** Seconds since the sheet was laid out, and when the next fold begins. */
  elapsed: number;
  nextFoldAt: number;
  /** Bumped whenever the crease set changes shape, so renderers can cache. */
  creaseVersion: number;
  nextCreaseId: number;
  random: () => number;
  pointerWasDown: boolean;
  pressX: number;
  pressY: number;
  spontaneousFolds: number;
  pointerFolds: number;
  refolds: number;
}

export const foldingHabitRuntimeKey =
  createResourceKey<FoldingHabitRuntime>("folding-habit-runtime");

export function getFoldingHabitRuntime(
  state: Readonly<SimulationState>,
): FoldingHabitRuntime | undefined {
  return state.resources.get(foldingHabitRuntimeKey);
}
