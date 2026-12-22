struct StageParams {
  n: u32,
  span: u32,
  axis: u32,
  fieldCount: u32,
};

@group(0) @binding(0) var<storage, read> source: array<vec2<f32>>;
@group(0) @binding(1) var<storage, read_write> destination: array<vec2<f32>>;
@group(0) @binding(2) var<uniform> params: StageParams;

fn reverseBits(value: u32, n: u32) -> u32 {
  var remaining = value;
  var bits = 0u;
  var size = n;
  loop {
    if (size <= 1u) {
      break;
    }
    bits += 1u;
    size = size >> 1u;
  }

  var result = 0u;
  for (var bit = 0u; bit < bits; bit += 1u) {
    result = (result << 1u) | (remaining & 1u);
    remaining = remaining >> 1u;
  }
  return result;
}

fn bufferIndex(field: u32, line: u32, coordinate: u32, n: u32, axis: u32) -> u32 {
  let fieldOffset = field * n * n;
  if (axis == 0u) {
    return fieldOffset + line * n + coordinate;
  }
  return fieldOffset + coordinate * n + line;
}

fn multiplyComplex(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let n = params.n;
  let butterfliesPerField = n * n / 2u;
  let totalButterflies = butterfliesPerField * params.fieldCount;
  let globalIndex = invocation.x;
  if (globalIndex >= totalButterflies) {
    return;
  }

  let field = globalIndex / butterfliesPerField;
  let localIndex = globalIndex % butterfliesPerField;
  let line = localIndex / (n / 2u);
  let pair = localIndex % (n / 2u);
  let halfSpan = params.span / 2u;
  let group = pair / halfSpan;
  let offset = pair % halfSpan;
  let leftCoordinate = group * params.span + offset;
  let rightCoordinate = leftCoordinate + halfSpan;

  var sourceLeft = leftCoordinate;
  var sourceRight = rightCoordinate;
  if (params.span == 2u) {
    sourceLeft = reverseBits(leftCoordinate, n);
    sourceRight = reverseBits(rightCoordinate, n);
  }

  let leftIndex = bufferIndex(field, line, leftCoordinate, n, params.axis);
  let rightIndex = bufferIndex(field, line, rightCoordinate, n, params.axis);
  let a = source[bufferIndex(field, line, sourceLeft, n, params.axis)];
  let b = source[bufferIndex(field, line, sourceRight, n, params.axis)];
  let angle = 6.28318530718 * f32(offset) / f32(params.span);
  let twiddle = vec2<f32>(cos(angle), sin(angle));
  let product = multiplyComplex(twiddle, b);

  destination[leftIndex] = a + product;
  destination[rightIndex] = a - product;
}
