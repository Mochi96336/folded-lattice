import type { Renderer } from "../../core/contracts";
import { clamp, createRandom, parseColor, type Rgb } from "../../core/math";
import type { Viewport } from "../../core/types";
import { foldingHabitConfigKey, type FoldingHabitConfig } from "./config";
import { creaseVisibility } from "./foldSystem";
import {
  applyTransform,
  clipPolygon,
  foldTransform,
  polygonArea,
  rectangle,
  segmentInRectangle,
  type FoldLine,
  type Point,
} from "./geometry";
import { foldingHabitRuntimeKey, type FoldingHabitRuntime } from "./state";

/** Rebuild the crease layer at most this often while creases only fade. */
const SETTLE_SECONDS = 2.6;
const FADE_REFRESH_SECONDS = 2;

interface Face {
  polygon: Point[];
  /** Sum of (side * visibility) over creases: neighbours across a crease differ by its strength. */
  tilt: number;
}

function rgb(color: Rgb, factor = 1): string {
  return `rgb(${Math.round(clamp(color.r * factor, 0, 255))},${Math.round(
    clamp(color.g * factor, 0, 255),
  )},${Math.round(clamp(color.b * factor, 0, 255))})`;
}

function tracePolygon(context: CanvasRenderingContext2D, polygon: readonly Point[]): void {
  context.beginPath();
  context.moveTo(polygon[0]!.x, polygon[0]!.y);
  for (let index = 1; index < polygon.length; index += 1) {
    context.lineTo(polygon[index]!.x, polygon[index]!.y);
  }
  context.closePath();
}

/**
 * Splits the sheet into the faces its creases make. Every face then leans a
 * little to one side of each crease, so the creases read as folds in paper
 * rather than lines drawn on it.
 */
export function creaseFaces(
  width: number,
  height: number,
  creases: ReadonlyArray<{ line: FoldLine; visibility: number }>,
): Face[] {
  let faces: Face[] = [{ polygon: rectangle(width, height), tilt: 0 }];
  for (const { line, visibility } of creases) {
    if (visibility <= 0.02) continue;
    const next: Face[] = [];
    for (const face of faces) {
      const front = clipPolygon(face.polygon, line, 1);
      const back = clipPolygon(face.polygon, line, -1);
      if (front.length >= 3 && polygonArea(front) > 0.5) {
        next.push({ polygon: front, tilt: face.tilt + visibility * 0.5 });
      }
      if (back.length >= 3 && polygonArea(back) > 0.5) {
        next.push({ polygon: back, tilt: face.tilt - visibility * 0.5 });
      }
    }
    faces = next;
  }
  return faces;
}

interface Palette {
  front: Rgb;
  back: Rgb;
  under: Rgb;
  creaseLight: Rgb;
  creaseShadow: Rgb;
  light: { x: number; y: number; z: number };
}

function createPalette(habit: FoldingHabitConfig): Palette {
  const palette = habit.palette;
  const length = Math.hypot(palette.light.x, palette.light.y, palette.light.z) || 1;
  return {
    front: parseColor(palette.front),
    back: parseColor(palette.back),
    under: parseColor(palette.under),
    creaseLight: parseColor(palette.creaseLight),
    creaseShadow: parseColor(palette.creaseShadow),
    light: {
      x: palette.light.x / length,
      y: palette.light.y / length,
      z: palette.light.z / length,
    },
  };
}

