import { describe, expect, it } from "vitest";
import type { PropertyBindingContext } from "../src/core/propertyBindings";
import { createEmptySimulationState } from "../src/core/state";
import { stressCartographyConfigKey, type StressCartographyConfig } from "../src/features/stressCartography/config";
import {
  anchorPosition,
  liftStart,
  loadStrength,
  loadSystem,
  longTermGain,
  planLoad,
  routeForce,
  startLoad,
  stressField,
  traceLevel,
} from "../src/features/stressCartography/loadSystem";
import { placeAnchors } from "../src/features/stressCartography/lattice";
import {
  getStressCartographyRuntime,
  type StressCartographyRuntime,
} from "../src/features/stressCartography/state";
import { stressCartographyPreset } from "../src/presets/stressCartography";

const viewport = { width: 960, height: 540, devicePixelRatio: 1 };

function createLattice(size = viewport, tweak?: (cartography: StressCartographyConfig) => void) {
  const config = stressCartographyPreset.createConfig();
  if (tweak) tweak(config.modules.require(stressCartographyConfigKey));
  const state = createEmptySimulationState(size);
  const built = stressCartographyPreset.topologyBuilder.build(size, config);
  state.topology = built.topology;
  built.initializeResources?.(state.resources);
  const runtime = getStressCartographyRuntime(state) as StressCartographyRuntime;
  const cartography = config.modules.require(stressCartographyConfigKey);
  return { config, state, runtime, cartography };
}

function advance(lattice: ReturnType<typeof createLattice>, seconds: number, onStep?: () => void) {
  const steps = Math.round(seconds * 60);
  for (let step = 0; step < steps; step += 1) {
    loadSystem.update(lattice.state, lattice.config, 1 / 60);
    onStep?.();
  }
}

function sum(values: Float32Array): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

describe("stress field", () => {
  it("points away from the load and into the anchor", () => {
    const load = { x: 100, y: 100, targetX: 500, targetY: 100 };
    const [awayX] = stressField(load, 10, 60, 100);
    expect(awayX).toBeLessThan(0);
    const [midX, midY] = stressField(load, 10, 300, 100);
    expect(midX).toBeGreaterThan(0);
    expect(Math.abs(midY)).toBeLessThan(1e-9);
    const [intoX] = stressField(load, 10, 540, 100);
    expect(intoX).toBeLessThan(0);
  });
});

describe("stress anchors", () => {
  it("spreads anchors over the screen, away from its edges", () => {
    let seed = 1;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const anchors = placeAnchors(1000, 600, 5, random);
    expect(anchors).toHaveLength(5);
    for (const anchor of anchors) {
      expect(anchor.homeX).toBeGreaterThan(100);
      expect(anchor.homeX).toBeLessThan(900);
      expect(anchor.homeY).toBeGreaterThan(80);
      expect(anchor.homeY).toBeLessThan(520);
    }
  });

  it("lets anchors wander only a little", () => {
    const lattice = createLattice();
    const home = lattice.runtime.anchors[0]!;
    for (const time of [0, 100, 300, 450]) {
      lattice.runtime.elapsed = time;
      const point = anchorPosition(lattice.runtime, lattice.cartography, 0);
      expect(Math.abs(point.x - home.homeX)).toBeLessThanOrEqual(viewport.width * 0.031);
      expect(Math.abs(point.y - home.homeY)).toBeLessThanOrEqual(viewport.height * 0.031);
    }
  });
});

