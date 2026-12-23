import type { ProbeNormalization } from "./config";
import type { DominantWaveMode } from "./spectrum";

export interface PreparedSwellModes {
  modes: readonly DominantWaveMode[];
  amplitudeScale: number;
}

export interface SwellSample {
  eta: number;
  dEtaDx: number;
  dEtaDz: number;
}

export function prepareSwellModes(
  dominantModes: readonly DominantWaveMode[],
  realizedVariance: number,
  modeCount: number,
  normalization: ProbeNormalization,
): PreparedSwellModes {
  const count = Math.max(16, Math.min(64, Math.floor(modeCount)));
  const modes = dominantModes.slice(0, count);
  const selectedVariance = modes.reduce((total, mode) => total + mode.energy, 0);
  const amplitudeScale =
    normalization === "rescaleEnergy" && selectedVariance > 0
      ? Math.sqrt(realizedVariance / selectedVariance)
      : 1;
  return { modes, amplitudeScale };
}

export function sampleSwellAtPoint(
  modes: readonly DominantWaveMode[],
  x: number,
  z: number,
  time: number,
  depth = 0,
  amplitudeScale = 1,
  out?: SwellSample,
): SwellSample {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(time)) {
    throw new RangeError("Swell probe coordinates and time must be finite.");
  }
  if (!Number.isFinite(depth) || !Number.isFinite(amplitudeScale)) {
    throw new RangeError("Swell probe depth and amplitude scale must be finite.");
  }

  const submergedDepth = Math.min(0, depth);
  let eta = 0;
  let dEtaDx = 0;
  let dEtaDz = 0;
  for (let index = 0; index < modes.length; index += 1) {
    const mode = modes[index];
    const phase = mode.kx * x + mode.kz * z - mode.omega * time + mode.phase;
    const amplitude = mode.amplitude * amplitudeScale * Math.exp(mode.k * submergedDepth);
    const sine = Math.sin(phase);
    eta += amplitude * Math.cos(phase);
    dEtaDx -= amplitude * sine * mode.kx;
    dEtaDz -= amplitude * sine * mode.kz;
  }
  if (out) {
    out.eta = eta;
    out.dEtaDx = dEtaDx;
    out.dEtaDz = dEtaDz;
    return out;
  }
  return { eta, dEtaDx, dEtaDz };
}
