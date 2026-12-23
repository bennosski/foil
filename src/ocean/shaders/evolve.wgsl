struct EvolveParams {
  n: u32,
  tileSize: f32,
  gravity: f32,
  time: f32,
  horizontalDisplacementFactor: f32,
  padding: vec3<f32>,
};

@group(0) @binding(0) var<storage, read> h0: array<vec2<f32>>;
@group(0) @binding(1) var<storage, read_write> fields: array<vec2<f32>>;
@group(0) @binding(2) var<uniform> params: EvolveParams;

fn multiplyComplex(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

fn writeField(field: u32, index: u32, value: vec2<f32>, count: u32) {
  fields[field * count + index] = value;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let index = invocation.x;
  let n = params.n;
  let count = n * n;
  if (index >= count) {
    return;
  }

  let ix = index % n;
  let iz = index / n;
  let mx = select(i32(ix) - i32(n), i32(ix), ix < n / 2u);
  let mz = select(i32(iz) - i32(n), i32(iz), iz < n / 2u);
  let waveNumber = 6.28318530718 / params.tileSize;
  let kx = f32(mx) * waveNumber;
  let kz = f32(mz) * waveNumber;
  let k = length(vec2<f32>(kx, kz));

  if (k == 0.0) {
    for (var field = 0u; field < 8u; field += 1u) {
      writeField(field, index, vec2<f32>(0.0), count);
    }
    return;
  }

  let oppositeX = (n - ix) % n;
  let oppositeZ = (n - iz) % n;
  let oppositeIndex = oppositeZ * n + oppositeX;
  let angularFrequency = sqrt(params.gravity * k);
  let phase = angularFrequency * params.time;
  let forward = vec2<f32>(cos(phase), sin(phase));
  let backward = vec2<f32>(cos(phase), -sin(phase));
  let hForward = multiplyComplex(h0[index], forward);
  let hBackward = multiplyComplex(vec2<f32>(h0[oppositeIndex].x, -h0[oppositeIndex].y), backward);
  let h = hForward + hBackward;

  let displacementX = vec2<f32>(h.y, -h.x) * (kx / k) * params.horizontalDisplacementFactor;
  let displacementZ = vec2<f32>(h.y, -h.x) * (kz / k) * params.horizontalDisplacementFactor;
  let slopeX = vec2<f32>(-h.y, h.x) * kx;
  let slopeZ = vec2<f32>(-h.y, h.x) * kz;
  let derivativeXX = h * (kx * kx / k) * params.horizontalDisplacementFactor;
  let derivativeZZ = h * (kz * kz / k) * params.horizontalDisplacementFactor;
  let derivativeXZ = h * (kx * kz / k) * params.horizontalDisplacementFactor;

  writeField(0u, index, h, count);
  writeField(1u, index, displacementX, count);
  writeField(2u, index, displacementZ, count);
  writeField(3u, index, slopeX, count);
  writeField(4u, index, slopeZ, count);
  writeField(5u, index, derivativeXX, count);
  writeField(6u, index, derivativeZZ, count);
  writeField(7u, index, derivativeXZ, count);
}
