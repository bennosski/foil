import waterShader from "../ocean/shaders/water.wgsl?raw";
import type { OceanConfig } from "../ocean/config";
import { OceanCompute } from "../ocean/gpuCompute";
import riderShader from "./rider.wgsl?raw";
import { cameraMatrix, type CameraHeading, type CameraPosition } from "./math";

const GRID_SEGMENTS_X = 320;
const GRID_SEGMENTS_Z = 320;
const SIDE_GRID_SEGMENTS_X = GRID_SEGMENTS_X / 4;
const FLOATS_PER_VERTEX = 3;
const RIDER_FLOATS_PER_VERTEX = 6;

interface RiderMesh {
  vertices: Float32Array;
  indices: Uint32Array;
}

function appendBox(
  vertices: number[],
  indices: number[],
  center: readonly [number, number, number],
  size: readonly [number, number, number],
  color: readonly [number, number, number],
  rotation: readonly [number, number, number] = [0, 0, 0],
): void {
  const [cx, cy, cz] = center;
  const [hx, hy, hz] = size.map((dimension) => dimension / 2);
  const [rotationX, rotationY, rotationZ] = rotation;
  const cosX = Math.cos(rotationX);
  const sinX = Math.sin(rotationX);
  const cosY = Math.cos(rotationY);
  const sinY = Math.sin(rotationY);
  const cosZ = Math.cos(rotationZ);
  const sinZ = Math.sin(rotationZ);
  const corners: readonly (readonly [number, number, number])[] = [
    [cx - hx, cy - hy, cz - hz],
    [cx + hx, cy - hy, cz - hz],
    [cx - hx, cy + hy, cz - hz],
    [cx + hx, cy + hy, cz - hz],
    [cx - hx, cy - hy, cz + hz],
    [cx + hx, cy - hy, cz + hz],
    [cx - hx, cy + hy, cz + hz],
    [cx + hx, cy + hy, cz + hz],
  ];
  const start = vertices.length / RIDER_FLOATS_PER_VERTEX;
  for (const [x, y, z] of corners) {
    const localX = x - cx;
    const localY = y - cy;
    const localZ = z - cz;
    const rotatedY = localY * cosX - localZ * sinX;
    const rotatedZ = localY * sinX + localZ * cosX;
    const yawedX = localX * cosY + rotatedZ * sinY;
    const yawedZ = -localX * sinY + rotatedZ * cosY;
    vertices.push(
      cx + yawedX * cosZ - rotatedY * sinZ,
      cy + yawedX * sinZ + rotatedY * cosZ,
      cz + yawedZ,
      ...color,
    );
  }
  const boxIndices = [
    0, 2, 1, 1, 2, 3,
    4, 5, 6, 5, 7, 6,
    0, 4, 2, 4, 6, 2,
    1, 3, 5, 3, 7, 5,
    0, 1, 4, 1, 5, 4,
    2, 6, 3, 6, 7, 3,
  ];
  for (const index of boxIndices) indices.push(start + index);
}

function appendCapsule(
  vertices: number[],
  indices: number[],
  center: readonly [number, number, number],
  radius: number,
  straightHeight: number,
  color: readonly [number, number, number],
  rotationZ = 0,
): void {
  const segments = 14;
  const halfStraight = straightHeight / 2;
  const cosRotation = Math.cos(rotationZ);
  const sinRotation = Math.sin(rotationZ);
  const rings: readonly (readonly [number, number])[] = [
    [-halfStraight - radius, 0],
    [-halfStraight - radius * 0.7, radius * 0.7],
    [-halfStraight, radius],
    [halfStraight, radius],
    [halfStraight + radius * 0.7, radius * 0.7],
    [halfStraight + radius, 0],
  ];
  const start = vertices.length / RIDER_FLOATS_PER_VERTEX;
  for (const [height, ringRadius] of rings) {
    for (let segment = 0; segment < segments; segment += 1) {
      const angle = (2 * Math.PI * segment) / segments;
      const localX = Math.cos(angle) * ringRadius;
      vertices.push(
        center[0] + localX * cosRotation - height * sinRotation,
        center[1] + localX * sinRotation + height * cosRotation,
        center[2] + Math.sin(angle) * ringRadius,
        ...color,
      );
    }
  }
  for (let ring = 0; ring < rings.length - 1; ring += 1) {
    for (let segment = 0; segment < segments; segment += 1) {
      const next = (segment + 1) % segments;
      const a = start + ring * segments + segment;
      const b = start + ring * segments + next;
      const c = start + (ring + 1) * segments + segment;
      const d = start + (ring + 1) * segments + next;
      indices.push(a, c, b, b, c, d);
    }
  }
}

