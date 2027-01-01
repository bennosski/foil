import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CONFIG } from "./config.ts";
import { buildInitialSpectrum } from "./spectrum.ts";

function highestOccupiedMode(coefficients, resolution) {
  let highest = 0;
  for (let index = 0; index < resolution * resolution; index += 1) {
    if (coefficients[index * 2] === 0 && coefficients[index * 2 + 1] === 0) continue;
    const x = index % resolution;
    const z = Math.floor(index / resolution);
    highest = Math.max(highest, Math.min(x, resolution - x), Math.min(z, resolution - z));
  }
  return highest;
}

test("highest mode covers every wave, so the GPU only skips empty rows", () => {
  const cases = [
    { resolution: 512, tileSize: 40, expected: 102 },
    { resolution: 256, tileSize: 40, expected: 102 },
    // The 2 Hz cutoff lies beyond this grid, so every row is in use.
    { resolution: 256, tileSize: 80, expected: 128 },
    // A narrow swell reaches one mode further along z than along x.
    { resolution: 512, tileSize: 80, spreadDeg: 10, expected: 204 },
  ];
  for (const { expected, ...settings } of cases) {
    const spectrum = buildInitialSpectrum({ ...DEFAULT_CONFIG, ...settings });
    assert.equal(spectrum.highestMode, expected);
    assert.equal(highestOccupiedMode(spectrum.coefficients, settings.resolution), expected);
  }
});
