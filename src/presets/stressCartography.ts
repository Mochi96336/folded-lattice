import type { FoldedLatticeConfig } from "../core/config";
import type { PresetDefinition, PresetRendererResult } from "../core/contracts";
import { ModuleConfigStore } from "../core/moduleConfig";
import { pointerSmoothingSystem } from "../core/fields/mouseField";
import {
  createBooleanBinding,
  createQualityBinding,
  createScaledNumberBinding,
  createTargetFpsBinding,
} from "../core/propertyBindings";
import type { PropertyBinding } from "../core/propertyBindings";
import {
  stressCartographyConfigKey,
  type StressCartographyConfig,
} from "../features/stressCartography/config";
import { stressLatticeBuilder } from "../features/stressCartography/lattice";
import { loadSystem } from "../features/stressCartography/loadSystem";
import { createStressRenderer } from "../features/stressCartography/stressRenderer";

function createConfig(): FoldedLatticeConfig {
  const config: FoldedLatticeConfig = {
    topology: {
      // A fine Delaunay lattice: force paths follow its edges, so it has to
      // be dense enough for a path to read as a line, not a staircase.
      nodeCount: 3400,
      minimumDistanceRatio: 0.015,
      marginRatio: 0,
      pinBoundary: false,
      randomSeed: 31337,
      // The lattice runs past every screen edge: no frame, no border.
      overscanRatio: 0.04,
    },
    // The lattice does not move; force is routed through it, not simulated.
    physics: {
      springStrength: 0,
      planarSpringStrength: 0,
      verticalSpringStrength: 0,
      damping: 0,
      restPoseStrength: 0,
      maximumDepthRatio: 0,
      maximumVelocity: 0,
      solverIterations: 0,
    },
    fields: {
      pressure: {
        count: 0,
        minimumRadiusRatio: 0.1,
        maximumRadiusRatio: 0.2,
        minimumStrength: 0,
        maximumStrength: 0,
        minimumSpeed: 1,
        maximumSpeed: 2,
        wanderStrength: 0,
      },
      ambient: { strength: 0, scale: 0.002, speed: 0.03 },
      // A press is a load; strength is unused.
      pointer: {
        enabled: true,
        radiusRatio: 0.12,
        strength: 1,
        dragStrength: 0,
        influenceAttack: 4,
        influenceRelease: 1.1,
      },
    },
    memory: {
      enabled: true,
      edgeAccumulationRate: 0,
      edgeDecayRate: 0,
      edgeRestLengthInfluence: 0,
      triangleAccumulationRate: 0,
      triangleDecayRate: 0,
      maximumMemory: 1,
    },
    // Unused: the renderer draws the lattice, the map and the force.
    reveal: {
      edgeBaseVisibility: 0,
      edgeTensionThreshold: 1,
      edgeTensionGain: 0,
      edgeMemoryGain: 0,
      triangleFoldThreshold: 1,
      triangleFoldGain: 0,
      triangleMemoryGain: 0,
      revealAttack: 1,
      revealRelease: 1,
      maximumVisibleEdgeRatio: 0,
      maximumVisibleTriangleRatio: 0,
      patchScale: 1,
      patchDriftSpeed: 0,
      patchTrace: 0,
    },
    render: {
      edgeMinimumWidth: 0,
      edgeMaximumWidth: 0,
      edgeOpacity: 0,
      triangleOpacity: 1,
      highlightOpacity: 0,
      depthProjection: 0,
      lightDirection: { x: -0.3, y: -0.64, z: 0.71 },
      atmosphere: {
        fieldGlowOpacity: 0,
        fieldGlowScale: 1,
        vignetteStrength: 0.3,
        centerLift: 0,
        nodeGlintOpacity: 0,
      },
      colors: {
        background: "#0a0d11",
        edge: "#000000",
        edgeHighlight: "#000000",
        trianglePositive: "#000000",
        triangleNegative: "#000000",
        glow: "#000000",
      },
    },
    performance: {
      targetFps: 60,
      fixedSimulationFps: 60,
      maximumSubSteps: 3,
      maximumDevicePixelRatio: 2,
    },
    modules: new ModuleConfigStore(),
  };

  const cartography: StressCartographyConfig = {
    loads: {
      meanInterval: 18,
      firstDelay: 0.8,
      riseSeconds: 1.2,
      holdSeconds: 5,
      fallSeconds: 3.5,
      growSpeedRatio: 0.32,
      seeds: 10,
      spreadDegrees: 70,
      merge: 0.55,
      habit: 0.8,
      minimumReachRatio: 0.18,
      maximumReachRatio: 0.42,
      hotspots: 0,
      hotspotSpreadRatio: 0.06,
      wanderChance: 0.12,
      timeScale: 1,
    },
    anchors: {
      count: 5,
      importanceFalloff: 0.9,
      driftRatio: 0.03,
      driftPeriodSeconds: 600,
    },
    memory: {
      halfLifeSeconds: 600,
      gain: 0.012,
      prewarmLoads: 4,
      traceHalfLifeSeconds: 20,
      traceOpacity: 0.4,
    },
    palette: {
      background: "#0a0d11",
      lattice: "#7d8ea3",
      latticeOpacity: 0.04,
      memory: "#7fa3c2",
      memoryOpacity: 0.62,
      memoryWidth: 2.4,
      live: "#ff9a52",
      liveHot: "#ffecd2",
      liveWidth: 2.6,
      anchor: "#9db4cc",
      anchorOpacity: 0.45,
      vignette: 0.35,
    },
  };
  config.modules.set(stressCartographyConfigKey, cartography);
  return config;
}

