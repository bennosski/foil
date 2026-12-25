import { cameraPitchDeg, type DebugView, type OceanConfig, type ProbeNormalization } from "../ocean/config";
import type { FoilPhysicsConfig, FoilTelemetry } from "../physics/foilPhysics";
import type { SwellSample } from "../ocean/swellProbe";

const SQUARE_CENTIMETERS_PER_SQUARE_METER = 10_000;
const KNOTS_PER_METER_PER_SECOND = 1.943844;
const RIDER_SPEEDOMETER_MAX_KNOTS = 20;
const RIDER_SPEEDOMETER_CIRCUMFERENCE = 194.78;

type SettingsChanged = (settings: OceanConfig, resolutionChanged: boolean) => void;
type PlaybackChanged = (playing: boolean) => void;
type SoundChanged = (enabled: boolean) => Promise<void>;

export interface RideStats {
  duration: number;
  distance: number;
  topSpeed: number;
  downwindDistance: number;
}

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!(element instanceof HTMLElement)) {
    throw new Error(`Missing control element: #${id}`);
  }
  return element as T;
}

export function bindControls(
  initial: OceanConfig,
  onSettingsChanged: SettingsChanged,
  onPlaybackChanged: PlaybackChanged,
  onSoundChanged: SoundChanged,
  onSoundVolumeChanged: (volume: number) => void,
): (playing: boolean) => void {
  let current = initial;
  const rangeIds = [
    "hs",
    "tp",
    "gamma",
    "spread",
    "horizontal-displacement-factor",
    "tile-size",
    "camera-height",
    "camera-smoothing",
    "pitch",
    "probe-modes",
  ] as const;
  const numeric = (id: string): number => Number(requireElement<HTMLInputElement>(id).value);
  const seedInput = requireElement<HTMLInputElement>("spectrum-seed");
  const followSwell = requireElement<HTMLInputElement>("follow-swell");
  const cameraSmoothing = requireElement<HTMLInputElement>("camera-smoothing");
  const cameraView = requireElement<HTMLSelectElement>("camera-view");
  const pitch = requireElement<HTMLInputElement>("pitch");
  cameraView.value = initial.cameraView;
  pitch.value = String(cameraPitchDeg(initial));
  seedInput.value = String(initial.seed >>> 0);

  const renderReadouts = (): void => {
    requireElement<HTMLOutputElement>("hs-value").value = `${numeric("hs").toFixed(1)} m`;
    requireElement<HTMLOutputElement>("tp-value").value = `${numeric("tp").toFixed(1)} s`;
    requireElement<HTMLOutputElement>("gamma-value").value = numeric("gamma").toFixed(1);
    requireElement<HTMLOutputElement>("spread-value").value = `${numeric("spread").toFixed(0)}°`;
    requireElement<HTMLOutputElement>("horizontal-displacement-factor-value").value =
      numeric("horizontal-displacement-factor").toFixed(2);
    requireElement<HTMLOutputElement>("tile-size-value").value = `${numeric("tile-size").toFixed(0)} m`;
    requireElement<HTMLOutputElement>("camera-height-value").value =
      `${numeric("camera-height").toFixed(1)} m`;
    requireElement<HTMLElement>("camera-height-label").textContent = followSwell.checked
      ? "Offset above water at rider"
      : "Fixed height above sea level";
    requireElement<HTMLOutputElement>("camera-smoothing-value").value =
      `${numeric("camera-smoothing").toFixed(2)} s`;
    requireElement<HTMLOutputElement>("pitch-value").value = `${numeric("pitch").toFixed(0)}°`;
    requireElement<HTMLOutputElement>("probe-modes-value").value =
      `${numeric("probe-modes").toFixed(0)} modes`;
  };

  let timer = 0;
  const publish = (debounced: boolean): void => {
    if (timer !== 0) window.clearTimeout(timer);
    const update = (): void => {
      const seed = Number(seedInput.value);
      if (
        seedInput.value.trim() === "" ||
        !Number.isInteger(seed) ||
        seed < 0 ||
        seed > 0xffffffff
      ) {
        seedInput.setCustomValidity("Enter an integer from 0 to 4294967295.");
        seedInput.reportValidity();
        return;
      }
      seedInput.setCustomValidity("");
      const selectedResolution = Number(requireElement<HTMLSelectElement>("resolution").value);
      const selectedView = requireElement<HTMLSelectElement>("debug-view").value;
      const debugView: DebugView =
        selectedView === "normals" || selectedView === "heatmap" ? selectedView : "shaded";
      const selectedNormalization =
        requireElement<HTMLSelectElement>("probe-normalization").value;
      const probeNormalization: ProbeNormalization =
        selectedNormalization === "rescaleEnergy" ? "rescaleEnergy" : "preserveSwellOnly";
      const next: OceanConfig = {
        ...current,
        resolution: selectedResolution === 512 ? 512 : 256,
        tileSize: numeric("tile-size"),
        seed,
        significantHeight: numeric("hs"),
        peakPeriod: numeric("tp"),
        gamma: numeric("gamma"),
        spreadDeg: numeric("spread"),
        horizontalDisplacementFactor: numeric("horizontal-displacement-factor"),
        cameraView: cameraView.value === "third-person" ? "third-person" : "first-person",
        cameraHeight: numeric("camera-height"),
        followSwellHeight: requireElement<HTMLInputElement>("follow-swell").checked,
        cameraHeightSmoothing: numeric("camera-smoothing"),
        firstPersonPitchDeg: current.cameraView === "first-person" ? numeric("pitch") : current.firstPersonPitchDeg,
        thirdPersonPitchDeg: current.cameraView === "third-person" ? numeric("pitch") : current.thirdPersonPitchDeg,
        probeModeCount: numeric("probe-modes"),
        probeNormalization,
        timeScale: Number(requireElement<HTMLSelectElement>("time-scale").value),
        debugView,
      };
      const resolutionChanged = next.resolution !== current.resolution;
      if (next.cameraView !== current.cameraView) {
        pitch.value = String(cameraPitchDeg(next));
        renderReadouts();
      }
      current = next;
      syncCameraViewControls();
      onSettingsChanged(next, resolutionChanged);
    };

    if (debounced) {
      timer = window.setTimeout(update, 70);
    } else {
      update();
    }
  };

  for (const id of rangeIds) {
    requireElement<HTMLInputElement>(id).addEventListener("input", () => {
      renderReadouts();
      publish(true);
    });
  }
  for (const id of ["resolution", "debug-view", "time-scale"] as const) {
    requireElement<HTMLSelectElement>(id).addEventListener("change", () => publish(false));
  }
  const syncCameraViewControls = (): void => {
    const firstPerson = current.cameraView === "first-person";
    requireElement<HTMLElement>("scene").dataset.cameraView = current.cameraView;
    for (const id of ["camera-height-control", "follow-swell-control", "camera-height-hint", "camera-smoothing-control"]) {
      requireElement<HTMLElement>(id).hidden = firstPerson;
    }
  };
  syncCameraViewControls();
  cameraView.addEventListener("change", () => publish(false));
  seedInput.addEventListener("change", () => publish(false));
  const syncCameraSmoothingAvailability = (): void => {
    cameraSmoothing.disabled = !followSwell.checked;
  };
  syncCameraSmoothingAvailability();
  followSwell.addEventListener("change", () => {
    syncCameraSmoothingAvailability();
    renderReadouts();
    publish(false);
  });
  for (const id of ["probe-normalization"] as const) {
    requireElement<HTMLSelectElement | HTMLInputElement>(id).addEventListener("change", () =>
      publish(false),
    );
  }

  const playButton = requireElement<HTMLButtonElement>("play-toggle");
  let playing = true;
  const setPlaying = (nextPlaying: boolean): void => {
    playing = nextPlaying;
    playButton.textContent = playing ? "Pause" : "Play";
    playButton.setAttribute("aria-pressed", String(playing));
    onPlaybackChanged(playing);
  };
  playButton.addEventListener("click", () => setPlaying(!playing));

  const sound = requireElement<HTMLInputElement>("ocean-sound");
  const soundVolume = requireElement<HTMLInputElement>("sound-volume");
  const soundStatus = requireElement<HTMLElement>("sound-status");
  let soundRequest = 0;
  let waitingForSound = false;
  const updateSound = (enabled: boolean): void => {
    const request = ++soundRequest;
    waitingForSound = enabled;
    soundVolume.disabled = !enabled;
    soundStatus.textContent = "If audio is blocked, click or press a key to start ocean sounds.";
    soundStatus.hidden = !enabled;
    void onSoundChanged(enabled).then(() => {
      if (request !== soundRequest) return;
      waitingForSound = false;
      soundStatus.hidden = true;
    }).catch((error: unknown) => {
      if (request !== soundRequest) return;
      waitingForSound = false;
      sound.checked = false;
      soundVolume.disabled = true;
      const message = error instanceof Error ? error.message : String(error);
      soundStatus.textContent = `Ocean sounds unavailable: ${message}`;
      soundStatus.hidden = false;
      console.error("Ocean sounds unavailable:", error);
    });
  };
  sound.addEventListener("change", () => updateSound(sound.checked));
  const retrySoundOnInteraction = (event: Event): void => {
    if (!waitingForSound || !sound.checked) return;
    if (event.target instanceof Element && event.target.closest('label[for="ocean-sound"]')) return;
    updateSound(true);
  };
  window.addEventListener("pointerdown", retrySoundOnInteraction);
  window.addEventListener("keydown", retrySoundOnInteraction);
  sound.checked = true;
  updateSound(true);
  soundVolume.addEventListener("input", () => {
    const volume = Number(soundVolume.value);
    requireElement<HTMLOutputElement>("sound-volume-value").value = `${volume}%`;
    onSoundVolumeChanged(volume / 100);
  });

  renderReadouts();
  return setPlaying;
}

