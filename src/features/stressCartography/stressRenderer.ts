import type { Renderer } from "../../core/contracts";
import { clamp, parseColor, type Rgb } from "../../core/math";
import type { SimulationState } from "../../core/state";
import type { Viewport } from "../../core/types";
import { stressCartographyConfigKey, type StressCartographyConfig } from "./config";
import { anchorPosition } from "./loadSystem";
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
    const buckets: number[][] = Array.from({ length: BUCKETS }, () => []);
    const { memory } = runtime;
    for (let index = 0; index < memory.length; index += 1) {
      const value = memory[index]!;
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

  interface Polyline {
    xs: Float32Array;
    ys: Float32Array;
    /** Distance along the lattice path at each point. */
    ds: Float32Array;
    length: number;
  }
  interface Fading {
    lines: Polyline[];
    strength: number;
    color: Rgb;
    since: number;
  }

  let serial = -1;
  let lines: Polyline[] = [];
  let nearEdges: Array<{ index: number; weight: number }> = [];
  let arrivedAt = Infinity;
  let lastStrength = 0;
  let lastColor: Rgb = { r: 0, g: 0, b: 0 };
  let fading: Fading[] = [];

  /** Rounds the lattice's corners off a path (Chaikin), keeping its ends. */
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

  const buildLines = (state: Readonly<SimulationState>, runtime: StressCartographyRuntime): void => {
    const load = runtime.load!;
    const { nodes, edges } = state.topology;
    lines = runtime.paths.map((path) => {
      const points = [{ x: load.x, y: load.y }];
      for (const node of path.nodes) points.push(nodes[node]!.position);
      if (path.reached) points.push({ x: load.targetX, y: load.targetY });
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
      // Match the lattice distances the front runs along.
      const scale = along > 0 ? path.length / along : 1;
      for (let index = 0; index < count; index += 1) ds[index] = ds[index]! * scale;
      return { xs, ys, ds, length: path.length };
    });
    // The lattice right under the weight takes the press first.
    const radius = runtime.spacing * 2.6;
    nearEdges = [];
    for (const edge of edges) {
      const a = nodes[edge.nodeA]!.position;
      const b = nodes[edge.nodeB]!.position;
      const distance = Math.hypot((a.x + b.x) / 2 - load.x, (a.y + b.y) / 2 - load.y);
      if (distance < radius) nearEdges.push({ index: edge.id, weight: 1 - distance / radius });
    }
    arrivedAt = Infinity;
  };

  /** Strokes a polyline between two distances along it. */
  const tracePart = (line: Polyline, from: number, to: number): void => {
    const { xs, ys, ds } = line;
    const point = (distance: number): [number, number] => {
      let index = 1;
      while (index < ds.length - 1 && ds[index]! < distance) index += 1;
      const d0 = ds[index - 1]!;
      const d1 = ds[index]!;
      const t = d1 > d0 ? clamp((distance - d0) / (d1 - d0), 0, 1) : 0;
      return [xs[index - 1]! + (xs[index]! - xs[index - 1]!) * t, ys[index - 1]! + (ys[index]! - ys[index - 1]!) * t];
    };
    const start = Math.max(0, from);
    const end = Math.min(line.length, to);
    if (end <= start || xs.length < 2) return;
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

  const strokeLines = (
    set: readonly Polyline[],
    from: (line: Polyline) => number,
    to: (line: Polyline) => number,
    color: Rgb,
    alpha: number,
    width: number,
  ): void => {
    if (alpha <= 0.002) return;
    context.strokeStyle = rgba(color, alpha);
    context.lineWidth = width;
    context.beginPath();
    for (const line of set) tracePart(line, from(line), to(line));
    context.stroke();
  };

  /**
   * The force of the current load. Paths are drawn additively, so where
   * several share a trunk it burns brighter than a lone branch. A brighter
   * head runs ahead along each path; once it has passed, the path settles
   * to a steady glow, and as the weight lifts it cools into the map's colour.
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
      if (lines.length > 0 && lastStrength > 0.05) {
        fading.push({ lines, strength: lastStrength, color: lastColor, since: runtime.elapsed });
      }
      serial = runtime.loadSerial;
      lines = [];
      if (load) buildLines(state, runtime);
    }
    context.save();
    context.globalCompositeOperation = "lighter";
    context.lineCap = "round";
    context.lineJoin = "round";

    fading = fading.filter((entry) => runtime.elapsed - entry.since < 1);
    for (const entry of fading) {
      const fade = entry.strength * (1 - (runtime.elapsed - entry.since));
      strokeLines(entry.lines, () => 0, (line) => line.length, entry.color, 0.16 * fade, c.liveWidth * 0.45);
    }

    let any = fading.length > 0;
    if (load && lines.length > 0) {
      const strength = load.strength;
      const lifting = !load.held && load.time > load.rise + load.hold;
      // Warm while the weight presses; cooling into the map as it lifts.
      const color = lifting ? mix(p.memory, p.live, strength) : p.live;
      lastStrength = strength;
      lastColor = color;
      const front = load.front;
      const running = front < load.reach - 0.5;

      // The press: the lattice under the weight lights first.
      context.strokeStyle = rgba(p.live, 0.07 * strength);
      context.lineWidth = 1;
      const { nodes, edges } = state.topology;
      for (const near of nearEdges) {
        const edge = edges[near.index]!;
        const a = nodes[edge.nodeA]!.position;
        const b = nodes[edge.nodeB]!.position;
        context.globalAlpha = near.weight;
        context.beginPath();
        context.moveTo(a.x, a.y);
        context.lineTo(b.x, b.y);
        context.stroke();
      }
      context.globalAlpha = 1;

      // The settled force behind the front: a soft glow and a fine core.
      const settled = (line: Polyline) => Math.min(front, line.length);
      strokeLines(lines, () => 0, settled, color, 0.05 * strength, 3 + c.liveWidth * 1.6);
      strokeLines(lines, () => 0, settled, color, 0.32 * strength, c.liveWidth * 0.55);

      // The head: brighter toward the tip, gone once the force arrives.
      if (running) {
        const tail = runtime.spacing * 4;
        const bands = 4;
        for (let band = 0; band < bands; band += 1) {
          const from = (line: Polyline) => Math.min(front, line.length) - tail * (1 - band / bands);
          const to = (line: Polyline) => (front < line.length ? front - tail * (1 - (band + 1) / bands) : -1);
          strokeLines(lines, from, to, mix(p.live, p.liveHot, (band + 1) / bands), 0.16 * (band + 1) * strength, c.liveWidth * 0.75);
        }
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
        context.fillStyle = rgba(palette!.background, 0.4 * focus);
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
