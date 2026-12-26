import type { Renderer } from "../../core/contracts";
import { parseColor } from "../../core/math";
import type { Viewport } from "../../core/types";
import { foldingHabitConfigKey, type FoldingHabitConfig } from "./config";
import {
  CREASE_MEMORY_FULL,
  CREASE_MEMORY_START,
  FACET_JITTER,
  LIGHT_FALLOFF,
  SHEEN_POWER,
  SHEEN_STRENGTH,
} from "./habitShading";
import { foldingHabitRuntimeKey, type FoldingHabitRuntime } from "./state";

/**
 * WebGL renderer. The CPU uploads one small texture per frame - fold angle,
 * memory and excitation for each Miura vertex, a few kilobytes - and the GPU
 * rebuilds the folded geometry and lights every facet from the rigid Miura
 * normal. When nothing has changed since the last frame, it draws nothing
 * and the browser keeps showing the previous image.
 */

const VERTEX_SHADER = `
attribute vec2 aGrid;
attribute vec2 aFace;

uniform sampler2D uData;
uniform vec2 uDataSize;
uniform vec2 uOrigin;
uniform vec2 uCell;
uniform float uFlatZigzag;
uniform vec3 uMiura;
uniform vec2 uResolution;

varying vec2 vGrid;
varying vec2 vFace;
varying vec2 vUv;

void main() {
  float fold = texture2D(uData, (aGrid + 0.5) / uDataSize).r * 1.5707963;
  float tanAlpha = tan(uMiura.z);
  float cosTheta = cos(fold);
  float zigzag = uMiura.y / sqrt(1.0 + cosTheta * cosTheta * tanAlpha * tanAlpha);
  float growth = zigzag - uFlatZigzag;
  float odd = mod(aGrid.x, 2.0) > 0.5 ? 1.0 : 0.0;

  vec2 position = vec2(
    uOrigin.x + aGrid.x * uCell.x,
    uOrigin.y + aGrid.y * uCell.y + odd * uFlatZigzag + (odd - 0.5) * growth
  );
  vec2 clip = (position / uResolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vGrid = aGrid;
  vFace = aFace;
  vUv = position / uResolution;
}
`;

const FRAGMENT_SHADER = `
#extension GL_OES_standard_derivatives : enable
precision highp float;

varying vec2 vGrid;
varying vec2 vFace;
varying vec2 vUv;

uniform sampler2D uData;
uniform vec2 uDataSize;
uniform vec3 uMiura;
uniform vec2 uResolution;
uniform float uPixelRatio;

uniform vec3 uPaper;
uniform vec3 uPaperLit;
uniform vec3 uPaperShadow;
uniform vec3 uCrease;
uniform vec3 uFoldFront;
uniform vec3 uLight;
uniform vec3 uHalfVector;
uniform float uFlatLambert;
uniform float uFlatSheen;
uniform float uReliefGain;
uniform float uFrontWarmth;
uniform float uCreaseOpacity;
uniform float uCreaseWidth;
uniform float uGrain;
uniform float uVignette;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  // One bilinear fetch at the facet centre averages its four corners.
  vec4 facet = texture2D(uData, (vFace + 1.0) / uDataSize);
  float fold = facet.r * 1.5707963;
  float excitation = facet.b;

  // Rigid Miura normal for this facet's fold angle and parity.
  float sinAlpha = sin(uMiura.z);
  float tanAlpha = tan(uMiura.z);
  float cosTheta = cos(fold);
  float sinTheta = sin(fold);
  float root = sqrt(1.0 + cosTheta * cosTheta * tanAlpha * tanAlpha);
  float stepS = uMiura.y * cosTheta * tanAlpha / root;
  float stepV = uMiura.y / root;
  float stepL = uMiura.x * sqrt(max(0.0, 1.0 - sinTheta * sinTheta * sinAlpha * sinAlpha));
  float stepH = uMiura.x * sinTheta * sinAlpha;
  float zigzagSign = mod(vFace.x, 2.0) > 0.5 ? -1.0 : 1.0;
  float heightSign = mod(vFace.y, 2.0) > 0.5 ? -1.0 : 1.0;
  vec3 normal = normalize(vec3(
    zigzagSign * heightSign * stepV * stepH,
    -heightSign * stepS * stepH,
    stepS * stepL
  ));
  // Each facet leans a little its own way, more the harder it is folded.
  float lean = sin(fold) * ${FACET_JITTER.toFixed(3)};
  normal = normalize(normal + vec3(
    (hash(vFace + 0.37) - 0.5) * lean,
    (hash(vFace + 17.91) - 0.5) * lean,
    0.0
  ));

  float aspect = uResolution.x / max(1.0, uResolution.y);
  float falloff = clamp(
    0.5 - dot((vUv - 0.5) * vec2(aspect, 1.0), normalize(uLight.xy)) * 0.8,
    0.0, 1.0
  );
  float relief = (dot(normal, uLight) - uFlatLambert) * uReliefGain
    * (1.0 - ${(LIGHT_FALLOFF * 0.5).toFixed(3)} + ${LIGHT_FALLOFF.toFixed(3)} * falloff);
  vec3 color = mix(
    uPaper,
    relief >= 0.0 ? uPaperLit : uPaperShadow,
    clamp(abs(relief), 0.0, 1.0)
  );
  float sheen = max(0.0, pow(max(dot(normal, uHalfVector), 0.0), ${SHEEN_POWER.toFixed(1)}) - uFlatSheen)
    * ${SHEEN_STRENGTH.toFixed(3)};
  color += sheen * vec3(1.0, 1.0, 1.04);
  float warm = uFrontWarmth * smoothstep(0.15, 0.85, excitation)
    * (0.12 + 0.88 * clamp(relief, 0.0, 1.0));
  color = mix(color, uFoldFront, warm);

  // Remembered creases: dyed paper whitens on the outside of a fold, so
  // only the mountain zigzags (odd rows) show it, and only habitual ones.
  float localY = vGrid.y - vFace.y;
  float rowIsMountain = mod(vFace.y, 2.0) > 0.5 ? 1.0 : 0.0;
  float lineDistance = mix(1.0 - localY, localY, rowIsMountain) / max(fwidth(localY), 1e-4);
  float onCrease = 1.0 - smoothstep(0.0, uCreaseWidth * uPixelRatio, lineDistance);
  float memory = texture2D(uData, (vGrid + 0.5) / uDataSize).g;
  color = mix(
    color,
    uCrease,
    onCrease * uCreaseOpacity
      * smoothstep(${CREASE_MEMORY_START.toFixed(3)}, ${CREASE_MEMORY_FULL.toFixed(3)}, memory)
  );

  // Fibre grain, static in screen space.
  vec2 pixel = vUv * uResolution;
  float grain = noise(pixel * vec2(0.45, 1.1)) * 0.6 + noise(pixel * vec2(2.1, 1.7)) * 0.4;
  color *= 1.0 + (grain - 0.5) * uGrain;

  float centerDistance = distance(vUv * vec2(aspect, 1.0), vec2(0.5 * aspect, 0.5));
  color = mix(color, uPaperShadow, smoothstep(0.35, 1.05, centerDistance) * uVignette);

  gl_FragColor = vec4(color, 1.0);
}
`;

