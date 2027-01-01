import wavesShader from "./shaders/waves.wgsl?raw";
import type { OceanConfig } from "./config";
import { buildInitialSpectrum, type DominantWaveMode } from "./spectrum";

const UNIFORM_BYTES = 32;
const BYTES_PER_POINT = 4 * Float32Array.BYTES_PER_ELEMENT;
// waves.wgsl fits every field in one layer without horizontal displacement, and needs two with it.
const MAX_LAYERS = 2;

function assertShaderCompiled(
  name: string,
  info: GPUCompilationInfo,
): void {
  const errors = info.messages.filter((message) => message.type === "error");
  if (errors.length > 0) {
    throw new Error(`${name} shader failed to compile:\n${errors.map((error) => error.message).join("\n")}`);
  }
}

function createStorageBuffer(
  device: GPUDevice,
  label: string,
  size: number,
  copyDestination = false,
): GPUBuffer {
  return device.createBuffer({
    label,
    size,
    usage: GPUBufferUsage.STORAGE | (copyDestination ? GPUBufferUsage.COPY_DST : 0),
  });
}

export class OceanCompute {
  readonly displacementTexture: GPUTexture;
  readonly derivativeTexture: GPUTexture;

  readonly resolution: number;
  private dominantModeTable: readonly DominantWaveMode[];
  private highestMode: number;
  private spectrumRealizedVariance: number;
  private readonly spectrumBuffer: GPUBuffer;
  private readonly rowsBuffer: GPUBuffer;
  private readonly uniformBuffer: GPUBuffer;
  private readonly rowsBindGroup: GPUBindGroup;
  private readonly columnsBindGroup: GPUBindGroup;
  private readonly buffers: GPUBuffer[];
  private readonly textures: GPUTexture[];

  private constructor(
    private readonly device: GPUDevice,
    private config: OceanConfig,
    private readonly rowsPipeline: GPUComputePipeline,
    private readonly columnsPipeline: GPUComputePipeline,
  ) {
    this.resolution = config.resolution;
    const count = this.resolution * this.resolution;
    const initialSpectrum = buildInitialSpectrum(config);
    this.dominantModeTable = initialSpectrum.dominantModes;
    this.highestMode = initialSpectrum.highestMode;
    this.spectrumRealizedVariance = initialSpectrum.realizedVariance;
    const h0 = initialSpectrum.coefficients;

    this.spectrumBuffer = createStorageBuffer(
      device,
      "Initial h0 spectrum",
      h0.byteLength,
      true,
    );
    device.queue.writeBuffer(this.spectrumBuffer, 0, h0);
    this.rowsBuffer = createStorageBuffer(
      device,
      "Transformed wave rows",
      count * BYTES_PER_POINT * MAX_LAYERS,
    );
    this.uniformBuffer = device.createBuffer({
      label: "Wave parameters",
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.displacementTexture = device.createTexture({
      label: "Displacement and slope fields",
      size: [this.resolution, this.resolution],
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.derivativeTexture = device.createTexture({
      label: "Horizontal displacement derivatives",
      size: [this.resolution, this.resolution],
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });

    this.rowsBindGroup = device.createBindGroup({
      label: "Wave row bindings",
      layout: this.rowsPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: this.spectrumBuffer } },
        { binding: 2, resource: { buffer: this.rowsBuffer } },
      ],
    });
    this.columnsBindGroup = device.createBindGroup({
      label: "Wave column bindings",
      layout: this.columnsPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 3, resource: { buffer: this.rowsBuffer } },
        { binding: 4, resource: this.displacementTexture.createView() },
        { binding: 5, resource: this.derivativeTexture.createView() },
      ],
    });

    this.buffers = [this.spectrumBuffer, this.rowsBuffer, this.uniformBuffer];
    this.textures = [this.displacementTexture, this.derivativeTexture];
  }

  static async create(device: GPUDevice, config: OceanConfig): Promise<OceanCompute> {
    const module = device.createShaderModule({ label: "Wave evolution and inverse FFT", code: wavesShader });
    assertShaderCompiled("Wave", await module.getCompilationInfo());
    const constants = { N: config.resolution };
    const [rowsPipeline, columnsPipeline] = await Promise.all([
      device.createComputePipelineAsync({
        label: "Evolve waves and transform rows",
        layout: "auto",
        compute: { module, entryPoint: "transformRows", constants },
      }),
      device.createComputePipelineAsync({
        label: "Transform columns and pack wave fields",
        layout: "auto",
        compute: { module, entryPoint: "transformColumns", constants },
      }),
    ]);
    return new OceanCompute(device, config, rowsPipeline, columnsPipeline);
  }

  get dominantModes(): readonly DominantWaveMode[] {
    return this.dominantModeTable;
  }

  get realizedVariance(): number {
    return this.spectrumRealizedVariance;
  }

  setConfig(config: OceanConfig): void {
    if (config.resolution !== this.resolution) {
      throw new Error("FFT resolution changed; create a new OceanCompute instance.");
    }
    this.config = config;
  }

  updateConfig(config: OceanConfig): void {
    if (config.resolution !== this.resolution) {
      throw new Error("FFT resolution changed; create a new OceanCompute instance.");
    }
    this.config = config;
    const spectrum = buildInitialSpectrum(config);
    this.dominantModeTable = spectrum.dominantModes;
    this.highestMode = spectrum.highestMode;
    this.spectrumRealizedVariance = spectrum.realizedVariance;
    this.device.queue.writeBuffer(this.spectrumBuffer, 0, spectrum.coefficients);
  }

  encode(
    encoder: GPUCommandEncoder,
    time: number,
    horizontalDisplacementFactor: number,
  ): void {
    const uniform = new ArrayBuffer(UNIFORM_BYTES);
    const view = new DataView(uniform);
    view.setFloat32(0, this.config.tileSize, true);
    view.setFloat32(4, 9.81, true);
    view.setFloat32(8, time, true);
    view.setFloat32(12, horizontalDisplacementFactor, true);
    view.setUint32(16, this.highestMode, true);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniform);

    const rows = Math.min(2 * this.highestMode + 1, this.resolution);
    const layers = horizontalDisplacementFactor === 0 ? 1 : MAX_LAYERS;
    const pass = encoder.beginComputePass({ label: "Ocean spectrum and inverse FFT" });
    pass.setPipeline(this.rowsPipeline);
    pass.setBindGroup(0, this.rowsBindGroup);
    pass.dispatchWorkgroups(rows, layers);

    pass.setPipeline(this.columnsPipeline);
    pass.setBindGroup(0, this.columnsBindGroup);
    pass.dispatchWorkgroups(this.resolution, layers);
    pass.end();
  }

  destroy(): void {
    for (const buffer of this.buffers) buffer.destroy();
    for (const texture of this.textures) texture.destroy();
  }
}
