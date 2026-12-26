import type { FoldedLatticeConfig } from "../../core/config";
import type { TopologyBuilder } from "../../core/contracts";
import { createRandom } from "../../core/math";
import type { NodeState, TopologyState } from "../../core/state";
import type { Viewport } from "../../core/types";
import { foldingHabitConfigKey } from "./config";
import { foldingHabitRuntimeKey, type FoldingHabitRuntime } from "./state";

export function createFoldingHabitRuntime(
  width: number,
  height: number,
  seed: number,
  firstDelay: number,
): FoldingHabitRuntime {
  return {
    width,
    height,
    creases: [],
    fold: null,
    pendingFold: null,
    elapsed: 0,
    nextFoldAt: firstDelay,
    creaseVersion: 0,
    nextCreaseId: 1,
    random: createRandom(seed ^ 0x5f3759df),
    pointerWasDown: false,
    pressX: 0,
    pressY: 0,
    spontaneousFolds: 0,
    pointerFolds: 0,
    refolds: 0,
  };
}

function node(id: number, x: number, y: number): NodeState {
  return {
    id,
    position: { x, y, z: 0 },
    previousPosition: { x, y, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    force: { x: 0, y: 0, z: 0 },
    restPosition: { x, y, z: 0 },
    memoryOffset: { x: 0, y: 0, z: 0 },
    mass: 1,
    inverseMass: 0,
    pinned: true,
    edgeIndices: [],
    triangleIndices: [],
  };
}

/**
 * The shared mesh is just the sheet itself: four corners, two triangles.
 * Creases are not mesh edges; they live in the feature runtime as lines.
 */
export function buildSheetTopology(width: number, height: number): TopologyState {
  const nodes = [node(0, 0, 0), node(1, width, 0), node(2, width, height), node(3, 0, height)];
  const pairs: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [0, 2],
  ];
  const edges = pairs.map(([a, b], id) => {
    const length = Math.hypot(
      nodes[b]!.position.x - nodes[a]!.position.x,
      nodes[b]!.position.y - nodes[a]!.position.y,
    );
    nodes[a]!.edgeIndices.push(id);
    nodes[b]!.edgeIndices.push(id);
    return {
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
    };
  });
  const area = (width * height) / 2;
  const triangle = (
    id: number,
    corners: [number, number, number],
    sides: [number, number, number],
    neighbor: number,
  ) => {
    for (const corner of corners) nodes[corner]!.triangleIndices.push(id);
    const [a, b, c] = corners;
    return {
      id,
      nodeA: a,
      nodeB: b,
      nodeC: c,
      edgeA: sides[0],
      edgeB: sides[1],
      edgeC: sides[2],
      center: {
        x: (nodes[a]!.position.x + nodes[b]!.position.x + nodes[c]!.position.x) / 3,
        y: (nodes[a]!.position.y + nodes[b]!.position.y + nodes[c]!.position.y) / 3,
        z: 0,
      },
      baseArea: area,
      currentArea: area,
      normal: { x: 0, y: 0, z: 1 },
      foldValue: 0,
      memoryBias: 0,
      visibility: 0,
      phase: 0,
      neighborIndices: [neighbor],
    };
  };
  const triangles = [triangle(0, [0, 1, 2], [1, 4, 0], 1), triangle(1, [0, 2, 3], [2, 3, 4], 0)];
  return { nodes, edges, triangles };
}

export const sheetTopologyBuilder: TopologyBuilder = {
  build(viewport: Viewport, config: FoldedLatticeConfig) {
    const habit = config.modules.require(foldingHabitConfigKey);
    const width = Math.max(1, viewport.width);
    const height = Math.max(1, viewport.height);
    return {
      topology: buildSheetTopology(width, height),
      initializeResources(resources) {
        resources.set(
          foldingHabitRuntimeKey,
          createFoldingHabitRuntime(
            width,
            height,
            config.topology.randomSeed,
            habit.folds.firstDelay,
          ),
        );
      },
    };
  },
};