function createGrain(size: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const image = context.createImageData(size, size);
  const random = createRandom(97);
  for (let index = 0; index < image.data.length; index += 4) {
    // Fibres run mostly one way: stretch the noise along x.
    const value = 128 + (random() - 0.5) * 70;
    image.data[index] = value;
    image.data[index + 1] = value;
    image.data[index + 2] = value;
    image.data[index + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Canvas renderer. The sheet with its creases is drawn into a cached layer
 * that only changes when a crease is made or has faded a little more; a
 * frame without a fold in progress draws nothing new at all.
 */
export function createSheetRenderer(canvas: HTMLCanvasElement): Renderer {
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Canvas 2D context unavailable.");

  const layer = document.createElement("canvas");
  const layerContext = layer.getContext("2d", { alpha: false });
  if (!layerContext) throw new Error("Canvas 2D context unavailable.");
  const grainSource = createGrain(256);

  let viewport: Viewport = { width: 1, height: 1, devicePixelRatio: 1 };
  let pixelRatio = 1;
  let layerVersion = -1;
  let layerTime = -Infinity;
  let layerKey = "";
  let drewFold = false;
  let dirty = true;
  let palette: Palette | null = null;
  let grain: CanvasPattern | null = null;

  const drawLayer = (runtime: FoldingHabitRuntime, habit: FoldingHabitConfig): void => {
    const p = palette!;
    const { width, height } = viewport;
    const ctx = layerContext;
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.fillStyle = rgb(p.front);
    ctx.fillRect(0, 0, width, height);

    const visible = runtime.creases.map((crease) => ({
      line: crease.line,
      visibility: Math.min(1, creaseVisibility(crease, habit)),
      fresh: creaseVisibility(crease, habit),
    }));

    // Faces between creases, each leaning its own way.
    const contrast = habit.palette.facetContrast;
    for (const face of creaseFaces(width, height, visible)) {
      if (Math.abs(face.tilt) < 1e-3) continue;
      ctx.fillStyle = rgb(p.front, 1 + clamp(face.tilt, -1.5, 1.5) * contrast);
      tracePolygon(ctx, face.polygon);
      ctx.fill();
      // Seam stroke hides antialias gaps between neighbouring faces.
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 0.75;
      ctx.stroke();
    }

    // The creases: a shadowed groove with a lit lip on the side facing the light.
    const opacity = habit.palette.creaseOpacity;
    ctx.lineCap = "round";
    for (const crease of visible) {
      const segment = segmentInRectangle(crease.line, width, height);
      if (!segment || crease.fresh <= 0.01) continue;
      const toward =
        crease.line.nx * p.light.x + crease.line.ny * p.light.y >= 0 ? 1 : -1;
      const ox = crease.line.nx * toward;
      const oy = crease.line.ny * toward;
      const alpha = clamp(crease.fresh * opacity, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = rgb(p.creaseShadow);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(segment[0].x - ox * 0.6, segment[0].y - oy * 0.6);
      ctx.lineTo(segment[1].x - ox * 0.6, segment[1].y - oy * 0.6);
      ctx.stroke();
      ctx.strokeStyle = rgb(p.creaseLight);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(segment[0].x + ox * 0.7, segment[0].y + oy * 0.7);
      ctx.lineTo(segment[1].x + ox * 0.7, segment[1].y + oy * 0.7);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    if (grain && habit.palette.grainOpacity > 0) {
      ctx.globalAlpha = habit.palette.grainOpacity;
      ctx.globalCompositeOperation = "soft-light";
      ctx.fillStyle = grain;
      ctx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
    }

    // Moonlight falls off across the sheet, away from the light.
    const reach = Math.hypot(width, height);
    const lx = width / 2 + p.light.x * reach * 0.5;
    const ly = height / 2 + p.light.y * reach * 0.5;
    const gradient = ctx.createRadialGradient(lx, ly, reach * 0.1, lx, ly, reach * 1.1);
    gradient.addColorStop(0, "rgba(0,0,0,0)");
    gradient.addColorStop(1, `rgba(0,0,0,${habit.palette.vignette})`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
  };

  // The moment a flap lands, its new crease catches the light, then settles.
  const drawSettle = (settling: readonly { line: FoldLine; age: number }[]): void => {
    const p = palette!;
    context.lineCap = "round";
    context.strokeStyle = rgb(p.creaseLight);
    for (const crease of settling) {
      const segment = segmentInRectangle(crease.line, viewport.width, viewport.height);
      if (!segment) continue;
      const fade = 1 - crease.age / SETTLE_SECONDS;
      const glow = fade * fade;
      for (const [width, alpha] of [
        [7, 0.08],
        [3, 0.22],
        [1.4, 0.55],
      ] as const) {
        context.globalAlpha = alpha * glow;
        context.lineWidth = width;
        context.beginPath();
        context.moveTo(segment[0].x, segment[0].y);
        context.lineTo(segment[1].x, segment[1].y);
        context.stroke();
      }
    }
    context.globalAlpha = 1;
  };

  const drawFold = (runtime: FoldingHabitRuntime, habit: FoldingHabitConfig): void => {
    const fold = runtime.fold!;
    const p = palette!;
    const { width, height } = viewport;
    const sheet = rectangle(width, height);
    const flap = clipPolygon(sheet, fold.line, -1);
    if (flap.length < 3) return;
    const angle = fold.angle;
    const lift = Math.sin(angle);
    const transform = foldTransform(fold.line, angle);
    const landed = flap.map((point) => applyTransform(transform, point));

    // Where the flap was, what lies under the sheet shows.
    context.fillStyle = rgb(p.under);
    tracePolygon(context, flap);
    context.fill();
    // The hinge casts a soft dark line into that gap.
    context.save();
    tracePolygon(context, flap);
    context.clip();
    const depth = Math.min(width, height) * 0.08;
    const hx = fold.line.px;
    const hy = fold.line.py;
    const gap = context.createLinearGradient(hx, hy, hx - fold.line.nx * depth, hy - fold.line.ny * depth);
    gap.addColorStop(0, "rgba(0,0,0,0.55)");
    gap.addColorStop(1, "rgba(0,0,0,0)");
    context.fillStyle = gap;
    context.fillRect(0, 0, width, height);
    context.restore();

    // The flap's shadow on the sheet, cast away from the light and widening
    // as it lifts.
    const shadow = habit.palette.shadowOpacity * lift;
    if (shadow > 0.005) {
      context.save();
      tracePolygon(context, sheet);
      context.clip();
      const reach = Math.min(width, height) * 0.03 * lift;
      for (let layerIndex = 1; layerIndex <= 4; layerIndex += 1) {
        context.globalAlpha = shadow / 3.2;
        const dx = -p.light.x * reach * layerIndex;
        const dy = -p.light.y * reach * layerIndex;
        context.fillStyle = "#000";
        tracePolygon(
          context,
          landed.map((point) => ({ x: point.x + dx, y: point.y + dy })),
        );
        context.fill();
      }
      context.globalAlpha = 1;
      context.restore();
    }

    // The flap itself. Its face normal after turning by `angle` is
    // (n sin a, cos a); the pale back shows once it passes upright.
    const nx = fold.line.nx * Math.sin(angle);
    const ny = fold.line.ny * Math.sin(angle);
    const nz = Math.cos(angle);
    const showsBack = nz < 0;
    const facing = (showsBack ? -1 : 1) * (nx * p.light.x + ny * p.light.y + nz * p.light.z);
    const shade = clamp(0.35 + 0.75 * (facing / Math.max(0.2, p.light.z)), 0.25, 1.25);

    context.save();
    const [a, b, c, d, e, f] = transform;
    context.setTransform(
      a * pixelRatio,
      b * pixelRatio,
      c * pixelRatio,
      d * pixelRatio,
      e * pixelRatio,
      f * pixelRatio,
    );
    tracePolygon(context, flap);
    context.clip();
    if (!showsBack) {
      // The front carries its creases with it: draw the sheet itself.
      context.drawImage(layer, 0, 0, width, height);
      if (shade < 1) {
        context.fillStyle = `rgba(0,0,0,${1 - shade})`;
        context.fillRect(0, 0, width, height);
      } else {
        context.fillStyle = `rgba(255,255,255,${(shade - 1) * 0.5})`;
        context.fillRect(0, 0, width, height);
      }
    } else {
      context.fillStyle = rgb(p.back, shade * 0.92);
      context.fillRect(0, 0, width, height);
      // Paper bent over a hinge is darkest near it and catches light at its tip.
      const reach = Math.min(width, height) * 0.35;
      const tone = context.createLinearGradient(
        fold.line.px,
        fold.line.py,
        fold.line.px - fold.line.nx * reach,
        fold.line.py - fold.line.ny * reach,
      );
      tone.addColorStop(0, "rgba(0,0,0,0.22)");
      tone.addColorStop(1, "rgba(255,255,255,0.06)");
      context.fillStyle = tone;
      context.fillRect(0, 0, width, height);
      // The creases show through on the back as faint grooves.
      for (const crease of runtime.creases) {
        const visibility = Math.min(1, creaseVisibility(crease, habit));
        const segment = segmentInRectangle(crease.line, width, height);
        if (!segment || visibility <= 0.02) continue;
        context.globalAlpha = visibility * 0.25;
        context.strokeStyle = rgb(p.back, 0.62);
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(segment[0].x, segment[0].y);
        context.lineTo(segment[1].x, segment[1].y);
        context.stroke();
      }
      context.globalAlpha = 1;
      if (grain) {
        context.globalAlpha = habit.palette.grainOpacity * 0.6;
        context.globalCompositeOperation = "multiply";
        context.fillStyle = grain;
        context.fillRect(0, 0, width, height);
        context.globalCompositeOperation = "source-over";
        context.globalAlpha = 1;
      }
    }
    context.restore();

    // A thin lit edge along the hinge while the paper is bent over it.
    const segment = segmentInRectangle(fold.line, width, height);
    if (segment && lift > 0.05) {
      context.globalAlpha = 0.35 * lift;
      context.strokeStyle = rgb(showsBack ? p.back : p.creaseLight);
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(segment[0].x, segment[0].y);
      context.lineTo(segment[1].x, segment[1].y);
      context.stroke();
      context.globalAlpha = 1;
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
      grain = context.createPattern(grainSource, "repeat");
      layerVersion = -1;
      dirty = true;
    },

    render(state, config) {
      const habit = config.modules.get(foldingHabitConfigKey);
      const runtime = state.resources.get(foldingHabitRuntimeKey);
      if (!habit || !runtime) {
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.fillStyle = config.render.colors.background;
        context.fillRect(0, 0, canvas.width, canvas.height);
        return;
      }

      const key = JSON.stringify(habit.palette);
      if (!palette || key !== layerKey) {
        palette = createPalette(habit);
        layerKey = key;
        layerVersion = -1;
      }

      let layerChanged = false;
      if (
        layerVersion !== runtime.creaseVersion ||
        runtime.elapsed - layerTime >= FADE_REFRESH_SECONDS ||
        runtime.elapsed < layerTime
      ) {
        drawLayer(runtime, habit);
        layerVersion = runtime.creaseVersion;
        layerTime = runtime.elapsed;
        layerChanged = true;
      }

      const folding = runtime.fold !== null;
      const settling = runtime.creases.filter((crease) => crease.age < SETTLE_SECONDS);
      const animating = folding || settling.length > 0;
      // A still sheet with an unchanged crease layer needs no new frame.
      if (!animating && !drewFold && !layerChanged && !dirty) return;

      context.setTransform(1, 0, 0, 1, 0, 0);
      context.drawImage(layer, 0, 0);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      if (settling.length > 0) drawSettle(settling);
      if (folding) drawFold(runtime, habit);
      drewFold = animating;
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
