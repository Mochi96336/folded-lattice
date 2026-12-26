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

  const drawLive = (
    state: Readonly<SimulationState>,
    runtime: StressCartographyRuntime,
    cartography: StressCartographyConfig,
  ): boolean => {
    const p = palette!;
    const c = cartography.palette;
    const { live, flux } = runtime;
    const buckets: number[][] = Array.from({ length: BUCKETS }, () => []);
    const levels = new Float32Array(BUCKETS);
    let any = false;
    for (let index = 0; index < live.length; index += 1) {
      const value = live[index]!;
      if (value < 0.01) continue;
      any = true;
      const carried = Math.min(1, Math.max(1, flux[index]!) / 6);
      const bucket = Math.min(BUCKETS - 1, Math.floor(carried * BUCKETS));
      buckets[bucket]!.push(index);
      levels[bucket] = Math.max(levels[bucket]!, value);
    }
    context.lineCap = "round";
    context.lineJoin = "round";
    for (let bucket = 0; bucket < BUCKETS; bucket += 1) {
      if (buckets[bucket]!.length === 0) continue;
      const carried = (bucket + 0.5) / BUCKETS;
      const color = mix(p.live, p.liveHot, carried);
      // A soft glow under the trunks, then the line itself.
      if (carried > 0.3) {
        context.strokeStyle = rgba(color, levels[bucket]! * 0.12 * carried);
        context.lineWidth = 3 + carried * c.liveWidth * 2.2;
        strokeEdges(context, state, buckets[bucket]!);
      }
      context.strokeStyle = rgba(color, levels[bucket]! * (0.5 + 0.5 * carried));
      context.lineWidth = 0.8 + carried * c.liveWidth;
      strokeEdges(context, state, buckets[bucket]!);
    }
    return any;
  };

  const drawPoints = (runtime: StressCartographyRuntime, cartography: StressCartographyConfig): void => {
    const p = palette!;
    const c = cartography.palette;
    const load = runtime.load;
    for (let index = 0; index < runtime.anchors.length; index += 1) {
      const point = anchorPosition(runtime, cartography, index);
      const engaged = load && load.anchor === index ? load.strength : 0;
      context.fillStyle = rgba(mix(p.anchor, p.liveHot, engaged), c.anchorOpacity + (1 - c.anchorOpacity) * engaged);
      context.beginPath();
      context.arc(point.x, point.y, 1.8 + engaged * 1.6, 0, Math.PI * 2);
      context.fill();
    }
    if (load && load.strength > 0.01) {
      context.fillStyle = rgba(p.liveHot, load.strength);
      context.beginPath();
      context.arc(load.x, load.y, 1.5 + load.strength * 2.2, 0, Math.PI * 2);
      context.fill();
    }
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
      const anyLive = drawLive(state, runtime, cartography);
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
