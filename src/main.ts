import "./style.css";
import { DEFAULT_CONFIG, type OceanConfig } from "./ocean/config";
import { OceanCompute } from "./ocean/gpuCompute";
import { OceanRenderer } from "./renderer/OceanRenderer";
import {
  bindControls,
  setDomainReadout,
  setSimulationTime,
  setStatus,
} from "./ui/controls";

function getCanvas(): HTMLCanvasElement {
  const element = document.querySelector("#ocean-canvas");
  if (!(element instanceof HTMLCanvasElement)) throw new Error("Missing ocean canvas.");
  return element;
}

const canvas = getCanvas();

const initialConfig: OceanConfig = { ...DEFAULT_CONFIG };
let settings = initialConfig;
const cameraPosition = { x: 0, z: 2.5 };
const movementKeys = new Set<string>();
const CAMERA_MOVE_SPEED = 8;
const CAMERA_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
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

function bindCameraMovement(): void {
  window.addEventListener("keydown", (event) => {
    if (!CAMERA_KEYS.has(event.key) || isInteractiveTarget(event.target)) return;
    event.preventDefault();
    movementKeys.add(event.key);
  });
  window.addEventListener("keyup", (event) => movementKeys.delete(event.key));
  window.addEventListener("blur", () => movementKeys.clear());
}

function moveCamera(delta: number): void {
  const forward =
    Number(movementKeys.has("ArrowUp")) - Number(movementKeys.has("ArrowDown"));
  const lateral =
    Number(movementKeys.has("ArrowRight")) - Number(movementKeys.has("ArrowLeft"));
  const magnitude = Math.hypot(forward, lateral);
  if (magnitude === 0) return;

  const distance = (CAMERA_MOVE_SPEED * delta) / magnitude;
  cameraPosition.x += lateral * distance;
  cameraPosition.z -= forward * distance;
}

function isSpectrumChange(a: OceanConfig, b: OceanConfig): boolean {
  return (
    a.resolution !== b.resolution ||
    a.tileSize !== b.tileSize ||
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
}

function reportError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  setStatus(`WebGPU ocean could not start: ${message}`, "error");
  console.error(error);
}

function handleSettingsChanged(next: OceanConfig, resolutionChanged: boolean): void {
  const previous = settings;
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
    if (isSpectrumChange(previous, next)) {
      activeCompute.updateConfig(next);
      computeDirty = true;
    } else {
      activeCompute.setConfig(next);
      if (previous.chop !== next.chop) computeDirty = true;
    }
  }
}

function renderFrame(timestamp: number): void {
  if (!device || !compute || !renderer) return;
  if (lastFrameTime === 0) lastFrameTime = timestamp;
  const delta = Math.min((timestamp - lastFrameTime) / 1000, 0.1);
  lastFrameTime = timestamp;
  if (playing) simulationTime += delta * settings.timeScale;
  moveCamera(delta);

  resizeCanvas();
  const encoder = device.createCommandEncoder({ label: "Ocean frame" });
  if (playing || computeDirty) {
    compute.encode(encoder, simulationTime, settings.chop);
    computeDirty = false;
  }
  renderer.encode(encoder, settings, simulationTime, cameraPosition);
  device.queue.submit([encoder.finish()]);

  if (timestamp - lastHudUpdate > 100) {
    setSimulationTime(simulationTime);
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
  renderer = await OceanRenderer.create(device, canvas, canvasContext, format, compute, settings);
  resizeCanvas();
  setDomainReadout(settings);
  setStatus("WebGPU ready", "ready");

  bindControls(settings, handleSettingsChanged, (nextPlaying) => {
    playing = nextPlaying;
  });
  bindCameraMovement();
  new ResizeObserver(resizeCanvas).observe(canvas);

  device.lost.then((info) => {
    window.cancelAnimationFrame(animationFrame);
    setStatus(`WebGPU device lost: ${info.message || info.reason}`, "error");
  });
  device.addEventListener("uncapturederror", (event) => reportError(event.error));
  animationFrame = window.requestAnimationFrame(renderFrame);
}

void start().catch(reportError);
