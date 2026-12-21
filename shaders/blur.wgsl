// Separable 1D Gaussian Blur + 2x Downsample Compute Shaders (blur.wgsl)
// Adapted from storytold/effectcraft crates/gpu/src/shaders/fx_gaussian.wgsl.
// Operates in 32-bit float linear light on flat vec4<f32> buffers for both Diffusion & Halation pyramids.

struct BlurParams {
    srcW: u32,
    srcH: u32,
    dstW: u32,
    dstH: u32,
    // x = horizontal (1) or vertical (0), y = radius (1..15), z = unused, w = unused
    mode: vec4<u32>,
    // Up to 16 symmetric weights w[0..radius] packed into 4 vec4s
    weights0: vec4<f32>,
    weights1: vec4<f32>,
    weights2: vec4<f32>,
    weights3: vec4<f32>,
};

@group(0) @binding(0) var<uniform> P: BlurParams;
@group(0) @binding(1) var<storage, read> src: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec4<f32>>;

fn get_weight(k: u32) -> f32 {
    let blk = k / 4u;
    let lane = k % 4u;
    if (blk == 0u) { return P.weights0[lane]; }
    if (blk == 1u) { return P.weights1[lane]; }
    if (blk == 2u) { return P.weights2[lane]; }
    return P.weights3[lane];
}

fn load_clamped(x: i32, y: i32, w: u32, h: u32) -> vec4<f32> {
    let cx = u32(clamp(x, 0, i32(w) - 1));
    let cy = u32(clamp(y, 0, i32(h) - 1));
    return src[cy * w + cx];
}

@compute @workgroup_size(16, 16)
fn downsample_box(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= P.dstW || gid.y >= P.dstH) {
        return;
    }
    let sx = (f32(gid.x) + 0.5) * (f32(P.srcW) / f32(P.dstW)) - 0.5;
    let sy = (f32(gid.y) + 0.5) * (f32(P.srcH) / f32(P.dstH)) - 0.5;
    let x0 = i32(floor(sx));
    let y0 = i32(floor(sy));
    let tx = sx - f32(x0);
    let ty = sy - f32(y0);

    let p00 = load_clamped(x0, y0, P.srcW, P.srcH);
    let p10 = load_clamped(x0 + 1, y0, P.srcW, P.srcH);
    let p01 = load_clamped(x0, y0 + 1, P.srcW, P.srcH);
    let p11 = load_clamped(x0 + 1, y0 + 1, P.srcW, P.srcH);

    let top = mix(p00, p10, tx);
    let bot = mix(p01, p11, tx);
    dst[gid.y * P.dstW + gid.x] = mix(top, bot, ty);
}

@compute @workgroup_size(16, 16)
fn gaussian_1d(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= P.dstW || gid.y >= P.dstH) {
        return;
    }
    let horiz = P.mode.x != 0u;
    let r = i32(min(P.mode.y, 15u));
    let x = i32(gid.x);
    let y = i32(gid.y);

    var acc = load_clamped(x, y, P.srcW, P.srcH) * get_weight(0u);
    for (var k: i32 = 1; k <= r; k = k + 1) {
        let w = get_weight(u32(k));
        if (horiz) {
            acc += (load_clamped(x - k, y, P.srcW, P.srcH) + load_clamped(x + k, y, P.srcW, P.srcH)) * w;
        } else {
            acc += (load_clamped(x, y - k, P.srcW, P.srcH) + load_clamped(x, y + k, P.srcW, P.srcH)) * w;
        }
    }
    dst[gid.y * P.dstW + gid.x] = acc;
}
