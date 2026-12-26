import { describe, expect, it } from "vitest";
import type { PropertyBindingContext } from "../src/core/propertyBindings";
import { createEmptySimulationState } from "../src/core/state";
import { foldingHabitConfigKey } from "../src/features/foldingHabit/config";
import {
  creaseVisibility,
  flapFraction,
  foldAngle,
  foldSystem,
  leaveCrease,
  planFold,
} from "../src/features/foldingHabit/foldSystem";
import {
  applyTransform,
  bisectorFold,
  clipPolygon,
  foldTransform,
  lineAngle,
  lineThrough,
  polygonArea,
  rectangle,
  sameLine,
  segmentInRectangle,
  signedDistance,
} from "../src/features/foldingHabit/geometry";
import {
  getFoldingHabitRuntime,
  type FoldingHabitRuntime,
} from "../src/features/foldingHabit/state";
import { foldingHabitPreset } from "../src/presets/foldingHabit";

const viewport = { width: 960, height: 540, devicePixelRatio: 1 };

function createSheet(size = viewport) {
  const config = foldingHabitPreset.createConfig();
  const state = createEmptySimulationState(size);
  const built = foldingHabitPreset.topologyBuilder.build(size, config);
  state.topology = built.topology;
  built.initializeResources?.(state.resources);
  const runtime = getFoldingHabitRuntime(state) as FoldingHabitRuntime;
  const habit = config.modules.require(foldingHabitConfigKey);
  return { config, state, runtime, habit };
}

function advance(sheet: ReturnType<typeof createSheet>, seconds: number, onStep?: () => void) {
  const steps = Math.round(seconds * 60);
  for (let step = 0; step < steps; step += 1) {
    foldSystem.update(sheet.state, sheet.config, 1 / 60);
    onStep?.();
  }
}

/** A line's angle folded into [0, π), counted in steps of the given size. */
function stepsOf(angle: number, step: number): number {
  const folded = ((angle % Math.PI) + Math.PI) % Math.PI;
  return folded / step;
}

describe("folding habit geometry", () => {
  it("splits the sheet into a flap and the rest", () => {
    const sheet = rectangle(400, 200);
    const line = lineThrough(100, 0, Math.PI / 4);
    const flap = polygonArea(clipPolygon(sheet, line, -1));
    const rest = polygonArea(clipPolygon(sheet, line, 1));
    expect(flap + rest).toBeCloseTo(400 * 200, 3);
  });

  it("folds a point onto another along their perpendicular bisector", () => {
    const from = { x: 40, y: 60 };
    const to = { x: 200, y: 120 };
    const line = bisectorFold(from, to)!;
    expect(signedDistance(line, from.x, from.y)).toBeLessThan(0);
    const landed = applyTransform(foldTransform(line, Math.PI), from);
    expect(landed.x).toBeCloseTo(to.x, 6);
    expect(landed.y).toBeCloseTo(to.y, 6);
  });

  it("moves a flap rigidly when it is folded flat", () => {
    const line = lineThrough(120, 0, (3 * Math.PI) / 8);
    const transform = foldTransform(line, Math.PI);
    const a = { x: 10, y: 30 };
    const b = { x: 90, y: 5 };
    const fa = applyTransform(transform, a);
    const fb = applyTransform(transform, b);
    expect(Math.hypot(fb.x - fa.x, fb.y - fa.y)).toBeCloseTo(Math.hypot(b.x - a.x, b.y - a.y), 6);
  });

  it("leaves the hinge in place at every angle", () => {
    const line = lineThrough(300, 100, Math.PI / 8);
    for (const angle of [0.3, 1.2, 2.5, Math.PI]) {
      const hinge = applyTransform(foldTransform(line, angle), { x: line.px, y: line.py });
      expect(hinge.x).toBeCloseTo(line.px, 6);
      expect(hinge.y).toBeCloseTo(line.py, 6);
    }
  });
});

