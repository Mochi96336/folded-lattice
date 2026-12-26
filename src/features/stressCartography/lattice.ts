import type { FoldedLatticeConfig } from "../../core/config";
import type { TopologyBuilder } from "../../core/contracts";
import { createRandom } from "../../core/math";
import type { TopologyState } from "../../core/state";
import { delaunayTopologyBuilder } from "../../core/topology/buildTopology";
import type { Viewport } from "../../core/types";
import { stressCartographyConfigKey } from "./config";
import {
  stressCartographyRuntimeKey,
  type StressAnchor,
  type StressCartographyRuntime,
} from "./state";

function medianEdgeLength(topology: TopologyState): number {
  const lengths = topology.edges.map((edge) => edge.baseRestLength).sort((a, b) => a - b);
  return lengths.length > 0 ? lengths[Math.floor(lengths.length / 2)]! : 1;
}

/** Spreads anchors over the screen, keeping them apart and off the edges. */
export function placeAnchors(
  width: number,
  height: number,
  count: number,
  random: () => number,
): StressAnchor[] {
  const anchors: StressAnchor[] = [];
  for (let index = 0; index < Math.max(1, Math.round(count)); index += 1) {
    let best: StressAnchor | null = null;
    let bestDistance = -1;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const candidate = {
        homeX: width * (0.12 + 0.76 * random()),
        homeY: height * (0.15 + 0.7 * random()),
        phase: random() * Math.PI * 2,
      };
      let nearest = Infinity;
      for (const anchor of anchors) {
        nearest = Math.min(
          nearest,
          Math.hypot(anchor.homeX - candidate.homeX, (anchor.homeY - candidate.homeY) * 1.4),
        );
      }
      if (nearest > bestDistance) {
        bestDistance = nearest;
        best = candidate;
      }
    }
    anchors.push(best!);
  }
  return anchors;
}

export function createStressCartographyRuntime(
  topology: TopologyState,
  viewport: Viewport,
  config: FoldedLatticeConfig,
): StressCartographyRuntime {
  const cartography = config.modules.require(stressCartographyConfigKey);
  const random = createRandom(config.topology.randomSeed ^ 0x2545f491);
  const edges = topology.edges.length;
  return {
    width: viewport.width,
    height: viewport.height,
    spacing: medianEdgeLength(topology),
    anchors: placeAnchors(viewport.width, viewport.height, cartography.anchors.count, random),
    load: null,
    loadSerial: 0,
    paths: [],
    flux: new Float32Array(edges),
    arrive: new Float32Array(edges).fill(Infinity),
    live: new Float32Array(edges),
    memory: new Float32Array(edges),
    elapsed: 0,
    nextLoadAt: cartography.loads.firstDelay,
    random,
    pointerWasDown: false,
    memoryVersion: 0,
    loads: 0,
    pointerLoads: 0,
  };
}

/** The shared Delaunay lattice, plus a fresh cartography runtime sized to it. */
export const stressLatticeBuilder: TopologyBuilder = {
  build(viewport, config) {
    const built = delaunayTopologyBuilder.build(viewport, config);
    return {
      topology: built.topology,
      initializeResources(resources) {
        built.initializeResources?.(resources);
        resources.set(
          stressCartographyRuntimeKey,
          createStressCartographyRuntime(built.topology, viewport, config),
        );
      },
    };
  },
};
