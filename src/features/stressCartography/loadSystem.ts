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

/** A kept path stiffens at least as if this many paths had carried it. */
const KEPT_FLOOR = 4;
/** Chance that a load keeps a second path of its own, besides the main one. */
const SECOND_PATH_CHANCE = 0.5;
/** How much an already stiff road resists getting stiffer still, 0-1. */
const SATURATION = 0.3;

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
  const straight = Math.max(1, Math.hypot(load.targetX - load.x, load.targetY - load.y));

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
      // How far along toward the anchor this point is, 0 at the load.
      const progress = clamp(1 - Math.hypot(x - load.targetX, y - load.targetY) / straight, 0, 1);
      // Near the load each path keeps to its own heading, so the fan opens
      // into separate branches; further on the field leads it home.
      const [ex, ey] = stressField(load, spacing, x, y);
      const fieldLength = Math.hypot(ex, ey) || 1;
      const keep = 1.4 * (1 - smoothstep(0, 0.35, progress));
      const fx = ex / fieldLength + Math.cos(heading) * keep;
      const fy = ey / fieldLength + Math.sin(heading) * keep;
      const magnitude = Math.hypot(fx, fy) || 1;
      // Branches join mid-way and gather into a trunk toward the anchor;
      // old paths start to pull once the branch has left the load.
      const joining = rules.merge * smoothstep(0.25, 0.75, progress);
      const remembering = rules.habit * smoothstep(0.3, 0.7, progress);
      const apart = 0.35 * (1 - smoothstep(0, 0.25, progress));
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
        const shared = flux[edgeIndex]! > 0;
        const preference = (shared ? joining : 0) + remembering * memory[edgeIndex]!;
        // Preferences scale with alignment: an old path pulls only where it
        // also leads toward the anchor. Near the load, branches keep apart.
        const score =
          alignment > 0.15
            ? alignment * (1 + preference) - (shared ? apart : 0)
            : alignment - 1;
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

function pickWeighted<T extends { weight: number }>(items: readonly T[], random: () => number, power = 1): number {
  let total = 0;
  for (const item of items) total += Math.pow(item.weight, power);
  let pick = random() * total;
  for (let index = 0; index < items.length; index += 1) {
    pick -= Math.pow(items[index]!.weight, power);
    if (pick <= 0) return index;
  }
  return items.length - 1;
}

/**
 * Picks where the next load lands and which anchor takes its force. Most
 * loads land around a few hotspots and run to the more important anchors,
 * so the map grows busy trunks and quiet regions; now and then a load
 * lands anywhere, which can redraw part of the map. The very first load
 * runs from the main hotspot to the main anchor, so the opening shows what
 * the piece is about.
 */
export function planLoad(
  runtime: StressCartographyRuntime,
  cartography: Readonly<StressCartographyConfig>,
): { x: number; y: number; anchor: number } {
  const rules = cartography.loads;
  const { width, height } = runtime;
  const diagonal = Math.hypot(width, height);
  const inRange = (x: number, y: number, anchor: number) => {
    const target = anchorPosition(runtime, cartography, anchor);
    const reach = Math.hypot(x - target.x, y - target.y) / diagonal;
    return reach >= rules.minimumReachRatio && reach <= rules.maximumReachRatio;
  };
  const first = runtime.loads === 0 && runtime.pointerLoads === 0;
  // With no hotspots, the very first load crosses the screen to the main
  // anchor from the far side, so the opening shows one long run of force.
  if (first && runtime.hotspots.length === 0) {
    const target = anchorPosition(runtime, cartography, 0);
    const x = Math.min(width * 0.94, Math.max(width * 0.06, width - target.x));
    const y = Math.min(height * 0.92, Math.max(height * 0.08, height - target.y));
    if (inRange(x, y, 0)) return { x, y, anchor: 0 };
  }
  for (let attempt = 0; attempt < 80; attempt += 1) {
    let x: number;
    let y: number;
    const wander = runtime.hotspots.length === 0 || (!first && runtime.random() < rules.wanderChance);
    if (wander) {
      x = width * (0.06 + 0.88 * runtime.random());
      y = height * (0.08 + 0.84 * runtime.random());
    } else {
      const hotspot = runtime.hotspots[first ? 0 : pickWeighted(runtime.hotspots, runtime.random)]!;
      // Scatter around the hotspot (Box-Muller), softer on the first load.
      const radius = Math.sqrt(-2 * Math.log(Math.max(1e-6, runtime.random())));
      const angle = runtime.random() * Math.PI * 2;
      const spread = rules.hotspotSpreadRatio * diagonal * (first ? 0.3 : 1);
      x = Math.min(width * 0.95, Math.max(width * 0.05, hotspot.x + Math.cos(angle) * radius * spread));
      y = Math.min(height * 0.94, Math.max(height * 0.06, hotspot.y + Math.sin(angle) * radius * spread));
    }
    const anchor = first ? 0 : pickWeighted(runtime.anchors, runtime.random, wander ? 0.3 : 1);
    if (inRange(x, y, anchor)) return { x, y, anchor };
  }
  const target = anchorPosition(runtime, cartography, 0);
  return { x: width - target.x, y: height - target.y, anchor: 0 };
}

