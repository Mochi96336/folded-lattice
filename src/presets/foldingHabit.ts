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
  foldingHabitConfigKey,
  type FoldingHabitConfig,
} from "../features/foldingHabit/config";
import { foldSystem } from "../features/foldingHabit/foldSystem";
import { sheetTopologyBuilder } from "../features/foldingHabit/sheet";
import { createSheetRenderer } from "../features/foldingHabit/sheetRenderer";

function createConfig(): FoldedLatticeConfig {
  const config: FoldedLatticeConfig = {
    topology: {
      // The shared mesh is just the sheet's four corners.
      nodeCount: 4,
      minimumDistanceRatio: 0,
      marginRatio: 0,
      pinBoundary: true,
      randomSeed: 61803,
    },
    // The sheet folds rigidly along straight lines; no springs run.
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
      // The pointer folds the sheet by dragging; strength is unused.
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
    // Unused: the renderer draws the sheet, its creases and the flap.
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
    folds: {
      angleStepDegrees: 22.5,
      minimumFlap: 0.012,
      maximumFlap: 0.05,
      maximumPointerFlap: 0.35,
      habit: 0.65,
      meanInterval: 14,
      firstDelay: 1.2,
      liftSeconds: 2.2,
      holdSeconds: 3.5,
      releaseSeconds: 2.4,
      maximumAngleDegrees: 172,
      timeScale: 1,
    },
    memory: {
      lifetimeSeconds: 420,
      maximumCreases: 48,
      newStrength: 0.55,
      refoldStrength: 0.3,
    },
    palette: {
      front: "#1f2c4c",
      back: "#c4bdac",
      under: "#111a2e",
      creaseLight: "#b9c6de",
      creaseShadow: "#05070c",
      light: { x: -0.4, y: -0.6, z: 0.69 },
      facetContrast: 0.14,
      creaseOpacity: 1,
      grainOpacity: 0.08,
      vignette: 0.4,
      shadowOpacity: 0.45,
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
    lifetimeSeconds: habit.memory.lifetimeSeconds,
    timeScale: habit.folds.timeScale,
  };

  return [
    createScaledNumberBinding("memoryStrength", 100, (scale) => {
      // Memory strength is how long the paper keeps its creases.
      habit.memory.lifetimeSeconds = Math.max(1, defaults.lifetimeSeconds * scale);
      config.memory.enabled = scale > 0;
    }),
    createScaledNumberBinding("motionSpeed", 100, (scale) => {
      habit.folds.timeScale = defaults.timeScale * scale;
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
    renderer: createSheetRenderer(canvas),
  };
}

export const foldingHabitPreset: PresetDefinition = {
  id: "folding-habit",
  aliases: ["habit", "folding-habit", "origami"],
  displayName: "Folding Habit",
  description:
    "A sheet of indigo origami paper folds over one corner or edge at a time, shows its pale back and opens again; every fold leaves its crease, and new folds start from the old ones, so the paper draws its own crease pattern.",
  createConfig,
  createRenderer,
  topologyBuilder: sheetTopologyBuilder,
  createPropertyBindings,
  simulationSystems: [foldSystem],
  frameSystems: [pointerSmoothingSystem],
};
