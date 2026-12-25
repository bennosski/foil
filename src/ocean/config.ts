export type DebugView = "shaded" | "normals" | "heatmap";
export type ProbeNormalization = "preserveSwellOnly" | "rescaleEnergy";
export type CameraView = "first-person" | "third-person";

export const DEFAULT_SPECTRUM_SEED = 0x5eed1232;

export interface OceanConfig {
  resolution: 256 | 512;
  tileSize: number;
  patchWidth: number;
  patchDepth: number;
  seed: number;
  significantHeight: number;
  peakPeriod: number;
  gamma: number;
  spreadDeg: number;
  horizontalDisplacementFactor: number;
  cameraView: CameraView;
  cameraHeight: number;
  followSwellHeight: boolean;
  cameraHeightSmoothing: number;
  firstPersonPitchDeg: number;
  thirdPersonPitchDeg: number;
  probeModeCount: number;
  probeNormalization: ProbeNormalization;
  timeScale: number;
  debugView: DebugView;
}

export const DEFAULT_CONFIG: OceanConfig = {
  resolution: 512,
  tileSize: 40,
  patchWidth: 80,
  patchDepth: 80,
  seed: DEFAULT_SPECTRUM_SEED,
  significantHeight: 2.0,
  peakPeriod: 4.5,
  gamma: 3,
  spreadDeg: 24,
  horizontalDisplacementFactor: 0,
  cameraView: "first-person",
  cameraHeight: 2.6,
  followSwellHeight: false,
  cameraHeightSmoothing: 0.25,
  firstPersonPitchDeg: 20,
  thirdPersonPitchDeg: 15,
  probeModeCount: 32,
  probeNormalization: "rescaleEnergy",
  timeScale: 1,
  debugView: "shaded",
};

export function cameraPitchDeg(config: OceanConfig): number {
  return config.cameraView === "first-person" ? config.firstPersonPitchDeg : config.thirdPersonPitchDeg;
}
