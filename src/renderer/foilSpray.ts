import { projectPointToScreen, type CameraHeading, type Vec3 } from "./math";

interface SprayFrame {
  deltaSeconds: number;
  speedMetersPerSecond: number;
  origin: Vec3;
  heading: CameraHeading;
  slopeX: number;
  slopeZ: number;
  roll: number;
  viewProjection: Float32Array;
  viewportWidth: number;
  viewportHeight: number;
}

interface SprayParticle {
  position: [number, number, number];
  velocity: [number, number, number];
  age: number;
  lifetime: number;
  radius: number;
  strength: number;
}

const KNOTS_PER_METER_PER_SECOND = 1.943844;
const SPRAY_START_KNOTS = 5;
const SPRAY_FULL_KNOTS = 20;
const MAX_SPRAY_PARTICLES = 96;

function normalize(vector: Vec3): [number, number, number] {
  const magnitude = Math.hypot(vector[0], vector[1], vector[2]);
  return [
    vector[0] / magnitude,
    vector[1] / magnitude,
    vector[2] / magnitude,
  ];
}

function cross(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export class FoilSpray {
  private readonly context: CanvasRenderingContext2D;
  private readonly particles: SprayParticle[] = [];
  private spawnAccumulator = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create the foil spray canvas context.");
    this.context = context;
  }

  resize(width: number, height: number): void {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
  }

  render(frame: SprayFrame): void {
    const { context } = this;
    const scaleX = this.canvas.width / frame.viewportWidth;
    const scaleY = this.canvas.height / frame.viewportHeight;
    context.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    context.clearRect(0, 0, frame.viewportWidth, frame.viewportHeight);

    const heading = normalize([frame.heading.x, 0, frame.heading.z]);
    const slopeAlongHeading = frame.slopeX * heading[0] + frame.slopeZ * heading[2];
    const forward = normalize([
      heading[0],
      slopeAlongHeading,
      heading[2],
    ]);
    const right: Vec3 = [-heading[2], 0, heading[0]];
    const normal = cross(right, forward);
    const rollCos = Math.cos(frame.roll);
    const rollSin = Math.sin(frame.roll);
    const rolledRight: Vec3 = [
      right[0] * rollCos - normal[0] * rollSin,
      right[1] * rollCos - normal[1] * rollSin,
      right[2] * rollCos - normal[2] * rollSin,
    ];
    const rolledNormal: Vec3 = [
      normal[0] * rollCos + right[0] * rollSin,
      normal[1] * rollCos + right[1] * rollSin,
      normal[2] * rollCos + right[2] * rollSin,
    ];
    const speedKnots = frame.speedMetersPerSecond * KNOTS_PER_METER_PER_SECOND;
    const strength = Math.min(
      Math.max((speedKnots - SPRAY_START_KNOTS) / (SPRAY_FULL_KNOTS - SPRAY_START_KNOTS), 0),
      1,
    );

    this.advanceParticles(frame.deltaSeconds, frame, forward, rolledRight, rolledNormal, strength);
    for (const particle of this.particles) {
      const screenPoint = projectPointToScreen(
        frame.viewProjection,
        particle.position,
        frame.viewportWidth,
        frame.viewportHeight,
      );
      if (!screenPoint) continue;

      const fadeIn = Math.min(particle.age / 0.1, 1);
      const fadeOut = Math.min((particle.lifetime - particle.age) / 0.3, 1);
      const opacity = fadeIn * fadeOut * (0.3 + particle.strength * 0.55);
      const growth = 0.8 + (particle.age / particle.lifetime) * 0.35;
      context.beginPath();
      context.arc(screenPoint.x, screenPoint.y, particle.radius * growth, 0, 2 * Math.PI);
      context.fillStyle = `rgba(239, 249, 255, ${opacity})`;
      context.fill();
      context.lineWidth = 0.7;
      context.strokeStyle = `rgba(255, 255, 255, ${opacity})`;
      context.stroke();
    }
  }

  private advanceParticles(
    deltaSeconds: number,
    frame: SprayFrame,
    forward: Vec3,
    right: Vec3,
    normal: Vec3,
    strength: number,
  ): void {
    for (let index = this.particles.length - 1; index >= 0; index -= 1) {
      const particle = this.particles[index];
      particle.age += deltaSeconds;
      if (particle.age >= particle.lifetime) {
        this.particles.splice(index, 1);
        continue;
      }

      particle.position[0] += particle.velocity[0] * deltaSeconds;
      particle.position[1] += particle.velocity[1] * deltaSeconds;
      particle.position[2] += particle.velocity[2] * deltaSeconds;
      particle.velocity[1] -= 0.35 * deltaSeconds;
    }

    const speedKnots = frame.speedMetersPerSecond * KNOTS_PER_METER_PER_SECOND;
    if (deltaSeconds === 0 || speedKnots <= SPRAY_START_KNOTS) {
      if (speedKnots <= SPRAY_START_KNOTS) this.spawnAccumulator = 0;
      return;
    }

    const spawnRate = 10 + strength * 50;
    this.spawnAccumulator += deltaSeconds * spawnRate;
    while (this.spawnAccumulator >= 1) {
      this.spawnAccumulator -= 1;
      const jitterX = (Math.random() - 0.5) * 0.12;
      const jitterY = (Math.random() - 0.5) * 0.05;
      const jitterZ = (Math.random() - 0.5) * 0.08;
      const localX = jitterX;
      const localY = -0.64 + jitterY;
      const localZ = -0.08 + jitterZ;
      const origin: [number, number, number] = [
        frame.origin[0] +
          right[0] * localX +
          normal[0] * localY +
          forward[0] * localZ,
        frame.origin[1] +
          right[1] * localX +
          normal[1] * localY +
          forward[1] * localZ,
        frame.origin[2] +
          right[2] * localX +
          normal[2] * localY +
          forward[2] * localZ,
      ];

      const trailSpeed = frame.speedMetersPerSecond * (0.18 + strength * 0.04);
      const sideSpeed =
        (Math.random() * 2 - 1) * trailSpeed * (0.65 + strength * 0.15);
      const riseSpeed = 0.2 + Math.random() * 0.4 + strength * 0.15;
      this.particles.push({
        position: origin,
        velocity: [
          -forward[0] * trailSpeed + right[0] * sideSpeed + normal[0] * riseSpeed,
          -forward[1] * trailSpeed + right[1] * sideSpeed + normal[1] * riseSpeed,
          -forward[2] * trailSpeed + right[2] * sideSpeed + normal[2] * riseSpeed,
        ],
        age: 0,
        lifetime: 0.8 + strength * 0.45 + Math.random() * 0.2,
        radius: 1.5 + strength * 1.1 + Math.random() * 0.9,
        strength,
      });
      if (this.particles.length > MAX_SPRAY_PARTICLES) this.particles.shift();
    }
  }
}
