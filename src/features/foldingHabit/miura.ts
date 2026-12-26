import type { FoldedLatticeConfig } from "../../core/config";
import type { TopologyBuilder } from "../../core/contracts";
import { createRandom } from "../../core/math";
import type {
  EdgeState,
  NodeState,
  TopologyState,
  TriangleState,
} from "../../core/state";
import type { Viewport } from "../../core/types";
import { foldingHabitConfigKey, type MiuraConfig } from "./config";
import { foldingHabitRuntimeKey, type FoldingHabitRuntime } from "./state";

/**
 * Rigid Miura-ori kinematics (Schenk & Guest). A facet is a parallelogram
 * with straight side a, zigzag side b and sector angle alpha. Folding it by
 * theta (0 = flat, pi/2 = flat-folded) gives a unit step of
 *   S = b cos(theta) tan(alpha) / sqrt(1 + cos^2(theta) tan^2(alpha))   along x
 *   V = b / sqrt(1 + cos^2(theta) tan^2(alpha))                          zigzag in y
 *   L = a sqrt(1 - sin^2(theta) sin^2(alpha))                            along y
 *   H = a sin(theta) sin(alpha)                                          height
 * with S^2 + V^2 = b^2 and L^2 + H^2 = a^2 for every theta, so the facets
 * never stretch. Vertex (i, j) sits at (i S, j L + odd(i) V, odd(j) H).
 */
export interface MiuraStep {
  s: number;
  v: number;
  l: number;
  h: number;
}

export function miuraStep(
  straightSide: number,
  zigzagSide: number,
  sectorAngle: number,
  foldAngle: number,
  out: MiuraStep = { s: 0, v: 0, l: 0, h: 0 },
): MiuraStep {
  const tanAlpha = Math.tan(sectorAngle);
  const sinAlpha = Math.sin(sectorAngle);
  const cosTheta = Math.cos(foldAngle);
  const sinTheta = Math.sin(foldAngle);
  const root = Math.sqrt(1 + cosTheta * cosTheta * tanAlpha * tanAlpha);
  out.s = (zigzagSide * cosTheta * tanAlpha) / root;
  out.v = zigzagSide / root;
  out.l =
    straightSide *
    Math.sqrt(Math.max(0, 1 - sinTheta * sinTheta * sinAlpha * sinAlpha));
  out.h = straightSide * sinTheta * sinAlpha;
  return out;
}

/**
 * Unit normal of facet (i, j) of a uniformly folded sheet: the cross product
 * of its zigzag edge (S, +-V, 0) and straight edge (0, L, +-H). The two signs
 * alternate with column and row parity, which is what gives Miura-ori its
 * herringbone of four facet orientations.
 */
export function miuraFacetNormal(
  step: Readonly<MiuraStep>,
  columnParity: number,
  rowParity: number,
  out: { x: number; y: number; z: number } = { x: 0, y: 0, z: 1 },
): { x: number; y: number; z: number } {
  const zigzagSign = columnParity === 0 ? 1 : -1;
  const heightSign = rowParity === 0 ? 1 : -1;
  const x = zigzagSign * heightSign * step.v * step.h;
  const y = -heightSign * step.s * step.h;
  const z = step.s * step.l;
  const length = Math.hypot(x, y, z) || 1;
  out.x = x / length;
  out.y = y / length;
  out.z = z / length;
  return out;
}

export interface MiuraLayout {
  columns: number;
  rows: number;
  originX: number;
  originY: number;
  columnWidth: number;
  rowHeight: number;
  flatZigzag: number;
}

/**
 * Size the flat crease pattern so roughly `nodeCount` vertices cover the
 * viewport, then extend it past every edge.
 */
export function layoutMiuraGrid(
  viewport: Viewport,
  nodeCount: number,
  miura: MiuraConfig,
): MiuraLayout {
  const width = Math.max(1, viewport.width);
  const height = Math.max(1, viewport.height);
  const aspect = Math.max(0.2, miura.rowAspect);
  const target = Math.max(24, nodeCount);
  const columnWidth = Math.max(
    6,
    Math.sqrt((width * height) / (aspect * target)),
  );
  const rowHeight = columnWidth * aspect;
  const overscan = Math.max(1, Math.round(miura.overscanCells));
  const sectorAngle = (miura.sectorAngleDegrees * Math.PI) / 180;
  const flatZigzag = columnWidth / Math.tan(sectorAngle);

  const innerColumns = Math.ceil(width / columnWidth) + 1;
  const innerRows = Math.ceil((height + flatZigzag) / rowHeight) + 1;
  const columns = innerColumns + overscan * 2;
  const rows = innerRows + overscan * 2;
  const originX = (width - (columns - 1) * columnWidth) / 2;
  const originY = (height - (rows - 1) * rowHeight - flatZigzag) / 2;

  return {
    columns,
    rows,
    originX,
    originY,
    columnWidth,
    rowHeight,
    flatZigzag,
  };
}

