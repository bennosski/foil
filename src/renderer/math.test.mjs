import assert from "node:assert/strict";
import test from "node:test";
import { cameraFieldOfView, cameraMatrix, projectPointToScreen, riderHeadPosition } from "./math.ts";

test("first-person camera tracks the rider's head with wave slope and roll", () => {
  const rider = { x: 2, z: 3 };
  const heading = { x: 0, z: -1 };
  assert.deepEqual(riderHeadPosition(rider, 4, 0, 0, heading, 0), [2.04, 5.3, 3]);

  const head = riderHeadPosition(rider, 4, 0, -0.5, heading, Math.PI / 2);
  assert.ok(Math.abs(head[0] - 3.3) < 1e-12);
  assert.ok(Math.abs(head[1] - (4 - 0.04 / Math.sqrt(1.25))) < 1e-12);
  assert.ok(Math.abs(head[2] - (3 - 0.02 / Math.sqrt(1.25))) < 1e-12);
});

test("first-person default camera can see the front of the board", () => {
  const heading = { x: 0, z: -1 };
  const [x, height, z] = riderHeadPosition({ x: 0, z: 0 }, 0, 0, 0, heading, 0);
  const camera = cameraMatrix(16 / 9, height, 15, { x, z }, heading, cameraFieldOfView("first-person"));
  assert.notEqual(projectPointToScreen(camera.viewProjection, [0, 0.1175, -0.84], 1600, 900), null);
});
