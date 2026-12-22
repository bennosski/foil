import type { DebugView, OceanConfig } from "../ocean/config";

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
    "pitch",
  ] as const;
  const numeric = (id: string): number => Number(requireElement<HTMLInputElement>(id).value);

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
    requireElement<HTMLOutputElement>("pitch-value").value = `${numeric("pitch").toFixed(0)}°`;
  };

  let timer = 0;
  const publish = (debounced: boolean): void => {
    if (timer !== 0) window.clearTimeout(timer);
    const update = (): void => {
      const selectedResolution = Number(requireElement<HTMLSelectElement>("resolution").value);
      const selectedView = requireElement<HTMLSelectElement>("debug-view").value;
      const debugView: DebugView =
        selectedView === "normals" || selectedView === "heatmap" ? selectedView : "shaded";
      const next: OceanConfig = {
        ...current,
        resolution: selectedResolution === 512 ? 512 : 256,
        tileSize: numeric("tile-size"),
        significantHeight: numeric("hs"),
        peakPeriod: numeric("tp"),
        gamma: numeric("gamma"),
        directionDeg: numeric("direction"),
        spreadDeg: numeric("spread"),
        chop: numeric("chop"),
        cameraHeight: numeric("camera-height"),
        pitchDeg: numeric("pitch"),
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