describe("stress force paths", () => {
  it("runs from the load to its anchor along lattice edges", () => {
    const lattice = createLattice();
    const { runtime, state, cartography } = lattice;
    const target = anchorPosition(runtime, cartography, 0);
    const load = startLoad(state.topology, runtime, cartography, viewport.width - target.x, viewport.height - target.y, 0, false);
    expect(load.anchor).toBe(0);
    const used = Array.from(runtime.flux).filter((value) => value > 0).length;
    expect(used).toBeGreaterThan(10);

    // Some path ends next to the anchor.
    let reached = false;
    runtime.flux.forEach((value, index) => {
      if (value <= 0) return;
      const edge = state.topology.edges[index]!;
      for (const node of [edge.nodeA, edge.nodeB]) {
        const position = state.topology.nodes[node]!.position;
        if (Math.hypot(position.x - target.x, position.y - target.y) < runtime.spacing * 2) reached = true;
      }
    });
    expect(reached).toBe(true);
  });

  it("gathers its paths into trunks that several paths share", () => {
    const lattice = createLattice();
    const { runtime, state, cartography } = lattice;
    const target = anchorPosition(runtime, cartography, 1);
    startLoad(state.topology, runtime, cartography, viewport.width - target.x, viewport.height - target.y, 1, false);
    expect(Math.max(...runtime.flux)).toBeGreaterThanOrEqual(3);
  });

  it("prefers paths that have carried force before", () => {
    const lattice = createLattice();
    const { runtime, state, cartography } = lattice;
    const target = anchorPosition(runtime, cartography, 0);
    const x = viewport.width - target.x;
    const y = viewport.height - target.y;
    runtime.memory.fill(0);
    const load = startLoad(state.topology, runtime, cartography, x, y, 0, false);
    const first = Array.from(runtime.flux);
    // Stiffen every edge the first load used, then route the same load again.
    first.forEach((value, index) => {
      if (value > 0) runtime.memory[index] = 1;
    });
    routeForce(state.topology, runtime, cartography, load);
    let shared = 0;
    let used = 0;
    runtime.flux.forEach((value, index) => {
      if (value <= 0) return;
      used += 1;
      if (first[index]! > 0) shared += 1;
    });
    // Near the load each path still sets off on its own heading, so a share
    // of the edges is always new; past that the force keeps to old roads.
    expect(shared / used).toBeGreaterThan(0.65);
  });
});

describe("stress loads", () => {
  it("presses up, holds and lifts", () => {
    const load = { time: 0, rise: 1, hold: 2, fall: 1, held: false, releasedAt: null, releaseStrength: 0 } as Parameters<typeof loadStrength>[0];
    expect(loadStrength(load)).toBe(0);
    expect(loadStrength({ ...load, time: 2 })).toBe(1);
    expect(loadStrength({ ...load, time: 4 })).toBeCloseTo(0, 6);
    expect(loadStrength({ ...load, time: 10, held: true })).toBe(1);
  });

  it("puts a load on the lattice soon, lets its force run out, then lifts it", () => {
    const lattice = createLattice();
    let peak = 0;
    advance(lattice, 20, () => {
      peak = Math.max(peak, Math.max(...lattice.runtime.live));
    });
    expect(lattice.runtime.loads).toBeGreaterThanOrEqual(1);
    expect(peak).toBeGreaterThan(0.9);
    expect(sum(lattice.runtime.memory)).toBeGreaterThan(0);
  });

  it("stays quiet most of the time", () => {
    const lattice = createLattice();
    let quiet = 0;
    let frames = 0;
    advance(lattice, 240, () => {
      frames += 1;
      if (!lattice.runtime.load || lattice.runtime.load.strength < 0.05) quiet += 1;
    });
    // Loads hold for seconds but leave longer gaps; the map does the rest.
    expect(quiet / frames).toBeGreaterThan(0.3);
    expect(lattice.runtime.loads).toBeLessThan(30);
  });

  it("forgets the paths it no longer carries", () => {
    const lattice = createLattice();
    lattice.runtime.memory.fill(0.8);
    lattice.runtime.nextLoadAt = Infinity;
    advance(lattice, lattice.cartography.memory.halfLifeSeconds);
    expect(lattice.runtime.memory[0]).toBeCloseTo(0.4, 2);
  });
});