describe("folding habit folds", () => {
  it("folds along origami angles with a small flap", () => {
    const sheet = createSheet();
    const step = (sheet.habit.folds.angleStepDegrees * Math.PI) / 180;
    for (let index = 0; index < 40; index += 1) {
      const line = planFold(sheet.runtime, sheet.habit);
      expect(line).not.toBeNull();
      const steps = stepsOf(lineAngle(line!), step);
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
      const fraction = flapFraction(sheet.runtime, line!);
      expect(fraction).toBeGreaterThanOrEqual(sheet.habit.folds.minimumFlap - 1e-9);
      expect(fraction).toBeLessThanOrEqual(sheet.habit.folds.maximumFlap + 1e-9);
      // Grow a crease pattern so later plans meet crease landmarks too.
      if (index % 3 === 0) leaveCrease(sheet.runtime, sheet.habit, line!);
    }
  });

  it("lifts its first flap soon, holds it, and lays it down as a crease", () => {
    const sheet = createSheet();
    let lifted = 0;
    advance(sheet, 30, () => {
      lifted = Math.max(lifted, sheet.runtime.fold?.angle ?? 0);
    });
    expect(lifted).toBeGreaterThan(2.9);
    expect(sheet.runtime.creases.length).toBeGreaterThanOrEqual(1);
    expect(sheet.runtime.spontaneousFolds).toBeGreaterThanOrEqual(1);
  });

  it("follows a lift, hold and release curve", () => {
    const fold = { time: 0, lift: 2, hold: 3, release: 2, maximumAngle: 3 };
    expect(foldAngle(fold)).toBe(0);
    expect(foldAngle({ ...fold, time: 3.5 })).toBe(3);
    expect(foldAngle({ ...fold, time: 7 })).toBeCloseTo(0, 6);
  });

  it("strengthens a crease when the same line is folded again", () => {
    const sheet = createSheet();
    const line = lineThrough(sheet.runtime.width / 4, 0, Math.PI / 4);
    leaveCrease(sheet.runtime, sheet.habit, line);
    const strength = sheet.runtime.creases[0]!.strength;
    leaveCrease(sheet.runtime, sheet.habit, { ...line, px: line.px + 0.5 });
    expect(sheet.runtime.creases).toHaveLength(1);
    expect(sheet.runtime.creases[0]!.strength).toBeGreaterThan(strength);
    expect(sheet.runtime.refolds).toBe(1);
  });

  it("keeps a bounded number of creases and lets old ones fade away", () => {
    const sheet = createSheet();
    sheet.habit.memory.maximumCreases = 5;
    for (let index = 0; index < 12; index += 1) {
      leaveCrease(sheet.runtime, sheet.habit, lineThrough(40 + index * 60, 0, Math.PI / 4));
    }
    expect(sheet.runtime.creases).toHaveLength(5);

    const crease = { strength: 0.5, age: 0 };
    expect(creaseVisibility(crease, sheet.habit)).toBeGreaterThan(0.5);
    expect(creaseVisibility({ ...crease, age: 1e6 }, sheet.habit)).toBe(0);
  });

  it("spreads its creases around the sheet over a long time", () => {
    const sheet = createSheet();
    advance(sheet, 20 * 60);
    const { width, height } = sheet.runtime;
    const quadrants = new Set<number>();
    for (const crease of sheet.runtime.creases) {
      const segment = segmentInRectangle(crease.line, width, height);
      if (!segment) continue;
      const x = (segment[0].x + segment[1].x) / 2;
      const y = (segment[0].y + segment[1].y) / 2;
      quadrants.add((x < width / 2 ? 0 : 1) + (y < height / 2 ? 0 : 2));
    }
    expect(sheet.runtime.creases.length).toBeGreaterThan(8);
    expect(quadrants.size).toBeGreaterThanOrEqual(3);
  });
});

