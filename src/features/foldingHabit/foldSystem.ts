import type { SimulationSystem } from "../../core/contracts";
import { clamp, smoothstep } from "../../core/math";
import type { SimulationState } from "../../core/state";
import {
  foldingHabitConfigKey,
  type FoldingHabitConfig,
} from "./config";
import {
  bisectorFold,
  clipPolygon,
  flipped,
  intersectLines,
  lineThrough,
  polygonArea,
  polygonCentroid,
  rectangle,
  sameLine,
  segmentInRectangle,
  signedDistance,
  type FoldLine,
  type Point,
} from "./geometry";
import { foldingHabitRuntimeKey, type FoldingHabitRuntime } from "./state";

const SAME_ANGLE = (1.5 * Math.PI) / 180;
const SAME_DISTANCE = 3;

/** Fraction of the sheet on the flap side of a line. */
export function flapFraction(runtime: FoldingHabitRuntime, line: Readonly<FoldLine>): number {
  const sheet = rectangle(runtime.width, runtime.height);
  return polygonArea(clipPolygon(sheet, line, -1)) / Math.max(1, runtime.width * runtime.height);
}

/**
 * Points the paper already "knows". On its edges these are the halves,
 * quarters and eighths an origami folder finds by folding edge to edge;
 * inside, they are every place two creases cross or a crease meets an edge.
 * Real crease patterns are built the same way: each fold goes through
 * points earlier folds made.
 */
export function landmarks(runtime: FoldingHabitRuntime): { sheet: Point[]; creased: Point[] } {
  const { width, height } = runtime;
  const sheet: Point[] = [];
  for (let eighth = 1; eighth < 8; eighth += 1) {
    const t = eighth / 8;
    sheet.push(
      { x: width * t, y: 0 },
      { x: width * t, y: height },
      { x: 0, y: height * t },
      { x: width, y: height * t },
    );
  }
  const creased: Point[] = [];
  const inside = (point: Point) =>
    point.x >= -0.5 && point.y >= -0.5 && point.x <= width + 0.5 && point.y <= height + 0.5;
  const { creases } = runtime;
  for (let a = 0; a < creases.length; a += 1) {
    const segment = segmentInRectangle(creases[a]!.line, width, height);
    if (segment) creased.push(segment[0], segment[1]);
    for (let b = a + 1; b < creases.length; b += 1) {
      const point = intersectLines(creases[a]!.line, creases[b]!.line);
      if (point && inside(point)) creased.push(point);
    }
  }
  return { sheet, creased };
}

/**
 * Plans the sheet's next fold: a line at an origami angle through a known
 * point, cutting off a modest, well-shaped flap, preferring lines that also
 * pass through a second known point (so creases join into a pattern), parts
 * of the sheet that have been folded less, and now and then a crease the
 * sheet already has. That preference is the habit.
 */