function createPropertyBindings(
  config: FoldedLatticeConfig,
): PropertyBinding[] {
  const cartography = config.modules.require(stressCartographyConfigKey);
  const defaults = {
    nodeCount: config.topology.nodeCount,
    halfLifeSeconds: cartography.memory.halfLifeSeconds,
    timeScale: cartography.loads.timeScale,
  };

  return [
    createScaledNumberBinding("nodeCount", 100, (scale, context) => {
      config.topology.nodeCount = Math.max(200, Math.round(defaults.nodeCount * scale));
      context.scheduleTopologyRebuild();
    }),
    createScaledNumberBinding("memoryStrength", 100, (scale) => {
      // Memory strength is how long the lattice keeps the paths it carried.
      cartography.memory.halfLifeSeconds = Math.max(1, defaults.halfLifeSeconds * scale);
      config.memory.enabled = scale > 0;
    }),
    createScaledNumberBinding("motionSpeed", 100, (scale) => {
      cartography.loads.timeScale = defaults.timeScale * scale;
    }),
    createBooleanBinding("mouseInteraction", (enabled) => {
      config.fields.pointer.enabled = enabled;
    }),
    createQualityBinding((maximumDevicePixelRatio, context) => {
      config.performance.maximumDevicePixelRatio = maximumDevicePixelRatio;
      context.refreshRenderer();
    }),
    createTargetFpsBinding((targetFps) => {
      config.performance.targetFps = targetFps;
    }),
  ];
}

function createRenderer(
  canvas: HTMLCanvasElement,
  _config: FoldedLatticeConfig,
): PresetRendererResult {
  return {
    canvas,
    renderer: createStressRenderer(canvas),
  };
}

export const stressCartographyPreset: PresetDefinition = {
  id: "stress-cartography",
  aliases: ["stress", "stress-cartography", "cartography"],
  displayName: "Stress Cartography",
  description:
    "A dark lattice holds a few anchors. A load presses on it, and its force runs to an anchor along a fan of paths that gather into trunks; the fan leaves a short trace, one or two of its paths stiffen and are taken again, so the lattice slowly draws a sparse map of the loads it has carried.",
  createConfig,
  createRenderer,
  topologyBuilder: stressLatticeBuilder,
  createPropertyBindings,
  simulationSystems: [loadSystem],
  frameSystems: [pointerSmoothingSystem],
};