describe("folding habit pointer", () => {
  function drag(
    sheet: ReturnType<typeof createSheet>,
    from: { x: number; y: number },
    to: { x: number; y: number },
  ) {
    const pointer = sheet.state.pointer;
    pointer.isInside = true;
    pointer.position.x = from.x;
    pointer.position.y = from.y;
    pointer.isDown = true;
    advance(sheet, 0.1);
    pointer.position.x = to.x;
    pointer.position.y = to.y;
    advance(sheet, 0.1);
    pointer.isDown = false;
    advance(sheet, 1 / 60);
  }

  it("folds the sheet where a press is dragged", () => {
    const sheet = createSheet();
    drag(sheet, { x: 60, y: 60 }, { x: 220, y: 150 });
    expect(sheet.runtime.pointerFolds).toBe(1);
    expect(sheet.runtime.fold?.byPointer).toBe(true);
  });

  it("queues a drawn fold while another fold is open", () => {
    const sheet = createSheet();
    advance(sheet, 2);
    expect(sheet.runtime.fold).not.toBeNull();
    drag(sheet, { x: 60, y: 60 }, { x: 220, y: 150 });
    expect(sheet.runtime.pendingFold).not.toBeNull();
    advance(sheet, 15);
    expect(sheet.runtime.pointerFolds).toBe(1);
  });

  it("ignores the pointer when interaction is off", () => {
    const sheet = createSheet();
    sheet.config.fields.pointer.enabled = false;
    drag(sheet, { x: 60, y: 60 }, { x: 220, y: 150 });
    expect(sheet.runtime.pointerFolds).toBe(0);
    expect(sheet.runtime.pendingFold).toBeNull();
  });
});

describe("folding habit sheet", () => {
  it("starts a fresh sheet the size of the viewport", () => {
    const small = createSheet();
    const large = createSheet({ width: 1920, height: 1080, devicePixelRatio: 1 });
    expect(small.runtime.width).toBe(960);
    expect(large.runtime.width).toBe(1920);
    expect(large.runtime.height).toBe(1080);
    expect(large.runtime.creases).toHaveLength(0);
    expect(large.state.topology.nodes).toHaveLength(4);
  });

  it("recognises the same crease within its tolerances only", () => {
    const line = lineThrough(100, 0, Math.PI / 4);
    expect(sameLine(line, { ...line, px: line.px + 1 }, 0.02, 3)).toBe(true);
    expect(sameLine(line, lineThrough(100, 0, (3 * Math.PI) / 8), 0.02, 3)).toBe(false);
  });
});

describe("folding habit property bindings", () => {
  function context(): PropertyBindingContext & { rebuilds: number; refreshes: number } {
    const value = {
      rebuilds: 0,
      refreshes: 0,
      rebuildTopology() {
        value.rebuilds += 1;
      },
      scheduleTopologyRebuild() {
        value.rebuilds += 1;
      },
      refreshRenderer() {
        value.refreshes += 1;
      },
    };
    return value;
  }

  it("maps the shared controls onto the sheet", () => {
    const config = foldingHabitPreset.createConfig();
    const habit = config.modules.require(foldingHabitConfigKey);
    const bindings = foldingHabitPreset.createPropertyBindings(config);
    const find = (name: string) => {
      const binding = bindings.find((entry) => entry.name === name);
      if (!binding) throw new Error(`Missing binding ${name}`);
      return binding;
    };
    const ctx = context();

    const lifetime = habit.memory.lifetimeSeconds;
    find("memoryStrength").apply(150, ctx);
    expect(habit.memory.lifetimeSeconds).toBeCloseTo(lifetime * 1.5);
    find("memoryStrength").apply(0, ctx);
    expect(config.memory.enabled).toBe(false);

    find("motionSpeed").apply(50, ctx);
    expect(habit.folds.timeScale).toBeCloseTo(0.5);

    find("mouseInteraction").apply(false, ctx);
    expect(config.fields.pointer.enabled).toBe(false);

    find("quality").apply(0, ctx);
    expect(config.performance.maximumDevicePixelRatio).toBe(1);
    expect(ctx.refreshes).toBe(1);
  });
});
