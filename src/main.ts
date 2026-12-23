import "./style.css";
import { DEFAULT_CONFIG, type OceanConfig } from "./ocean/config";
import { OceanCompute } from "./ocean/gpuCompute";
import {
  prepareSwellModes,
  sampleSwellAtPoint,
  type PreparedSwellModes,
  type SwellSample,
} from "./ocean/swellProbe";
import { FoilSpray } from "./renderer/foilSpray";
import {
  calculateFoilTelemetry,
  DEFAULT_FOIL_PHYSICS,
  GRAVITY,
  stepFoilSpeed,
  type FoilTelemetry,
} from "./physics/foilPhysics";
import { OceanRenderer } from "./renderer/OceanRenderer";
import {
  bindFoilPhysicsControls,
  bindControls,
  setDomainReadout,
  setFoilTelemetry,
  setProbeReadout,
  setRiderSpeedometerPosition,
  setSimulationTime,
  setStatus,
} from "./ui/controls";
import { cameraMatrix, projectPointToScreen } from "./renderer/math";

function getCanvas(): HTMLCanvasElement {
  const element = document.querySelector("#ocean-canvas");
  if (!(element instanceof HTMLCanvasElement)) throw new Error("Missing ocean canvas.");
  return element;
}

function getSprayCanvas(): HTMLCanvasElement {
  const element = document.querySelector("#spray-canvas");
  if (!(element instanceof HTMLCanvasElement)) throw new Error("Missing foil spray canvas.");
  return element;
}

const canvas = getCanvas();
const spray = new FoilSpray(getSprayCanvas());

const initialConfig: OceanConfig = { ...DEFAULT_CONFIG };
let settings = initialConfig;
const PROBE_FORWARD_DISTANCE = 1;
const RIDER_VISUAL_OFFSET = 5;
const cameraPosition = { x: 0, z: 2.5 };
// The FFT evolves with +omega*t, so waves travel opposite the spectrum's k direction.
const waveTravelHeadingRadians = ((DEFAULT_CONFIG.directionDeg + 180) * Math.PI) / 180;
const INITIAL_CROSS_SWELL_ANGLE = Math.PI / 4;
const initialHeadingRadians = waveTravelHeadingRadians + INITIAL_CROSS_SWELL_ANGLE;
const headingXZ = {
  x: Math.sin(initialHeadingRadians),
  z: -Math.cos(initialHeadingRadians),
};
const probePosition = {
  x: cameraPosition.x + headingXZ.x * PROBE_FORWARD_DISTANCE,
  z: cameraPosition.z + headingXZ.z * PROBE_FORWARD_DISTANCE,
};
const riderVisualPosition = { x: 0, z: 0 };
const FOIL_START_SPEED = (GRAVITY * DEFAULT_CONFIG.peakPeriod) / (2 * Math.PI);
const STEERING_RATE = Math.PI / 4;
const PUMP_DELTA_V = 1;
const PHYSICS_STEP = 1 / 60;
let headingRadians = INITIAL_CROSS_SWELL_ANGLE;
let riderSpeed = FOIL_START_SPEED;
let physicsAccumulator = 0;
let foilPhysics = { ...DEFAULT_FOIL_PHYSICS };
let foilTelemetry: FoilTelemetry = calculateFoilTelemetry(
  FOIL_START_SPEED,
  0,
  DEFAULT_FOIL_PHYSICS,
);
let cameraHeight = DEFAULT_CONFIG.cameraHeight;
let cameraHeightInitialized = false;
let probeModes: PreparedSwellModes = { modes: [], amplitudeScale: 1 };
let probeSample: SwellSample = { eta: 0, dEtaDx: 0, dEtaDz: 0 };
let riderVisualSample: SwellSample = { eta: 0, dEtaDx: 0, dEtaDz: 0 };
const steeringKeys = new Set<string>();
const LEFT_STEERING_KEYS = new Set(["KeyA", "ArrowLeft"]);
const RIGHT_STEERING_KEYS = new Set(["KeyD", "ArrowRight"]);
let playing = true;
let simulationTime = 0;
let lastFrameTime = 0;
let lastHudUpdate = 0;
let animationFrame = 0;
let rebuildToken = 0;
let computeDirty = true;
let device: GPUDevice | undefined;
let context: GPUCanvasContext | undefined;
let compute: OceanCompute | undefined;
let renderer: OceanRenderer | undefined;

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest("input, select, textarea, button, [contenteditable='true']") !== null
  );
}