export function setStatus(message: string, kind: "loading" | "ready" | "error"): void {
  const status = requireElement<HTMLDivElement>("status");
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = kind === "ready";
}

export function setSimulationTime(time: number): void {
  requireElement<HTMLElement>("sim-time").textContent = `${time.toFixed(1)} s`;
}

export function setRideStats(stats: RideStats): void {
  const seconds = Math.floor(stats.duration);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  const twoDigits = (value: number): string => String(value).padStart(2, "0");
  const averageSpeed = stats.duration > 0 ? stats.distance / stats.duration : 0;
  const downwindSpeed = stats.duration > 0 ? stats.downwindDistance / stats.duration : 0;
  const downwindKnots = downwindSpeed * KNOTS_PER_METER_PER_SECOND;

  requireElement<HTMLElement>("ride-duration").textContent =
    `${twoDigits(hours)}:${twoDigits(minutes)}:${twoDigits(remainingSeconds)}`;
  requireElement<HTMLElement>("ride-distance").textContent = `${stats.distance.toFixed(1)} m`;
  requireElement<HTMLElement>("ride-average-speed").textContent =
    `${(averageSpeed * KNOTS_PER_METER_PER_SECOND).toFixed(1)} knots`;
  requireElement<HTMLElement>("ride-top-speed").textContent =
    `${(stats.topSpeed * KNOTS_PER_METER_PER_SECOND).toFixed(1)} knots`;
  requireElement<HTMLElement>("ride-downwind-speed").textContent =
    `${(Math.abs(downwindKnots) < 0.05 ? 0 : downwindKnots).toFixed(1)} knots`;
}