export function planFold(
  runtime: FoldingHabitRuntime,
  habit: Readonly<FoldingHabitConfig>,
): FoldLine | null {
  const rules = habit.folds;
  const { sheet, creased } = landmarks(runtime);
  const all = sheet.concat(creased);
  const step = (Math.max(1, rules.angleStepDegrees) * Math.PI) / 180;
  const angles = Math.max(1, Math.round(Math.PI / step));
  const short = Math.min(runtime.width, runtime.height);
  const tolerance = Math.max(2, short * 0.004);
  const neighbourhood = short * 0.3;
  const middles = runtime.creases.map((crease) => {
    const segment = segmentInRectangle(crease.line, runtime.width, runtime.height);
    return segment
      ? { x: (segment[0].x + segment[1].x) / 2, y: (segment[0].y + segment[1].y) / 2 }
      : null;
  });
  const rect = rectangle(runtime.width, runtime.height);
  let best: FoldLine | null = null;
  let bestScore = -Infinity;
  let bestRefold: FoldLine | null = null;
  let bestRefoldScore = -Infinity;

  for (let attempt = 0; attempt < 120; attempt += 1) {
    const origin =
      creased.length > 0 && runtime.random() < rules.habit
        ? creased[Math.floor(runtime.random() * creased.length)]!
        : sheet[Math.floor(runtime.random() * sheet.length)]!;
    let line = lineThrough(origin.x, origin.y, Math.floor(runtime.random() * angles) * step);
    const segment = segmentInRectangle(line, runtime.width, runtime.height);
    if (!segment) continue;
    let flap = clipPolygon(rect, line, -1);
    let area = polygonArea(flap);
    if (area > (runtime.width * runtime.height) / 2) {
      line = flipped(line);
      flap = clipPolygon(rect, line, -1);
      area = polygonArea(flap);
    }
    const fraction = area / Math.max(1, runtime.width * runtime.height);
    if (fraction < rules.minimumFlap || fraction > rules.maximumFlap) continue;
    // A long thin sliver reads as a stripe, not a fold: keep flaps chunky.
    const hinge = Math.hypot(segment[1].x - segment[0].x, segment[1].y - segment[0].y);
    if (area / Math.max(1, hinge * hinge) < 0.12) continue;

    let score = runtime.random() * 0.6;
    let through = 0;
    for (const point of all) {
      if (point === origin) continue;
      if (Math.abs(signedDistance(line, point.x, point.y)) < tolerance) through += 1;
    }
    score += Math.min(2, through) * 0.7;
    // Spread out: corners already full of creases are less inviting.
    const centre = polygonCentroid(flap);
    let crowd = 0;
    for (const middle of middles) {
      if (middle && Math.hypot(middle.x - centre.x, middle.y - centre.y) < neighbourhood) crowd += 1;
    }
    score -= crowd * 0.22;
    // Middle-sized flaps read best.
    const middle = (rules.minimumFlap + rules.maximumFlap) / 2;
    score -= Math.abs(fraction - middle) / Math.max(1e-6, rules.maximumFlap);
    const refold = runtime.creases.some((crease) =>
      sameLine(crease.line, line, SAME_ANGLE, SAME_DISTANCE),
    );
    if (refold) {
      score += crowd * 0.22;
      if (score > bestRefoldScore) {
        bestRefoldScore = score;
        bestRefold = line;
      }
    } else if (score > bestScore) {
      bestScore = score;
      best = line;
    }
  }
  // Refolding an old crease deepens a habit, but a sheet that only ever
  // refolded one line would draw nothing new: keep it occasional.
  if (bestRefold && (!best || runtime.random() < 0.2)) return bestRefold;
  return best;
}

export function startFold(
  runtime: FoldingHabitRuntime,
  habit: Readonly<FoldingHabitConfig>,
  line: FoldLine,
  byPointer: boolean,
): void {
  const rules = habit.folds;
  const pace = 1 / Math.max(0.05, rules.timeScale);
  runtime.fold = {
    line,
    time: 0,
    lift: rules.liftSeconds * pace,
    hold: rules.holdSeconds * pace * (0.75 + runtime.random() * 0.5),
    release: rules.releaseSeconds * pace,
    angle: 0,
    maximumAngle: (rules.maximumAngleDegrees * Math.PI) / 180,
    byPointer,
  };
  if (byPointer) runtime.pointerFolds += 1;
  else runtime.spontaneousFolds += 1;
}

/** The fold is over: the line becomes a crease, or deepens one. */
export function leaveCrease(
  runtime: FoldingHabitRuntime,
  habit: Readonly<FoldingHabitConfig>,
  line: FoldLine,
): void {
  const memory = habit.memory;
  const existing = runtime.creases.find((crease) =>
    sameLine(crease.line, line, SAME_ANGLE, SAME_DISTANCE),
  );
  if (existing) {
    existing.strength = Math.min(1, existing.strength + memory.refoldStrength);
    existing.age = 0;
    runtime.refolds += 1;
  } else {
    runtime.creases.push({
      id: runtime.nextCreaseId++,
      line,
      strength: memory.newStrength,
      age: 0,
    });
    while (runtime.creases.length > Math.max(1, memory.maximumCreases)) {
      let faintest = 0;
      for (let index = 1; index < runtime.creases.length; index += 1) {
        if (creaseVisibility(runtime.creases[index]!, habit) < creaseVisibility(runtime.creases[faintest]!, habit)) {
          faintest = index;
        }
      }
      runtime.creases.splice(faintest, 1);
    }
  }
  runtime.creaseVersion += 1;
}

/** 0-1: how visible a crease is now. Strong creases last longer. */
export function creaseVisibility(
  crease: { strength: number; age: number },
  habit: Readonly<FoldingHabitConfig>,
): number {
  const lifetime = Math.max(1, habit.memory.lifetimeSeconds) * (0.4 + crease.strength);
  const fresh = 1 + 0.6 * (1 - smoothstep(0, 3, crease.age));
  return clamp(crease.strength * (1 - crease.age / lifetime) * fresh, 0, 1.6);
}