function bindRiderControls(): void {
  window.addEventListener("keydown", (event) => {
    if (isInteractiveTarget(event.target)) return;
    if (LEFT_STEERING_KEYS.has(event.code) || RIGHT_STEERING_KEYS.has(event.code)) {
      event.preventDefault();
      steeringKeys.add(event.code);
      return;
    }
    if (event.code === "Space") {
      event.preventDefault();
      if (!event.repeat) riderSpeed += PUMP_DELTA_V;
    }
  });
  window.addEventListener("keyup", (event) => steeringKeys.delete(event.code));
  window.addEventListener("blur", () => steeringKeys.clear());
}

function updateHeading(delta: number): void {
  const steering =
    Number(steeringKeys.has("KeyD") || steeringKeys.has("ArrowRight")) -
    Number(steeringKeys.has("KeyA") || steeringKeys.has("ArrowLeft"));
  if (steering === 0) return;
  headingRadians += steering * STEERING_RATE * delta;
  headingRadians = Math.atan2(Math.sin(headingRadians), Math.cos(headingRadians));
  const absoluteHeading = waveTravelHeadingRadians + headingRadians;
  headingXZ.x = Math.sin(absoluteHeading);
  headingXZ.z = -Math.cos(absoluteHeading);
}

function updateProbePosition(): void {
  probePosition.x = cameraPosition.x + headingXZ.x * PROBE_FORWARD_DISTANCE;
  probePosition.z = cameraPosition.z + headingXZ.z * PROBE_FORWARD_DISTANCE;
}

function updateRiderVisualPosition(time: number): void {
  riderVisualPosition.x = probePosition.x + headingXZ.x * RIDER_VISUAL_OFFSET;
  riderVisualPosition.z = probePosition.z + headingXZ.z * RIDER_VISUAL_OFFSET;
  riderVisualSample = sampleSwellAtPoint(
    probeModes.modes,
    riderVisualPosition.x,
    riderVisualPosition.z,
    time,
    0,
    probeModes.amplitudeScale,
    riderVisualSample,
  );
}

function updateRiderSpeedometerPosition(bounds: DOMRect): Float32Array | null {
  if (bounds.width === 0 || bounds.height === 0) {
    setRiderSpeedometerPosition(null);
    return null;
  }
  const camera = cameraMatrix(
    bounds.width / bounds.height,
    cameraHeight,
    settings.pitchDeg,
    cameraPosition,
    headingXZ,
  );
  const screenPoint = projectPointToScreen(
    camera.viewProjection,
    [riderVisualPosition.x, riderVisualSample.eta, riderVisualPosition.z],
    bounds.width,
    bounds.height,
  );
  const maximumTop = bounds.bottom - 84;
  setRiderSpeedometerPosition(
    screenPoint
      ? {
          x: bounds.left + screenPoint.x,
          y: Math.min(bounds.top + screenPoint.y + 120, maximumTop),
        }
      : null,
  );
  return camera.viewProjection;
}

function advanceRider(delta: number, time: number): void {
  updateHeading(delta);
  updateProbePosition();
  sampleSwellAtPoint(
    probeModes.modes,
    probePosition.x,
    probePosition.z,
    time,
    0,
    probeModes.amplitudeScale,
    probeSample,
  );
  const slope = probeSample.dEtaDx * headingXZ.x + probeSample.dEtaDz * headingXZ.z;
  const result = stepFoilSpeed(riderSpeed, slope, delta, foilPhysics);
  riderSpeed = result.speed;
  cameraPosition.x += headingXZ.x * riderSpeed * delta;
  cameraPosition.z += headingXZ.z * riderSpeed * delta;
  foilTelemetry = result.telemetry;
}

function updateProbeModes(source: OceanCompute, config: OceanConfig): void {
  probeModes = prepareSwellModes(
    source.dominantModes,
    source.realizedVariance,
    config.probeModeCount,
    config.probeNormalization,
  );
}

