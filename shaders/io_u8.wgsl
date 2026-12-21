// Headless wgpu-py Fast RGBA8 <-> f32 Pack/Unpack Compute Shaders (io_u8.wgsl)
// Eliminates CPU float32 conversion overhead: uploads raw 4-byte RGBA8 directly from ffmpeg pipe
// and packs graded f32 back into RGBA8 on Metal GPU before writing straight to h264_videotoolbox.

struct IoParams {
    count: u32,
    _p0: u32,
    _p1: u32,
    _p2: u32,
};

@group(0) @binding(0) var<uniform> P: IoParams;
@group(0) @binding(1) var<storage, read> u8In: array<u32>;
@group(0) @binding(2) var<storage, read_write> f32Out: array<vec4<f32>>;

@compute @workgroup_size(256)
fn unpack_rgba8(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= P.count) {
        return;
    }
    let word = u8In[i];
    let r = f32(word & 0xffu) / 255.0;
    let g = f32((word >> 8u) & 0xffu) / 255.0;
    let b = f32((word >> 16u) & 0xffu) / 255.0;
    let a = f32((word >> 24u) & 0xffu) / 255.0;
    f32Out[i] = vec4<f32>(r, g, b, a);
}

@group(0) @binding(0) var<uniform> P2: IoParams;
@group(0) @binding(1) var<storage, read> f32In: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> u8Out: array<u32>;

@compute @workgroup_size(256)
fn pack_rgba8(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    if (i >= P2.count) {
        return;
    }
    let c = clamp(f32In[i], vec4<f32>(0.0), vec4<f32>(1.0));
    let r = u32(c.r * 255.0 + 0.5) & 0xffu;
    let g = u32(c.g * 255.0 + 0.5) & 0xffu;
    let b = u32(c.b * 255.0 + 0.5) & 0xffu;
    let a = 255u;
    u8Out[i] = r | (g << 8u) | (b << 16u) | (a << 24u);
}