function appendPlanformPrism(
  vertices: number[],
  indices: number[],
  outline: readonly (readonly [number, number])[],
  centerY: number,
  thickness: number,
  color: readonly [number, number, number],
): void {
  const start = vertices.length / RIDER_FLOATS_PER_VERTEX;
  const topY = centerY + thickness / 2;
  const bottomY = centerY - thickness / 2;
  const centerX = outline.reduce((sum, point) => sum + point[0], 0) / outline.length;
  const centerZ = outline.reduce((sum, point) => sum + point[1], 0) / outline.length;

  vertices.push(centerX, topY, centerZ, ...color);
  vertices.push(centerX, bottomY, centerZ, ...color);
  for (const [x, z] of outline) vertices.push(x, topY, z, ...color);
  for (const [x, z] of outline) vertices.push(x, bottomY, z, ...color);

  const topStart = start + 2;
  const bottomStart = topStart + outline.length;
  for (let point = 0; point < outline.length; point += 1) {
    const next = (point + 1) % outline.length;
    const top = topStart + point;
    const nextTop = topStart + next;
    const bottom = bottomStart + point;
    const nextBottom = bottomStart + next;
    indices.push(start, top, nextTop);
    indices.push(start + 1, nextBottom, bottom);
    indices.push(top, bottom, nextTop, nextTop, bottom, nextBottom);
  }
}

function appendFoilWing(
  vertices: number[],
  indices: number[],
  centerY: number,
  centerZ: number,
  span: number,
  rootChord: number,
  tipChord: number,
  sweep: number,
  thickness: number,
  color: readonly [number, number, number],
): void {
  const halfSpan = span / 2;
  const innerSpan = halfSpan * 0.72;
  const rootHalfChord = rootChord / 2;
  const tipHalfChord = tipChord / 2;
  const innerSweep = sweep * 0.45;
  const outline: readonly (readonly [number, number])[] = [
    [-halfSpan, centerZ - sweep - tipHalfChord],
    [-innerSpan, centerZ - innerSweep - rootHalfChord],
    [innerSpan, centerZ - innerSweep - rootHalfChord],
    [halfSpan, centerZ - sweep - tipHalfChord],
    [halfSpan, centerZ - sweep + tipHalfChord],
    [innerSpan, centerZ - innerSweep + rootHalfChord],
    [-innerSpan, centerZ - innerSweep + rootHalfChord],
    [-halfSpan, centerZ - sweep + tipHalfChord],
  ];
  appendPlanformPrism(vertices, indices, outline, centerY, thickness, color);
}

function appendTorso(
  vertices: number[],
  indices: number[],
  color: readonly [number, number, number],
): void {
  const profile: readonly (readonly [number, number, number, number])[] = [
    [0.64, 0, 0.085, 0.11],
    [0.67, 0, 0.11, 0.14],
    [0.73, 0.005, 0.13, 0.155],
    [0.78, 0.01, 0.12, 0.14],
    [0.83, 0.012, 0.095, 0.12],
    [0.9, 0.015, 0.102, 0.125],
    [0.98, 0.018, 0.122, 0.15],
    [1.06, 0.02, 0.145, 0.16],
    [1.12, 0.022, 0.15, 0.145],
    [1.17, 0.025, 0.105, 0.11],
    [1.19, 0.025, 0.075, 0.08],
  ];
  const segments = 16;
  const start = vertices.length / RIDER_FLOATS_PER_VERTEX;

  for (const [y, centerX, radiusX, radiusZ] of profile) {
    for (let segment = 0; segment < segments; segment += 1) {
      const angle = (2 * Math.PI * segment) / segments;
      vertices.push(
        centerX + Math.cos(angle) * radiusX,
        y,
        Math.sin(angle) * radiusZ,
        ...color,
      );
    }
  }

  for (let ring = 0; ring < profile.length - 1; ring += 1) {
    for (let segment = 0; segment < segments; segment += 1) {
      const next = (segment + 1) % segments;
      const a = start + ring * segments + segment;
      const b = start + ring * segments + next;
      const c = start + (ring + 1) * segments + segment;
      const d = start + (ring + 1) * segments + next;
      indices.push(a, c, b, b, c, d);
    }
  }

  const firstRing = profile[0];
  const lastRing = profile[profile.length - 1];
  const bottomCenter = vertices.length / RIDER_FLOATS_PER_VERTEX;
  vertices.push(firstRing[1], firstRing[0], 0, ...color);
  const topCenter = vertices.length / RIDER_FLOATS_PER_VERTEX;
  vertices.push(lastRing[1], lastRing[0], 0, ...color);
  const lastRingStart = start + (profile.length - 1) * segments;
  for (let segment = 0; segment < segments; segment += 1) {
    const next = (segment + 1) % segments;
    indices.push(bottomCenter, start + next, start + segment);
    indices.push(topCenter, lastRingStart + segment, lastRingStart + next);
  }
}

