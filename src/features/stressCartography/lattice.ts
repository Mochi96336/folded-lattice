import type { FoldedLatticeConfig } from "../../core/config";
import type { TopologyBuilder } from "../../core/contracts";
import { createRandom } from "../../core/math";
import type { TopologyState } from "../../core/state";
import { delaunayTopologyBuilder } from "../../core/topology/buildTopology";
import type { Viewport } from "../../core/types";
import { stressCartographyConfigKey } from "./config";
import { prewarmMemory } from "./loadSystem";
import {
  stressCartographyRuntimeKey,
  type StressAnchor,
  type StressCartographyRuntime,
  type StressHotspot,
} from "./state";

function medianEdgeLength(topology: TopologyState): number {
  const lengths = topology.edges.map((edge) => edge.baseRestLength).sort((a, b) => a - b);
  return lengths.length > 0 ? lengths[Math.floor(lengths.length / 2)]! : 1;
}

const THIRDS: ReadonlyArray<[number, number]> = [
  [1 / 3, 1 / 3],
  [2 / 3, 1 / 3],
  [2 / 3, 2 / 3],
  [1 / 3, 2 / 3],
];

/**
 * Places the anchors. The first, most important one sits near one of the
 * screen's thirds; the rest spread out, each mattering less than the last,
 * so the map grows one main trunk system and quieter side ones.
 */
export function placeAnchors(
  width: number,
  height: number,
  count: number,
  random: () => number,
  falloff = 0.6,
): StressAnchor[] {
  const anchors: StressAnchor[] = [];
  const total = Math.max(1, Math.round(count));
  const [tx, ty] = THIRDS[Math.floor(random() * THIRDS.length)]!;
  anchors.push({
    homeX: width * (tx + (random() - 0.5) * 0.08),
    homeY: height * (ty + (random() - 0.5) * 0.08),
    phase: random() * Math.PI * 2,
    weight: 1,
  });
  for (let index = 1; index < total; index += 1) {
    let best: StressAnchor | null = null;
    let bestDistance = -1;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const candidate = {
        homeX: width * (0.12 + 0.76 * random()),
        homeY: height * (0.15 + 0.7 * random()),
        phase: random() * Math.PI * 2,
        weight: Math.pow(falloff, index),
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

/**
 * Places where loads tend to land. The main one sits across the screen
 * from the main anchor, so its force crosses the picture in one readable
 * direction; the others are smaller and set apart.
 */
export function placeHotspots(
  width: number,
  height: number,
  anchors: readonly StressAnchor[],
  count: number,
  random: () => number,
): StressHotspot[] {
  const hotspots: StressHotspot[] = [];
  const total = Math.max(0, Math.round(count));
  if (total === 0 || anchors.length === 0) return hotspots;
  const main = anchors[0]!;
  const clampX = (x: number) => Math.min(width * 0.9, Math.max(width * 0.1, x));
  const clampY = (y: number) => Math.min(height * 0.88, Math.max(height * 0.12, y));
  hotspots.push({
    x: clampX(width - main.homeX + (random() - 0.5) * width * 0.12),
    y: clampY(height - main.homeY + (random() - 0.5) * height * 0.12),
    weight: 1,
  });
  const diagonal = Math.hypot(width, height);
  for (let index = 1; index < total; index += 1) {
    let best: StressHotspot | null = null;
    let bestScore = -Infinity;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const x = width * (0.1 + 0.8 * random());
      const y = height * (0.12 + 0.76 * random());
      let nearest = Infinity;
      for (const hotspot of hotspots) nearest = Math.min(nearest, Math.hypot(hotspot.x - x, hotspot.y - y));
      const fromMain = Math.hypot(main.homeX - x, main.homeY - y) / diagonal;
      const score = nearest / diagonal + (fromMain > 0.2 ? 0 : -1);
      if (score > bestScore) {
        bestScore = score;
        best = { x, y, weight: Math.pow(0.6, index) };
      }
    }
    hotspots.push(best!);
  }
  return hotspots;
}

export function createStressCartographyRuntime(
  topology: TopologyState,
  viewport: Viewport,
  config: FoldedLatticeConfig,
): StressCartographyRuntime {
  const cartography = config.modules.require(stressCartographyConfigKey);
  const random = createRandom(config.topology.randomSeed ^ 0x2545f491);
  const edges = topology.edges.length;
  const anchors = placeAnchors(
    viewport.width,
    viewport.height,
    cartography.anchors.count,
    random,
    cartography.anchors.importanceFalloff,
  );
  return {
    width: viewport.width,
    height: viewport.height,
    spacing: medianEdgeLength(topology),
    anchors,
    hotspots: placeHotspots(viewport.width, viewport.height, anchors, cartography.loads.hotspots, random),
    load: null,
    loadSerial: 0,
    paths: [],
    flux: new Float32Array(edges),
    arrive: new Float32Array(edges).fill(Infinity),
    live: new Float32Array(edges),
    memory: new Float32Array(edges),
    trace: new Float32Array(edges),
    recall: new Float32Array(edges),
    keep: new Uint8Array(edges),
    traceActive: false,
    elapsed: 0,
    nextLoadAt: cartography.loads.firstDelay,
    random,
    pointerWasDown: false,
    liveActive: false,
    pendingDecay: 0,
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
        const runtime = createStressCartographyRuntime(built.topology, viewport, config);
        prewarmMemory(built.topology, runtime, config.modules.require(stressCartographyConfigKey));
        resources.set(stressCartographyRuntimeKey, runtime);
      },
    };
  },
};
