import type { SimulationSystem } from "../../core/contracts";
import { clamp, smoothstep, valueNoise2D } from "../../core/math";
import type { SimulationState } from "../../core/state";
import {
  foldingHabitConfigKey,
  type FoldingHabitConfig,
  type FoldMediumConfig,
} from "./config";
import { miuraStep, type MiuraStep } from "./miura";
import { foldingHabitRuntimeKey, type FoldingHabitRuntime } from "./state";

/**
 * Real seconds -> medium seconds at timeScale 1. With the default diffusion
 * this moves a fold front a few cells per second and lets the paper take
 * twenty-odd seconds to relax behind it.
 */
const MEDIUM_SECONDS_PER_SECOND = 0.07;
/** Excitation above this counts as "folding now" for the activity budget. */
const ACTIVE_LEVEL = 0.3;

export function cellIndex(
  runtime: FoldingHabitRuntime,
  i: number,
  j: number,
): number {
  return j * runtime.columns + i;
}

/** Grid coordinates (fractional) of a point in CSS pixels. */
export function pointToGrid(
  runtime: FoldingHabitRuntime,
  x: number,
  y: number,
): { i: number; j: number } {
  const i = (x - runtime.originX) / runtime.columnWidth;
  const j =
    (y - runtime.originY - runtime.flatZigzag * 0.5) / runtime.rowHeight;
  return { i, j };
}

/**
 * Pinches the sheet: an elongated stimulus that lies along the pleats, so a
 * fold starts as a short crease rather than a dot.
 */
export function stimulate(
  runtime: FoldingHabitRuntime,
  centerI: number,
  centerJ: number,
  radiusAlong: number,
  radiusAcross: number,
  strength: number,
): boolean {
  const { columns, rows, excitation, recovery } = runtime;
  const minI = Math.max(1, Math.floor(centerI - radiusAlong));
  const maxI = Math.min(columns - 2, Math.ceil(centerI + radiusAlong));
  const minJ = Math.max(1, Math.floor(centerJ - radiusAcross));
  const maxJ = Math.min(rows - 2, Math.ceil(centerJ + radiusAcross));
  let touched = false;
  for (let j = minJ; j <= maxJ; j += 1) {
    for (let i = minI; i <= maxI; i += 1) {
      const di = (i - centerI) / radiusAlong;
      const dj = (j - centerJ) / radiusAcross;
      const distance = di * di + dj * dj;
      if (distance > 1) continue;
      const index = j * columns + i;
      // A recovering sheet cannot be folded again yet: that refractory
      // tail is what stops a held pointer from beating out rings.
      if (recovery[index]! > 0.2) continue;
      const amount = strength * (1 - distance * distance);
      if (amount > excitation[index]!) {
        excitation[index] = Math.min(1, amount);
        touched = true;
      }
    }
  }
  return touched;
}

function terrainAt(
  medium: FoldMediumConfig,
  i: number,
  j: number,
  time: number,
): number {
  const scale = Math.max(1, medium.terrainScale);
  const drift = time * medium.terrainDrift;
  // Two octaves, the coarse one drifting diagonally, the fine one across.
  return (
    valueNoise2D(i / scale + drift, (j * 1.6) / scale - drift * 0.6) * 0.72 +
    valueNoise2D(i / (scale * 0.37) - drift * 1.7, j / (scale * 0.37) + 7.3) *
      0.28
  );
}

function scheduleNextEvent(
  runtime: FoldingHabitRuntime,
  medium: FoldMediumConfig,
): void {
  const mean = medium.meanEventInterval / Math.max(0.05, medium.timeScale);
  // Exponential gaps, clipped so the sheet is never silent for too long nor
  // folds twice in a breath.
  const gap = -Math.log(1 - runtime.random() * 0.97) * mean;
  runtime.nextEventAt = runtime.elapsed + clamp(gap, mean * 0.35, mean * 3);
}

/**
 * Chooses where the sheet folds by itself: a few random candidates compete,
 * and remembered creases and touched places usually win. That preference is
 * the habit.
 */
function spontaneousFold(
  runtime: FoldingHabitRuntime,
  medium: FoldMediumConfig,
): void {
  const { columns, rows, memory, touch, recovery, excitation } = runtime;
  let bestScore = -Infinity;
  let bestI = -1;
  let bestJ = -1;
  for (let attempt = 0; attempt < 9; attempt += 1) {
    const i = 3 + Math.floor(runtime.random() * Math.max(1, columns - 6));
    const j = 3 + Math.floor(runtime.random() * Math.max(1, rows - 6));
    const index = j * columns + i;
    if (recovery[index]! > 0.12 || excitation[index]! > 0.05) continue;
    const score =
      memory[index]! * 3 +
      touch[index]! * 1.2 +
      (1 - terrainAt(medium, i, j, runtime.mediumTime)) * 0.5 +
      runtime.random() * 0.45;
    if (score > bestScore) {
      bestScore = score;
      bestI = i;
      bestJ = j;
    }
  }
  if (bestI < 0) return;
  if (stimulate(runtime, bestI, bestJ, 3.2, 1.6, 1))
    runtime.spontaneousEvents += 1;
}

