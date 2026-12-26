import type { SimulationSystem } from "../../core/contracts";
import { clamp, smoothstep } from "../../core/math";
import type { SimulationState, TopologyState } from "../../core/state";
import {
  stressCartographyConfigKey,
  type StressCartographyConfig,
} from "./config";
import {
  stressCartographyRuntimeKey,
  type StressCartographyRuntime,
  type StressLoad,
  type StressPath,
} from "./state";

/** Where an anchor is now: it wanders slowly around its home. */
export function anchorPosition(
  runtime: StressCartographyRuntime,
  cartography: Readonly<StressCartographyConfig>,
  index: number,
): { x: number; y: number } {
  const anchor = runtime.anchors[index]!;
  const { driftRatio, driftPeriodSeconds } = cartography.anchors;
  const angle = (runtime.elapsed / Math.max(1, driftPeriodSeconds)) * Math.PI * 2 + anchor.phase;
  return {
    x: anchor.homeX + Math.sin(angle) * runtime.width * driftRatio,
    y: anchor.homeY + Math.cos(angle * 0.77 + anchor.phase) * runtime.height * driftRatio,
  };
}

/**
 * The force field between a load and its anchor: a source at the load and a
 * sink at the anchor, softened by the lattice spacing. Its field lines fan
 * out of the load and gather into the anchor.
 */
export function stressField(
  load: Readonly<{ x: number; y: number; targetX: number; targetY: number }>,
  softening: number,
  x: number,
  y: number,
): [number, number] {
  const dx = x - load.x;
  const dy = y - load.y;
  const sx = x - load.targetX;
  const sy = y - load.targetY;
  const s2 = softening * softening;
  const r = dx * dx + dy * dy + s2;
  const q = sx * sx + sy * sy + s2;
  return [dx / r - sx / q, dy / r - sy / q];
}

export function nearestNode(topology: TopologyState, x: number, y: number): number {
  let best = 0;
  let bestDistance = Infinity;
  for (const node of topology.nodes) {
    const distance = (node.position.x - x) ** 2 + (node.position.y - y) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = node.id;
    }
  }
  return best;
}

/**
 * Runs the load's force through the lattice: a fan of paths leaves the load,
 * each step taking the edge that best follows the field, preferring edges
 * another path already takes (so paths gather into trunks) and edges that
 * have carried force before (so the lattice keeps its habits). Fills `flux`
 * with how many paths use each edge and `arrive` with how far along its path
 * the force reaches it.
 */