function createRiderMesh(): RiderMesh {
  const vertices: number[] = [];
  const indices: number[] = [];
  const BOARD_WIDTH_SCALE = 1.1;
  const BOARD_LENGTH_SCALE = 1.2;
  const boardOutline: readonly (readonly [number, number])[] = [
    [0, -0.72],
    [0.14, -0.68],
    [0.18, -0.55],
    [0.18, 0.47],
    [0.12, 0.64],
    [0, 0.73],
    [-0.12, 0.64],
    [-0.18, 0.47],
    [-0.18, -0.55],
    [-0.14, -0.68],
  ].map(([x, z]) => [x * BOARD_WIDTH_SCALE, z * BOARD_LENGTH_SCALE] as const);
  const wetsuit: readonly [number, number, number] = [0.035, 0.043, 0.052];
  const boots: readonly [number, number, number] = [0.055, 0.064, 0.074];

  appendPlanformPrism(vertices, indices, boardOutline, 0.08, 0.075, [0.78, 0.68, 0.25]);
  appendBox(vertices, indices, [0, -0.27, -0.06], [0.06, 0.67, 0.075], [0.055, 0.12, 0.15]);
  appendBox(vertices, indices, [0, -0.58, -0.38], [0.06, 0.07, 0.72], [0.06, 0.11, 0.14]);
  appendFoilWing(vertices, indices, -0.64, -0.08, 1.1, 0.15, 0.035, 0.07, 0.045, [0.08, 0.19, 0.23]);
  appendFoilWing(vertices, indices, -0.58, -0.63, 0.4, 0.08, 0.03, 0.035, 0.035, [0.07, 0.14, 0.17]);

  appendCapsule(vertices, indices, [0, 0.18, 0.31], 0.055, 0.12, boots, Math.PI / 2);
  appendCapsule(vertices, indices, [0, 0.18, -0.31], 0.055, 0.12, boots, Math.PI / 2);
  appendBox(vertices, indices, [0, 0.37, 0.23], [0.11, 0.28, 0.12], wetsuit, [-0.45, 0, 0]);
  appendBox(vertices, indices, [0, 0.37, -0.23], [0.11, 0.28, 0.12], wetsuit, [0.45, 0, 0]);
  appendBox(vertices, indices, [0, 0.57, 0.12], [0.14, 0.28, 0.14], wetsuit, [-0.3, 0, 0]);
  appendBox(vertices, indices, [0, 0.57, -0.12], [0.14, 0.28, 0.14], wetsuit, [0.3, 0, 0]);
  for (const side of [-1, 1]) {
    appendCapsule(vertices, indices, [0, 0.25, side * 0.29], 0.045, 0.09, wetsuit);
  }
  appendTorso(vertices, indices, wetsuit);
  for (const side of [-1, 1]) {
    appendCapsule(vertices, indices, [side * 0.17, 1.075, 0.1], 0.052, 0.12, wetsuit, -side * 1.65);
    appendCapsule(vertices, indices, [side * 0.28, 1.055, 0.1], 0.044, 0.1, wetsuit, -side * 1.72);
  }
  appendCapsule(vertices, indices, [0.04, 1.3, 0], 0.085, 0.09, [0.015, 0.02, 0.026]);

  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices) };
}

