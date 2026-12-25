export interface FoilPhysicsConfig {
  mass: number;
  rho: number;
  wingArea: number;
  aspectRatio: number;
  oswaldE: number;
  cd0: number;
  minSpeed: number;
  windSpeed: number;
  windCdA: number;
}

export interface Vector3 {
  x: number;
  y: number;
  z: number;
}

export interface HorizontalDirection {
  x: number;
  z: number;
}

export interface FoilTelemetry {
  slope: number;
  slopeDeg: number;
  lift: number;
  parasiticDrag: number;
  inducedDrag: number;
  windDrag: number;
  totalDrag: number;
  acceleration: number;
}

const AIR_DENSITY = 1.225;
const DEFAULT_WIND_SPEED = 20 / 1.943844;

export const DEFAULT_FOIL_PHYSICS: FoilPhysicsConfig = {
  mass: 80,
  rho: 1025,
  wingArea: 0.1,
  aspectRatio: 10,
  oswaldE: 0.85,
  cd0: 0.01,
  minSpeed: 2,
  windSpeed: DEFAULT_WIND_SPEED,
  windCdA: 0.65,
};

export const GRAVITY = 9.81;
const MAX_YAW_RATE = 1.5;

export function calculateRollRate(aspectRatio: number): number {
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    throw new RangeError("Aspect ratio must be finite and positive.");
  }
  return (Math.PI / 4) * Math.pow(10 / aspectRatio, 1.5);
}

export function calculateYawRate(roll: number, speed: number): number {
  if (!Number.isFinite(roll) || Math.abs(roll) >= Math.PI / 2 || !Number.isFinite(speed) || speed <= 0) {
    throw new RangeError("Roll must be finite and below 90 degrees; speed must be finite and positive.");
  }
  const rate = (GRAVITY * Math.tan(roll)) / speed;
  return Math.max(-MAX_YAW_RATE, Math.min(MAX_YAW_RATE, rate));
}

export function computeAirDragForce(params: {
  riderVel: Vector3;
  windVel: Vector3;
  rhoAir?: number;
  cdA?: number;
}): Vector3 {
  const { riderVel, windVel, rhoAir = AIR_DENSITY, cdA = 0.65 } = params;
  const values = [
    riderVel.x,
    riderVel.y,
    riderVel.z,
    windVel.x,
    windVel.y,
    windVel.z,
    rhoAir,
    cdA,
  ];
  if (values.some((value) => !Number.isFinite(value)) || rhoAir < 0 || cdA < 0) {
    throw new RangeError("Air-drag values must be finite; density and CdA must be nonnegative.");
  }

  const rx = riderVel.x - windVel.x;
  const ry = riderVel.y - windVel.y;
  const rz = riderVel.z - windVel.z;
  const relativeSpeed = Math.hypot(rx, ry, rz);
  if (relativeSpeed < 1e-5) {
    return { x: 0, y: 0, z: 0 };
  }

  const scale = -0.5 * rhoAir * cdA * relativeSpeed;
  return {
    x: scale * rx,
    y: scale * ry,
    z: scale * rz,
  };
}

function normalizeDirection(direction: HorizontalDirection): HorizontalDirection {
  const magnitude = Math.hypot(direction.x, direction.z);
  if (!Number.isFinite(magnitude) || magnitude < 1e-5) {
    throw new RangeError("Foil and wind directions must be finite nonzero vectors.");
  }
  return { x: direction.x / magnitude, z: direction.z / magnitude };
}

export function calculateFoilTelemetry(
  speed: number,
  slope: number,
  config: FoilPhysicsConfig,
  riderDirection: HorizontalDirection,
  windDirection: HorizontalDirection,
): FoilTelemetry {
  if (!Number.isFinite(speed) || speed < 0 || !Number.isFinite(slope)) {
    throw new RangeError("Foil speed must be nonnegative and slope must be finite.");
  }
  if (!Number.isFinite(config.windSpeed) || config.windSpeed < 0) {
    throw new RangeError("Wind speed must be finite and nonnegative.");
  }

  const slopeScale = Math.sqrt(1 + slope * slope);
  const cosTheta = 1 / slopeScale;
  const sinTheta = slope / slopeScale;
  const effectiveSpeed = Math.max(speed, config.minSpeed);
  const dynamicPressure = 0.5 * config.rho * speed * speed;
  const effectivePressure = 0.5 * config.rho * effectiveSpeed * effectiveSpeed;
  const lift = config.mass * GRAVITY * cosTheta;
  const parasiticDrag = dynamicPressure * config.wingArea * config.cd0;
  const inducedDrag =
    (lift * lift) /
    (effectivePressure * Math.PI * config.aspectRatio * config.wingArea * config.oswaldE);
  const riderHeading = normalizeDirection(riderDirection);
  const windHeading = normalizeDirection(windDirection);
  const airForce = computeAirDragForce({
    riderVel: {
      x: riderHeading.x * speed,
      y: 0,
      z: riderHeading.z * speed,
    },
    windVel: {
      x: windHeading.x * config.windSpeed,
      y: 0,
      z: windHeading.z * config.windSpeed,
    },
    cdA: config.windCdA,
  });
  const windDrag = -(airForce.x * riderHeading.x + airForce.z * riderHeading.z);
  const totalDrag = parasiticDrag + inducedDrag + windDrag;
  const acceleration = (-config.mass * GRAVITY * sinTheta - totalDrag) / config.mass;

  return {
    slope,
    slopeDeg: (Math.atan(slope) * 180) / Math.PI,
    lift,
    parasiticDrag,
    inducedDrag,
    windDrag,
    totalDrag,
    acceleration,
  };
}

export function stepFoilSpeed(
  speed: number,
  slope: number,
  dt: number,
  config: FoilPhysicsConfig,
  riderDirection: HorizontalDirection,
  windDirection: HorizontalDirection,
): { speed: number; telemetry: FoilTelemetry } {
  if (!Number.isFinite(dt) || dt < 0) {
    throw new RangeError("Foil physics timestep must be finite and nonnegative.");
  }
  const telemetry = calculateFoilTelemetry(speed, slope, config, riderDirection, windDirection);
  return {
    speed: Math.max(0, speed + telemetry.acceleration * dt),
    telemetry,
  };
}
