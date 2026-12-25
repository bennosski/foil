import assert from "node:assert/strict";
import test from "node:test";
import { cameraFieldOfView, cameraMatrix, firstPersonCameraPosition, projectPointToScreen } from "./math.ts";
import { cameraPitchDeg, DEFAULT_CONFIG } from "../ocean/config.ts";

test("first-person camera is 1.8 m above level water and follows slope and roll", () => {
  const rider = { x: 2, z: 3 };
  const heading = { x: 0, z: -1 };
  assert.deepEqual(firstPersonCameraPosition(rider, 4, 0, 0, heading, 0), [2.04, 5.8, 3]);

  const camera = firstPersonCameraPosition(rider, 4, 0, -0.5, heading, Math.PI / 2);
  assert.ok(Math.abs(camera[0] - 3.8) < 1e-12);
  assert.ok(Math.abs(camera[1] - (4 - 0.04 / Math.sqrt(1.25))) < 1e-12);
  assert.ok(Math.abs(camera[2] - (3 - 0.02 / Math.sqrt(1.25))) < 1e-12);
});

test("first-person default camera can see the front of the board", () => {
  const heading = { x: 0, z: -1 };
  const [x, height, z] = firstPersonCameraPosition({ x: 0, z: 0 }, 0, 0, 0, heading, 0);
  const camera = cameraMatrix(16 / 9, height, cameraPitchDeg(DEFAULT_CONFIG), { x, z }, heading, cameraFieldOfView("first-person"));
  assert.notEqual(projectPointToScreen(camera.viewProjection, [0, 0.1175, -0.84], 1600, 900), null);
});