/**
 * Long-term stiffness one unit of force adds to an edge. Of a load's fan of
 * paths the lattice keeps only the one or two it picked (`kept`), whole, from
 * the load to the anchor; the rest leave only a short-term trace, unless they
 * walk a road it already knew.
 */
export function longTermGain(paths: number, familiar: number, kept: boolean): number {
  if (paths <= 0) return 0;
  if (kept) {
    const carried = Math.max(paths, KEPT_FLOOR);
    return (carried * carried) / (2 + carried);
  }
  return 0.35 * smoothstep(0.06, 0.35, familiar) * ((paths * paths) / (2 + paths));
}

/** Short-term trace a load leaves on an edge it uses, at full strength. */
export function traceLevel(paths: number): number {
  return paths > 0 ? Math.min(1, 0.5 + 0.1 * paths) : 0;
}

/**
 * Notes how familiar each edge of the new load's paths already was, and picks
 * the paths worth remembering: the one most shared by the others (or most
 * familiar), and a second only if it goes its own way.
 */
function chooseRemembered(runtime: StressCartographyRuntime): void {
  const { flux, memory, trace, recall, keep, paths } = runtime;
  keep.fill(0);
  for (let edge = 0; edge < flux.length; edge += 1) {
    recall[edge] = flux[edge]! > 0 ? Math.min(1, memory[edge]! + trace[edge]!) : 0;
  }
  if (paths.length === 0) return;
  const score = (path: StressPath) => {
    let total = 0;
    for (const edge of path.edges) total += flux[edge]! * (1 + 4 * memory[edge]!);
    return total / Math.max(1, path.edges.length);
  };
  const ranked = paths.map((path) => ({ path, score: score(path) })).sort((a, b) => b.score - a.score);
  const first = ranked[0]!.path;
  for (const edge of first.edges) keep[edge] = 1;
  for (let index = 1; index < ranked.length; index += 1) {
    const other = ranked[index]!.path;
    const shared = other.edges.reduce((count, edge) => count + keep[edge]!, 0);
    if (shared < other.edges.length * 0.5) {
      if (runtime.random() < SECOND_PATH_CHANCE) for (const edge of other.edges) keep[edge] = 1;
      break;
    }
  }
}

/**
 * Gives a new lattice the history of a few loads, without
 * drawing them, so it opens with a faint map instead of a black screen.
 */
export function prewarmMemory(
  topology: TopologyState,
  runtime: StressCartographyRuntime,
  cartography: Readonly<StressCartographyConfig>,
): void {
  const count = Math.max(0, Math.round(cartography.memory.prewarmLoads));
  if (count === 0 || topology.edges.length === 0) return;
  const rules = cartography.loads;
  const { memory, flux, recall, keep } = runtime;
  const halfLife = Math.max(1, cartography.memory.halfLifeSeconds);
  for (let index = 0; index < count; index += 1) {
    const plan = planLoad(runtime, cartography);
    startLoad(topology, runtime, cartography, plan.x, plan.y, plan.anchor, false);
    const carrying = rules.holdSeconds + rules.fallSeconds * 0.5;
    const decay = Math.pow(0.5, (rules.meanInterval + carrying) / halfLife);
    for (let edge = 0; edge < memory.length; edge += 1) {
      const paths = flux[edge]!;
      let value = memory[edge]! * decay;
      if (paths > 0) {
        const added = cartography.memory.gain * carrying * longTermGain(paths, recall[edge]!, keep[edge]! > 0);
        value = Math.min(1, value + added * (1 - SATURATION * value));
      }
      memory[edge] = value;
    }
  }
  runtime.load = null;
  runtime.paths = [];
  runtime.flux.fill(0);
  runtime.arrive.fill(Infinity);
  runtime.loads = 0;
  runtime.loadSerial = 0;
  runtime.memoryVersion += 1;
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
    releasedAt: null,
    releaseStrength: 0,
  };
  runtime.load = load;
  runtime.loadSerial += 1;
  routeForce(topology, runtime, cartography, load);
  chooseRemembered(runtime);
  load.reach = runtime.paths.reduce((longest, path) => Math.max(longest, path.length), 0);
  // The front starts quick and slows as it nears the anchor (ease-out), so
  // it takes longer than the plain speed would.
  const speed = rules.growSpeedRatio * Math.min(runtime.width, runtime.height) * Math.max(0.05, rules.timeScale);
  load.travel = Math.max(0.6, (load.reach / Math.max(1, speed)) * 1.6);
  if (byPointer) runtime.pointerLoads += 1;
  else runtime.loads += 1;
  return load;
}

/** Load time at which a load starts to lift. */
export function liftStart(load: Readonly<StressLoad>): number {
  if (load.releasedAt !== null) return load.releasedAt;
  return load.held ? Infinity : load.rise + load.hold;
}