function compile(
  gl: WebGLRenderingContext,
  kind: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(kind);
  if (!shader) throw new Error("Failed to create shader.");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log ?? "unknown"}`);
  }
  return shader;
}

function linkProgram(gl: WebGLRenderingContext): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error("Failed to create WebGL program.");
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Program link failed: ${log ?? "unknown"}`);
  }
  return program;
}

interface GridBinding {
  columns: number;
  rows: number;
  indexCount: number;
  data: Uint8Array;
  previous: Uint8Array;
}

function toVec3(color: string): [number, number, number] {
  const parsed = parseColor(color);
  return [parsed.r / 255, parsed.g / 255, parsed.b / 255];
}

function normalized(vector: {
  x: number;
  y: number;
  z: number;
}): [number, number, number] {
  const length = Math.hypot(vector.x, vector.y, vector.z) || 1;
  return [vector.x / length, vector.y / length, vector.z / length];
}

export function createWebglHabitRenderer(canvas: HTMLCanvasElement): Renderer {
  const gl = canvas.getContext("webgl", {
    antialias: true,
    alpha: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
  }) as WebGLRenderingContext | null;
  if (!gl) throw new Error("WebGL unavailable.");
  if (!gl.getExtension("OES_standard_derivatives")) {
    throw new Error("OES_standard_derivatives unavailable.");
  }
  if ((gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) as number) < 1) {
    throw new Error("Vertex texture fetch unavailable.");
  }

  const program = linkProgram(gl);
  const gridBuffer = gl.createBuffer();
  const faceBuffer = gl.createBuffer();
  const indexBuffer = gl.createBuffer();
  if (!gridBuffer || !faceBuffer || !indexBuffer) {
    throw new Error("Failed to allocate WebGL buffers.");
  }
  // Textures are not covered by the shared WebGL cleanup tracker, so this
  // one is allocated last and released here if anything after it fails.
  const texture = gl.createTexture();
  if (!texture) throw new Error("Failed to allocate WebGL texture.");
  try {
    return createRendererWithResources(
      canvas,
      gl,
      program,
      gridBuffer,
      faceBuffer,
      indexBuffer,
      texture,
    );
  } catch (error) {
    gl.deleteTexture(texture);
    throw error;
  }
}