describe("stress pointer", () => {
  function press(lattice: ReturnType<typeof createLattice>, x: number, y: number) {
    const pointer = lattice.state.pointer;
    pointer.isInside = true;
    pointer.position.x = x;
    pointer.position.y = y;
    pointer.isDown = true;
    advance(lattice, 0.1);
  }

  it("puts a load under a press and holds it until release", () => {
    const lattice = createLattice();
    press(lattice, 300, 200);
    const load = lattice.runtime.load!;
    expect(load.byPointer).toBe(true);
    expect(load.x).toBe(300);
    expect(lattice.runtime.pointerLoads).toBe(1);
    advance(lattice, 15);
    expect(lattice.runtime.load?.strength).toBe(1);
    lattice.state.pointer.isDown = false;
    advance(lattice, 6);
    expect(lattice.runtime.load?.byPointer ?? false).toBe(false);
  });

  it("makes a short press a light load instead of a full one", () => {
    const lattice = createLattice();
    press(lattice, 300, 200);
    const load = lattice.runtime.load!;
    const before = load.strength;
    lattice.state.pointer.isDown = false;
    advance(lattice, 1 / 60);
    expect(lattice.runtime.load!.strength).toBeLessThanOrEqual(before + 0.05);
    expect(lattice.runtime.load!.strength).toBeLessThan(0.3);
  });

  it("ignores the pointer when interaction is off", () => {
    const lattice = createLattice();
    lattice.config.fields.pointer.enabled = false;
    press(lattice, 300, 200);
    expect(lattice.runtime.pointerLoads).toBe(0);
  });
});

describe("stress lattice", () => {
  it("opens with a faint history sized to the lattice and the viewport", () => {
    const small = createLattice();
    const large = createLattice({ width: 1600, height: 900, devicePixelRatio: 1 });
    expect(large.runtime.width).toBe(1600);
    expect(large.runtime.memory).toHaveLength(large.state.topology.edges.length);
    // The same number of nodes spread over a bigger screen.
    expect(large.runtime.spacing).toBeGreaterThan(small.runtime.spacing);
    // A few minutes of loads were given before it was shown; none counted.
    expect(sum(large.runtime.memory)).toBeGreaterThan(0);
    expect(Math.max(...large.runtime.memory)).toBeLessThanOrEqual(1);
    expect(large.runtime.loads).toBe(0);
    expect(large.runtime.load).toBeNull();
    expect(large.runtime.spacing).toBeGreaterThan(5);
  });
});

describe("stress composition", () => {
  it("keeps the anchors close in importance and scatters loads over the whole screen", () => {
    const lattice = createLattice({ width: 1600, height: 900, devicePixelRatio: 1 });
    const { anchors, hotspots } = lattice.runtime;
    expect(hotspots).toHaveLength(0);
    for (const anchor of anchors) expect(anchor.weight).toBeGreaterThanOrEqual(0.6);
    const quadrants = new Set<number>();
    for (let index = 0; index < 200; index += 1) {
      lattice.runtime.loads = index + 1;
      const plan = planLoad(lattice.runtime, lattice.cartography);
      quadrants.add((plan.x < 800 ? 0 : 1) + (plan.y < 450 ? 0 : 2));
    }
    expect(quadrants.size).toBe(4);
  });

  it("can still gather loads around hotspots and favour a main anchor", () => {
    const lattice = createLattice({ width: 1600, height: 900, devicePixelRatio: 1 }, (cartography) => {
      cartography.loads.hotspots = 3;
      cartography.anchors.importanceFalloff = 0.55;
    });
    const { anchors, hotspots } = lattice.runtime;
    expect(anchors[0]!.weight).toBe(1);
    for (let index = 1; index < anchors.length; index += 1) {
      expect(anchors[index]!.weight).toBeLessThan(anchors[index - 1]!.weight);
    }
    expect(hotspots).toHaveLength(3);
    // The main hotspot sits across the centre from the main anchor.
    expect((anchors[0]!.homeX - 800) * (hotspots[0]!.x - 800)).toBeLessThan(0);
    const counts = new Array(anchors.length).fill(0);
    for (let index = 0; index < 300; index += 1) {
      lattice.runtime.loads = index + 1;
      counts[planLoad(lattice.runtime, lattice.cartography).anchor] += 1;
    }
    expect(counts[0]).toBeGreaterThan(counts[counts.length - 1]);
  });

  it("opens with a load to the main anchor", () => {
    const lattice = createLattice();
    const plan = planLoad(lattice.runtime, lattice.cartography);
    expect(plan.anchor).toBe(0);
  });

  it("lets the paths fan apart near the load before they gather", () => {
    const lattice = createLattice({ width: 1440, height: 900, devicePixelRatio: 1 });
    const { runtime, state, cartography } = lattice;
    const target = anchorPosition(runtime, cartography, 0);
    startLoad(state.topology, runtime, cartography, 1440 - target.x, 900 - target.y, 0, false);
    const distinct = new Set(runtime.paths.map((path) => path.edges.join(","))).size;
    expect(distinct).toBeGreaterThanOrEqual(Math.min(4, runtime.paths.length));
    expect(Math.max(...runtime.flux)).toBeGreaterThanOrEqual(3);
  });
});

