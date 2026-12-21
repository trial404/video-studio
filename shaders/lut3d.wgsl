// 3D .cube LUT Compute Shader with Tetrahedral Interpolation (lut3d.wgsl)
// Directly adapted from storytold/filmcraft crates/gpu/src/lut.wgsl.
// Tetrahedral interpolation avoids trilinear hue banding on skin tones and alpine sky gradients.

struct LutParams {
    width: u32,
    height: u32,
    size: u32,
    enabled: u32,
    dmin: vec4<f32>,
    dmax: vec4<f32>,
    // x = intensity (0..1)
    blend: vec4<f32>,
};

@group(0) @binding(0) var<uniform> P: LutParams;
@group(0) @binding(1) var<storage, read> lut: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> src: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> dst: array<vec4<f32>>;

fn lut_at(r: u32, g: u32, b: u32) -> vec3<f32> {
    let n = P.size;
    return lut[r + g * n + b * n * n].xyz;
}

fn tetra_sample(c: vec3<f32>) -> vec3<f32> {
    let n = P.size;
    let m = f32(n - 1u);
    let denom = max(P.dmax.xyz - P.dmin.xyz, vec3<f32>(1e-5));
    let t = clamp((c - P.dmin.xyz) / denom, vec3<f32>(0.0), vec3<f32>(1.0)) * m;
    let i = min(vec3<u32>(t), vec3<u32>(n - 2u));
    let f = t - vec3<f32>(i);
    let fr = f.x;
    let fg = f.y;
    let fb = f.z;

    let c000 = lut_at(i.x, i.y, i.z);
    let c111 = lut_at(i.x + 1u, i.y + 1u, i.z + 1u);
    var ca: vec3<f32>;
    var cb: vec3<f32>;
    var w: vec4<f32>;

    if (fr > fg) {
        if (fg > fb) {
            ca = lut_at(i.x + 1u, i.y, i.z);
            cb = lut_at(i.x + 1u, i.y + 1u, i.z);
            w = vec4<f32>(1.0 - fr, fr - fg, fg - fb, fb);
        } else if (fr > fb) {
            ca = lut_at(i.x + 1u, i.y, i.z);
            cb = lut_at(i.x + 1u, i.y, i.z + 1u);
            w = vec4<f32>(1.0 - fr, fr - fb, fb - fg, fg);
        } else {
            ca = lut_at(i.x, i.y, i.z + 1u);
            cb = lut_at(i.x + 1u, i.y, i.z + 1u);
            w = vec4<f32>(1.0 - fb, fb - fr, fr - fg, fg);
        }
    } else if (fb > fg) {
        ca = lut_at(i.x, i.y, i.z + 1u);
        cb = lut_at(i.x, i.y + 1u, i.z + 1u);
        w = vec4<f32>(1.0 - fb, fb - fg, fg - fr, fr);
    } else if (fb > fr) {
        ca = lut_at(i.x, i.y + 1u, i.z);
        cb = lut_at(i.x, i.y + 1u, i.z + 1u);
        w = vec4<f32>(1.0 - fg, fg - fb, fb - fr, fr);
    } else {
        ca = lut_at(i.x, i.y + 1u, i.z);
        cb = lut_at(i.x + 1u, i.y + 1u, i.z);
        w = vec4<f32>(1.0 - fg, fg - fr, fr - fb, fb);
    }
    return w.x * c000 + w.y * ca + w.z * cb + w.w * c111;
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= P.width || gid.y >= P.height) {
        return;
    }
    let idx = gid.y * P.width + gid.x;
    let p = src[idx];
    let inten = clamp(P.blend.x, 0.0, 1.0);
    if (P.enabled == 0u || P.size < 2u || inten <= 1e-4) {
        dst[idx] = p;
        return;
    }
    let mapped = tetra_sample(p.xyz);
    dst[idx] = vec4<f32>(mix(p.xyz, mapped, inten), p.w);
}
