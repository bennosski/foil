export type DebugView = "shaded" | "normals" | "heatmap";
export type ProbeNormalization = "preserveSwellOnly" | "rescaleEnergy";

export const DEFAULT_SPECTRUM_SEED = 0x5eed1234;

export interface OceanConfig {
  resolution: 256 | 512;
  tileSize: number;
  patchWidth: number;
  patchDepth: number;
  seed: number;
  significantHeight: number;
  peakPeriod: number;
  gamma: number;
  directionDeg: number;
  spreadDeg: number;
  chop: number;
  cameraHeight: number;
  followSwellHeight: boolean;
  cameraHeightSmoothing: number;
  pitchDeg: number;
  probeModeCount: number;
  probeNormalization: ProbeNormalization;
  showProbeMarker: boolean;
  timeScale: number;
  debugView: DebugView;
}

export const DEFAULT_CONFIG: OceanConfig = {
  resolution: 512,
  tileSize: 40,
  patchWidth: 40,
  patchDepth: 40,
  seed: DEFAULT_SPECTRUM_SEED,
  significantHeight: 2.0,
  peakPeriod: 4,
  gamma: 3,
  directionDeg: 0,
  spreadDeg: 20,
  chop: 0.35,
  cameraHeight: 2,
  followSwellHeight: true,
  cameraHeightSmoothing: 0.25,
  pitchDeg: 15,
  probeModeCount: 32,
  probeNormalization: "preserveSwellOnly",
  showProbeMarker: true,
  timeScale: 1,
  debugView: "shaded",
};