describe("stress memory selection", () => {
  it("keeps the chosen paths whole and little of the rest unless the road is familiar", () => {
    expect(longTermGain(1, 0, false)).toBe(0);
    expect(longTermGain(6, 0, false)).toBe(0);
    expect(longTermGain(1, 0, true)).toBeGreaterThan(0);
    expect(longTermGain(6, 0, true)).toBeGreaterThan(longTermGain(1, 0, true));
    expect(longTermGain(3, 1, false)).toBeGreaterThan(0);
    expect(longTermGain(3, 1, false)).toBeLessThan(longTermGain(3, 0, true));
    expect(traceLevel(1)).toBeGreaterThan(0);
  });

  it("leaves a trace on every path that fades in seconds, and keeps only part as long-term memory", () => {
    const lattice = createLattice({ width: 1440, height: 900, devicePixelRatio: 1 });
    const { runtime, state, cartography } = lattice;
    runtime.memory.fill(0);
    runtime.trace.fill(0);
    const target = anchorPosition(runtime, cartography, 0);
    startLoad(state.topology, runtime, cartography, 1440 - target.x, 900 - target.y, 0, false);
    const used = Array.from(runtime.flux, (paths, edge) => (paths > 0 ? edge : -1)).filter((edge) => edge >= 0);
    const load = runtime.load!;
    advance(lattice, liftStart(load) + load.fall + 0.5);
    expect(runtime.load).toBeNull();
    const traced = used.filter((edge) => runtime.trace[edge]! > 0.1).length;
    const kept = used.filter((edge) => runtime.memory[edge]! > 0.01).length;
    expect(traced).toBeGreaterThan(used.length * 0.8);
    expect(kept).toBeLessThan(used.length * 0.75);
    // What it keeps runs from the load all the way to the anchor.
    const keptPath = runtime.paths.find((path) => path.edges.every((edge) => runtime.memory[edge]! > 0.01));
    expect(keptPath).toBeDefined();
    const before = sum(runtime.trace);
    runtime.nextLoadAt = Infinity;
    advance(lattice, cartography.memory.traceHalfLifeSeconds * 4);
    expect(sum(runtime.trace)).toBeLessThan(before * 0.15);
  });
});

describe("stress property bindings", () => {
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

  it("maps the shared controls onto the lattice", () => {
    const config = stressCartographyPreset.createConfig();
    const cartography = config.modules.require(stressCartographyConfigKey);
    const bindings = stressCartographyPreset.createPropertyBindings(config);
    const find = (name: string) => {
      const binding = bindings.find((entry) => entry.name === name);
      if (!binding) throw new Error(`Missing binding ${name}`);
      return binding;
    };
    const ctx = context();

    const nodeCount = config.topology.nodeCount;
    find("nodeCount").apply(150, ctx);
    expect(config.topology.nodeCount).toBe(Math.round(nodeCount * 1.5));
    expect(ctx.rebuilds).toBe(1);

    const halfLife = cartography.memory.halfLifeSeconds;
    find("memoryStrength").apply(200, ctx);
    expect(cartography.memory.halfLifeSeconds).toBeCloseTo(halfLife * 2);
    find("memoryStrength").apply(0, ctx);
    expect(config.memory.enabled).toBe(false);

    find("motionSpeed").apply(50, ctx);
    expect(cartography.loads.timeScale).toBeCloseTo(0.5);

    find("mouseInteraction").apply(false, ctx);
    expect(config.fields.pointer.enabled).toBe(false);

    find("quality").apply(0, ctx);
    expect(config.performance.maximumDevicePixelRatio).toBe(1);
    expect(ctx.refreshes).toBe(1);
  });
});
