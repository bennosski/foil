import "./style.css";
import { cameraPitchDeg, DEFAULT_CONFIG, type OceanConfig } from "./ocean/config";
import { OceanCompute } from "./ocean/gpuCompute";
import { OceanAudio } from "./ocean/oceanAudio";
import {
  prepareSwellModes,
  sampleSwellAtPoint,
  type PreparedSwellModes,
  type SwellSample,
} from "./ocean/swellProbe";
import { FoilSpray } from "./renderer/foilSpray";
import {
  calculateFoilTelemetry,
  calculateRollRate,
  calculateYawRate,
  DEFAULT_FOIL_PHYSICS,
  GRAVITY,
  stepFoilSpeed,
  type HorizontalDirection,
  type FoilTelemetry,
} from "./physics/foilPhysics";
import { OceanRenderer } from "./renderer/OceanRenderer";
import {
  bindFoilPhysicsControls,
  bindControls,
  setDomainReadout,
  setFoilTelemetry,
  setRideStats,
  setRiderSampleReadout,
  setSimulationTime,
  setStallMessage,
  setStatus,
  type RideStats,
} from "./ui/controls";
import { cameraFieldOfView, cameraMatrix, firstPersonCameraPosition } from "./renderer/math";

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
const oceanAudio = new OceanAudio();

const initialConfig: OceanConfig = { ...DEFAULT_CONFIG };
let settings = initialConfig;
const RIDER_FORWARD_OFFSET = 6;
const INITIAL_CAMERA_POSITION = { x: 0, z: 2.5 };
const cameraPosition = { ...INITIAL_CAMERA_POSITION };
const waveTravelDirection: HorizontalDirection = { x: 0, z: 1 };
// The FFT evolves with +omega*t, so waves travel opposite the spectrum's k direction.
const waveTravelHeadingRadians = Math.PI;
const INITIAL_CROSS_SWELL_ANGLE = Math.PI / 4;
const initialHeadingRadians = waveTravelHeadingRadians + INITIAL_CROSS_SWELL_ANGLE;
const headingXZ = {
  x: Math.sin(initialHeadingRadians),
  z: -Math.cos(initialHeadingRadians),
};
const STALL_SPEED_METERS_PER_SECOND = 1 / 1.943844;
const STALL_RESTART_DELAY_MS = 1000;
const riderVisualPosition = { x: 0, z: 0 };
const MAX_ROLL = (35 * Math.PI) / 180;
const PUMP_DELTA_V = 0.5;
const PUMP_MAX_SPEED = 12 / 1.943844;
const PHYSICS_STEP = 1 / 60;
let headingRadians = INITIAL_CROSS_SWELL_ANGLE;
let riderRoll = 0;
let riderSpeed = getInitialRiderSpeed();
const rideStats: RideStats = {
  duration: 0,
  distance: 0,
  topSpeed: riderSpeed,
  downwindDistance: 0,
};
let physicsAccumulator = 0;
let foilPhysics = { ...DEFAULT_FOIL_PHYSICS };
let foilTelemetry: FoilTelemetry = calculateFoilTelemetry(
  riderSpeed,
  0,
  foilPhysics,
  headingXZ,
  waveTravelDirection,
);
let cameraHeight = DEFAULT_CONFIG.cameraHeight;
let cameraHeightInitialized = false;
let probeModes: PreparedSwellModes = { modes: [], amplitudeScale: 1 };
let riderVisualSample: SwellSample = { eta: 0, dEtaDx: 0, dEtaDz: 0 };
const steeringKeys = new Set<string>();
const steeringTouches = new Map<number, number>();
const LEFT_STEERING_KEYS = new Set(["KeyA", "ArrowLeft"]);
const RIGHT_STEERING_KEYS = new Set(["KeyD", "ArrowRight"]);
let playing = true;
let stalled = false;
let stallStartedAt = 0;
let stallRestartTimer = 0;
let setPlaybackState: ((playing: boolean) => void) | undefined;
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

function getInitialRiderSpeed(): number {
  return (GRAVITY * settings.peakPeriod) / (2 * Math.PI);
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest("input, select, textarea, button, [contenteditable='true']") !== null
  );
}

