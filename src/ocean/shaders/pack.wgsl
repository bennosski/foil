struct PackParams {
  n: u32,
  padding: vec3<u32>,
};

@group(0) @binding(0) var<storage, read> fields: array<vec2<f32>>;
@group(0) @binding(1) var displacementOutput: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var derivativeOutput: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<uniform> params: PackParams;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let index = invocation.x;
  let count = params.n * params.n;
  if (index >= count) {
    return;
  }

  let x = index % params.n;
  let y = index / params.n;
  let scale = 1.0 / f32(count);
  let eta = fields[index].x * scale;
  let displacementX = fields[count + index].x * scale;
  let displacementZ = fields[2u * count + index].x * scale;
  let slopeX = fields[3u * count + index].x * scale;
  let slopeZ = fields[4u * count + index].x * scale;
  let derivativeXX = fields[5u * count + index].x * scale;
  let derivativeZZ = fields[6u * count + index].x * scale;
  let derivativeXZ = fields[7u * count + index].x * scale;

  textureStore(
    displacementOutput,
    vec2<i32>(i32(x), i32(y)),
    vec4<f32>(displacementX, eta, displacementZ, slopeX),
  );
  textureStore(
    derivativeOutput,
    vec2<i32>(i32(x), i32(y)),
    vec4<f32>(slopeZ, derivativeXX, derivativeZZ, derivativeXZ),
  );
}
