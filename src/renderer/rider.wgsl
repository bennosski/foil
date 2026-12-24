struct RiderUniforms {
  viewProjection: mat4x4<f32>,
  origin: vec4<f32>,
  headingXZ: vec4<f32>,
  surfaceGradient: vec4<f32>,
  cameraPosition: vec4<f32>,
  sunDirection: vec4<f32>,
};

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) color: vec3<f32>,
  @location(2) lit: f32,
};

struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) color: vec3<f32>,
  @location(1) worldPosition: vec3<f32>,
  @location(2) @interpolate(flat) lit: f32,
};

@group(0) @binding(0) var<uniform> rider: RiderUniforms;

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  let forwardXZ = normalize(rider.headingXZ.xz);
  let gradient = rider.surfaceGradient.xz;
  let forwardSlope = dot(gradient, forwardXZ);
  let forward = normalize(vec3<f32>(forwardXZ.x, forwardSlope, forwardXZ.y));
  let right = vec3<f32>(-forwardXZ.y, 0.0, forwardXZ.x);
  let normal = cross(right, forward);
  let rollCos = cos(rider.headingXZ.y);
  let rollSin = sin(rider.headingXZ.y);
  let rolledRight = right * rollCos - normal * rollSin;
  let rolledNormal = normal * rollCos + right * rollSin;
  let worldPosition =
    rider.origin.xyz +
    rolledRight * input.position.x +
    rolledNormal * input.position.y +
    forward * input.position.z;

  var output: VertexOutput;
  output.clipPosition = rider.viewProjection * vec4<f32>(worldPosition, 1.0);
  output.color = input.color;
  output.worldPosition = worldPosition;
  output.lit = input.lit;
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  let faceNormal = normalize(cross(dpdx(input.worldPosition), dpdy(input.worldPosition)));
  if (input.lit < 0.5) {
    return vec4<f32>(input.color, 1.0);
  }

  let viewDirection = normalize(rider.cameraPosition.xyz - input.worldPosition);
  let normal = select(-faceNormal, faceNormal, dot(faceNormal, viewDirection) >= 0.0);
  let sunDirection = normalize(rider.sunDirection.xyz);
  let skyFill = mix(vec3<f32>(0.18, 0.22, 0.24), vec3<f32>(0.55, 0.65, 0.75), normal.y * 0.5 + 0.5);
  let diffuse = 0.35 + 0.85 * max(dot(normal, sunDirection), 0.0);
  let sheen = pow(max(dot(reflect(-sunDirection, normal), viewDirection), 0.0), 48.0) * 0.12;
  let rim = pow(1.0 - max(dot(normal, viewDirection), 0.0), 3.0) * 0.025;
  let color = input.color * (vec3<f32>(diffuse) + skyFill * 0.65)
    + vec3<f32>(1.0, 0.86, 0.68) * sheen
    + vec3<f32>(0.6, 0.75, 0.85) * rim;
  let mapped = color / (color + vec3<f32>(1.0));
  return vec4<f32>(pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0);
}