function createMesh(config: OceanConfig): { vertices: Float32Array; indices: Uint32Array } {
  const rowLength = GRID_SEGMENTS_X + 1;
  const vertices = new Float32Array(
    (GRID_SEGMENTS_Z + 1) * rowLength * FLOATS_PER_VERTEX,
  );
  let vertex = 0;
  for (let iz = 0; iz <= GRID_SEGMENTS_Z; iz += 1) {
    const z = (-config.patchDepth * iz) / GRID_SEGMENTS_Z;
    for (let ix = 0; ix <= GRID_SEGMENTS_X; ix += 1) {
      const x = -config.patchWidth / 2 + (config.patchWidth * ix) / GRID_SEGMENTS_X;
      vertices[vertex++] = x;
      vertices[vertex++] = 0;
      vertices[vertex++] = z;
    }
  }

  const indices = new Uint32Array(GRID_SEGMENTS_X * GRID_SEGMENTS_Z * 6);
  let index = 0;
  for (let iz = 0; iz < GRID_SEGMENTS_Z; iz += 1) {
    for (let ix = 0; ix < GRID_SEGMENTS_X; ix += 1) {
      const a = iz * rowLength + ix;
      const b = a + 1;
      const c = a + rowLength;
      const d = c + 1;
      indices[index++] = a;
      indices[index++] = b;
      indices[index++] = c;
      indices[index++] = b;
      indices[index++] = d;
      indices[index++] = c;
    }
  }
  return { vertices, indices };
}

function createSideMesh(config: OceanConfig): { vertices: Float32Array; indices: Uint32Array } {
  const rowLength = SIDE_GRID_SEGMENTS_X + 1;
  const verticesPerPatch = (GRID_SEGMENTS_Z + 1) * rowLength;
  const bounds: readonly (readonly [number, number])[] = [
    [-1.5 * config.patchWidth, -0.5 * config.patchWidth],
    [0.5 * config.patchWidth, 1.5 * config.patchWidth],
  ];
  const vertices = new Float32Array(bounds.length * verticesPerPatch * FLOATS_PER_VERTEX);
  const indices = new Uint32Array(
    bounds.length * SIDE_GRID_SEGMENTS_X * GRID_SEGMENTS_Z * 6,
  );
  let index = 0;

  for (let patch = 0; patch < bounds.length; patch += 1) {
    const vertexOffset = patch * verticesPerPatch;
    const [xStart, xEnd] = bounds[patch];
    let vertex = vertexOffset * FLOATS_PER_VERTEX;
    for (let iz = 0; iz <= GRID_SEGMENTS_Z; iz += 1) {
      const z = (-config.patchDepth * iz) / GRID_SEGMENTS_Z;
      for (let ix = 0; ix <= SIDE_GRID_SEGMENTS_X; ix += 1) {
        const x = xStart + ((xEnd - xStart) * ix) / SIDE_GRID_SEGMENTS_X;
        vertices[vertex++] = x;
        vertices[vertex++] = 0;
        vertices[vertex++] = z;
      }
    }

    for (let iz = 0; iz < GRID_SEGMENTS_Z; iz += 1) {
      for (let ix = 0; ix < SIDE_GRID_SEGMENTS_X; ix += 1) {
        const a = vertexOffset + iz * rowLength + ix;
        const b = a + 1;
        const c = a + rowLength;
        const d = c + 1;
        indices[index++] = a;
        indices[index++] = b;
        indices[index++] = c;
        indices[index++] = b;
        indices[index++] = d;
        indices[index++] = c;
      }
    }
  }
  return { vertices, indices };
}

function debugMode(view: OceanConfig["debugView"]): number {
  if (view === "normals") return 1;
  if (view === "heatmap") return 2;
  return 0;
}

export class OceanRenderer {
  private readonly uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(36);
  private readonly riderUniformBuffer: GPUBuffer;
  private readonly riderUniformData = new Float32Array(28);
  private readonly vertexBuffer: GPUBuffer;
  private readonly indexBuffer: GPUBuffer;
  private readonly sideVertexBuffer: GPUBuffer;
  private readonly sideIndexBuffer: GPUBuffer;
  private readonly riderVertexBuffer: GPUBuffer;
  private readonly riderIndexBuffer: GPUBuffer;
  private readonly indexCount: number;
  private readonly sideIndexCount: number;
  private readonly riderIndexCount: number;
  private readonly pipeline: GPURenderPipeline;
  private readonly riderPipeline: GPURenderPipeline;
  private readonly bindGroup: GPUBindGroup;
  private readonly riderBindGroup: GPUBindGroup;
  private readonly sampler: GPUSampler;
  private depthTexture?: GPUTexture;
  private depthWidth = 0;
  private depthHeight = 0;