function zero(): { x: number; y: number; z: number } {
  return { x: 0, y: 0, z: 0 };
}

/**
 * Creases a few meandering paths into a fresh sheet, so it starts with a
 * history: they run along the pleats, like folds someone made before.
 */
export function seedHabitPaths(
  runtime: FoldingHabitRuntime,
  paths: number,
  depth: number,
  seed: number,
): void {
  if (paths <= 0 || depth <= 0) return;
  const random = createRandom(seed ^ 0x2545f491);
  const { columns, rows, memory } = runtime;
  for (let path = 0; path < paths; path += 1) {
    const baseRow = rows * (0.2 + 0.6 * ((path + 0.5 + (random() - 0.5) * 0.6) / paths));
    const amplitude = rows * (0.06 + random() * 0.1);
    const frequency = (Math.PI * 2 * (0.6 + random() * 0.9)) / columns;
    const phase = random() * Math.PI * 2;
    const start = Math.floor(random() * columns * 0.35);
    const end = Math.ceil(columns * (0.65 + random() * 0.35));
    for (let i = start; i < end; i += 1) {
      const center = baseRow + Math.sin(i * frequency + phase) * amplitude;
      // Paths taper at their ends, as a habit fades out at its edges.
      const along = Math.min(1, (i - start) / 6, (end - 1 - i) / 6);
      for (let j = Math.max(0, Math.floor(center - 3)); j <= Math.min(rows - 1, Math.ceil(center + 3)); j += 1) {
        const distance = (j - center) / 1.4;
        const value = depth * Math.max(0, along) * Math.exp(-distance * distance);
        const index = j * columns + i;
        if (value > memory[index]!) memory[index] = value;
      }
    }
  }
}

export function createFoldingHabitRuntime(
  layout: MiuraLayout,
  seed: number,
): FoldingHabitRuntime {
  const count = layout.columns * layout.rows;
  const random = createRandom(seed ^ 0x5f3759df);
  return {
    ...layout,
    excitation: new Float32Array(count),
    recovery: new Float32Array(count),
    memory: new Float32Array(count),
    touch: new Float32Array(count),
    terrain: new Float32Array(count).fill(0.5),
    fold: new Float32Array(count),
    scratch: new Float32Array(count),
    light: { x: -0.3, y: -0.64, z: 0.71 },
    stepS: new Float32Array(count),
    stepL: new Float32Array(count),
    stepV: new Float32Array(count),
    mediumTime: 0,
    elapsed: 0,
    // The first fold arrives within a couple of seconds, near the middle,
    // so the piece introduces itself.
    nextEventAt: 0.8 + random() * 1.2,
    fatigue: 0,
    activeFraction: 0,
    random,
    pointerWasDown: false,
    lastStimulusI: -1000,
    lastStimulusJ: -1000,
    lastStimulusAt: -1000,
    spontaneousEvents: 0,
    pointerEvents: 0,
  };
}

/**
 * Builds the flat Miura crease pattern as shared topology: every facet is
 * split into two triangles along its (i, j)-(i+1, j+1) diagonal, which is
 * not a crease and is never drawn as one.
 */
