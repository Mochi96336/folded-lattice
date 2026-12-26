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
import { createCanvasHabitRenderer } from "../features/foldingHabit/canvasHabitRenderer";
import {
  foldingHabitConfigKey,
  type FoldingHabitConfig,
} from "../features/foldingHabit/config";
import { foldMediumSystem } from "../features/foldingHabit/foldMedium";
import { miuraTopologyBuilder } from "../features/foldingHabit/miura";
import { createWebglHabitRenderer } from "../features/foldingHabit/webglHabitRenderer";

function createConfig(): FoldedLatticeConfig {
  const config: FoldedLatticeConfig = {
    topology: {
      // Vertices of the Miura grid across the screen; the pattern is
      // regular, so this only sets the pleat size.
      nodeCount: 1350,
      minimumDistanceRatio: 0,
      marginRatio: 0,
      pinBoundary: true,
      randomSeed: 61803,
    },
    // The sheet is folded kinematically by the medium; no springs run.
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
      // Pointer strength is a plain multiplier for the medium's pointer.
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
    // Unused: reveal is the light on the facets, computed by the renderer.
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
        background: "#141a29",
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

  const habit: FoldingHabitConfig = {
    miura: {
      sectorAngleDegrees: 63,
      rowAspect: 1.18,
      maximumFoldDegrees: 68,
      restingFoldDegrees: 4,
      overscanCells: 6,
    },
    medium: {
      timeScale: 1,
      excitationA: 0.78,
      excitationB: 0.12,
      epsilon: 0.025,
      diffusionAlong: 22,
      diffusionAcross: 9,
      terrainVariation: 0.22,
      terrainScale: 8,
      terrainDrift: 0.0045,
      meanEventInterval: 15,
      activityBudget: 0.12,
      inhibition: 0.25,
      memoryGain: 0.09,
      memoryDecay: 0.0028,
      memoryThresholdDrop: 0.05,
      touchThresholdDrop: 0.05,
      touchGain: 0.9,
      touchDecay: 0.012,
      pointerRadiusCells: 3.2,
      pointerStimulus: 1,
    },
    motion: {
      contraction: 0.6,
      lightSweepSeconds: 80,
      lightElevationDegrees: 30,
      lightAzimuthDegrees: -115,
      lightSwingDegrees: 50,
      seededPaths: 3,
      seededMemory: 0.62,
    },
    palette: {
      paper: "#182031",
      paperLit: "#d2dbea",
      paperShadow: "#04060b",
      crease: "#c9d2df",
      foldFront: "#d8c39a",
      light: { x: -0.3, y: -0.64, z: 0.71 },
      reliefGain: 1.35,
      grainOpacity: 0.06,
      creaseOpacity: 0.32,
      valleyShade: 0.35,
      frontWarmth: 0.42,
      vignette: 0.3,
    },
  };
  config.modules.set(foldingHabitConfigKey, habit);
  return config;
}

function createPropertyBindings(
  config: FoldedLatticeConfig,
): PropertyBinding[] {
  const habit = config.modules.require(foldingHabitConfigKey);
  const defaults = {
    nodeCount: config.topology.nodeCount,
    memoryGain: habit.medium.memoryGain,
    memoryThresholdDrop: habit.medium.memoryThresholdDrop,
    timeScale: habit.medium.timeScale,
    pointerStrength: config.fields.pointer.strength,
  };

  return [
    createScaledNumberBinding("nodeCount", 100, (scale, context) => {
      config.topology.nodeCount = Math.round(defaults.nodeCount * scale);
      context.scheduleTopologyRebuild();
    }),
    createScaledNumberBinding("memoryStrength", 100, (scale) => {
      // Memory strength is how strongly the paper keeps its habits.
      habit.medium.memoryGain = defaults.memoryGain * scale;
      habit.medium.memoryThresholdDrop = defaults.memoryThresholdDrop * scale;
      config.memory.enabled = scale > 0;
    }),
    createScaledNumberBinding("motionSpeed", 100, (scale) => {
      habit.medium.timeScale = defaults.timeScale * scale;
    }),
    createBooleanBinding("mouseInteraction", (enabled) => {
      config.fields.pointer.enabled = enabled;
    }),
    createScaledNumberBinding("mouseStrength", 100, (scale) => {
      config.fields.pointer.strength = defaults.pointerStrength * scale;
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
  try {
    return {
      canvas,
      renderer: createWebglHabitRenderer(canvas),
    };
  } catch (error) {
    console.error(
      "WebGL folding-habit renderer unavailable, falling back:",
      error,
    );

    const replacement = canvas.cloneNode(false) as HTMLCanvasElement;
    canvas.replaceWith(replacement);

    return {
      canvas: replacement,
      renderer: createCanvasHabitRenderer(replacement),
    };
  }
}

export const foldingHabitPreset: PresetDefinition = {
  id: "folding-habit",
  aliases: ["habit", "folding-habit", "miura"],
  displayName: "Folding Habit",
  description:
    "A Miura-ori sheet of indigo paper folds in slow waves; every fold leaves a crease, and the paper learns to fold where it has folded before.",
  createConfig,
  createRenderer,
  topologyBuilder: miuraTopologyBuilder,
  createPropertyBindings,
  simulationSystems: [foldMediumSystem],
  frameSystems: [pointerSmoothingSystem],
};