/**
 * 0-1 press of a load at its own time: up, hold, and away. A pointer press
 * that is let go early lifts from however hard it was pressing then, so a
 * short press is a light load, not a full one.
 */
export function loadStrength(load: Readonly<StressLoad>): number {
  if (load.releasedAt !== null) {
    return load.releaseStrength * (1 - smoothstep(load.releasedAt, load.releasedAt + load.fall, load.time));
  }
  if (load.time <= load.rise) return smoothstep(0, load.rise, load.time);
  if (load.held || load.time <= load.rise + load.hold) return 1;
  return 1 - smoothstep(load.rise + load.hold, load.rise + load.hold + load.fall, load.time);
}

export function loadFinished(load: Readonly<StressLoad>): boolean {
  return load.time >= liftStart(load) + load.fall;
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
    // Let go: the press lifts from however hard it was pressing.
    load.releaseStrength = loadStrength(load);
    load.releasedAt = load.time;
    load.held = false;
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

    const { flux, arrive, live, memory, trace, recall, keep } = runtime;
    const load = runtime.load;
    let strength = 0;
    if (load) {
      load.time += deltaSeconds;
      load.strength = strength = loadStrength(load);
      // The weight settles first; then its force sets off.
      const progress = clamp((load.time - load.rise * 0.35) / load.travel, 0, 1);
      load.front = load.reach * (1 - (1 - progress) ** 3);
      if (loadFinished(load)) {
        runtime.load = null;
        flux.fill(0);
        const mean = rules.meanInterval / Math.max(0.05, rules.timeScale);
        runtime.nextLoadAt = runtime.elapsed + mean * (0.6 + runtime.random() * 0.8);
      }
    }

    // While nothing presses and no force is left on screen, the map only
    // fades: do that once a second instead of every step.
    const idle = !runtime.load && !runtime.liveActive;
    if (idle) {
      runtime.pendingDecay += deltaSeconds;
      if (runtime.pendingDecay >= 1) {
        const factor = Math.pow(0.5, runtime.pendingDecay / Math.max(1, cartography.memory.halfLifeSeconds));
        for (let index = 0; index < memory.length; index += 1) memory[index] = memory[index]! * factor;
        if (runtime.traceActive) {
          const fade = Math.pow(0.5, runtime.pendingDecay / Math.max(1, cartography.memory.traceHalfLifeSeconds));
          let any = false;
          for (let index = 0; index < trace.length; index += 1) {
            let value = trace[index]! * fade;
            if (value < 0.01) value = 0;
            else any = true;
            trace[index] = value;
          }
          runtime.traceActive = any;
        }
        runtime.pendingDecay = 0;
        runtime.memoryVersion += 1;
      }
      return;
    }

    // Force reaches an edge when the front passes it; it rises fast and
    // falls away slowly, so a replaced load fades instead of vanishing.
    const rise = clamp(deltaSeconds * 10, 0, 1);
    const fall = clamp(deltaSeconds * 1.4, 0, 1);
    const decay = Math.pow(
      0.5,
      (deltaSeconds + runtime.pendingDecay) / Math.max(1, cartography.memory.halfLifeSeconds),
    );
    const traceFade = Math.pow(
      0.5,
      (deltaSeconds + runtime.pendingDecay) / Math.max(1, cartography.memory.traceHalfLifeSeconds),
    );
    runtime.pendingDecay = 0;
    const gain = cartography.memory.gain * deltaSeconds;
    let anyTrace = false;
    const front = runtime.load ? runtime.load.front : -1;
    let memoryChange = 0;
    let anyLive = false;
    for (let index = 0; index < live.length; index += 1) {
      const paths = flux[index]!;
      const target = paths > 0 && arrive[index]! <= front ? strength : 0;
      const current = live[index]!;
      let next = current + (target - current) * (target > current ? rise : fall);
      if (next < 0.002) next = 0;
      live[index] = next;
      if (next > 0) anyLive = true;
      // Every path leaves a short-term trace; only trunks and familiar roads
      // stiffen for the long term.
      let stiffness = memory[index]! * decay;
      let mark = trace[index]! * traceFade;
      if (target > 0) {
        // The stiffer a road already is, the less one more load adds, so
        // the busiest roads don't all end up at full brightness.
        const kept = keep[index]! > 0;
        const added = gain * target * longTermGain(paths, recall[index]!, kept) * (1 - SATURATION * stiffness);
        stiffness = Math.min(1, stiffness + added);
        memoryChange += added;
        mark = Math.max(mark, target * traceLevel(paths));
      }
      if (mark < 0.01) mark = 0;
      else anyTrace = true;
      memory[index] = stiffness;
      trace[index] = mark;
    }
    runtime.liveActive = anyLive;
    runtime.traceActive = anyTrace;
    if (memoryChange > 0.002 || runtime.elapsed % 2 < deltaSeconds) runtime.memoryVersion += 1;
  },
};
