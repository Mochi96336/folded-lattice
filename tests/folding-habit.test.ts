import { describe, expect, it } from "vitest";
import { createEngine } from "../src/core/createEngine";
import type { PropertyBindingContext } from "../src/core/propertyBindings";
import type { Renderer } from "../src/core/contracts";
import { createEmptySimulationState } from "../src/core/state";
import { foldingHabitConfigKey } from "../src/features/foldingHabit/config";
import {
  foldMediumSystem,
  stimulate,
} from "../src/features/foldingHabit/foldMedium";
import {
  createHabitPalette,
  sampleFacet,
  shadeFacet,
  type FacetSample,
} from "../src/features/foldingHabit/habitShading";
import {
  miuraFacetNormal,
  miuraStep,
} from "../src/features/foldingHabit/miura";
import {
  getFoldingHabitRuntime,
  type FoldingHabitRuntime,
} from "../src/features/foldingHabit/state";
import { foldingHabitPreset } from "../src/presets/foldingHabit";

const viewport = { width: 960, height: 540, devicePixelRatio: 1 };
const renderer: Renderer = { resize() {}, render() {}, dispose() {} };

function createSheet() {
  const config = foldingHabitPreset.createConfig();
  const state = createEmptySimulationState(viewport);
  const built = foldingHabitPreset.topologyBuilder.build(viewport, config);
  state.topology = built.topology;
  built.initializeResources?.(state.resources);
  const runtime = getFoldingHabitRuntime(state) as FoldingHabitRuntime;
  return { config, state, runtime };
}

function advance(
  sheet: ReturnType<typeof createSheet>,
  seconds: number,
  onStep?: () => void,
): void {
  const steps = Math.round(seconds * 60);
  for (let step = 0; step < steps; step += 1) {
    foldMediumSystem.update(sheet.state, sheet.config, 1 / 60);
    onStep?.();
  }
}

function maximum(values: Float32Array): number {
  let result = 0;
  for (const value of values) result = Math.max(result, value);
  return result;
}

describe("Miura-ori kinematics", () => {
  it.each([0, 0.25, 0.6, 1, 1.4])(
    "keeps every facet rigid at fold %s",
    (fold: number) => {
      const straight = 1.3;
      const zigzag = 1.1;
      const sector = (63 * Math.PI) / 180;
      const step = miuraStep(straight, zigzag, sector, fold);
      expect(Math.hypot(step.s, step.v)).toBeCloseTo(zigzag, 10);
      expect(Math.hypot(step.l, step.h)).toBeCloseTo(straight, 10);
      // The sector angle between the two edges never changes.
      expect((step.v * step.l) / (zigzag * straight)).toBeCloseTo(
        Math.cos(sector),
        10,
      );
    },
  );

  it("gives four facet orientations that always face the viewer", () => {
    const step = miuraStep(1, 1, 1.1, 0.8);
    const normals = [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ].map(([column, row]) => miuraFacetNormal(step, column!, row!));
    const keys = new Set(
      normals.map((n) => `${n.x.toFixed(4)},${n.y.toFixed(4)}`),
    );
    expect(keys.size).toBe(4);
    for (const normal of normals) {
      expect(normal.z).toBeGreaterThan(0);
      expect(Math.hypot(normal.x, normal.y, normal.z)).toBeCloseTo(1, 10);
    }
  });

  it("is exactly flat at fold 0", () => {
    const normal = miuraFacetNormal(miuraStep(1, 1, 1.1, 0), 1, 1);
    expect(normal.x).toBeCloseTo(0, 12);
    expect(normal.y).toBeCloseTo(0, 12);
    expect(normal.z).toBeCloseTo(1, 12);
  });
});

describe("folding habit shading", () => {
  it("draws flat paper exactly in the paper colour", () => {
    const config = foldingHabitPreset.createConfig();
    const palette = createHabitPalette(
      config.modules.require(foldingHabitConfigKey).palette,
    );
    const color = shadeFacet(palette, { x: 0, y: 0, z: 1 }, 0);
    expect(color.r).toBeCloseTo(palette.paper.r, 6);
    expect(color.g).toBeCloseTo(palette.paper.g, 6);
    expect(color.b).toBeCloseTo(palette.paper.b, 6);
  });

  it("keeps an unfolded facet flat despite the per-facet lean", () => {
    const { config, runtime } = createSheet();
    const miura = config.modules.require(foldingHabitConfigKey).miura;
    const sample: FacetSample = {
      fold: 0,
      excitation: 0,
      memory: 0,
      normal: { x: 0, y: 0, z: 1 },
    };
    sampleFacet(runtime, miura, 5, 4, sample);
    expect(sample.normal.z).toBeCloseTo(1, 12);
  });
});