export function routeForce(
  topology: TopologyState,
  runtime: StressCartographyRuntime,
  cartography: Readonly<StressCartographyConfig>,
  load: StressLoad,
): void {
  const { flux, arrive, memory } = runtime;
  flux.fill(0);
  arrive.fill(Infinity);
  runtime.paths = [];
  if (topology.nodes.length === 0) return;
  const rules = cartography.loads;
  const spacing = runtime.spacing;
  const capture = spacing * 1.3;
  const start = nearestNode(topology, load.x, load.y);
  const base = Math.atan2(load.targetY - load.y, load.targetX - load.x);
  const spread = (rules.spreadDegrees * Math.PI) / 180;
  const seeds = Math.max(1, Math.round(rules.seeds));
  const maximumSteps = Math.ceil((4 * (runtime.width + runtime.height)) / Math.max(1, spacing));
  const nodes = topology.nodes;
  const candidates: StressPath[] = [];

  for (let seed = 0; seed < seeds; seed += 1) {
    const heading = base + ((seed + 0.5) / seeds - 0.5) * spread + (runtime.random() - 0.5) * 0.12;
    const seen = new Set<number>([start]);
    let current = start;
    let distance = 0;
    const path: StressPath = { nodes: [start], edges: [], length: 0, reached: false };
    for (let step = 0; step < maximumSteps; step += 1) {
      const node = nodes[current]!;
      const { x, y } = node.position;
      if (Math.hypot(x - load.targetX, y - load.targetY) < capture) {
        path.reached = true;
        break;
      }
      if (x < -spacing || y < -spacing || x > runtime.width + spacing || y > runtime.height + spacing) break;
      // The first steps leave the load in the seed's own direction, so the
      // paths fan out; after that the field leads.
      const [fx, fy] =
        step < 2 ? [Math.cos(heading), Math.sin(heading)] : stressField(load, spacing, x, y);
      const magnitude = Math.hypot(fx, fy) || 1;
      let bestEdge = -1;
      let bestNode = -1;
      let bestScore = -Infinity;
      for (const edgeIndex of node.edgeIndices) {
        const edge = topology.edges[edgeIndex]!;
        const other = edge.nodeA === current ? edge.nodeB : edge.nodeA;
        if (seen.has(other)) continue;
        const ox = nodes[other]!.position.x - x;
        const oy = nodes[other]!.position.y - y;
        const length = Math.hypot(ox, oy) || 1;
        const alignment = (ox * fx + oy * fy) / (length * magnitude);
        // Off-axis edges are a last resort, so a path never dead-ends.
        if (alignment < -0.2) continue;
        const preference =
          step < 2 ? 0 : (flux[edgeIndex]! > 0 ? rules.merge : 0) + rules.habit * memory[edgeIndex]!;
        // Preferences scale with alignment: an old path pulls only where it
        // also leads toward the anchor.
        const score = alignment > 0.15 ? alignment * (1 + preference) : alignment - 1;
        if (score > bestScore) {
          bestScore = score;
          bestEdge = edgeIndex;
          bestNode = other;
        }
      }
      if (bestEdge < 0) break;
      const next = nodes[bestNode]!.position;
      distance += Math.hypot(next.x - x, next.y - y);
      flux[bestEdge] = flux[bestEdge]! + 1;
      path.nodes.push(bestNode);
      path.edges.push(bestEdge);
      seen.add(bestNode);
      current = bestNode;
    }
    path.length = distance;
    candidates.push(path);
  }

  // Keep the paths that carry the force home without a long detour; wide
  // loops around the edge of the fan read as noise, not as force.
  const straight = Math.hypot(load.targetX - load.x, load.targetY - load.y);
  const reached = candidates.filter((path) => path.reached).sort((a, b) => a.length - b.length);
  let kept = reached.filter((path) => path.length <= straight * 1.45);
  if (kept.length < 3) kept = reached.slice(0, Math.min(3, reached.length));
  if (kept.length === 0) kept = candidates.filter((path) => path.edges.length > 0);
  runtime.paths = kept;

  flux.fill(0);
  for (const path of kept) {
    let along = 0;
    for (let index = 0; index < path.edges.length; index += 1) {
      const a = nodes[path.nodes[index]!]!.position;
      const b = nodes[path.nodes[index + 1]!]!.position;
      along += Math.hypot(b.x - a.x, b.y - a.y);
      const edge = path.edges[index]!;
      flux[edge] = flux[edge]! + 1;
      arrive[edge] = Math.min(arrive[edge]!, along);
    }
  }
}

/** Picks an anchor and a place for the next load, a fair distance from it. */
export function planLoad(
  runtime: StressCartographyRuntime,
  cartography: Readonly<StressCartographyConfig>,
): { x: number; y: number; anchor: number } {
  const anchor = Math.floor(runtime.random() * runtime.anchors.length);
  const target = anchorPosition(runtime, cartography, anchor);
  const diagonal = Math.hypot(runtime.width, runtime.height);
  const { minimumReachRatio, maximumReachRatio } = cartography.loads;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const x = runtime.width * (0.06 + 0.88 * runtime.random());
    const y = runtime.height * (0.08 + 0.84 * runtime.random());
    const reach = Math.hypot(x - target.x, y - target.y) / diagonal;
    if (reach >= minimumReachRatio && reach <= maximumReachRatio) return { x, y, anchor };
  }
  return { x: runtime.width - target.x, y: runtime.height - target.y, anchor };
}

/** The anchor a pointer load runs to: the nearest one a fair way off. */
export function anchorForPoint(
  runtime: StressCartographyRuntime,
  cartography: Readonly<StressCartographyConfig>,
  x: number,
  y: number,
): number {
  const diagonal = Math.hypot(runtime.width, runtime.height);
  let best = 0;
  let bestScore = Infinity;
  for (let index = 0; index < runtime.anchors.length; index += 1) {
    const anchor = anchorPosition(runtime, cartography, index);
    const reach = Math.hypot(anchor.x - x, anchor.y - y) / diagonal;
    const score = reach < cartography.loads.minimumReachRatio * 0.6 ? Infinity : reach;
    if (score < bestScore) {
      bestScore = score;
      best = index;
    }
  }
  return best;
}

