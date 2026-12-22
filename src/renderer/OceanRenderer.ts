import waterShader from "../ocean/shaders/water.wgsl?raw";
import type { OceanConfig } from "../ocean/config";
import { OceanCompute } from "../ocean/gpuCompute";
import { cameraMatrix, type CameraPosition } from "./math";

const GRID_SEGMENTS_X = 320;
const GRID_SEGMENTS_Z = 160;
const FLOATS_PER_VERTEX = 3;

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

function debugMode(view: OceanConfig["debugView"]): number {
  if (view === "normals") return 1;
  if (view === "heatmap") return 2;
  return 0;
}

export class OceanRenderer {
  private readonly uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(36);
  private readonly vertexBuffer: GPUBuffer;
  private readonly indexBuffer: GPUBuffer;
  private readonly indexCount: number;
  private readonly pipeline: GPURenderPipeline;
  private readonly bindGroup: GPUBindGroup;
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
  ) {
    this.pipeline = pipeline;
    this.uniformBuffer = device.createBuffer({
      label: "Camera and water shading uniforms",
      size: 144,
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

    return new OceanRenderer(device, canvas, canvasContext, compute, config, pipeline);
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
    cameraHeight: number,
    probePosition: CameraPosition,
  ): void {
    const width = Math.max(1, this.canvas.width);
    const height = Math.max(1, this.canvas.height);
    this.resize(width, height);

    const camera = cameraMatrix(width / height, cameraHeight, config.pitchDeg, cameraPosition);
    const uniform = this.uniformData;
    uniform.set(camera.viewProjection, 0);
    uniform.set([camera.position[0], camera.position[1], camera.position[2], 1], 16);
    uniform.set([-0.42, 0.82, 0.38, 0], 20);
    uniform.set([time, debugMode(config.debugView), config.tileSize, config.patchDepth], 24);
    uniform.set([cameraPosition.x, 0, cameraPosition.z, 0], 28);
    uniform.set(
      [probePosition.x, 0, probePosition.z, config.showProbeMarker ? 1 : 0],
      32,
    );
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniform);

    const renderPass = encoder.beginRenderPass({
      label: "Ocean surface",
      colorAttachments: [
        {
          view: this.canvasContext.getCurrentTexture().createView(),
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
    renderPass.end();
  }

  destroy(): void {
    this.uniformBuffer.destroy();
    this.vertexBuffer.destroy();
    this.indexBuffer.destroy();
    this.depthTexture?.destroy();
  }
}