function isSpectrumChange(a: OceanConfig, b: OceanConfig): boolean {
  return (
    a.resolution !== b.resolution ||
    a.tileSize !== b.tileSize ||
    a.seed !== b.seed ||
    a.significantHeight !== b.significantHeight ||
    a.peakPeriod !== b.peakPeriod ||
    a.gamma !== b.gamma ||
    a.directionDeg !== b.directionDeg ||
    a.spreadDeg !== b.spreadDeg
  );
}

function resizeCanvas(): void {
  if (!context || !renderer) return;
  const bounds = canvas.getBoundingClientRect();
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  const width = Math.max(1, Math.round(bounds.width * pixelRatio));
  const height = Math.max(1, Math.round(bounds.height * pixelRatio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    renderer.resize(width, height);
  }
  spray.resize(width, height);
}

function reportError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  setStatus(`WebGPU ocean could not start: ${message}`, "error");
  console.error(error);
}

function handleSettingsChanged(next: OceanConfig, resolutionChanged: boolean): void {
  const previous = settings;
  const spectrumChanged = isSpectrumChange(previous, next);
  const probeSelectionChanged =
    previous.probeModeCount !== next.probeModeCount ||
    previous.probeNormalization !== next.probeNormalization;
  settings = next;
  setDomainReadout(next);

  const activeDevice = device;
  const activeContext = context;
  const activeCompute = compute;
  const activeRenderer = renderer;
  if (!activeDevice || !activeContext || !activeCompute || !activeRenderer) return;

  if (resolutionChanged) {
    const token = ++rebuildToken;
    void (async () => {
      let nextCompute: OceanCompute | undefined;
      let nextRenderer: OceanRenderer | undefined;
      try {
        nextCompute = await OceanCompute.create(activeDevice, next);
        nextRenderer = await OceanRenderer.create(
          activeDevice,
          canvas,
          activeContext,
          navigator.gpu.getPreferredCanvasFormat(),
          nextCompute,
          settings,
        );
        if (token !== rebuildToken) {
          nextRenderer.destroy();
          nextCompute.destroy();
          return;
        }

        if (isSpectrumChange(next, settings)) nextCompute.updateConfig(settings);
        else nextCompute.setConfig(settings);
        const previousCompute = compute;
        const previousRenderer = renderer;
        if (!previousCompute || !previousRenderer) {
          nextRenderer.destroy();
          nextCompute.destroy();
          return;
        }
        compute = nextCompute;
        renderer = nextRenderer;
        updateProbeModes(nextCompute, settings);
        computeDirty = true;
        resizeCanvas();
        previousRenderer.destroy();
        previousCompute.destroy();
        nextCompute = undefined;
        nextRenderer = undefined;
      } catch (error) {
        nextRenderer?.destroy();
        nextCompute?.destroy();
        if (token === rebuildToken) reportError(error);
      }
    })();
    return;
  }

  if (activeCompute.resolution === next.resolution) {
    if (spectrumChanged) {
      activeCompute.updateConfig(next);
      computeDirty = true;
    } else {
      activeCompute.setConfig(next);
      if (previous.chop !== next.chop) computeDirty = true;
    }
  }
  if (spectrumChanged || probeSelectionChanged) updateProbeModes(activeCompute, next);
}