export function setStallMessage(visible: boolean, showRestartHint = false): void {
  requireElement<HTMLElement>("stall-message").hidden = !visible;
  requireElement<HTMLElement>("stall-restart-hint").hidden = !visible || !showRestartHint;
}

export function setDomainReadout(config: OceanConfig): void {
  requireElement<HTMLElement>("hud-readout").textContent =
    `${config.patchWidth} m × ${config.patchDepth} m view · ${config.resolution}² FFT`;
}

export function setRiderSampleReadout(
  modeCount: number,
  sample: SwellSample,
  cameraHeight: number,
): void {
  const gradeDeg = (Math.atan(Math.hypot(sample.dEtaDx, sample.dEtaDz)) * 180) / Math.PI;
  const signed = (value: number): string => `${value >= 0 ? "+" : ""}${value.toFixed(2)}`;
  requireElement<HTMLElement>("rider-sample-readout").textContent =
    `M ${modeCount} · η ${signed(sample.eta)} m\n` +
    `dη/dx ${signed(sample.dEtaDx)} · dη/dz ${signed(sample.dEtaDz)}\n` +
    `Slope grade ${gradeDeg.toFixed(1)}° · camera y ${cameraHeight.toFixed(2)} m`;
}

export function bindFoilPhysicsControls(
  initial: FoilPhysicsConfig,
  onChange: (config: FoilPhysicsConfig) => void,
): void {
  const controlIds = [
    "mass",
    "rho",
    "wing-area",
    "aspect-ratio",
    "oswald-e",
    "cd0",
    "min-speed",
    "wind-speed",
    "wind-cda",
  ] as const;
  const input = (id: (typeof controlIds)[number]): HTMLInputElement =>
    requireElement<HTMLInputElement>(id);
  const numeric = (id: (typeof controlIds)[number]): number => Number(input(id).value);
  const renderReadouts = (): void => {
    requireElement<HTMLOutputElement>("mass-value").value = `${numeric("mass").toFixed(0)} kg`;
    requireElement<HTMLOutputElement>("rho-value").value = `${numeric("rho").toFixed(0)} kg/m³`;
    requireElement<HTMLOutputElement>("wing-area-value").value =
      `${numeric("wing-area").toFixed(0)} cm²`;
    requireElement<HTMLOutputElement>("aspect-ratio-value").value =
      numeric("aspect-ratio").toFixed(1);
    requireElement<HTMLOutputElement>("oswald-e-value").value = numeric("oswald-e").toFixed(2);
    requireElement<HTMLOutputElement>("cd0-value").value = numeric("cd0").toFixed(3);
    requireElement<HTMLOutputElement>("min-speed-value").value =
      `${numeric("min-speed").toFixed(1)} kt`;
    requireElement<HTMLOutputElement>("wind-speed-value").value =
      `${numeric("wind-speed").toFixed(0)} kt`;
    requireElement<HTMLOutputElement>("wind-cda-value").value =
      `${numeric("wind-cda").toFixed(2)} m²`;
  };
  const publish = (): void => {
    onChange({
      mass: numeric("mass"),
      rho: numeric("rho"),
      wingArea: numeric("wing-area") / SQUARE_CENTIMETERS_PER_SQUARE_METER,
      aspectRatio: numeric("aspect-ratio"),
      oswaldE: numeric("oswald-e"),
      cd0: numeric("cd0"),
      minSpeed: numeric("min-speed") / KNOTS_PER_METER_PER_SECOND,
      windSpeed: numeric("wind-speed") / KNOTS_PER_METER_PER_SECOND,
      windCdA: numeric("wind-cda"),
    });
  };

  input("mass").value = String(initial.mass);
  input("rho").value = String(initial.rho);
  input("wing-area").value = String(initial.wingArea * SQUARE_CENTIMETERS_PER_SQUARE_METER);
  input("aspect-ratio").value = String(initial.aspectRatio);
  input("oswald-e").value = String(initial.oswaldE);
  input("cd0").value = String(initial.cd0);
  input("min-speed").value = String(initial.minSpeed * KNOTS_PER_METER_PER_SECOND);
  input("wind-speed").value = String(initial.windSpeed * KNOTS_PER_METER_PER_SECOND);
  input("wind-cda").value = String(initial.windCdA);

  for (const id of controlIds) {
    input(id).addEventListener("input", () => {
      renderReadouts();
      publish();
    });
  }
  renderReadouts();
}