export function buildMiuraTopology(layout: MiuraLayout): TopologyState {
  const { columns, rows } = layout;
  const nodes: NodeState[] = [];
  const edges: EdgeState[] = [];
  const triangles: TriangleState[] = [];
  const index = (i: number, j: number): number => j * columns + i;

  for (let j = 0; j < rows; j += 1) {
    for (let i = 0; i < columns; i += 1) {
      const x = layout.originX + i * layout.columnWidth;
      const y =
        layout.originY + j * layout.rowHeight + (i % 2) * layout.flatZigzag;
      const pinned = i === 0 || j === 0 || i === columns - 1 || j === rows - 1;
      nodes.push({
        id: nodes.length,
        position: { x, y, z: 0 },
        previousPosition: { x, y, z: 0 },
        velocity: zero(),
        force: zero(),
        restPosition: { x, y, z: 0 },
        memoryOffset: zero(),
        mass: 1,
        inverseMass: pinned ? 0 : 1,
        pinned,
        edgeIndices: [],
        triangleIndices: [],
      });
    }
  }

  const edgeLookup = new Map<number, number>();
  const edgeKey = (a: number, b: number): number =>
    a < b ? a * nodes.length + b : b * nodes.length + a;
  const addEdge = (a: number, b: number): number => {
    const key = edgeKey(a, b);
    const existing = edgeLookup.get(key);
    if (existing !== undefined) return existing;
    const nodeA = nodes[a]!;
    const nodeB = nodes[b]!;
    const length = Math.hypot(
      nodeB.position.x - nodeA.position.x,
      nodeB.position.y - nodeA.position.y,
    );
    const id = edges.length;
    edges.push({
      id,
      nodeA: a,
      nodeB: b,
      baseRestLength: length,
      restLength: length,
      currentLength: length,
      strain: 0,
      tension: 0,
      memory: 0,
      visibility: 0,
      highlight: 0,
    });
    edgeLookup.set(key, id);
    nodeA.edgeIndices.push(id);
    nodeB.edgeIndices.push(id);
    return id;
  };

  const edgeTriangles = new Map<number, number[]>();
  const addTriangle = (a: number, b: number, c: number): void => {
    const edgeA = addEdge(b, c);
    const edgeB = addEdge(c, a);
    const edgeC = addEdge(a, b);
    const id = triangles.length;
    const pa = nodes[a]!.position;
    const pb = nodes[b]!.position;
    const pc = nodes[c]!.position;
    const area =
      Math.abs((pb.x - pa.x) * (pc.y - pa.y) - (pc.x - pa.x) * (pb.y - pa.y)) /
      2;
    triangles.push({
      id,
      nodeA: a,
      nodeB: b,
      nodeC: c,
      edgeA,
      edgeB,
      edgeC,
      center: {
        x: (pa.x + pb.x + pc.x) / 3,
        y: (pa.y + pb.y + pc.y) / 3,
        z: 0,
      },
      baseArea: area,
      currentArea: area,
      normal: { x: 0, y: 0, z: 1 },
      foldValue: 0,
      memoryBias: 0,
      visibility: 0,
      phase: 0,
      neighborIndices: [],
    });
    for (const nodeIndex of [a, b, c])
      nodes[nodeIndex]!.triangleIndices.push(id);
    for (const edgeIndex of [edgeA, edgeB, edgeC]) {
      const list = edgeTriangles.get(edgeIndex);
      if (list) list.push(id);
      else edgeTriangles.set(edgeIndex, [id]);
    }
  };

  for (let j = 0; j < rows - 1; j += 1) {
    for (let i = 0; i < columns - 1; i += 1) {
      const a = index(i, j);
      const b = index(i + 1, j);
      const c = index(i + 1, j + 1);
      const d = index(i, j + 1);
      addTriangle(a, b, c);
      addTriangle(a, c, d);
    }
  }

  for (const shared of edgeTriangles.values()) {
    if (shared.length !== 2) continue;
    const [first, second] = shared as [number, number];
    triangles[first]!.neighborIndices.push(second);
    triangles[second]!.neighborIndices.push(first);
  }

  return { nodes, edges, triangles };
}

export const miuraTopologyBuilder: TopologyBuilder = {
  build(viewport: Viewport, config: FoldedLatticeConfig) {
    const habit = config.modules.require(foldingHabitConfigKey);
    const layout = layoutMiuraGrid(
      viewport,
      config.topology.nodeCount,
      habit.miura,
    );
    const topology = buildMiuraTopology(layout);
    return {
      topology,
      initializeResources(resources) {
        const runtime = createFoldingHabitRuntime(layout, config.topology.randomSeed);
        seedHabitPaths(
          runtime,
          habit.motion.seededPaths,
          habit.motion.seededMemory,
          config.topology.randomSeed,
        );
        resources.set(foldingHabitRuntimeKey, runtime);
      },
    };
  },
};
