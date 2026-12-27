import type { Renderer } from "../../core/contracts";
import { clamp, parseColor, type Rgb } from "../../core/math";
import type { SimulationState } from "../../core/state";
import type { Viewport } from "../../core/types";
import { stressCartographyConfigKey, type StressCartographyConfig } from "./config";
import { anchorPosition, liftStart } from "./loadSystem";
import { stressCartographyRuntimeKey, type StressCartographyRuntime } from "./state";

const BUCKETS = 8;
/** A still map still fades: redraw it at least this often. */
const MEMORY_REFRESH_SECONDS = 2;

function rgba(color: Rgb, alpha: number): string {
  return `rgba(${Math.round(color.r)},${Math.round(color.g)},${Math.round(color.b)},${clamp(alpha, 0, 1).toFixed(3)})`;
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t };
}

interface Palette {
  background: Rgb;
  lattice: Rgb;
  memory: Rgb;
  live: Rgb;
  liveHot: Rgb;
  anchor: Rgb;
}

function createPalette(cartography: StressCartographyConfig): Palette {
  const p = cartography.palette;
  return {
    background: parseColor(p.background),
    lattice: parseColor(p.lattice),
    memory: parseColor(p.memory),
    live: parseColor(p.live),
    liveHot: parseColor(p.liveHot),
    anchor: parseColor(p.anchor),
  };
}

/**
 * Canvas 2D renderer. The lattice and the stiffened paths sit on a cached
 * layer that is redrawn only when the map changes (or every couple of
 * seconds as it fades); force running from a load is drawn on top each
 * frame. A frame with no force on screen and an unchanged map draws nothing.
 */