describe("folding habit medium", () => {
  it("stays still before its first fold, apart from its old creases settling", () => {
    const sheet = createSheet();
    sheet.runtime.nextEventAt = 1e9;
    const habit = sheet.config.modules.require(foldingHabitConfigKey);
    advance(sheet, 5);
    expect(maximum(sheet.runtime.excitation)).toBe(0);
    expect(maximum(sheet.runtime.fold)).toBeLessThanOrEqual(
      (habit.miura.restingFoldDegrees * Math.PI) / 180 + 1e-6,
    );
  });

  it("starts with a few creases already made", () => {
    const { runtime } = createSheet();
    expect(maximum(runtime.memory)).toBeGreaterThan(0.4);
    let creased = 0;
    for (const value of runtime.memory) if (value > 0.2) creased += 1;
    // Paths, not a wash: a small part of the sheet.
    expect(creased / runtime.memory.length).toBeGreaterThan(0.02);
    expect(creased / runtime.memory.length).toBeLessThan(0.3);
  });

  it("pulls the paper inward where it folds, as rigid Miura-ori does", () => {
    const sheet = createSheet();
    const { runtime, state } = sheet;
    runtime.nextEventAt = 1e9;
    advance(sheet, 1 / 60);
    const row = Math.floor(runtime.rows / 2);
    const width = () =>
      state.topology.nodes[row * runtime.columns + runtime.columns - 1]!.position.x -
      state.topology.nodes[row * runtime.columns]!.position.x;
    const flat = width();
    stimulate(runtime, Math.floor(runtime.columns / 2), row, 4, 2, 1);
    advance(sheet, 3);
    expect(width()).toBeLessThan(flat - runtime.columnWidth * 0.3);
    for (const node of state.topology.nodes) {
      expect(Number.isFinite(node.position.x)).toBe(true);
      expect(Number.isFinite(node.position.y)).toBe(true);
    }
  });

  it("moves its light slowly across a low arc", () => {
    const sheet = createSheet();
    sheet.runtime.nextEventAt = 1e9;
    advance(sheet, 1 / 60);
    const before = { ...sheet.runtime.light };
    advance(sheet, 10);
    const after = sheet.runtime.light;
    expect(Math.hypot(after.x, after.y, after.z)).toBeCloseTo(1, 6);
    expect(after.z).toBeLessThan(0.7);
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeGreaterThan(0.05);
  });

  it("carries a pinched fold across the sheet, then lets it die out", () => {
    const sheet = createSheet();
    const { runtime } = sheet;
    runtime.nextEventAt = 1e9;
    const centerI = Math.floor(runtime.columns / 2);
    const centerJ = Math.floor(runtime.rows / 2);
    expect(stimulate(runtime, centerI, centerJ, 3.2, 1.6, 1)).toBe(true);

    const reached = new Set<number>();
    let peak = 0;
    advance(sheet, 40, () => {
      peak = Math.max(peak, runtime.activeFraction);
      for (let index = 0; index < runtime.excitation.length; index += 1) {
        if (runtime.excitation[index]! > 0.3) reached.add(index);
      }
    });

    // It travels well beyond the pinch...
    expect(reached.size).toBeGreaterThan(40);
    // ...but never takes over the screen...
    expect(peak).toBeLessThan(0.2);
    // ...and is over within the window, leaving a crease behind.
    expect(runtime.activeFraction).toBe(0);
    expect(maximum(runtime.memory)).toBeGreaterThan(0.02);
    for (const node of sheet.state.topology.nodes) {
      expect(Number.isFinite(node.position.z)).toBe(true);
    }
  });

  it("will not fold the same paper again while it recovers", () => {
    const sheet = createSheet();
    const { runtime } = sheet;
    runtime.nextEventAt = 1e9;
    // On fresh paper: an old crease keeps a fold going longer.
    runtime.memory.fill(0);
    const i = Math.floor(runtime.columns / 2);
    const j = Math.floor(runtime.rows / 2);
    stimulate(runtime, i, j, 3, 2, 1);
    // The fold holds for several seconds, then the paper opens again; while
    // it recovers, pressing the same spot does nothing.
    const center = j * runtime.columns + i;
    let waited = 0;
    while (runtime.excitation[center]! > 0.05 && waited < 60) {
      advance(sheet, 0.5);
      waited += 0.5;
    }
    expect(runtime.excitation[center]!).toBeLessThan(0.05);
    expect(stimulate(runtime, i, j, 1.5, 1, 1)).toBe(false);
    advance(sheet, 40);
    expect(stimulate(runtime, i, j, 1.5, 1, 1)).toBe(true);
  });

  it("keeps the self-driven sheet quiet most of the time", () => {
    const sheet = createSheet();
    let activeSum = 0;
    let peak = 0;
    let steps = 0;
    advance(sheet, 240, () => {
      activeSum += sheet.runtime.activeFraction;
      peak = Math.max(peak, sheet.runtime.activeFraction);
      steps += 1;
    });
    expect(sheet.runtime.spontaneousEvents).toBeGreaterThan(4);
    expect(activeSum / steps).toBeLessThan(0.08);
    expect(peak).toBeLessThan(0.2);
  });

  it("starts folds from a press and a drag, and only leaves a mark on hover", () => {
    const sheet = createSheet();
    const { state, runtime } = sheet;
    runtime.nextEventAt = 1e9;
    state.pointer.isInside = true;
    state.pointer.influence = 1;
    state.pointer.position.x = viewport.width * 0.4;
    state.pointer.position.y = viewport.height * 0.5;

    advance(sheet, 1);
    expect(runtime.pointerEvents).toBe(0);
    expect(maximum(runtime.excitation)).toBe(0);
    expect(maximum(runtime.touch)).toBeGreaterThan(0);

    state.pointer.isDown = true;
    advance(sheet, 1 / 60);
    expect(runtime.pointerEvents).toBe(1);
    // Holding still adds nothing.
    advance(sheet, 1);
    expect(runtime.pointerEvents).toBe(1);
    // Dragging draws.
    state.pointer.position.x += runtime.columnWidth * 6;
    advance(sheet, 1 / 60);
    expect(runtime.pointerEvents).toBe(2);
  });

  it("ignores the pointer when interaction is off", () => {
    const sheet = createSheet();
    const { state, runtime, config } = sheet;
    runtime.nextEventAt = 1e9;
    config.fields.pointer.enabled = false;
    state.pointer.isInside = true;
    state.pointer.isDown = true;
    state.pointer.influence = 1;
    state.pointer.position.x = viewport.width * 0.5;
    state.pointer.position.y = viewport.height * 0.5;
    advance(sheet, 1);
    expect(runtime.pointerEvents).toBe(0);
    expect(maximum(runtime.touch)).toBe(0);
  });

  it("rebuilds runtime arrays that match the new grid", () => {
    const config = foldingHabitPreset.createConfig();
    const engine = createEngine(foldingHabitPreset, config, renderer, viewport);
    const before = getFoldingHabitRuntime(engine.getState())!;
    engine.resize({ width: 1280, height: 720, devicePixelRatio: 1 });
    const after = getFoldingHabitRuntime(engine.getState())!;
    expect(after).not.toBe(before);
    expect(after.fold).toHaveLength(engine.getState().topology.nodes.length);
    engine.dispose();
  });
});