function bindRiderControls(): void {
  const touchInput = window.matchMedia("(pointer: coarse)");
  const pumpButton = document.querySelector("#pump-button");
  if (!(pumpButton instanceof HTMLButtonElement)) throw new Error("Missing pump button.");

  const pump = (): void => {
    if (riderSpeed < PUMP_MAX_SPEED) {
      riderSpeed = Math.min(riderSpeed + PUMP_DELTA_V, PUMP_MAX_SPEED);
      rideStats.topSpeed = Math.max(rideStats.topSpeed, riderSpeed);
    }
  };

  window.addEventListener("keydown", (event) => {
    if (event.target instanceof HTMLElement && event.target.closest(".ride-stats summary, #pump-button")) return;
    if (stalled) {
      event.preventDefault();
      if (!event.repeat) restartSimulation();
      return;
    }
    if (isInteractiveTarget(event.target)) return;
    if (event.repeat) return;
    if (LEFT_STEERING_KEYS.has(event.code) || RIGHT_STEERING_KEYS.has(event.code)) {
      event.preventDefault();
      steeringKeys.add(event.code);
      return;
    }
    if (event.code === "Space") {
      event.preventDefault();
      pump();
    }
  });
  window.addEventListener("keyup", (event) => steeringKeys.delete(event.code));
  window.addEventListener("blur", () => {
    steeringKeys.clear();
    steeringTouches.clear();
  });

  const updateTouchDirection = (event: PointerEvent): void => {
    const bounds = canvas.getBoundingClientRect();
    steeringTouches.set(event.pointerId, event.clientX < bounds.left + bounds.width / 2 ? -1 : 1);
  };
  canvas.addEventListener("pointerdown", (event) => {
    if (!touchInput.matches || event.pointerType !== "touch") return;
    if (stalled) {
      restartSimulation();
      return;
    }
    updateTouchDirection(event);
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (steeringTouches.has(event.pointerId)) updateTouchDirection(event);
  });
  const endTouch = (event: PointerEvent): void => {
    steeringTouches.delete(event.pointerId);
  };
  canvas.addEventListener("pointerup", endTouch);
  canvas.addEventListener("pointercancel", endTouch);
  canvas.addEventListener("lostpointercapture", endTouch);
  touchInput.addEventListener("change", () => steeringTouches.clear());
  const activatePump = (): void => {
    if (stalled) restartSimulation();
    else pump();
  };
  const pumpPointers = new Set<number>();
  pumpButton.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    pumpPointers.add(event.pointerId);
    pumpButton.setPointerCapture(event.pointerId);
  });
  pumpButton.addEventListener("pointerup", (event) => {
    if (!pumpPointers.delete(event.pointerId)) return;
    const bounds = pumpButton.getBoundingClientRect();
    if (
      event.clientX >= bounds.left &&
      event.clientX <= bounds.right &&
      event.clientY >= bounds.top &&
      event.clientY <= bounds.bottom
    ) activatePump();
  });
  pumpButton.addEventListener("pointercancel", (event) => pumpPointers.delete(event.pointerId));
  pumpButton.addEventListener("lostpointercapture", (event) => pumpPointers.delete(event.pointerId));
  pumpButton.addEventListener("click", (event) => {
    if (event.detail === 0) activatePump();
  });
}

function restartSimulation(): boolean {
  if (!stalled || performance.now() - stallStartedAt < STALL_RESTART_DELAY_MS) {
    return false;
  }
  if (stallRestartTimer !== 0) window.clearTimeout(stallRestartTimer);
  stallRestartTimer = 0;
  stalled = false;
  setStallMessage(false);
  steeringKeys.clear();
  steeringTouches.clear();
  headingRadians = INITIAL_CROSS_SWELL_ANGLE;
  riderRoll = 0;
  const initialHeading = waveTravelHeadingRadians + headingRadians;
  headingXZ.x = Math.sin(initialHeading);
  headingXZ.z = -Math.cos(initialHeading);
  riderSpeed = getInitialRiderSpeed();
  Object.assign(rideStats, {
    duration: 0,
    distance: 0,
    topSpeed: riderSpeed,
    downwindDistance: 0,
  });
  cameraPosition.x = INITIAL_CAMERA_POSITION.x;
  cameraPosition.z = INITIAL_CAMERA_POSITION.z;
  physicsAccumulator = 0;
  simulationTime = 0;
  lastFrameTime = 0;
  lastHudUpdate = 0;
  cameraHeight = DEFAULT_CONFIG.cameraHeight;
  cameraHeightInitialized = false;
  updateRiderVisualPosition(0);
  const initialSlope =
    riderVisualSample.dEtaDx * headingXZ.x + riderVisualSample.dEtaDz * headingXZ.z;
  foilTelemetry = calculateFoilTelemetry(
    riderSpeed,
    initialSlope,
    foilPhysics,
    headingXZ,
    waveTravelDirection,
  );
  setSimulationTime(0);
  setRideStats(rideStats);
  setRiderSampleReadout(settings.probeModeCount, riderVisualSample, cameraHeight);
  setFoilTelemetry(riderSpeed, (headingRadians * 180) / Math.PI, foilTelemetry);
  setPlaybackState?.(true);
  animationFrame = window.requestAnimationFrame(renderFrame);
  return true;
}