function stepMedium(
  runtime: FoldingHabitRuntime,
  medium: FoldMediumConfig,
  dt: number,
): void {
  const {
    columns,
    rows,
    excitation,
    recovery,
    memory,
    touch,
    terrain,
    scratch,
  } = runtime;
  const inverseEpsilon = 1 / medium.epsilon;
  const inverseA = 1 / medium.excitationA;
  // Lateral inhibition across the whole sheet: the more of it has been
  // folding lately, the harder it is to fold further. It rises within a
  // second or two and lingers for many more, so a fold cannot take over the
  // screen and its last fragments die out instead of curling into spirals.
  const tiredness = runtime.fatigue / Math.max(1e-3, medium.activityBudget);
  const fatigueLift = medium.inhibition * tiredness * tiredness;
  let active = 0;

  for (let j = 0; j < rows; j += 1) {
    const up = j > 0 ? -columns : columns;
    const down = j < rows - 1 ? columns : -columns;
    for (let i = 0; i < columns; i += 1) {
      const index = j * columns + i;
      const left = i > 0 ? -1 : 1;
      const right = i < columns - 1 ? 1 : -1;
      const u = excitation[index]!;
      const v = recovery[index]!;
      const laplacianAlong =
        excitation[index + left]! + excitation[index + right]! - 2 * u;
      const laplacianAcross =
        excitation[index + up]! + excitation[index + down]! - 2 * u;

      const stiffness = terrainAt(medium, i, j, runtime.mediumTime);
      terrain[index] = stiffness;
      const threshold =
        medium.excitationB +
        medium.terrainVariation * (stiffness - 0.5) -
        medium.memoryThresholdDrop * memory[index]! -
        medium.touchThresholdDrop * touch[index]! +
        fatigueLift;
      const reaction =
        inverseEpsilon * u * (1 - u) * (u - (v + threshold) * inverseA);
      const next =
        u +
        dt *
          (reaction +
            medium.diffusionAlong * laplacianAlong +
            medium.diffusionAcross * laplacianAcross);
      scratch[index] = clamp(next, 0, 1);
      recovery[index] = v + dt * (u - v);
      if (u > ACTIVE_LEVEL) active += 1;
    }
  }

  excitation.set(scratch);
  runtime.activeFraction = active / Math.max(1, columns * rows);
}

const stepScratch: MiuraStep = { s: 0, v: 0, l: 0, h: 0 };

function updatePointer(
  state: SimulationState,
  runtime: FoldingHabitRuntime,
  habit: FoldingHabitConfig,
  enabled: boolean,
  strength: number,
  deltaSeconds: number,
): void {
  const pointer = state.pointer;
  const medium = habit.medium;
  const isDown = enabled && pointer.isInside && pointer.isDown;
  if (!enabled || !pointer.isInside || pointer.influence < 0.01) {
    runtime.pointerWasDown = isDown;
    return;
  }

  const { i, j } = pointToGrid(runtime, pointer.position.x, pointer.position.y);
  const radius = Math.max(
    1,
    medium.pointerRadiusCells * Math.sqrt(Math.max(0.05, strength)),
  );

  // Hover is light: it only leaves a faint mark that makes a later fold
  // more likely to begin here. Nothing lights up under the cursor.
  const { columns, rows, touch } = runtime;
  const gain = medium.touchGain * pointer.influence * strength * deltaSeconds;
  const minI = Math.max(0, Math.floor(i - radius));
  const maxI = Math.min(columns - 1, Math.ceil(i + radius));
  const minJ = Math.max(0, Math.floor(j - radius));
  const maxJ = Math.min(rows - 1, Math.ceil(j + radius));
  for (let row = minJ; row <= maxJ; row += 1) {
    for (let column = minI; column <= maxI; column += 1) {
      const distance = Math.hypot(column - i, (row - j) * 1.3) / radius;
      if (distance >= 1) continue;
      const index = row * columns + column;
      const falloff = (1 - distance) * (1 - distance);
      touch[index] = Math.min(1, touch[index]! + gain * falloff);
    }
  }

  if (medium.pointerStimulus <= 0) {
    runtime.pointerWasDown = isDown;
    return;
  }

  // Pressing pinches a crease; dragging draws one. Holding still does
  // nothing more - the sheet has to recover before it folds again.
  const pressed = isDown && !runtime.pointerWasDown;
  const travelled = Math.hypot(
    i - runtime.lastStimulusI,
    j - runtime.lastStimulusJ,
  );
  if (pressed || (isDown && travelled > 1.1)) {
    const along = pressed ? radius * 0.75 : radius * 0.5;
    if (
      stimulate(
        runtime,
        i,
        j,
        along,
        Math.max(1, along * 0.55),
        medium.pointerStimulus,
      )
    ) {
      runtime.pointerEvents += 1;
    }
    runtime.lastStimulusI = i;
    runtime.lastStimulusJ = j;
    runtime.lastStimulusAt = runtime.elapsed;
  }
  runtime.pointerWasDown = isDown;
}