/** Lift angle at a time within the fold: up, hold, and back down. */
export function foldAngle(fold: {
  time: number;
  lift: number;
  hold: number;
  release: number;
  maximumAngle: number;
}): number {
  const { time, lift, hold, release, maximumAngle } = fold;
  if (time <= lift) return maximumAngle * smoothstep(0, lift, time);
  if (time <= lift + hold) return maximumAngle;
  return maximumAngle * (1 - smoothstep(lift + hold, lift + hold + release, time));
}

function updatePointer(
  state: SimulationState,
  runtime: FoldingHabitRuntime,
  habit: Readonly<FoldingHabitConfig>,
  enabled: boolean,
): void {
  const pointer = state.pointer;
  const isDown = enabled && pointer.isInside && pointer.isDown;
  if (isDown && !runtime.pointerWasDown) {
    runtime.pressX = pointer.position.x;
    runtime.pressY = pointer.position.y;
  }
  if (!isDown && runtime.pointerWasDown && enabled) {
    // Dragging brings the pressed point of the paper to where it was let
    // go: the fold is their perpendicular bisector, as with a real sheet.
    const from = { x: runtime.pressX, y: runtime.pressY };
    const to = { x: pointer.position.x, y: pointer.position.y };
    const line = Math.hypot(to.x - from.x, to.y - from.y) > 24 ? bisectorFold(from, to) : null;
    if (line && segmentInRectangle(line, runtime.width, runtime.height)) {
      const fraction = flapFraction(runtime, line);
      if (fraction > 0.004 && fraction <= habit.folds.maximumPointerFlap) {
        // A fold already open finishes first; the drawn one comes next.
        if (runtime.fold) runtime.pendingFold = line;
        else startFold(runtime, habit, line, true);
      }
    }
  }
  runtime.pointerWasDown = isDown;
}

export const foldSystem: SimulationSystem = {
  name: "folding-habit-folds",
  update(state, config, deltaSeconds) {
    const runtime = state.resources.get(foldingHabitRuntimeKey);
    if (!runtime) return;
    const habit = config.modules.require(foldingHabitConfigKey);
    runtime.elapsed += deltaSeconds;

    updatePointer(state, runtime, habit, config.fields.pointer.enabled);

    if (!config.fields.pointer.enabled) runtime.pendingFold = null;
    if (!runtime.fold && runtime.pendingFold) {
      startFold(runtime, habit, runtime.pendingFold, true);
      runtime.pendingFold = null;
    } else if (!runtime.fold && runtime.elapsed >= runtime.nextFoldAt) {
      const line = planFold(runtime, habit);
      if (line) startFold(runtime, habit, line, false);
      const mean = habit.folds.meanInterval / Math.max(0.05, habit.folds.timeScale);
      runtime.nextFoldAt = runtime.elapsed + mean * (0.55 + runtime.random() * 0.9);
    }

    const fold = runtime.fold;
    if (fold) {
      fold.time += deltaSeconds;
      fold.angle = foldAngle(fold);
      if (fold.time >= fold.lift + fold.hold + fold.release) {
        leaveCrease(runtime, habit, fold.line);
        runtime.fold = null;
        const mean = habit.folds.meanInterval / Math.max(0.05, habit.folds.timeScale);
        runtime.nextFoldAt = Math.max(runtime.nextFoldAt, runtime.elapsed + mean * 0.35);
      }
    }

    let removed = false;
    for (let index = runtime.creases.length - 1; index >= 0; index -= 1) {
      const crease = runtime.creases[index]!;
      crease.age += deltaSeconds;
      if (creaseVisibility(crease, habit) <= 0) {
        runtime.creases.splice(index, 1);
        removed = true;
      }
    }
    if (removed) runtime.creaseVersion += 1;

    // The lifted flap's height, for anything that reads the shared mesh.
    const lift = fold ? Math.sin(fold.angle) : 0;
    for (const node of state.topology.nodes) node.position.z = 0;
    if (fold && state.topology.nodes.length > 0) {
      state.topology.nodes[0]!.position.z = lift * Math.min(runtime.width, runtime.height) * 0.1;
    }
  },
};
