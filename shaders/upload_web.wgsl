// Browser WebGPU Texture -> f32 Working Buffer Upload Shader (upload_web.wgsl)

struct UploadParams {
    width: u32,
    height: u32,
    _p0: u32,
    _p1: u32,
};

@group(0) @binding(0) var<uniform> UP: UploadParams;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> dstBuf: array<vec4<f32>>;

@compute @workgroup_size(16, 16)
fn upload_texture(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= UP.width || gid.y >= UP.height) {
        return;
    }
    let px = textureLoad(srcTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0);
    dstBuf[gid.y * UP.width + gid.x] = vec4<f32>(px.xyz, 1.0);
}