function steeringDirection(): number {
  let touchLeft = false;
  let touchRight = false;
  for (const direction of steeringTouches.values()) {
    if (direction < 0) touchLeft = true;
    else touchRight = true;
  }
  return (
    Number(touchRight || steeringKeys.has("KeyD") || steeringKeys.has("ArrowRight")) -
    Number(touchLeft || steeringKeys.has("KeyA") || steeringKeys.has("ArrowLeft"))
  );
}

function updateHeading(delta: number): void {
  const yawRate = calculateYawRate(riderRoll, Math.max(riderSpeed, STALL_SPEED_METERS_PER_SECOND));
  headingRadians += yawRate * delta;
  headingRadians = Math.atan2(Math.sin(headingRadians), Math.cos(headingRadians));
  const absoluteHeading = waveTravelHeadingRadians + headingRadians;
  headingXZ.x = Math.sin(absoluteHeading);
  headingXZ.z = -Math.cos(absoluteHeading);
}

function updateRiderRoll(delta: number): void {
  const direction = steeringDirection();
  const target = direction * MAX_ROLL;
  const step = calculateRollRate(foilPhysics.aspectRatio) * delta;
  riderRoll += Math.max(-step, Math.min(step, target - riderRoll));
}

function updateRiderVisualPosition(time: number): void {
  riderVisualPosition.x = cameraPosition.x + headingXZ.x * RIDER_FORWARD_OFFSET;
  riderVisualPosition.z = cameraPosition.z + headingXZ.z * RIDER_FORWARD_OFFSET;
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

function getCameraViewProjection(
  bounds: DOMRect,
  position: { x: number; z: number },
  height: number,
): Float32Array | null {
  if (bounds.width === 0 || bounds.height === 0) {
    return null;
  }
  const camera = cameraMatrix(
    bounds.width / bounds.height,
    height,
    cameraPitchDeg(settings),
    position,
    headingXZ,
    cameraFieldOfView(settings.cameraView),
  );
  return camera.viewProjection;
}

function advanceRider(delta: number, time: number): void {
  updateRiderRoll(delta);
  updateHeading(delta);
  updateRiderVisualPosition(time);
  const slope =
    riderVisualSample.dEtaDx * headingXZ.x + riderVisualSample.dEtaDz * headingXZ.z;
  const result = stepFoilSpeed(
    riderSpeed,
    slope,
    delta,
    foilPhysics,
    headingXZ,
    waveTravelDirection,
  );
  riderSpeed = result.speed;
  const distance = riderSpeed * delta;
  const dx = headingXZ.x * distance;
  const dz = headingXZ.z * distance;
  cameraPosition.x += dx;
  cameraPosition.z += dz;
  rideStats.duration += delta;
  rideStats.distance += distance;
  rideStats.downwindDistance += dx * waveTravelDirection.x + dz * waveTravelDirection.z;
  rideStats.topSpeed = Math.max(rideStats.topSpeed, riderSpeed);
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

  if (stalled && previous.cameraView !== next.cameraView) {
    window.cancelAnimationFrame(animationFrame);
    animationFrame = window.requestAnimationFrame(renderFrame);
  }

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
      if (previous.horizontalDisplacementFactor !== next.horizontalDisplacementFactor) {
        computeDirty = true;
      }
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
    if (riderSpeed < STALL_SPEED_METERS_PER_SECOND) {
      stalled = true;
      steeringTouches.clear();
      stallStartedAt = performance.now();
      physicsAccumulator = 0;
      computeDirty = true;
      setStallMessage(true);
      stallRestartTimer = window.setTimeout(() => {
        stallRestartTimer = 0;
        if (stalled) setStallMessage(true, true);
      }, STALL_RESTART_DELAY_MS);
      setPlaybackState?.(false);
      break;
    }
  }
  updateRiderVisualPosition(simulationTime);
  const slope =
    riderVisualSample.dEtaDx * headingXZ.x + riderVisualSample.dEtaDz * headingXZ.z;
  foilTelemetry = calculateFoilTelemetry(
    riderSpeed,
    slope,
    foilPhysics,
    headingXZ,
    waveTravelDirection,
  );
  if (settings.followSwellHeight) {
    const smoothing = settings.cameraHeightSmoothing;
    const blend = smoothing <= 0 ? 1 : 1 - Math.exp(-delta / smoothing);
    const targetHeight = riderVisualSample.eta + settings.cameraHeight;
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
  const firstPersonPosition = firstPersonCameraPosition(
    riderVisualPosition,
    riderVisualSample.eta,
    riderVisualSample.dEtaDx,
    riderVisualSample.dEtaDz,
    headingXZ,
    riderRoll,
  );
  const activeCameraPosition = settings.cameraView === "first-person"
    ? { x: firstPersonPosition[0], z: firstPersonPosition[2] }
    : cameraPosition;
  const activeCameraHeight = settings.cameraView === "first-person" ? firstPersonPosition[1] : cameraHeight;
  const viewportBounds = canvas.getBoundingClientRect();
  const viewProjection = getCameraViewProjection(viewportBounds, activeCameraPosition, activeCameraHeight);

  resizeCanvas();
  const encoder = device.createCommandEncoder({ label: "Ocean frame" });
  if (playing || computeDirty) {
    compute.encode(encoder, simulationTime, settings.horizontalDisplacementFactor);
    computeDirty = false;
  }
  renderer.encode(
    encoder,
    settings,
    simulationTime,
    activeCameraPosition,
    headingXZ,
    activeCameraHeight,
    riderVisualPosition,
    riderVisualSample.eta,
    riderVisualSample.dEtaDx,
    riderVisualSample.dEtaDz,
    riderRoll,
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
      roll: riderRoll,
      viewProjection,
      viewportWidth: viewportBounds.width,
      viewportHeight: viewportBounds.height,
    });
  }

  if (stalled || timestamp - lastHudUpdate > 100) {
    setSimulationTime(simulationTime);
    setRideStats(rideStats);
    setRiderSampleReadout(settings.probeModeCount, riderVisualSample, activeCameraHeight);
    setFoilTelemetry(riderSpeed, (headingRadians * 180) / Math.PI, foilTelemetry);
    lastHudUpdate = timestamp;
  }
  if (!stalled) {
    animationFrame = window.requestAnimationFrame(renderFrame);
  }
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
  setRideStats(rideStats);
  setStatus("WebGPU ready", "ready");

  setPlaybackState = bindControls(
    settings,
    handleSettingsChanged,
    (nextPlaying) => {
      if (stalled && nextPlaying) {
        if (!restartSimulation()) setPlaybackState?.(false);
        return;
      }
      playing = nextPlaying;
      oceanAudio.setPlaying(nextPlaying);
    },
    (enabled) => oceanAudio.setEnabled(enabled),
    (volume) => oceanAudio.setVolume(volume),
  );
  bindFoilPhysicsControls(foilPhysics, (next) => {
    foilPhysics = next;
  });
  bindRiderControls();
  new ResizeObserver(resizeCanvas).observe(canvas);

  device.lost.then((info) => {
    window.cancelAnimationFrame(animationFrame);
    oceanAudio.setPlaying(false);
    setStatus(`WebGPU device lost: ${info.message || info.reason}`, "error");
  });
  device.addEventListener("uncapturederror", (event) => reportError(event.error));
  animationFrame = window.requestAnimationFrame(renderFrame);
}

const startScreen = document.querySelector("#start-screen");
const startButton = document.querySelector("#start-button");
const fullscreenNotice = document.querySelector("#fullscreen-notice");
if (!(startScreen instanceof HTMLDialogElement)) throw new Error("Missing start screen.");
if (!(startButton instanceof HTMLButtonElement)) throw new Error("Missing start button.");
if (!(fullscreenNotice instanceof HTMLElement)) throw new Error("Missing fullscreen notice.");

startScreen.addEventListener("cancel", (event) => event.preventDefault());
startButton.addEventListener("click", () => {
  startScreen.close();
  const showFullscreenNotice = (): void => {
    fullscreenNotice.textContent = "Fullscreen is unavailable. Playing in windowed mode.";
    fullscreenNotice.hidden = false;
    window.setTimeout(() => {
      fullscreenNotice.hidden = true;
    }, 5000);
  };
  if (document.fullscreenEnabled && document.documentElement.requestFullscreen) {
    void document.documentElement.requestFullscreen().catch((error: unknown) => {
      console.warn("Fullscreen request failed:", error);
      showFullscreenNotice();
    });
  } else {
    showFullscreenNotice();
  }
  void start().catch(reportError);
}, { once: true });
startScreen.showModal();
