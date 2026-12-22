import type { OceanConfig } from "./config";

const GRAVITY = 9.81;
const TWO_PI = 2 * Math.PI;
const DIRECTION_SAMPLES = 2048;

export interface InitialSpectrum {
  coefficients: Float32Array;
  targetVariance: number;
  discreteVariance: number;
}

function jonswapShape(frequency: number, peakFrequency: number, gamma: number): number {
  if (frequency <= 0) return 0;
  const sigma = frequency <= peakFrequency ? 0.07 : 0.09;
  const r = Math.exp(-0.5 * ((frequency - peakFrequency) / (sigma * peakFrequency)) ** 2);
  const ratio = peakFrequency / frequency;
  const base =
    (GRAVITY ** 2 / TWO_PI ** 4) *
    frequency ** -5 *
    Math.exp(-1.25 * ratio ** 4);
  return base * gamma ** r;
}

function directionExponent(spreadRadians: number): number {
  const halfWidth = Math.max(0.01, spreadRadians / 2);
  const halfPowerAngle = halfWidth / 2;
  return Math.max(
    0,
    Math.log(0.5) / (2 * Math.log(Math.max(Math.cos(halfPowerAngle), 1e-8))),
  );
}

function directionNormalization(exponent: number): number {
  const step = TWO_PI / DIRECTION_SAMPLES;
  let integral = 0;
  for (let i = 0; i < DIRECTION_SAMPLES; i += 1) {
    const angle = -Math.PI + (i + 0.5) * step;
    integral += Math.max(0, Math.cos(angle / 2)) ** (2 * exponent) * step;
  }
  return integral;
}

function directionalDensity(
  theta: number,
  directionRadians: number,
  exponent: number,
  normalization: number,
): number {
  const wrapped = Math.atan2(Math.sin(theta - directionRadians), Math.cos(theta - directionRadians));
  const raw = Math.max(0, Math.cos(wrapped / 2)) ** (2 * exponent);
  return raw / normalization;
}

function seededNormalGenerator(seed: number): () => number {
  let state = seed >>> 0;
  let spare: number | undefined;
  return () => {
    if (spare !== undefined) {
      const value = spare;
      spare = undefined;
      return value;
    }

    const next = (): number => {
      state += 0x6d2b79f5;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };

    const u = Math.max(next(), 1e-12);
    const v = next();
    const radius = Math.sqrt(-2 * Math.log(u));
    const angle = TWO_PI * v;
    spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  };
}

export function buildInitialSpectrum(config: OceanConfig): InitialSpectrum {
  const n = config.resolution;
  const dk = TWO_PI / config.tileSize;
  const peakFrequency = 1 / config.peakPeriod;
  const targetVariance = (config.significantHeight / 4) ** 2;
  const directionRadians = ((config.directionDeg - 90) * Math.PI) / 180;
  const spreadRadians = (config.spreadDeg * Math.PI) / 180;
  const spreadExponent = directionExponent(spreadRadians);
  const spreadNormalization = directionNormalization(spreadExponent);
  const density = new Float64Array(n * n);
  let discreteVariance = 0;

  for (let iz = 0; iz < n; iz += 1) {
    const mz = iz < n / 2 ? iz : iz - n;
    const kz = mz * dk;
    for (let ix = 0; ix < n; ix += 1) {
      const mx = ix < n / 2 ? ix : ix - n;
      const kx = mx * dk;
      const k = Math.hypot(kx, kz);
      if (k === 0) continue;

      const frequency = Math.sqrt(GRAVITY * k) / TWO_PI;
      const dfDk = frequency / (2 * k);
      const theta = Math.atan2(kz, kx);
      const directional = directionalDensity(
        theta,
        directionRadians,
        spreadExponent,
        spreadNormalization,
      );
      const densityAtK =
        (jonswapShape(frequency, peakFrequency, config.gamma) * dfDk * directional) / k;
      const index = iz * n + ix;
      density[index] = densityAtK;
      discreteVariance += densityAtK * dk * dk;
    }
  }

  if (!(discreteVariance > 0) || !Number.isFinite(discreteVariance)) {
    throw new Error("The discrete wave spectrum has no finite energy. Check the spectrum settings.");
  }

  const normalization = targetVariance / discreteVariance;
  const coefficients = new Float32Array(n * n * 2);
  const normal = seededNormalGenerator(0x5eed1234);
  const inverseFftScale = n * n;
  const scaledDiscreteVariance = discreteVariance * normalization;

  for (let index = 0; index < n * n; index += 1) {
    const variance = density[index] * normalization * dk * dk * 0.5;
    // The pack pass divides the inverse FFT by N^2; compensate in frequency space.
    const standardDeviation = Math.sqrt(variance * 0.5) * inverseFftScale;
    coefficients[index * 2] = normal() * standardDeviation;
    coefficients[index * 2 + 1] = normal() * standardDeviation;
  }

  return {
    coefficients,
    targetVariance,
    discreteVariance: scaledDiscreteVariance,
  };
}

export function directionalIntegral(spreadDeg: number): number {
  const exponent = directionExponent((spreadDeg * Math.PI) / 180);
  const normalization = directionNormalization(exponent);
  const step = TWO_PI / DIRECTION_SAMPLES;
  let integral = 0;
  for (let i = 0; i < DIRECTION_SAMPLES; i += 1) {
    const theta = -Math.PI + (i + 0.5) * step;
    integral += directionalDensity(theta, 0, exponent, normalization) * step;
  }
  return integral;
}