export function startLoad(
  topology: TopologyState,
  runtime: StressCartographyRuntime,
  cartography: Readonly<StressCartographyConfig>,
  x: number,
  y: number,
  anchor: number,
  byPointer: boolean,
): StressLoad {
  const rules = cartography.loads;
  const pace = 1 / Math.max(0.05, rules.timeScale);
  const target = anchorPosition(runtime, cartography, anchor);
  const load: StressLoad = {
    x,
    y,
    anchor,
    targetX: target.x,
    targetY: target.y,
    time: 0,
    rise: rules.riseSeconds * pace,
    hold: rules.holdSeconds * pace * (byPointer ? 1 : 0.8 + runtime.random() * 0.4),
    fall: rules.fallSeconds * pace,
    strength: 0,
    front: 0,
    reach: 0,
    travel: 1,
    byPointer,
    held: byPointer,
  };
  runtime.load = load;
  runtime.loadSerial += 1;
  routeForce(topology, runtime, cartography, load);
  load.reach = runtime.paths.reduce((longest, path) => Math.max(longest, path.length), 0);
  // The front starts quick and slows as it nears the anchor (ease-out), so
  // it takes longer than the plain speed would.
  const speed = rules.growSpeedRatio * Math.min(runtime.width, runtime.height) * Math.max(0.05, rules.timeScale);
  load.travel = Math.max(0.6, (load.reach / Math.max(1, speed)) * 1.6);
  if (byPointer) runtime.pointerLoads += 1;
  else runtime.loads += 1;
  return load;
}

/** 0-1 press of a load at its own time: up, hold, and away. */
export function loadStrength(load: Readonly<StressLoad>): number {
  if (load.time <= load.rise) return smoothstep(0, load.rise, load.time);
  if (load.held || load.time <= load.rise + load.hold) return 1;
  return 1 - smoothstep(load.rise + load.hold, load.rise + load.hold + load.fall, load.time);
}

function updatePointer(
  state: SimulationState,
  runtime: StressCartographyRuntime,
  cartography: Readonly<StressCartographyConfig>,
  enabled: boolean,
): void {
  const pointer = state.pointer;
  const isDown = enabled && pointer.isInside && pointer.isDown;
  if (isDown && !runtime.pointerWasDown) {
    // A press is a load: the force runs from the pointer to an anchor.
    const { x, y } = pointer.position;
    const anchor = anchorForPoint(runtime, cartography, x, y);
    startLoad(state.topology, runtime, cartography, x, y, anchor, true);
  }
  if (!isDown && runtime.pointerWasDown && runtime.load?.byPointer) {
    const load = runtime.load;
    load.held = false;
    // Let go: the press lifts from wherever it was in its hold.
    load.time = Math.max(load.time, load.rise + load.hold);
  }
  runtime.pointerWasDown = isDown;
}

export const loadSystem: SimulationSystem = {
  name: "stress-cartography-loads",
  update(state, config, deltaSeconds) {
    const runtime = state.resources.get(stressCartographyRuntimeKey);
    if (!runtime) return;
    const cartography = config.modules.require(stressCartographyConfigKey);
    const rules = cartography.loads;
    runtime.elapsed += deltaSeconds;

    updatePointer(state, runtime, cartography, config.fields.pointer.enabled);

    if (!runtime.load && runtime.elapsed >= runtime.nextLoadAt) {
      const plan = planLoad(runtime, cartography);
      startLoad(state.topology, runtime, cartography, plan.x, plan.y, plan.anchor, false);
    }

    const { flux, arrive, live, memory } = runtime;
    const load = runtime.load;
    let strength = 0;
    if (load) {
      load.time += deltaSeconds;
      load.strength = strength = loadStrength(load);
      // The weight settles first; then its force sets off.
      const progress = clamp((load.time - load.rise * 0.35) / load.travel, 0, 1);
      load.front = load.reach * (1 - (1 - progress) ** 3);
      if (!load.held && load.time >= load.rise + load.hold + load.fall) {
        runtime.load = null;
        flux.fill(0);
        const mean = rules.meanInterval / Math.max(0.05, rules.timeScale);
        runtime.nextLoadAt = runtime.elapsed + mean * (0.6 + runtime.random() * 0.8);
      }
    }

    // Force reaches an edge when the front passes it; it rises fast and
    // falls away slowly, so a replaced load fades instead of vanishing.
    const rise = clamp(deltaSeconds * 10, 0, 1);
    const fall = clamp(deltaSeconds * 1.4, 0, 1);
    const decay = Math.pow(0.5, deltaSeconds / Math.max(1, cartography.memory.halfLifeSeconds));
    const gain = cartography.memory.gain * deltaSeconds;
    const front = runtime.load ? runtime.load.front : -1;
    let memoryChange = 0;
    for (let index = 0; index < live.length; index += 1) {
      const paths = flux[index]!;
      const target = paths > 0 && arrive[index]! <= front ? strength : 0;
      const current = live[index]!;
      live[index] = current + (target - current) * (target > current ? rise : fall);
      let stiffness = memory[index]! * decay;
      if (target > 0) {
        const added = gain * target * ((paths * paths) / (2 + paths));
        stiffness = Math.min(1, stiffness + added);
        memoryChange += added;
      }
      memory[index] = stiffness;
    }
    if (memoryChange > 0.002 || runtime.elapsed % 2 < deltaSeconds) runtime.memoryVersion += 1;
  },
};