export function setFoilTelemetry(
  speed: number,
  headingDeg: number,
  telemetry: FoilTelemetry,
): void {
  const knots = speed * 1.943844;
  const knotsText = knots < 1 ? knots.toFixed(2) : knots.toFixed(1);
  const riderSpeedometer = requireElement<HTMLElement>("rider-speedometer");
  riderSpeedometer.hidden = false;
  requireElement<HTMLButtonElement>("pump-button").hidden = false;
  riderSpeedometer.setAttribute(
    "aria-valuenow",
    Math.min(knots, RIDER_SPEEDOMETER_MAX_KNOTS).toFixed(knots < 1 ? 2 : 1),
  );
  riderSpeedometer.setAttribute("aria-valuetext", `${knotsText} knots`);
  requireElement<HTMLOutputElement>("rider-speedometer-value").value = knotsText;
  const progress = document.getElementById("rider-speedometer-progress");
  if (!(progress instanceof SVGCircleElement)) {
    throw new Error("Missing rider speedometer progress ring.");
  }
  const fill = Math.min(Math.max(knots / RIDER_SPEEDOMETER_MAX_KNOTS, 0), 1);
  progress.style.strokeDashoffset = String(RIDER_SPEEDOMETER_CIRCUMFERENCE * (1 - fill));
  requireElement<HTMLOutputElement>("foil-speed").value =
    `${speed.toFixed(2)} m/s · ${knotsText} kt`;
  requireElement<HTMLOutputElement>("foil-heading").value = `${headingDeg.toFixed(1)}°`;
  requireElement<HTMLOutputElement>("foil-slope").value =
    `${telemetry.slopeDeg >= 0 ? "+" : ""}${telemetry.slopeDeg.toFixed(1)}°`;
  requireElement<HTMLOutputElement>("foil-lift").value = `${telemetry.lift.toFixed(1)} N`;
  requireElement<HTMLOutputElement>("foil-drag-parasitic").value =
    `${telemetry.parasiticDrag.toFixed(1)} N`;
  requireElement<HTMLOutputElement>("foil-drag-induced").value =
    `${telemetry.inducedDrag.toFixed(1)} N`;
  requireElement<HTMLOutputElement>("foil-drag-wind").value =
    `${telemetry.windDrag.toFixed(1)} N`;
  requireElement<HTMLOutputElement>("foil-drag-total").value =
    `${telemetry.totalDrag.toFixed(1)} N`;
}