  private constructor(
    private readonly device: GPUDevice,
    private readonly canvas: HTMLCanvasElement,
    private readonly canvasContext: GPUCanvasContext,
    compute: OceanCompute,
    config: OceanConfig,
    pipeline: GPURenderPipeline,
    riderPipeline: GPURenderPipeline,
  ) {
    this.pipeline = pipeline;
    this.riderPipeline = riderPipeline;
    this.uniformBuffer = device.createBuffer({
      label: "Camera and water shading uniforms",
      size: 144,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.riderUniformBuffer = device.createBuffer({
      label: "Rider marker uniforms",
      size: 112,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const { vertices, indices } = createMesh(config);
    this.vertexBuffer = device.createBuffer({
      label: "40 by 40 meter water patch mesh",
      size: vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.indexBuffer = device.createBuffer({
      label: "Water patch triangle indices",
      size: indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.vertexBuffer, 0, vertices);
    device.queue.writeBuffer(this.indexBuffer, 0, indices);
    this.indexCount = indices.length;

    const sideMesh = createSideMesh(config);
    this.sideVertexBuffer = device.createBuffer({
      label: "Low-resolution lateral water strips",
      size: sideMesh.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.sideIndexBuffer = device.createBuffer({
      label: "Lateral water strip triangle indices",
      size: sideMesh.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.sideVertexBuffer, 0, sideMesh.vertices);
    device.queue.writeBuffer(this.sideIndexBuffer, 0, sideMesh.indices);
    this.sideIndexCount = sideMesh.indices.length;

    const riderMesh = createRiderMesh();
    this.riderVertexBuffer = device.createBuffer({
      label: "Rider board, mast, and capsule vertices",
      size: riderMesh.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.riderIndexBuffer = device.createBuffer({
      label: "Rider marker triangle indices",
      size: riderMesh.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.riderVertexBuffer, 0, riderMesh.vertices);
    device.queue.writeBuffer(this.riderIndexBuffer, 0, riderMesh.indices);
    this.riderIndexCount = riderMesh.indices.length;

    this.sampler = device.createSampler({
      label: "Periodic wave field sampler",
      addressModeU: "repeat",
      addressModeV: "repeat",
      minFilter: "linear",
      magFilter: "linear",
    });
    this.bindGroup = device.createBindGroup({
      label: "Water rendering bindings",
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: compute.displacementTexture.createView() },
        { binding: 2, resource: compute.derivativeTexture.createView() },
        { binding: 3, resource: this.sampler },
      ],
    });
    this.riderBindGroup = device.createBindGroup({
      label: "Rider marker rendering bindings",
      layout: riderPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.riderUniformBuffer } }],
    });
  }

  static async create(
    device: GPUDevice,
    canvas: HTMLCanvasElement,
    canvasContext: GPUCanvasContext,
    format: GPUTextureFormat,
    compute: OceanCompute,
    config: OceanConfig,
  ): Promise<OceanRenderer> {
    const module = device.createShaderModule({ label: "Water surface renderer", code: waterShader });
    const compilation = await module.getCompilationInfo();
    const errors = compilation.messages.filter((message) => message.type === "error");
    if (errors.length > 0) {
      throw new Error(`Water renderer shader failed to compile:\n${errors.map((error) => error.message).join("\n")}`);
    }

    const riderModule = device.createShaderModule({ label: "Rider and foil marker", code: riderShader });
    const riderCompilation = await riderModule.getCompilationInfo();
    const riderErrors = riderCompilation.messages.filter((message) => message.type === "error");
    if (riderErrors.length > 0) {
      throw new Error(`Rider marker shader failed to compile:\n${riderErrors.map((error) => error.message).join("\n")}`);
    }

    const pipeline = await device.createRenderPipelineAsync({
      label: "Shaded ocean surface",
      layout: "auto",
      vertex: {
        module,
        entryPoint: "vertexMain",
        buffers: [
          {
            arrayStride: FLOATS_PER_VERTEX * Float32Array.BYTES_PER_ELEMENT,
            attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: "fragmentMain",
        targets: [{ format }],
      },
      primitive: {
        topology: "triangle-list",
        cullMode: "none",
      },
      depthStencil: {
        format: "depth24plus",
        depthWriteEnabled: true,
        depthCompare: "less",
      },
    });

    const riderPipeline = await device.createRenderPipelineAsync({
      label: "Rider and foil placeholder",
      layout: "auto",
      vertex: {
        module: riderModule,
        entryPoint: "vertexMain",
        buffers: [
          {
            arrayStride: RIDER_FLOATS_PER_VERTEX * Float32Array.BYTES_PER_ELEMENT,
            attributes: [
              { shaderLocation: 0, offset: 0, format: "float32x3" },
              { shaderLocation: 1, offset: 12, format: "float32x3" },
            ],
          },
        ],
      },
      fragment: {
        module: riderModule,
        entryPoint: "fragmentMain",
        targets: [{ format }],
      },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: {
        format: "depth24plus",
        depthWriteEnabled: true,
        depthCompare: "less",
      },
    });

    return new OceanRenderer(device, canvas, canvasContext, compute, config, pipeline, riderPipeline);
  }

  resize(width: number, height: number): void {
    if (width === this.depthWidth && height === this.depthHeight) return;
    this.depthTexture?.destroy();
    this.depthTexture = this.device.createTexture({
      label: "Ocean depth buffer",
      size: [width, height],
      format: "depth24plus",
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthWidth = width;
    this.depthHeight = height;
  }

  encode(
    encoder: GPUCommandEncoder,
    config: OceanConfig,
    time: number,
    cameraPosition: CameraPosition,
    headingXZ: CameraHeading,
    cameraHeight: number,
    riderPosition: CameraPosition,
    riderSurfaceHeight: number,
    riderSlopeX: number,
    riderSlopeZ: number,
  ): void {
    const width = Math.max(1, this.canvas.width);
    const height = Math.max(1, this.canvas.height);
    this.resize(width, height);

    const camera = cameraMatrix(
      width / height,
      cameraHeight,
      config.pitchDeg,
      cameraPosition,
      headingXZ,
    );
    const uniform = this.uniformData;
    uniform.set(camera.viewProjection, 0);
    uniform.set([camera.position[0], camera.position[1], camera.position[2], 1], 16);
    uniform.set([-0.42, 0.82, 0.38, 0], 20);
    uniform.set([time, debugMode(config.debugView), config.tileSize, config.patchDepth], 24);
    uniform.set(
      [cameraPosition.x, 0, cameraPosition.z, config.patchWidth * 1.5],
      28,
    );
    uniform.set(
      [headingXZ.x, 0, headingXZ.z, config.showMeshOutlines ? 1 : 0],
      32,
    );
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniform);
    this.riderUniformData.set(camera.viewProjection, 0);
    this.riderUniformData.set(
      [riderPosition.x, riderSurfaceHeight, riderPosition.z, 1],
      16,
    );
    this.riderUniformData.set([headingXZ.x, 0, headingXZ.z, 0], 20);
    this.riderUniformData.set([riderSlopeX, 0, riderSlopeZ, 0], 24);
    this.device.queue.writeBuffer(this.riderUniformBuffer, 0, this.riderUniformData);

    const colorView = this.canvasContext.getCurrentTexture().createView();
    const renderPass = encoder.beginRenderPass({
      label: "Ocean surface",
      colorAttachments: [
        {
          view: colorView,
          clearValue: { r: 0.56, g: 0.72, b: 0.77, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
      depthStencilAttachment: {
        view: this.depthTexture!.createView(),
        depthClearValue: 1,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    });
    renderPass.setPipeline(this.pipeline);
    renderPass.setBindGroup(0, this.bindGroup);
    renderPass.setVertexBuffer(0, this.vertexBuffer);
    renderPass.setIndexBuffer(this.indexBuffer, "uint32");
    renderPass.drawIndexed(this.indexCount);
    renderPass.setVertexBuffer(0, this.sideVertexBuffer);
    renderPass.setIndexBuffer(this.sideIndexBuffer, "uint32");
    renderPass.drawIndexed(this.sideIndexCount);
    renderPass.end();

    const riderPass = encoder.beginRenderPass({
      label: "Rider and foil marker with self-occlusion",
      colorAttachments: [{ view: colorView, loadOp: "load", storeOp: "store" }],
      depthStencilAttachment: {
        view: this.depthTexture!.createView(),
        depthClearValue: 1,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      },
    });
    riderPass.setPipeline(this.riderPipeline);
    riderPass.setBindGroup(0, this.riderBindGroup);
    riderPass.setVertexBuffer(0, this.riderVertexBuffer);
    riderPass.setIndexBuffer(this.riderIndexBuffer, "uint32");
    riderPass.drawIndexed(this.riderIndexCount);
    riderPass.end();
  }

  destroy(): void {
    this.uniformBuffer.destroy();
    this.riderUniformBuffer.destroy();
    this.vertexBuffer.destroy();
    this.indexBuffer.destroy();
    this.sideVertexBuffer.destroy();
    this.sideIndexBuffer.destroy();
    this.riderVertexBuffer.destroy();
    this.riderIndexBuffer.destroy();
    this.depthTexture?.destroy();
  }
}
