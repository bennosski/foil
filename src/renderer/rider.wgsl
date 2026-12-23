struct RiderUniforms {
  viewProjection: mat4x4<f32>,
  origin: vec4<f32>,
  headingXZ: vec4<f32>,
  surfaceGradient: vec4<f32>,
};

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) color: vec3<f32>,
};

struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) color: vec3<f32>,
};

@group(0) @binding(0) var<uniform> rider: RiderUniforms;

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  let forwardXZ = normalize(rider.headingXZ.xz);
  let gradient = rider.surfaceGradient.xz;
  let normal = normalize(vec3<f32>(-gradient.x, 1.0, -gradient.y));
  let forwardSlope = dot(gradient, forwardXZ);
  let forward = normalize(vec3<f32>(forwardXZ.x, forwardSlope, forwardXZ.y));
  let right = normalize(cross(forward, normal));
  let worldPosition =
    rider.origin.xyz +
    right * input.position.x +
    normal * input.position.y +
    forward * input.position.z;

  var output: VertexOutput;
  output.clipPosition = rider.viewProjection * vec4<f32>(worldPosition, 1.0);
  output.color = input.color;
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  return vec4<f32>(input.color, 1.0);
}