describe("folding habit property bindings", () => {
  function context(): PropertyBindingContext & {
    rebuilds: number;
    refreshes: number;
  } {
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

  it("maps the shared controls onto the medium", () => {
    const config = foldingHabitPreset.createConfig();
    const habit = config.modules.require(foldingHabitConfigKey);
    const bindings = foldingHabitPreset.createPropertyBindings(config);
    const find = (name: string) => {
      const binding = bindings.find((entry) => entry.name === name);
      if (!binding) throw new Error(`Missing binding ${name}`);
      return binding;
    };
    const ctx = context();

    const nodeCount = config.topology.nodeCount;
    find("nodeCount").apply(200, ctx);
    expect(config.topology.nodeCount).toBe(nodeCount * 2);
    expect(ctx.rebuilds).toBe(1);

    const memoryGain = habit.medium.memoryGain;
    find("memoryStrength").apply(0, ctx);
    expect(habit.medium.memoryGain).toBe(0);
    expect(config.memory.enabled).toBe(false);
    find("memoryStrength").apply(150, ctx);
    expect(habit.medium.memoryGain).toBeCloseTo(memoryGain * 1.5);

    find("motionSpeed").apply(50, ctx);
    expect(habit.medium.timeScale).toBeCloseTo(0.5);

    find("mouseInteraction").apply(false, ctx);
    expect(config.fields.pointer.enabled).toBe(false);

    find("quality").apply(0, ctx);
    expect(config.performance.maximumDevicePixelRatio).toBe(1);
    expect(ctx.refreshes).toBe(1);
  });
});
