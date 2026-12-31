struct WaveParams {
  tileSize: f32,
  gravity: f32,
  time: f32,
  horizontalDisplacementFactor: f32,
  highestMode: u32,
};

// Grid points per side: 256 or 512.
override N: u32 = 512u;
// Points each of the 64 invocations transforms at once: 4 or 8.
override RADIX: u32 = N / 64u;

const LANES = 64u;
const TAU = 6.28318530718;
const SQRT_HALF = 0.70710678118;

@group(0) @binding(0) var<uniform> params: WaveParams;
@group(0) @binding(1) var<storage, read> h0: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> rowOutput: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> rowInput: array<vec4<f32>>;
@group(0) @binding(4) var displacementOutput: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var derivativeOutput: texture_storage_2d<rgba16float, write>;

// A workgroup transforms one row or column in this on-chip memory. Storing every FFT stage in a buffer
// instead left neighboring invocations reading 4096 bytes apart, one 512-point row, which stalls some GPUs.
var<workgroup> line: array<vec4<f32>, 512>;
var<private> points: array<vec4<f32>, 8>;

fn multiplyComplex(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

// Each vec4 holds two complex numbers, so the FFT runs on two grids at once.
fn multiplyPair(a: vec4<f32>, b: vec2<f32>) -> vec4<f32> {
  return vec4<f32>(multiplyComplex(a.xy, b), multiplyComplex(a.zw, b));
}

fn multiplyPairByI(a: vec4<f32>) -> vec4<f32> {
  return vec4<f32>(-a.y, a.x, -a.w, a.z);
}

fn inverseDft4(a: vec4<f32>, b: vec4<f32>, c: vec4<f32>, d: vec4<f32>) -> array<vec4<f32>, 4> {
  let evenSum = a + c;
  let evenDifference = a - c;
  let oddSum = b + d;
  let oddDifference = multiplyPairByI(b - d);
  return array<vec4<f32>, 4>(
    evenSum + oddSum,
    evenDifference + oddDifference,
    evenSum - oddSum,
    evenDifference - oddDifference,
  );
}

fn inverseButterfly() {
  if (RADIX == 4u) {
    let result = inverseDft4(points[0], points[1], points[2], points[3]);
    points[0] = result[0];
    points[1] = result[1];
    points[2] = result[2];
    points[3] = result[3];
    return;
  }

  let even = inverseDft4(points[0], points[2], points[4], points[6]);
  let odd = inverseDft4(points[1], points[3], points[5], points[7]);
  let odd1 = multiplyPair(odd[1], vec2<f32>(SQRT_HALF, SQRT_HALF));
  let odd2 = multiplyPairByI(odd[2]);
  let odd3 = multiplyPair(odd[3], vec2<f32>(-SQRT_HALF, SQRT_HALF));
  points[0] = even[0] + odd[0];
  points[1] = even[1] + odd1;
  points[2] = even[2] + odd2;
  points[3] = even[3] + odd3;
  points[4] = even[0] - odd[0];
  points[5] = even[1] - odd1;
  points[6] = even[2] - odd2;
  points[7] = even[3] - odd3;
}

fn applyTwiddles(position: u32, span: u32) {
  for (var i = 1u; i < RADIX; i += 1u) {
    let turns = f32(i * position) / f32(span * RADIX);
    // WGSL only guarantees sin and cos accuracy between -pi and pi.
    let angle = TAU * (turns - round(turns));
    points[i] = multiplyPair(points[i], vec2<f32>(cos(angle), sin(angle)));
  }
}

fn readLine(lane: u32) {
  for (var i = 0u; i < RADIX; i += 1u) {
    points[i] = line[lane + i * LANES];
  }
}

fn transformStage(lane: u32, span: u32) {
  readLine(lane);
  workgroupBarrier();
  applyTwiddles(lane % span, span);
  inverseButterfly();
  let first = (lane / span) * span * RADIX + lane % span;
  for (var i = 0u; i < RADIX; i += 1u) {
    line[first + i * span] = points[i];
  }
  workgroupBarrier();
}

// Stockham FFT: the output comes out in order, so no bit reversal is needed.
fn transformLine(lane: u32) {
  inverseButterfly();
  for (var i = 0u; i < RADIX; i += 1u) {
    line[lane * RADIX + i] = points[i];
  }
  workgroupBarrier();

  // Keep these stages written out. A loop around their barriers gave wrong waves at 256 on an Adreno X1-85.
  if (RADIX == 8u) {
    transformStage(lane, 8u);
  } else {
    transformStage(lane, 4u);
    transformStage(lane, 16u);
  }

  readLine(lane);
  applyTwiddles(lane, LANES);
  inverseButterfly();
}

fn signedMode(index: u32) -> i32 {
  return select(i32(index) - i32(N), i32(index), index < N / 2u);
}

// Evolves one wave and packs its fields. The finished fields are all real, so a pair A and B can share one
// complex transform as A + iB. Without horizontal displacement they fit in layer 0; with it they fill both.
fn packedWave(ix: u32, iz: u32, layer: u32) -> vec4<f32> {
  let mode = vec2<i32>(signedMode(ix), signedMode(iz));
  if (all(mode == vec2<i32>(0)) || any(abs(mode) > vec2<i32>(i32(params.highestMode)))) {
    return vec4<f32>(0.0);
  }

  let wave = vec2<f32>(mode) * (TAU / params.tileSize);
  let k = length(wave);
  let phase = sqrt(params.gravity * k) * params.time;
  let rotation = vec2<f32>(cos(phase), sin(phase));
  let forward = multiplyComplex(h0[iz * N + ix], rotation);
  let opposite = multiplyComplex(h0[((N - iz) % N) * N + (N - ix) % N], rotation);
  let h = forward + vec2<f32>(opposite.x, -opposite.y);
  let ih = vec2<f32>(-h.y, h.x);

  // At the grid's highest frequency along an axis, a wave mirrors onto itself, so odd factors there cancel.
  let selfMirrored = mode == vec2<i32>(-i32(N / 2u));
  let odd = select(wave, vec2<f32>(0.0), selfMirrored);
  if (params.horizontalDisplacementFactor == 0.0) {
    // height + i slopeX, slopeZ
    return vec4<f32>(h * (1.0 - odd.x), ih * odd.y);
  }

  let scale = params.horizontalDisplacementFactor / k;
  if (layer == 0u) {
    // displacementX + i height, displacementZ + i slopeX
    return vec4<f32>(ih * (1.0 - scale * odd.x), -ih * (scale * odd.y) - h * odd.x);
  }
  // slopeZ + i derivativeXX, derivativeZZ + i derivativeXZ
  let mixed = select(wave.x * wave.y, 0.0, selfMirrored.x != selfMirrored.y);
  return vec4<f32>(
    ih * (odd.y + scale * wave.x * wave.x),
    h * (scale * wave.y * wave.y) + ih * (scale * mixed),
  );
}

@compute @workgroup_size(LANES)
fn transformRows(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_index) lane: u32,
) {
  // Rows beyond the highest mode are empty, so only the low rows and their mirrors at the far end are dispatched.
  let rowCount = min(2u * params.highestMode + 1u, N);
  let iz = select(N - rowCount + group.x, group.x, group.x <= params.highestMode);
  for (var i = 0u; i < RADIX; i += 1u) {
    points[i] = packedWave(lane + i * LANES, iz, group.y);
  }
  transformLine(lane);
  for (var i = 0u; i < RADIX; i += 1u) {
    rowOutput[(group.y * N + iz) * N + lane + i * LANES] = points[i];
  }
}

@compute @workgroup_size(LANES)
fn transformColumns(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_index) lane: u32,
) {
  for (var i = 0u; i < RADIX; i += 1u) {
    let iz = lane + i * LANES;
    points[i] = vec4<f32>(0.0);
    if (iz <= params.highestMode || iz + params.highestMode >= N) {
      points[i] = rowInput[(group.y * N + iz) * N + group.x];
    }
  }
  transformLine(lane);

  let scale = 1.0 / f32(N * N);
  for (var i = 0u; i < RADIX; i += 1u) {
    let texel = vec2<u32>(group.x, lane + i * LANES);
    let value = points[i] * scale;
    if (params.horizontalDisplacementFactor == 0.0) {
      textureStore(displacementOutput, texel, vec4<f32>(0.0, value.x, 0.0, value.y));
      textureStore(derivativeOutput, texel, vec4<f32>(value.z, 0.0, 0.0, 0.0));
    } else if (group.y == 0u) {
      textureStore(displacementOutput, texel, value);
    } else {
      textureStore(derivativeOutput, texel, value);
    }
  }
}
