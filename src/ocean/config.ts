export type DebugView = "shaded" | "normals" | "heatmap";

export interface OceanConfig {
  resolution: 256 | 512;
  tileSize: number;
  patchWidth: number;
  patchDepth: number;
  significantHeight: number;
  peakPeriod: number;
  gamma: number;
  directionDeg: number;
  spreadDeg: number;
  chop: number;
  cameraHeight: number;
  pitchDeg: number;
  timeScale: number;
  debugView: DebugView;
}

export const DEFAULT_CONFIG: OceanConfig = {
  resolution: 256,
  tileSize: 40,
  patchWidth: 40,
  patchDepth: 40,
  significantHeight: 1.5,
  peakPeriod: 4,
  gamma: 3,
  directionDeg: 0,
  spreadDeg: 20,
  chop: 0.35,
  cameraHeight: 2,
  pitchDeg: 15,
  timeScale: 1,
  debugView: "shaded",
};