/**
 * Advances the fold medium, engraves memory, eases the displayed fold angles
 * and writes the folded vertex positions back into the shared topology.
 */
export const foldMediumSystem: SimulationSystem = {
  name: "folding-habit-medium",
  update(state, config, deltaSeconds) {
    const runtime = state.resources.get(foldingHabitRuntimeKey);
    if (!runtime) return;
    const habit = config.modules.require(foldingHabitConfigKey);
    const medium = habit.medium;
    const miura = habit.miura;
    const timeScale = Math.max(0, medium.timeScale);

    runtime.elapsed += deltaSeconds;
    updatePointer(
      state,
      runtime,
      habit,
      config.fields.pointer.enabled,
      config.fields.pointer.strength,
      deltaSeconds,
    );

    if (runtime.elapsed >= runtime.nextEventAt) {
      if (
        runtime.activeFraction < medium.activityBudget * 0.5 &&
        runtime.fatigue < medium.activityBudget
      ) {
        spontaneousFold(runtime, medium);
        scheduleNextEvent(runtime, medium);
      } else {
        // The sheet is busy or tired: try again a little later.
        runtime.nextEventAt = runtime.elapsed + 3;
      }
    }

    // Integrate the medium with substeps small enough for both the stiff
    // reaction and the diffusion stencil.
    const mediumDelta = deltaSeconds * timeScale * MEDIUM_SECONDS_PER_SECOND;
    const maximumStep = Math.min(
      medium.epsilon * 0.4,
      0.2 / Math.max(1e-6, medium.diffusionAlong + medium.diffusionAcross),
    );
    const steps = Math.ceil(mediumDelta / maximumStep);
    if (steps > 0) {
      const dt = mediumDelta / steps;
      for (let step = 0; step < steps; step += 1) {
        stepMedium(runtime, medium, dt);
        runtime.mediumTime += dt;
      }
    }

    const rising = runtime.activeFraction > runtime.fatigue;
    const fatigueRate = 1 - Math.exp(-deltaSeconds / (rising ? 1.6 : 14));
    runtime.fatigue += (runtime.activeFraction - runtime.fatigue) * fatigueRate;

    // Memory and touch, then the displayed fold angle.
    const { excitation, recovery, memory, touch, terrain, fold } = runtime;
    const memoryGain = medium.memoryGain * deltaSeconds;
    const memoryKeep = Math.exp(-medium.memoryDecay * deltaSeconds);
    const touchKeep = Math.exp(-medium.touchDecay * deltaSeconds);
    const maximumFold = (miura.maximumFoldDegrees * Math.PI) / 180;
    const restingFold = (miura.restingFoldDegrees * Math.PI) / 180;
    const foldRise =
      1 - Math.exp(-4.5 * deltaSeconds * Math.max(0.3, timeScale));
    const foldFall =
      1 - Math.exp(-0.9 * deltaSeconds * Math.max(0.3, timeScale));

    for (let index = 0; index < fold.length; index += 1) {
      const u = excitation[index]!;
      const v = recovery[index]!;
      // Only the crest of a fold engraves: a crease needs the paper to be
      // folded hard, and it takes several folds to become a habit.
      const crest = smoothstep(0.55, 0.95, u);
      const remembered =
        memory[index]! + memoryGain * crest * (1 - memory[index]!);
      memory[index] = remembered * memoryKeep;
      touch[index] = touch[index]! * touchKeep;

      // The front folds the paper; the slow recovery lets it open again.
      // Stiffer paper folds less deeply, so no two folds look alike.
      const depth = maximumFold * (1.08 - 0.5 * terrain[index]!);
      const target =
        depth *
          Math.max(smoothstep(0.04, 0.8, u), 0.42 * smoothstep(0.05, 0.75, v)) +
        restingFold * smoothstep(0.08, 0.9, memory[index]!);
      const current = fold[index]!;
      fold[index] =
        current + (target - current) * (target > current ? foldRise : foldFall);
    }

    // Folded geometry back into the shared mesh (for debugging, snapshots
    // and anything that reads node positions).
    const { columns, rows, columnWidth, rowHeight, flatZigzag } = runtime;
    const sectorAngle = (miura.sectorAngleDegrees * Math.PI) / 180;
    const zigzagSide = columnWidth / Math.sin(sectorAngle);
    const nodes = state.topology.nodes;
    if (nodes.length !== columns * rows) return;
    for (let j = 0; j < rows; j += 1) {
      for (let i = 0; i < columns; i += 1) {
        const index = j * columns + i;
        const node = nodes[index]!;
        const step = miuraStep(
          rowHeight,
          zigzagSide,
          sectorAngle,
          fold[index]!,
          stepScratch,
        );
        const zigzagGrowth = step.v - flatZigzag;
        node.position.x = node.restPosition.x;
        node.position.y =
          node.restPosition.y +
          (i % 2 === 1 ? zigzagGrowth * 0.5 : -zigzagGrowth * 0.5);
        node.position.z = (j % 2 === 1 ? 0.5 : -0.5) * step.h;
      }
    }
  },
};
