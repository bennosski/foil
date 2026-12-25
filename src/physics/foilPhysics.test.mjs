import assert from "node:assert/strict";
import test from "node:test";
import { calculateRollRate, calculateYawRate, GRAVITY } from "./foilPhysics.ts";

test("roll rate scales with aspect ratio relative to 45 degrees per second at AR 10", () => {
  const baseline = Math.PI / 4;
  assert.equal(calculateRollRate(10), baseline);
  assert.equal(calculateRollRate(4), baseline * Math.pow(10 / 4, 1.5));
  assert.equal(calculateRollRate(20), baseline * Math.pow(10 / 20, 1.5));
  for (const aspectRatio of [0, -1, Infinity, NaN]) {
    assert.throws(() => calculateRollRate(aspectRatio), RangeError);
  }
});

test("yaw follows roll direction and is inversely proportional to speed", () => {
  const roll = Math.PI / 12;
  const rate = (GRAVITY * Math.tan(roll)) / 5;
  assert.equal(calculateYawRate(roll, 5), rate);
  assert.equal(calculateYawRate(-roll, 5), -rate);
  assert.equal(calculateYawRate(roll, 10), rate / 2);
  assert.equal(calculateYawRate(0, 5), 0);
  assert.ok(Number.isFinite(calculateYawRate(roll, 1 / 1.943844)));
});

test("yaw rejects zero speed and invalid roll angles", () => {
  assert.throws(() => calculateYawRate(0.1, 0), RangeError);
  assert.throws(() => calculateYawRate(0.1, Infinity), RangeError);
  assert.throws(() => calculateYawRate(Math.PI / 2, 1), RangeError);
  assert.throws(() => calculateYawRate(NaN, 1), RangeError);
});

test("yaw rate is capped at 1.5 radians per second in both directions", () => {
  const roll = Math.PI / 12;
  const boundarySpeed = (GRAVITY * Math.tan(roll)) / 1.5;
  assert.equal(calculateYawRate(roll, boundarySpeed * 0.9), 1.5);
  assert.equal(calculateYawRate(-roll, boundarySpeed * 0.9), -1.5);
  assert.ok(calculateYawRate(roll, boundarySpeed * 1.1) < 1.5);
  assert.ok(calculateYawRate(-roll, boundarySpeed * 1.1) > -1.5);
});
