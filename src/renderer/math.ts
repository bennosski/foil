import type { CameraView } from "../ocean/config";

export type Vec3 = readonly [number, number, number];

export interface CameraPosition {
  x: number;
  z: number;
}

export interface CameraHeading {
  x: number;
  z: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export function cameraFieldOfView(view: CameraView): number {
  return view === "first-person" ? 100 : 58;
}

function subtract(a: Vec3, b: Vec3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(vector: Vec3): [number, number, number] {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (length === 0) return [0, 0, 0];
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

export function perspective(
  fovRadians: number,
  aspect: number,
  near: number,
  far: number,
): Float32Array {
  const f = 1 / Math.tan(fovRadians / 2);
  const range = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far * range, -1,
    0, 0, near * far * range, 0,
  ]);
}

export function lookAt(eye: Vec3, target: Vec3, up: Vec3): Float32Array {
  const z = normalize(subtract(eye, target));
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

export function multiplyMat4(a: Float32Array, b: Float32Array): Float32Array {
  const result = new Float32Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      result[column * 4 + row] =
        a[row] * b[column * 4] +
        a[4 + row] * b[column * 4 + 1] +
        a[8 + row] * b[column * 4 + 2] +
        a[12 + row] * b[column * 4 + 3];
    }
  }
  return result;
}

export function cameraMatrix(
  aspect: number,
  height: number,
  pitchDeg: number,
  cameraPosition: CameraPosition,
  headingXZ: CameraHeading,
  fovDeg = 58,
): { viewProjection: Float32Array; position: Vec3 } {
  const position: Vec3 = [cameraPosition.x, height, cameraPosition.z];
  const lookDistance = 15;
  const pitch = (pitchDeg * Math.PI) / 180;
  const target: Vec3 = [
    cameraPosition.x + headingXZ.x * lookDistance,
    height - Math.tan(pitch) * lookDistance,
    cameraPosition.z + headingXZ.z * lookDistance,
  ];
  const view = lookAt(position, target, [0, 1, 0]);
  const projection = perspective((fovDeg * Math.PI) / 180, aspect, 0.1, 150);
  return { viewProjection: multiplyMat4(projection, view), position };
}

export function firstPersonCameraPosition(
  riderPosition: CameraPosition,
  surfaceHeight: number,
  slopeX: number,
  slopeZ: number,
  heading: CameraHeading,
  roll: number,
): Vec3 {
  const slope = slopeX * heading.x + slopeZ * heading.z;
  const normal = normalize([-heading.x * slope, 1, -heading.z * slope]);
  const right: Vec3 = [-heading.z, 0, heading.x];
  const cos = Math.cos(roll);
  const sin = Math.sin(roll);
  const rightScale = 0.04 * cos + 1.8 * sin;
  const normalScale = 1.8 * cos - 0.04 * sin;
  return [
    riderPosition.x + right[0] * rightScale + normal[0] * normalScale,
    surfaceHeight + normal[1] * normalScale,
    riderPosition.z + right[2] * rightScale + normal[2] * normalScale,
  ];
}

export function projectPointToScreen(
  viewProjection: Float32Array,
  point: Vec3,
  viewportWidth: number,
  viewportHeight: number,
): ScreenPoint | null {
  const [x, y, z] = point;
  const clipX = viewProjection[0] * x + viewProjection[4] * y + viewProjection[8] * z + viewProjection[12];
  const clipY = viewProjection[1] * x + viewProjection[5] * y + viewProjection[9] * z + viewProjection[13];
  const clipW = viewProjection[3] * x + viewProjection[7] * y + viewProjection[11] * z + viewProjection[15];
  if (clipW <= 0) return null;

  const normalizedX = clipX / clipW;
  const normalizedY = clipY / clipW;
  if (
    !Number.isFinite(normalizedX) ||
    !Number.isFinite(normalizedY) ||
    Math.abs(normalizedX) > 1 ||
    Math.abs(normalizedY) > 1
  ) {
    return null;
  }

  return {
    x: ((normalizedX + 1) / 2) * viewportWidth,
    y: ((1 - normalizedY) / 2) * viewportHeight,
  };
}