function renderFrame(timestamp: number): void {
  if (!device || !compute || !renderer) return;
  if (lastFrameTime === 0) lastFrameTime = timestamp;
  const delta = Math.min((timestamp - lastFrameTime) / 1000, 0.1);
  lastFrameTime = timestamp;
  const simulationDelta = playing ? delta * settings.timeScale : 0;
  simulationTime += simulationDelta;
  physicsAccumulator += simulationDelta;
  while (physicsAccumulator >= PHYSICS_STEP) {
    physicsAccumulator -= PHYSICS_STEP;
    const stepTime = simulationTime - physicsAccumulator;
    advanceRider(PHYSICS_STEP, stepTime);
  }
  updateProbePosition();
  probeSample = sampleSwellAtPoint(
    probeModes.modes,
    probePosition.x,
    probePosition.z,
    simulationTime,
    0,
    probeModes.amplitudeScale,
    probeSample,
  );
  updateRiderVisualPosition(simulationTime);
  const slope = probeSample.dEtaDx * headingXZ.x + probeSample.dEtaDz * headingXZ.z;
  foilTelemetry = calculateFoilTelemetry(riderSpeed, slope, foilPhysics);
  if (settings.followSwellHeight) {
    const smoothing = settings.cameraHeightSmoothing;
    const blend = smoothing <= 0 ? 1 : 1 - Math.exp(-delta / smoothing);
    const targetHeight = probeSample.eta + 2;
    if (cameraHeightInitialized) {
      cameraHeight += (targetHeight - cameraHeight) * blend;
    } else {
      cameraHeight = targetHeight;
      cameraHeightInitialized = true;
    }
  } else {
    cameraHeight = settings.cameraHeight;
    cameraHeightInitialized = true;
  }
  const viewportBounds = canvas.getBoundingClientRect();
  const viewProjection = updateRiderSpeedometerPosition(viewportBounds);

  resizeCanvas();
  const encoder = device.createCommandEncoder({ label: "Ocean frame" });
  if (playing || computeDirty) {
    compute.encode(encoder, simulationTime, settings.chop);
    computeDirty = false;
  }
  renderer.encode(
    encoder,
    settings,
    simulationTime,
    cameraPosition,
    headingXZ,
    cameraHeight,
    probePosition,
    riderVisualPosition,
    riderVisualSample.eta,
    riderVisualSample.dEtaDx,
    riderVisualSample.dEtaDz,
  );
  device.queue.submit([encoder.finish()]);
  if (viewProjection && viewportBounds.width > 0 && viewportBounds.height > 0) {
    spray.render({
      deltaSeconds: simulationDelta,
      speedMetersPerSecond: riderSpeed,
      origin: [riderVisualPosition.x, riderVisualSample.eta, riderVisualPosition.z],
      heading: headingXZ,
      slopeX: riderVisualSample.dEtaDx,
      slopeZ: riderVisualSample.dEtaDz,
      viewProjection,
      viewportWidth: viewportBounds.width,
      viewportHeight: viewportBounds.height,
    });
  }

  if (timestamp - lastHudUpdate > 100) {
    setSimulationTime(simulationTime);
    setProbeReadout(settings.probeModeCount, probeSample, cameraHeight);
    setFoilTelemetry(riderSpeed, (headingRadians * 180) / Math.PI, foilTelemetry);
    lastHudUpdate = timestamp;
  }
  animationFrame = window.requestAnimationFrame(renderFrame);
}

async function start(): Promise<void> {
  if (!navigator.gpu) {
    setStatus(
      "WebGPU is unavailable in this browser. Try a current Chrome or Edge build with WebGPU enabled, and open this app on localhost or HTTPS.",
      "error",
    );
    return;
  }

  setStatus("Requesting WebGPU adapter…", "loading");
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) {
    setStatus(
      "No WebGPU adapter was found. Check browser GPU support and hardware acceleration.",
      "error",
    );
    return;
  }

  device = await adapter.requestDevice();
  const canvasContext = canvas.getContext("webgpu");
  if (!canvasContext) {
    setStatus("This browser could not create a WebGPU canvas context.", "error");
    return;
  }
  context = canvasContext;

  const format = navigator.gpu.getPreferredCanvasFormat();
  canvasContext.configure({ device, format, alphaMode: "opaque" });
  compute = await OceanCompute.create(device, settings);
  updateProbeModes(compute, settings);
  renderer = await OceanRenderer.create(device, canvas, canvasContext, format, compute, settings);
  resizeCanvas();
  setDomainReadout(settings);
  setStatus("WebGPU ready", "ready");

  bindControls(settings, handleSettingsChanged, (nextPlaying) => {
    playing = nextPlaying;
  });
  bindFoilPhysicsControls(foilPhysics, (next) => {
    foilPhysics = next;
  });
  bindRiderControls();
  new ResizeObserver(resizeCanvas).observe(canvas);

  device.lost.then((info) => {
    window.cancelAnimationFrame(animationFrame);
    setStatus(`WebGPU device lost: ${info.message || info.reason}`, "error");
  });
  device.addEventListener("uncapturederror", (event) => reportError(event.error));
  animationFrame = window.requestAnimationFrame(renderFrame);
}

void start().catch(reportError);
