import evolveShader from "./shaders/evolve.wgsl?raw";
import fftShader from "./shaders/fft.wgsl?raw";
import packShader from "./shaders/pack.wgsl?raw";
import type { OceanConfig } from "./config";
import { buildInitialSpectrum, type DominantWaveMode } from "./spectrum";

const FIELD_COUNT = 8;
const WORKGROUP_SIZE = 64;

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
  private spectrumRealizedVariance: number;
  private readonly spectrumBuffer: GPUBuffer;
  private readonly evolvedBuffer: GPUBuffer;
  private readonly pingBuffer: GPUBuffer;
  private readonly pongBuffer: GPUBuffer;
  private readonly evolveUniform: GPUBuffer;
  private readonly packUniform: GPUBuffer;
  private readonly evolvePipeline: GPUComputePipeline;
  private readonly fftPipeline: GPUComputePipeline;
  private readonly packPipeline: GPUComputePipeline;
  private readonly evolveBindGroup: GPUBindGroup;
  private readonly fftStages: Array<{ bindGroup: GPUBindGroup; workgroups: number }>;
  private readonly stageUniforms: GPUBuffer[];
  private readonly packBindGroup: GPUBindGroup;
  private readonly buffers: GPUBuffer[];
  private readonly textures: GPUTexture[];

  private constructor(
    private readonly device: GPUDevice,
    private config: OceanConfig,
  ) {
    this.resolution = config.resolution;
    const count = this.resolution * this.resolution;
    const fieldsBytes = count * FIELD_COUNT * 2 * Float32Array.BYTES_PER_ELEMENT;
    const initialSpectrum = buildInitialSpectrum(config);
    this.dominantModeTable = initialSpectrum.dominantModes;
    this.spectrumRealizedVariance = initialSpectrum.realizedVariance;
    const h0 = initialSpectrum.coefficients;

    this.spectrumBuffer = createStorageBuffer(
      device,
      "Initial h0 spectrum",
      h0.byteLength,
      true,
    );
    device.queue.writeBuffer(this.spectrumBuffer, 0, h0);
    this.evolvedBuffer = createStorageBuffer(device, "Evolved frequency fields", fieldsBytes);
    this.pingBuffer = createStorageBuffer(device, "FFT ping", fieldsBytes);
    this.pongBuffer = createStorageBuffer(device, "FFT pong", fieldsBytes);
    this.evolveUniform = device.createBuffer({
      label: "Wave evolution parameters",
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.packUniform = device.createBuffer({
      label: "FFT packing parameters",
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const evolveModule = device.createShaderModule({ label: "Wave evolution", code: evolveShader });
    const fftModule = device.createShaderModule({ label: "Radix-2 inverse FFT", code: fftShader });
    const packModule = device.createShaderModule({ label: "FFT texture packing", code: packShader });

    this.evolvePipeline = device.createComputePipeline({
      label: "Evolve wave spectrum",
      layout: "auto",
      compute: { module: evolveModule },
    });
    this.fftPipeline = device.createComputePipeline({
      label: "Inverse FFT butterfly",
      layout: "auto",
      compute: { module: fftModule },
    });
    this.packPipeline = device.createComputePipeline({
      label: "Pack wave fields",
      layout: "auto",
      compute: { module: packModule },
    });

    this.evolveBindGroup = device.createBindGroup({
      label: "Wave evolution bindings",
      layout: this.evolvePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.spectrumBuffer } },
        { binding: 1, resource: { buffer: this.evolvedBuffer } },
        { binding: 2, resource: { buffer: this.evolveUniform } },
      ],
    });

    this.fftStages = [];
    this.stageUniforms = [];
    let source = this.evolvedBuffer;
    let destination = this.pingBuffer;
    let stageIndex = 0;
    for (const axis of [0, 1]) {
      for (let span = 2; span <= this.resolution; span *= 2) {
        const stageUniform = device.createBuffer({
          label: `FFT stage ${stageIndex} parameters`,
          size: 16,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        this.stageUniforms.push(stageUniform);
        const stageParams = new Uint32Array([this.resolution, span, axis, FIELD_COUNT]);
        device.queue.writeBuffer(stageUniform, 0, stageParams);

        const bindGroup = device.createBindGroup({
          label: `FFT ${axis === 0 ? "horizontal" : "vertical"} stage ${span}`,
          layout: this.fftPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: source } },
            { binding: 1, resource: { buffer: destination } },
            { binding: 2, resource: { buffer: stageUniform } },
          ],
        });
        this.fftStages.push({
          bindGroup,
          workgroups: Math.ceil((count * FIELD_COUNT) / 2 / WORKGROUP_SIZE),
        });
        source = destination;
        destination = destination === this.pingBuffer ? this.pongBuffer : this.pingBuffer;
        stageIndex += 1;
      }
    }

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
    this.packBindGroup = device.createBindGroup({
      label: "Packed wave texture bindings",
      layout: this.packPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: source } },
        { binding: 1, resource: this.displacementTexture.createView() },
        { binding: 2, resource: this.derivativeTexture.createView() },
        { binding: 3, resource: { buffer: this.packUniform } },
      ],
    });

    const packParams = new Uint32Array(8);
    packParams[0] = this.resolution;
    device.queue.writeBuffer(this.packUniform, 0, packParams);

    this.buffers = [
      this.spectrumBuffer,
      this.evolvedBuffer,
      this.pingBuffer,
      this.pongBuffer,
      this.evolveUniform,
      this.packUniform,
      ...this.stageUniforms,
    ];
    this.textures = [this.displacementTexture, this.derivativeTexture];
  }

  static async create(device: GPUDevice, config: OceanConfig): Promise<OceanCompute> {
    const modules = [
      ["Evolution", evolveShader],
      ["FFT", fftShader],
      ["Packing", packShader],
    ] as const;
    const compilation = await Promise.all(
      modules.map(async ([name, code]) => {
        const module = device.createShaderModule({ label: name, code });
        return { name, info: await module.getCompilationInfo() };
      }),
    );
    for (const { name, info } of compilation) assertShaderCompiled(name, info);
    return new OceanCompute(device, config);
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
    this.spectrumRealizedVariance = spectrum.realizedVariance;
    this.device.queue.writeBuffer(this.spectrumBuffer, 0, spectrum.coefficients);
  }

  encode(
    encoder: GPUCommandEncoder,
    time: number,
    horizontalDisplacementFactor: number,
  ): void {
    const uniform = new ArrayBuffer(48);
    const view = new DataView(uniform);
    view.setUint32(0, this.resolution, true);
    view.setFloat32(4, this.config.tileSize, true);
    view.setFloat32(8, 9.81, true);
    view.setFloat32(12, time, true);
    view.setFloat32(16, horizontalDisplacementFactor, true);
    this.device.queue.writeBuffer(this.evolveUniform, 0, uniform);

    const pass = encoder.beginComputePass({ label: "Ocean spectrum and inverse FFT" });
    pass.setPipeline(this.evolvePipeline);
    pass.setBindGroup(0, this.evolveBindGroup);
    pass.dispatchWorkgroups(Math.ceil((this.resolution * this.resolution) / WORKGROUP_SIZE));

    pass.setPipeline(this.fftPipeline);
    for (const stage of this.fftStages) {
      pass.setBindGroup(0, stage.bindGroup);
      pass.dispatchWorkgroups(stage.workgroups);
    }

    pass.setPipeline(this.packPipeline);
    pass.setBindGroup(0, this.packBindGroup);
    pass.dispatchWorkgroups(Math.ceil((this.resolution * this.resolution) / WORKGROUP_SIZE));
    pass.end();
  }

  destroy(): void {
    for (const buffer of this.buffers) buffer.destroy();
    for (const texture of this.textures) texture.destroy();
  }
}
