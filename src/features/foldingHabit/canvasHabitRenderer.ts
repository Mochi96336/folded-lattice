import type { Renderer } from "../../core/contracts";
import { clamp, type Rgb } from "../../core/math";
import type { Viewport } from "../../core/types";
import { foldingHabitConfigKey } from "./config";
import {
  createHabitPalette,
  lightFalloff,
  creaseVisibility,
  isMountainRow,
  paletteKey,
  relight,
  sampleFacet,
  shadeFacet,
  type FacetSample,
  type HabitPalette,
} from "./habitShading";
import { foldingHabitRuntimeKey } from "./state";

/** Facets folded less than this (radians) are left as plain paper. */
const FLAT_FOLD = 0.006;
const CREASE_BUCKETS = 6;

function rgb(color: Rgb): string {
  return `rgb(${Math.round(color.r)},${Math.round(color.g)},${Math.round(color.b)})`;
}

/**
 * Canvas 2D fallback. The quiet sheet costs one fill: only facets that are
 * folding, or remember a fold, are drawn at all.
 */
export function createCanvasHabitRenderer(canvas: HTMLCanvasElement): Renderer {
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Canvas 2D context unavailable.");

  let viewport: Viewport = { width: 1, height: 1, devicePixelRatio: 1 };
  let palette: HabitPalette | null = null;
  let currentPaletteKey = "";
  let vignette: CanvasGradient | null = null;
  let vignetteKey = "";
  const sample: FacetSample = {
    fold: 0,
    excitation: 0,
    memory: 0,
    normal: { x: 0, y: 0, z: 1 },
  };
  const color: Rgb = { r: 0, g: 0, b: 0 };
  const creasePaths: Path2D[] = [];

  return {
    resize(nextViewport, maximumDevicePixelRatio) {
      viewport = nextViewport;
      const pixelRatio = Math.min(
        Math.max(1, nextViewport.devicePixelRatio),
        maximumDevicePixelRatio,
      );
      canvas.width = Math.max(1, Math.round(nextViewport.width * pixelRatio));
      canvas.height = Math.max(1, Math.round(nextViewport.height * pixelRatio));
      canvas.style.width = `${nextViewport.width}px`;
      canvas.style.height = `${nextViewport.height}px`;
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.lineCap = "round";
      context.lineJoin = "round";
      vignetteKey = "";
    },

    render(state, config) {
      const habit = config.modules.get(foldingHabitConfigKey);
      const runtime = state.resources.get(foldingHabitRuntimeKey);
      if (!habit || !runtime) {
        context.fillStyle = config.render.colors.background;
        context.fillRect(0, 0, viewport.width, viewport.height);
        return;
      }

      const key = paletteKey(habit.palette);
      if (!palette || key !== currentPaletteKey) {
        palette = createHabitPalette(habit.palette);
        currentPaletteKey = key;
        vignetteKey = "";
      }

      const lit = relight(palette, runtime.light);
      context.fillStyle = habit.palette.paper;
      context.fillRect(0, 0, viewport.width, viewport.height);

      const { columns, rows } = runtime;
      const nodes = state.topology.nodes;
      if (nodes.length !== columns * rows) return;

      for (let j = 0; j < rows - 1; j += 1) {
        for (let i = 0; i < columns - 1; i += 1) {
          sampleFacet(runtime, habit.miura, i, j, sample);
          if (sample.fold < FLAT_FOLD && sample.excitation < 0.02) continue;
          const a = nodes[j * columns + i]!.position;
          const b = nodes[j * columns + i + 1]!.position;
          const c = nodes[(j + 1) * columns + i + 1]!.position;
          const d = nodes[(j + 1) * columns + i]!.position;
          const falloff = lightFalloff(
            lit,
            (a.x + c.x) * 0.5,
            (a.y + c.y) * 0.5,
            viewport.width,
            viewport.height,
          );
          shadeFacet(lit, sample.normal, sample.excitation, color, falloff);
          context.fillStyle = rgb(color);
          context.beginPath();
          context.moveTo(a.x, a.y);
          context.lineTo(b.x, b.y);
          context.lineTo(c.x, c.y);
          context.lineTo(d.x, d.y);
          context.closePath();
          context.fill();
          // Hairline seam in the same colour hides the fill's AA gap.
          context.strokeStyle = context.fillStyle;
          context.lineWidth = 0.6;
          context.stroke();
        }
      }

      // Remembered creases: whitened fibres along the fold lines, grouped
      // into a few opacity buckets so the cost stays a handful of strokes.
      for (let bucket = 0; bucket < CREASE_BUCKETS; bucket += 1) {
        creasePaths[bucket] = new Path2D();
      }
      let anyCrease = false;
      const memory = runtime.memory;
      const opacity = habit.palette.creaseOpacity;
      const addCrease = (from: number, to: number): void => {
        const visibility = creaseVisibility(
          (memory[from]! + memory[to]!) * 0.5,
          opacity,
        );
        if (visibility < 0.012) return;
        const bucket = Math.min(
          CREASE_BUCKETS - 1,
          Math.floor((visibility / Math.max(1e-6, opacity)) * CREASE_BUCKETS),
        );
        const a = nodes[from]!.position;
        const b = nodes[to]!.position;
        const path = creasePaths[bucket]!;
        path.moveTo(a.x, a.y);
        path.lineTo(b.x, b.y);
        anyCrease = true;
      };
      for (let j = 1; j < rows; j += 1) {
        if (!isMountainRow(j)) continue;
        for (let i = 0; i < columns - 1; i += 1) {
          const index = j * columns + i;
          addCrease(index, index + 1);
        }
      }
      if (anyCrease) {
        context.strokeStyle = habit.palette.crease;
        context.lineWidth = Math.max(0.6, runtime.columnWidth * 0.022);
        for (let bucket = 0; bucket < CREASE_BUCKETS; bucket += 1) {
          context.globalAlpha = clamp(
            ((bucket + 0.5) / CREASE_BUCKETS) * opacity,
            0,
            1,
          );
          context.stroke(creasePaths[bucket]!);
        }
        context.globalAlpha = 1;
      }

      const vignetteStrength = habit.palette.vignette;
      if (vignetteStrength > 0) {
        const nextKey = `${viewport.width}x${viewport.height}|${habit.palette.paperShadow}|${vignetteStrength}`;
        if (!vignette || nextKey !== vignetteKey) {
          const radius = Math.hypot(viewport.width, viewport.height) * 0.5;
          vignette = context.createRadialGradient(
            viewport.width * 0.5,
            viewport.height * 0.5,
            radius * 0.35,
            viewport.width * 0.5,
            viewport.height * 0.5,
            radius * 1.05,
          );
          vignette.addColorStop(0, "rgba(0,0,0,0)");
          const shadow = palette.paperShadow;
          vignette.addColorStop(
            1,
            `rgba(${Math.round(shadow.r)},${Math.round(shadow.g)},${Math.round(shadow.b)},${vignetteStrength})`,
          );
          vignetteKey = nextKey;
        }
        context.fillStyle = vignette;
        context.fillRect(0, 0, viewport.width, viewport.height);
      }
    },

    dispose() {
      canvas.width = 1;
      canvas.height = 1;
    },
  };
}
