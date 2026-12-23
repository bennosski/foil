struct FrameUniforms {
  viewProjection: mat4x4<f32>,
  cameraPosition: vec4<f32>,
  sunDirection: vec4<f32>,
  params: vec4<f32>,
  cameraOffset: vec4<f32>,
  headingXZ: vec4<f32>,
};

struct VertexInput {
  @location(0) position: vec3<f32>,
};

struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) worldPosition: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) elevation: f32,
  @location(3) slopeMagnitude: f32,
  @location(4) jacobian: f32,
  @location(5) edgeBlend: f32,
  @location(6) localXZ: vec2<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var displacementField: texture_2d<f32>;
@group(0) @binding(2) var derivativeField: texture_2d<f32>;
@group(0) @binding(3) var oceanSampler: sampler;

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  let tileSize = frame.params.z;
  let forward = normalize(frame.headingXZ.xz);
  let right = vec2<f32>(-forward.y, forward.x);
  let localXZ = input.position.xz;
  let worldXZ = frame.cameraOffset.xz + right * localXZ.x - forward * localXZ.y;
  let uv = fract(worldXZ / tileSize);
  let displacement = textureSampleLevel(displacementField, oceanSampler, uv, 0.0);
  let derivatives = textureSampleLevel(derivativeField, oceanSampler, uv, 0.0);
  let slopeX = displacement.w;
  let slopeZ = derivatives.x;
  let derivativeXX = derivatives.y;
  let derivativeZZ = derivatives.z;
  let derivativeXZ = derivatives.w;

  let worldPosition = vec3<f32>(
    worldXZ.x + displacement.x,
    displacement.y,
    worldXZ.y + displacement.z,
  );
  let partialX = vec3<f32>(1.0 + derivativeXX, slopeX, derivativeXZ);
  let partialZ = vec3<f32>(derivativeXZ, slopeZ, 1.0 + derivativeZZ);
  let normal = normalize(cross(partialZ, partialX));
  let jacobian =
    (1.0 + derivativeXX) * (1.0 + derivativeZZ) - derivativeXZ * derivativeXZ;

  var output: VertexOutput;
  output.clipPosition = frame.viewProjection * vec4<f32>(worldPosition, 1.0);
  output.worldPosition = worldPosition;
  output.normal = normal;
  output.elevation = displacement.y;
  output.slopeMagnitude = length(vec2<f32>(slopeX, slopeZ));
  output.jacobian = jacobian;
  output.localXZ = input.position.xz;
  let farBlend = smoothstep(-40.0, -36.5, input.position.z);
  let nearBlend = smoothstep(0.0, 3.0, -input.position.z);
  let sideBlend =
    1.0 - smoothstep(frame.cameraOffset.w - 1.5, frame.cameraOffset.w, abs(input.position.x));
  output.edgeBlend = farBlend * nearBlend * sideBlend;
  return output;
}

fn skyRadiance(direction: vec3<f32>) -> vec3<f32> {
  let horizon = vec3<f32>(0.62, 0.76, 0.79);
  let zenith = vec3<f32>(0.16, 0.38, 0.55);
  let skyHeight = smoothstep(-0.06, 0.8, direction.y);
  let sunHalo = pow(max(dot(direction, normalize(frame.sunDirection.xyz)), 0.0), 24.0);
  return mix(horizon, zenith, skyHeight) + vec3<f32>(1.0, 0.72, 0.42) * sunHalo * 0.2;
}

@fragment
fn fragmentMain(input: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  var normal = normalize(input.normal);
  if (!frontFacing) {
    normal = -normal;
  }

  let viewDirection = normalize(frame.cameraPosition.xyz - input.worldPosition);
  let sunDirection = normalize(frame.sunDirection.xyz);
  let incident = -viewDirection;
  let reflected = reflect(incident, normal);
  let fresnelBase = 0.02;
  let fresnel = fresnelBase + (1.0 - fresnelBase) * pow(1.0 - max(dot(normal, viewDirection), 0.0), 5.0);
  let reflection = skyRadiance(reflected);

  let crest = smoothstep(-0.28, 0.8, input.elevation);
  let deepWater = vec3<f32>(0.012, 0.075, 0.13);
  let crestWater = vec3<f32>(0.035, 0.36, 0.37);
  let subsurfaceTint = mix(deepWater, crestWater, crest);
  let opticalDepth = 0.55 + max(-input.elevation, 0.0) * 0.45;
  let transmittance = exp(-vec3<f32>(0.62, 0.34, 0.2) * opticalDepth);
  let absorbedWater = subsurfaceTint * (0.38 + 0.62 * transmittance);
  let sunFacing = max(dot(normal, sunDirection), 0.0);
  let diffuse = 0.16 + 1.12 * pow(sunFacing, 1.3);

  let reflectedSun = reflect(-sunDirection, normal);
  let sunSpecular = pow(max(dot(reflectedSun, viewDirection), 0.0), 110.0) * 2.0;
  let jacobianFoam = 1.0 - smoothstep(0.68, 0.98, input.jacobian);
  let slopeFoam = smoothstep(0.24, 0.62, input.slopeMagnitude) * 0.22;
  let foam = clamp(max(jacobianFoam * 0.42, slopeFoam), 0.0, 0.5);
  let foamColor = vec3<f32>(0.78, 0.91, 0.9);

  var color = mix(absorbedWater * diffuse, reflection, fresnel);
  color += vec3<f32>(1.0, 0.82, 0.58) * sunSpecular;
  color = mix(color, foamColor, foam);

  let debugMode = u32(frame.params.y);
  if (debugMode == 1u) {
    color = normal * 0.5 + 0.5;
  } else if (debugMode == 2u) {
    let heightRamp = clamp(0.5 + input.elevation * 0.36, 0.0, 1.0);
    let heat = mix(vec3<f32>(0.025, 0.12, 0.42), vec3<f32>(0.98, 0.34, 0.07), heightRamp);
    color = mix(heat, vec3<f32>(0.95, 0.96, 0.82), smoothstep(0.2, 0.72, input.slopeMagnitude) * 0.4);
  }

  color = color / (color + vec3<f32>(1.0));
  color = pow(max(color, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  color = mix(vec3<f32>(0.56, 0.72, 0.77), color, input.edgeBlend);

  if (frame.headingXZ.w > 0.5) {
    let outerHalfWidth = frame.cameraOffset.w;
    let centerHalfWidth = outerHalfWidth / 3.0;
    let xEdgeDistance = min(
      abs(abs(input.localXZ.x) - centerHalfWidth),
      abs(abs(input.localXZ.x) - outerHalfWidth),
    );
    let zEdgeDistance = min(abs(input.localXZ.y), abs(input.localXZ.y + frame.params.w));
    let edgeDistance = min(xEdgeDistance, zEdgeDistance);
    let pixelWidth = max(fwidth(input.localXZ.x), fwidth(input.localXZ.y));
    let outline = 1.0 - smoothstep(pixelWidth * 0.75, pixelWidth * 1.8, edgeDistance);
    let centerColor = vec3<f32>(0.08, 0.96, 1.0);
    let sideColor = vec3<f32>(1.0, 0.43, 0.08);
    let outlineColor = select(sideColor, centerColor, abs(input.localXZ.x) <= centerHalfWidth);
    color = mix(color, outlineColor, outline * 0.95);
  }

  return vec4<f32>(color, 1.0);
}