function createRendererWithResources(
  canvas: HTMLCanvasElement,
  gl: WebGLRenderingContext,
  program: WebGLProgram,
  gridBuffer: WebGLBuffer,
  faceBuffer: WebGLBuffer,
  indexBuffer: WebGLBuffer,
  texture: WebGLTexture,
): Renderer {
  const attribute = (name: string): number => {
    const location = gl.getAttribLocation(program, name);
    if (location < 0) throw new Error(`Missing attribute ${name}.`);
    return location;
  };
  const gridLocation = attribute("aGrid");
  const faceLocation = attribute("aFace");
  const uniformNames = [
    "uData",
    "uDataSize",
    "uOrigin",
    "uCell",
    "uFlatZigzag",
    "uMiura",
    "uResolution",
    "uPixelRatio",
    "uPaper",
    "uPaperLit",
    "uPaperShadow",
    "uCrease",
    "uFoldFront",
    "uLight",
    "uHalfVector",
    "uFlatLambert",
    "uFlatSheen",
    "uReliefGain",
    "uFrontWarmth",
    "uCreaseOpacity",
    "uCreaseWidth",
    "uGrain",
    "uVignette",
  ] as const;
  const uniforms = {} as Record<
    (typeof uniformNames)[number],
    WebGLUniformLocation | null
  >;
  for (const name of uniformNames)
    uniforms[name] = gl.getUniformLocation(program, name);

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  let viewport: Viewport = { width: 1, height: 1, devicePixelRatio: 1 };
  let pixelRatio = 1;
  let binding: GridBinding | null = null;
  let boundRuntime: FoldingHabitRuntime | null = null;
  let dirty = true;
  let uniformKey = "";

  const bindGrid = (runtime: FoldingHabitRuntime): GridBinding => {
    const { columns, rows } = runtime;
    const faceCount = (columns - 1) * (rows - 1);
    const vertexCount = faceCount * 4;
    if (vertexCount > 65535) {
      throw new Error("Folding-habit grid exceeds 16-bit indices.");
    }
    const grid = new Float32Array(vertexCount * 2);
    const face = new Float32Array(vertexCount * 2);
    const indices = new Uint16Array(faceCount * 6);
    let vertex = 0;
    let index = 0;
    for (let j = 0; j < rows - 1; j += 1) {
      for (let i = 0; i < columns - 1; i += 1) {
        const base = vertex;
        const corners = [
          [i, j],
          [i + 1, j],
          [i + 1, j + 1],
          [i, j + 1],
        ] as const;
        for (const [ci, cj] of corners) {
          grid[vertex * 2] = ci;
          grid[vertex * 2 + 1] = cj;
          face[vertex * 2] = i;
          face[vertex * 2 + 1] = j;
          vertex += 1;
        }
        indices[index++] = base;
        indices[index++] = base + 1;
        indices[index++] = base + 2;
        indices[index++] = base;
        indices[index++] = base + 2;
        indices[index++] = base + 3;
      }
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, grid, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, faceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, face, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    const data = new Uint8Array(columns * rows * 4);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      columns,
      rows,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      data,
    );
    return {
      columns,
      rows,
      indexCount: indices.length,
      data,
      previous: new Uint8Array(data.length),
    };
  };

  const fillData = (
    runtime: FoldingHabitRuntime,
    grid: GridBinding,
  ): boolean => {
    const { data, previous } = grid;
    const { fold, memory, excitation } = runtime;
    const foldScale = 255 / (Math.PI / 2);
    let changed = false;
    for (let index = 0; index < fold.length; index += 1) {
      const offset = index * 4;
      const r = Math.min(255, Math.round(fold[index]! * foldScale));
      const g = Math.min(255, Math.round(memory[index]! * 255));
      const b = Math.min(255, Math.round(excitation[index]! * 255));
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = 255;
      if (
        !changed &&
        (previous[offset] !== r ||
          previous[offset + 1] !== g ||
          previous[offset + 2] !== b)
      ) {
        changed = true;
      }
    }
    if (changed) previous.set(data);
    return changed;
  };

  const applyUniforms = (
    habit: FoldingHabitConfig,
    runtime: FoldingHabitRuntime,
  ): void => {
    const palette = habit.palette;
    const sectorAngle = (habit.miura.sectorAngleDegrees * Math.PI) / 180;
    const light = normalized(palette.light);
    const halfVector = normalized({
      x: light[0],
      y: light[1],
      z: light[2] + 1,
    });
    gl.uniform1i(uniforms.uData, 0);
    gl.uniform2f(uniforms.uDataSize, runtime.columns, runtime.rows);
    gl.uniform2f(uniforms.uOrigin, runtime.originX, runtime.originY);
    gl.uniform2f(uniforms.uCell, runtime.columnWidth, runtime.rowHeight);
    gl.uniform1f(uniforms.uFlatZigzag, runtime.flatZigzag);
    gl.uniform3f(
      uniforms.uMiura,
      runtime.rowHeight,
      runtime.columnWidth / Math.sin(sectorAngle),
      sectorAngle,
    );
    gl.uniform2f(uniforms.uResolution, viewport.width, viewport.height);
    gl.uniform1f(uniforms.uPixelRatio, pixelRatio);
    gl.uniform3fv(uniforms.uPaper, toVec3(palette.paper));
    gl.uniform3fv(uniforms.uPaperLit, toVec3(palette.paperLit));
    gl.uniform3fv(uniforms.uPaperShadow, toVec3(palette.paperShadow));
    gl.uniform3fv(uniforms.uCrease, toVec3(palette.crease));
    gl.uniform3fv(uniforms.uFoldFront, toVec3(palette.foldFront));
    gl.uniform3fv(uniforms.uLight, light);
    gl.uniform3fv(uniforms.uHalfVector, halfVector);
    gl.uniform1f(uniforms.uFlatLambert, light[2]);
    gl.uniform1f(
      uniforms.uFlatSheen,
      Math.pow(Math.max(0, halfVector[2]), SHEEN_POWER),
    );
    gl.uniform1f(uniforms.uReliefGain, palette.reliefGain);
    gl.uniform1f(uniforms.uFrontWarmth, palette.frontWarmth);
    gl.uniform1f(uniforms.uCreaseOpacity, palette.creaseOpacity);
    gl.uniform1f(
      uniforms.uCreaseWidth,
      Math.max(0.6, runtime.columnWidth * 0.022),
    );
    gl.uniform1f(uniforms.uGrain, palette.grainOpacity);
    gl.uniform1f(uniforms.uVignette, palette.vignette);
  };

  return {
    resize(nextViewport, maximumDevicePixelRatio) {
      viewport = nextViewport;
      pixelRatio = Math.min(
        Math.max(1, nextViewport.devicePixelRatio),
        maximumDevicePixelRatio,
      );
      canvas.width = Math.max(1, Math.round(nextViewport.width * pixelRatio));
      canvas.height = Math.max(1, Math.round(nextViewport.height * pixelRatio));
      canvas.style.width = `${nextViewport.width}px`;
      canvas.style.height = `${nextViewport.height}px`;
      gl.viewport(0, 0, canvas.width, canvas.height);
      dirty = true;
      uniformKey = "";
    },

    render(state, config) {
      const habit = config.modules.get(foldingHabitConfigKey);
      const runtime = state.resources.get(foldingHabitRuntimeKey);
      if (!habit || !runtime) {
        const background = toVec3(config.render.colors.background);
        gl.clearColor(background[0], background[1], background[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        return;
      }

      if (runtime !== boundRuntime || !binding) {
        binding = bindGrid(runtime);
        boundRuntime = runtime;
        dirty = true;
        uniformKey = "";
      }

      const changed = fillData(runtime, binding);
      const palette = habit.palette;
      const key = [
        palette.paper,
        palette.paperLit,
        palette.paperShadow,
        palette.crease,
        palette.foldFront,
        palette.light.x,
        palette.light.y,
        palette.light.z,
        palette.reliefGain,
        palette.frontWarmth,
        palette.creaseOpacity,
        palette.grainOpacity,
        palette.vignette,
        habit.miura.sectorAngleDegrees,
        viewport.width,
        viewport.height,
        pixelRatio,
      ].join("|");
      // A quiet sheet whose quantized state has not moved needs no new
      // frame: the compositor keeps showing the last one.
      if (!changed && !dirty && key === uniformKey) return;

      gl.useProgram(program);
      if (key !== uniformKey) {
        applyUniforms(habit, runtime);
        uniformKey = key;
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        binding.columns,
        binding.rows,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        binding.data,
      );

      gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
      gl.enableVertexAttribArray(gridLocation);
      gl.vertexAttribPointer(gridLocation, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, faceBuffer);
      gl.enableVertexAttribArray(faceLocation);
      gl.vertexAttribPointer(faceLocation, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);

      gl.disable(gl.BLEND);
      gl.drawElements(gl.TRIANGLES, binding.indexCount, gl.UNSIGNED_SHORT, 0);
      dirty = false;
    },

    dispose() {
      gl.deleteBuffer(gridBuffer);
      gl.deleteBuffer(faceBuffer);
      gl.deleteBuffer(indexBuffer);
      gl.deleteTexture(texture);
      gl.deleteProgram(program);
      binding = null;
      boundRuntime = null;
    },
  };
}
