import type { DebugView, OceanConfig, ProbeNormalization } from "../ocean/config";
import type { SwellSample } from "../ocean/swellProbe";

type SettingsChanged = (settings: OceanConfig, resolutionChanged: boolean) => void;
type PlaybackChanged = (playing: boolean) => void;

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
): void {
  let current = initial;
  const rangeIds = [
    "hs",
    "tp",
    "gamma",
    "direction",
    "spread",
    "chop",
    "tile-size",
    "camera-height",
    "camera-smoothing",
    "pitch",
    "probe-modes",
  ] as const;
  const numeric = (id: string): number => Number(requireElement<HTMLInputElement>(id).value);
  const seedInput = requireElement<HTMLInputElement>("spectrum-seed");
  seedInput.value = String(initial.seed >>> 0);

  const renderReadouts = (): void => {
    requireElement<HTMLOutputElement>("hs-value").value = `${numeric("hs").toFixed(1)} m`;
    requireElement<HTMLOutputElement>("tp-value").value = `${numeric("tp").toFixed(1)} s`;
    requireElement<HTMLOutputElement>("gamma-value").value = numeric("gamma").toFixed(1);
    requireElement<HTMLOutputElement>("direction-value").value =
      `${numeric("direction") > 0 ? "+" : ""}${numeric("direction").toFixed(0)}°`;
    requireElement<HTMLOutputElement>("spread-value").value = `${numeric("spread").toFixed(0)}°`;
    requireElement<HTMLOutputElement>("chop-value").value = numeric("chop").toFixed(2);
    requireElement<HTMLOutputElement>("tile-size-value").value = `${numeric("tile-size").toFixed(0)} m`;
    requireElement<HTMLOutputElement>("camera-height-value").value =
      `${numeric("camera-height").toFixed(1)} m`;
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
        directionDeg: numeric("direction"),
        spreadDeg: numeric("spread"),
        chop: numeric("chop"),
        cameraHeight: numeric("camera-height"),
        followSwellHeight: requireElement<HTMLInputElement>("follow-swell").checked,
        cameraHeightSmoothing: numeric("camera-smoothing"),
        pitchDeg: numeric("pitch"),
        probeModeCount: numeric("probe-modes"),
        probeNormalization,
        showProbeMarker: requireElement<HTMLInputElement>("probe-marker").checked,
        timeScale: Number(requireElement<HTMLSelectElement>("time-scale").value),
        debugView,
      };
      const resolutionChanged = next.resolution !== current.resolution;
      current = next;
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
  seedInput.addEventListener("change", () => publish(false));

  const followSwell = requireElement<HTMLInputElement>("follow-swell");
  const manualHeight = requireElement<HTMLInputElement>("camera-height");
  const cameraSmoothing = requireElement<HTMLInputElement>("camera-smoothing");
  const syncManualHeightAvailability = (): void => {
    manualHeight.disabled = followSwell.checked;
    cameraSmoothing.disabled = !followSwell.checked;
  };
  syncManualHeightAvailability();
  followSwell.addEventListener("change", () => {
    syncManualHeightAvailability();
    publish(false);
  });
  for (const id of ["probe-normalization", "probe-marker"] as const) {
    requireElement<HTMLSelectElement | HTMLInputElement>(id).addEventListener("change", () =>
      publish(false),
    );
  }

  const playButton = requireElement<HTMLButtonElement>("play-toggle");
  let playing = true;
  playButton.addEventListener("click", () => {
    playing = !playing;
    playButton.textContent = playing ? "Pause" : "Play";
    playButton.setAttribute("aria-pressed", String(playing));
    onPlaybackChanged(playing);
  });

  renderReadouts();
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

export function setDomainReadout(config: OceanConfig): void {
  requireElement<HTMLElement>("hud-readout").textContent =
    `${config.patchWidth} m × ${config.patchDepth} m patch · ${config.resolution}² FFT`;
}

export function setProbeReadout(
  modeCount: number,
  sample: SwellSample,
  cameraHeight: number,
): void {
  const gradeDeg = (Math.atan(Math.hypot(sample.dEtaDx, sample.dEtaDz)) * 180) / Math.PI;
  const signed = (value: number): string => `${value >= 0 ? "+" : ""}${value.toFixed(2)}`;
  requireElement<HTMLElement>("probe-readout").textContent =
    `M ${modeCount} · η ${signed(sample.eta)} m\n` +
    `dη/dx ${signed(sample.dEtaDx)} · dη/dz ${signed(sample.dEtaDz)}\n` +
    `Slope grade ${gradeDeg.toFixed(1)}° · camera y ${cameraHeight.toFixed(2)} m`;
}