export function createStressRenderer(canvas: HTMLCanvasElement): Renderer {
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Canvas 2D context unavailable.");
  const layer = document.createElement("canvas");
  const layerContext = layer.getContext("2d", { alpha: false });
  if (!layerContext) throw new Error("Canvas 2D context unavailable.");

  let viewport: Viewport = { width: 1, height: 1, devicePixelRatio: 1 };
  let pixelRatio = 1;
  let palette: Palette | null = null;
  let paletteKey = "";
  let layerVersion = -1;
  let layerTime = -Infinity;
  let drewLive = false;
  let dirty = true;

  const strokeEdges = (
    target: CanvasRenderingContext2D,
    state: Readonly<SimulationState>,
    indices: readonly number[],
  ): void => {
    const { nodes, edges } = state.topology;
    target.beginPath();
    for (const index of indices) {
      const edge = edges[index]!;
      const a = nodes[edge.nodeA]!.position;
      const b = nodes[edge.nodeB]!.position;
      target.moveTo(a.x, a.y);
      target.lineTo(b.x, b.y);
    }
    target.stroke();
  };

  const drawLayer = (
    state: Readonly<SimulationState>,
    runtime: StressCartographyRuntime,
    cartography: StressCartographyConfig,
  ): void => {
    const p = palette!;
    const c = cartography.palette;
    const ctx = layerContext;
    const { width, height } = viewport;
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.fillStyle = rgba(p.background, 1);
    ctx.fillRect(0, 0, width, height);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // The whole lattice, barely there: the material the force runs through.
    if (c.latticeOpacity > 0) {
      ctx.strokeStyle = rgba(p.lattice, c.latticeOpacity);
      ctx.lineWidth = 1;
      strokeEdges(ctx, state, state.topology.edges.map((edge) => edge.id));
    }

    // Paths that have carried force, cool and stiffer the more they carried.
    // A load's short-term trace shows its whole structure faintly for a
    // while; what stays is the long-term memory of trunks and familiar roads.
    const buckets: number[][] = Array.from({ length: BUCKETS }, () => []);
    const { memory, trace } = runtime;
    const traceOpacity = cartography.memory.traceOpacity;
    for (let index = 0; index < memory.length; index += 1) {
      const value = Math.max(memory[index]!, traceOpacity * trace[index]!);
      if (value < 0.015) continue;
      buckets[Math.min(BUCKETS - 1, Math.floor(value * BUCKETS))]!.push(index);
    }
    for (let bucket = 0; bucket < BUCKETS; bucket += 1) {
      if (buckets[bucket]!.length === 0) continue;
      const value = (bucket + 0.5) / BUCKETS;
      // Thin, rarely used paths stay faint; the trunks carry the map.
      ctx.strokeStyle = rgba(p.memory, c.memoryOpacity * Math.pow(value, 0.8));
      ctx.lineWidth = 0.5 + value * c.memoryWidth;
      strokeEdges(ctx, state, buckets[bucket]!);
    }

    // Light falls off toward the corners.
    if (c.vignette > 0) {
      const reach = Math.hypot(width, height) * 0.62;
      const gradient = ctx.createRadialGradient(width / 2, height / 2, reach * 0.35, width / 2, height / 2, reach);
      gradient.addColorStop(0, "rgba(0,0,0,0)");
      gradient.addColorStop(1, `rgba(0,0,0,${c.vignette})`);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
    }
  };

  /**
   * One stretch of the force between junctions: every edge on it carries
   * the same number of paths, so it has one width and one brightness.
   */
  interface Branch {
    xs: Float32Array;
    ys: Float32Array;
    /** Distance the force has run to reach each point. */
    ds: Float32Array;
    /** Paths sharing this stretch. */
    flux: number;
    start: number;
    end: number;
  }
  interface MaterialEdge {
    index: number;
    weight: number;
    arrive: number;
  }
  interface Fading {
    branches: Branch[];
    strength: number;
    color: Rgb;
    since: number;
  }

  let serial = -1;
  let branches: Branch[] = [];
  let material: MaterialEdge[] = [];
  let arrivedAt = Infinity;
  let lastStrength = 0;
  let lastColor: Rgb = { r: 0, g: 0, b: 0 };
  let fading: Fading[] = [];

  /** Rounds the lattice's corners off a stretch (Chaikin), keeping its ends. */
  const smooth = (points: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> => {
    let current = points;
    for (let pass = 0; pass < 2 && current.length > 2; pass += 1) {
      const next = [current[0]!];
      for (let index = 0; index < current.length - 1; index += 1) {
        const a = current[index]!;
        const b = current[index + 1]!;
        next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
        next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
      }
      next.push(current[current.length - 1]!);
      current = next;
    }
    return current;
  };

  /**
   * Turns the load's paths into a graph of branches. Where paths share
   * edges they become one branch with a higher flux, drawn once, wider and
   * brighter, so a trunk really reads as carrying more.
   */
  const buildBranches = (state: Readonly<SimulationState>, runtime: StressCartographyRuntime): void => {
    const load = runtime.load!;
    const { nodes, edges } = state.topology;
    const { flux } = runtime;
    const nodeArrive = new Map<number, number>();
    const ends = new Set<number>();
    const startNode = runtime.paths[0]?.nodes[0];
    for (const path of runtime.paths) {
      let along = 0;
      nodeArrive.set(path.nodes[0]!, 0);
      for (let index = 0; index < path.edges.length; index += 1) {
        const a = nodes[path.nodes[index]!]!.position;
        const b = nodes[path.nodes[index + 1]!]!.position;
        along += Math.hypot(b.x - a.x, b.y - a.y);
        const node = path.nodes[index + 1]!;
        nodeArrive.set(node, Math.min(nodeArrive.get(node) ?? Infinity, along));
      }
      if (path.reached) ends.add(path.nodes[path.nodes.length - 1]!);
    }
    // Adjacency over the edges that carry force.
    const adjacency = new Map<number, Array<{ node: number; edge: number }>>();
    const link = (from: number, to: number, edge: number) => {
      const list = adjacency.get(from);
      if (list) list.push({ node: to, edge });
      else adjacency.set(from, [{ node: to, edge }]);
    };
    for (let index = 0; index < flux.length; index += 1) {
      if (flux[index]! <= 0) continue;
      const edge = edges[index]!;
      link(edge.nodeA, edge.nodeB, index);
      link(edge.nodeB, edge.nodeA, index);
    }
    const isBreak = (node: number): boolean => {
      const list = adjacency.get(node) ?? [];
      if (list.length !== 2 || node === startNode || ends.has(node)) return true;
      return flux[list[0]!.edge] !== flux[list[1]!.edge];
    };
    const used = new Set<number>();
    branches = [];
    const walk = (from: number, first: { node: number; edge: number }) => {
      const chain = [from];
      let current = first;
      let previous = from;
      used.add(current.edge);
      chain.push(current.node);
      while (!isBreak(current.node)) {
        const next = (adjacency.get(current.node) ?? []).find((step) => step.node !== previous)!;
        if (!next || used.has(next.edge)) break;
        used.add(next.edge);
        previous = current.node;
        current = next;
        chain.push(current.node);
      }
      const branchFlux = flux[first.edge]!;
      let a0 = nodeArrive.get(chain[0]!) ?? 0;
      let a1 = nodeArrive.get(chain[chain.length - 1]!) ?? a0;
      if (a1 < a0) {
        chain.reverse();
        [a0, a1] = [a1, a0];
      }
      const points: Array<{ x: number; y: number }> = chain.map((node) => nodes[node]!.position);
      if (chain[0] === startNode) points.unshift({ x: load.x, y: load.y });
      if (ends.has(chain[chain.length - 1]!)) points.push({ x: load.targetX, y: load.targetY });
      const smoothed = smooth(points);
      const count = smoothed.length;
      const xs = new Float32Array(count);
      const ys = new Float32Array(count);
      const ds = new Float32Array(count);
      let along = 0;
      for (let index = 0; index < count; index += 1) {
        const point = smoothed[index]!;
        if (index > 0) along += Math.hypot(point.x - xs[index - 1]!, point.y - ys[index - 1]!);
        xs[index] = point.x;
        ys[index] = point.y;
        ds[index] = along;
      }
      for (let index = 0; index < count; index += 1) {
        ds[index] = a0 + (a1 - a0) * (along > 0 ? ds[index]! / along : 0);
      }
      branches.push({ xs, ys, ds, flux: branchFlux, start: a0, end: a1 });
    };
    for (const [node, list] of adjacency) {
      if (!isBreak(node)) continue;
      for (const step of list) if (!used.has(step.edge)) walk(node, step);
    }
    // Loops with no junction (rare): walk them from anywhere.
    for (const [node, list] of adjacency) {
      for (const step of list) if (!used.has(step.edge)) walk(node, step);
    }

    // The material around the force: lattice edges near its paths take a
    // share of the load, more the closer they are, as the front passes.
    const radius = runtime.spacing * 2.4;
    const cell = radius;
    const grid = new Map<string, Array<{ x: number; y: number; arrive: number }>>();
    for (const [node, arrive] of nodeArrive) {
      const position = nodes[node]!.position;
      const key = `${Math.floor(position.x / cell)},${Math.floor(position.y / cell)}`;
      const bucket = grid.get(key);
      const entry = { x: position.x, y: position.y, arrive };
      if (bucket) bucket.push(entry);
      else grid.set(key, [entry]);
    }
    material = [];
    for (const edge of edges) {
      if (flux[edge.id]! > 0) continue;
      const a = nodes[edge.nodeA]!.position;
      const b = nodes[edge.nodeB]!.position;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const cx = Math.floor(mx / cell);
      const cy = Math.floor(my / cell);
      let nearest = radius;
      let arrive = 0;
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (const entry of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
            const distance = Math.hypot(entry.x - mx, entry.y - my);
            if (distance < nearest) {
              nearest = distance;
              arrive = entry.arrive;
            }
          }
        }
      }
      if (nearest < radius) {
        const closeness = 1 - nearest / radius;
        material.push({ index: edge.id, weight: closeness * closeness * closeness, arrive });
      }
    }
    arrivedAt = Infinity;
  };

  /** Traces a branch between two front distances. */
  const tracePart = (branch: Branch, from: number, to: number): void => {
    const { xs, ys, ds } = branch;
    const start = Math.max(branch.start, from);
    const end = Math.min(branch.end, to);
    if (end <= start || xs.length < 2) return;
    const point = (distance: number): [number, number] => {
      let index = 1;
      while (index < ds.length - 1 && ds[index]! < distance) index += 1;
      const d0 = ds[index - 1]!;
      const d1 = ds[index]!;
      const t = d1 > d0 ? clamp((distance - d0) / (d1 - d0), 0, 1) : 0;
      return [xs[index - 1]! + (xs[index]! - xs[index - 1]!) * t, ys[index - 1]! + (ys[index]! - ys[index - 1]!) * t];
    };
    const [sx, sy] = point(start);
    context.moveTo(sx, sy);
    for (let index = 0; index < ds.length; index += 1) {
      if (ds[index]! <= start) continue;
      if (ds[index]! >= end) break;
      context.lineTo(xs[index]!, ys[index]!);
    }
    const [ex, ey] = point(end);
    context.lineTo(ex, ey);
  };

  /** 0-1: how much of the load a branch carries. Trunks near 1. */
  const carried = (branch: Branch): number => Math.min(1, branch.flux / 6);

  const strokeBranches = (
    set: readonly Branch[],
    front: number,
    color: Rgb,
    strength: number,
    liveWidth: number,
  ): void => {
    // Group by flux so each width and brightness is one stroke.
    const groups = new Map<number, Branch[]>();
    for (const branch of set) {
      if (branch.start >= front) continue;
      const group = groups.get(branch.flux);
      if (group) group.push(branch);
      else groups.set(branch.flux, [branch]);
    }
    for (const [, group] of groups) {
      const weight = carried(group[0]!);
      // Trunks get a faint halo; lone branches stay fine and quiet.
      if (weight > 0.45) {
        context.strokeStyle = rgba(color, 0.07 * weight * strength);
        context.lineWidth = 2 + weight * liveWidth * 2.2;
        context.beginPath();
        for (const branch of group) tracePart(branch, branch.start, front);
        context.stroke();
      }
      context.strokeStyle = rgba(color, (0.22 + 0.68 * weight) * strength);
      context.lineWidth = 0.55 + weight * liveWidth;
      context.beginPath();
      for (const branch of group) tracePart(branch, branch.start, front);
      context.stroke();
    }
  };

  /**
   * The force of the current load. The weight lands, its force runs out
   * along branches that gather into a trunk, the trunk is drawn wider and
   * brighter than its branches, the lattice around the paths takes a share
   * as the front passes, and as the weight lifts it all cools into the
   * map's colour.
   */
  const drawForce = (
    state: Readonly<SimulationState>,
    runtime: StressCartographyRuntime,
    cartography: StressCartographyConfig,
  ): boolean => {
    const p = palette!;
    const c = cartography.palette;
    const load = runtime.load;
    if (runtime.loadSerial !== serial) {
      if (branches.length > 0 && lastStrength > 0.05) {
        fading.push({ branches, strength: lastStrength, color: lastColor, since: runtime.elapsed });
      }
      serial = runtime.loadSerial;
      branches = [];
      material = [];
      if (load) buildBranches(state, runtime);
    }
    context.save();
    context.lineCap = "round";
    context.lineJoin = "round";

    fading = fading.filter((entry) => runtime.elapsed - entry.since < 1);
    for (const entry of fading) {
      const fade = entry.strength * (1 - (runtime.elapsed - entry.since));
      strokeBranches(entry.branches, Infinity, entry.color, fade, c.liveWidth);
    }

    let any = fading.length > 0;
    if (load && branches.length > 0) {
      const strength = load.strength;
      const lifting = load.time > liftStart(load);
      // Warm while the weight presses; cooling into the map as it lifts.
      const color = lifting ? mix(p.memory, p.live, strength) : p.live;
      lastStrength = strength;
      lastColor = color;
      const front = load.front;
      const running = front < load.reach - 0.5;

      // The lattice carrying the load around the paths.
      const { nodes, edges } = state.topology;
      const levels = 4;
      for (let level = 0; level < levels; level += 1) {
        context.strokeStyle = rgba(mix(p.lattice, p.live, 0.45), (0.03 + 0.12 * ((level + 1) / levels)) * strength);
        context.lineWidth = 1;
        context.beginPath();
        for (const item of material) {
          if (item.arrive > front || Math.min(levels - 1, Math.floor(item.weight * levels)) !== level) continue;
          const edge = edges[item.index]!;
          const a = nodes[edge.nodeA]!.position;
          const b = nodes[edge.nodeB]!.position;
          context.moveTo(a.x, a.y);
          context.lineTo(b.x, b.y);
        }
        context.stroke();
      }

      strokeBranches(branches, front, color, strength, c.liveWidth);

      // The head: a brighter tip on every branch the front is crossing.
      if (running) {
        const tail = runtime.spacing * 3;
        context.strokeStyle = rgba(p.liveHot, 0.75 * strength);
        context.lineWidth = 1.1;
        context.beginPath();
        for (const branch of branches) {
          if (branch.start < front && front < branch.end) tracePart(branch, front - tail, front);
        }
        context.stroke();
      }
      if (!running && arrivedAt === Infinity) arrivedAt = runtime.elapsed;
      any = true;
    }
    context.restore();
    return any;
  };

  const glow = (x: number, y: number, radius: number, color: Rgb, alpha: number): void => {
    if (alpha <= 0.003) return;
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, rgba(color, alpha));
    gradient.addColorStop(1, rgba(color, 0));
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  };

  const drawPoints = (runtime: StressCartographyRuntime, cartography: StressCartographyConfig): void => {
    const p = palette!;
    const c = cartography.palette;
    const load = runtime.load;
    context.save();
    for (let index = 0; index < runtime.anchors.length; index += 1) {
      const point = anchorPosition(runtime, cartography, index);
      const engaged = load && load.anchor === index ? load.strength : 0;
      // The anchor takes the force when it arrives: a brief flare.
      const flare = engaged > 0 && arrivedAt !== Infinity ? Math.exp(-(runtime.elapsed - arrivedAt) / 0.9) : 0;
      context.globalCompositeOperation = "lighter";
      glow(point.x, point.y, 7 + 11 * flare, mix(p.live, p.liveHot, 0.6), 0.16 * engaged + 0.28 * flare);
      context.globalCompositeOperation = "source-over";
      context.fillStyle = rgba(mix(p.anchor, p.liveHot, engaged), c.anchorOpacity + (1 - c.anchorOpacity) * engaged * 0.8);
      context.beginPath();
      context.arc(point.x, point.y, 1.6 + engaged * 0.8, 0, Math.PI * 2);
      context.fill();
    }
    if (load && load.strength > 0.01) {
      const s = load.strength;
      context.globalCompositeOperation = "lighter";
      glow(load.x, load.y, 8 + 14 * s, p.live, 0.28 * s);
      context.globalCompositeOperation = "source-over";
      context.fillStyle = rgba(p.liveHot, 0.9 * s);
      context.beginPath();
      context.arc(load.x, load.y, 1.2 + 1.3 * s, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  };

  return {
    resize(nextViewport, maximumDevicePixelRatio) {
      viewport = nextViewport;
      pixelRatio = Math.min(Math.max(1, nextViewport.devicePixelRatio), maximumDevicePixelRatio);
      for (const target of [canvas, layer]) {
        target.width = Math.max(1, Math.round(nextViewport.width * pixelRatio));
        target.height = Math.max(1, Math.round(nextViewport.height * pixelRatio));
      }
      canvas.style.width = `${nextViewport.width}px`;
      canvas.style.height = `${nextViewport.height}px`;
      layerVersion = -1;
      dirty = true;
    },

    render(state, config) {
      const cartography = config.modules.get(stressCartographyConfigKey);
      const runtime = state.resources.get(stressCartographyRuntimeKey);
      if (!cartography || !runtime) {
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.fillStyle = config.render.colors.background;
        context.fillRect(0, 0, canvas.width, canvas.height);
        return;
      }
      const key = JSON.stringify(cartography.palette);
      if (!palette || key !== paletteKey) {
        palette = createPalette(cartography);
        paletteKey = key;
        layerVersion = -1;
      }

      let layerChanged = false;
      if (
        layerVersion !== runtime.memoryVersion &&
        (runtime.elapsed - layerTime >= 0.25 || layerVersion < 0) ||
        runtime.elapsed - layerTime >= MEMORY_REFRESH_SECONDS ||
        runtime.elapsed < layerTime
      ) {
        drawLayer(state, runtime, cartography);
        layerVersion = runtime.memoryVersion;
        layerTime = runtime.elapsed;
        layerChanged = true;
      }

      const active = runtime.load !== null;
      if (!active && !drewLive && !layerChanged && !dirty) return;

      context.setTransform(1, 0, 0, 1, 0, 0);
      context.drawImage(layer, 0, 0);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      // While a weight presses, the old map steps back so its force reads.
      const focus = runtime.load ? runtime.load.strength : 0;
      if (focus > 0.01) {
        context.fillStyle = rgba(palette!.background, 0.22 * focus);
        context.fillRect(0, 0, viewport.width, viewport.height);
      }
      const anyLive = drawForce(state, runtime, cartography);
      drawPoints(runtime, cartography);
      drewLive = active || anyLive;
      dirty = false;
    },

    dispose() {
      canvas.width = 1;
      canvas.height = 1;
      layer.width = 1;
      layer.height = 1;
    },
  };
}
