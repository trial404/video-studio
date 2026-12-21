// Upload grayscale AI matte video frame into flat f32 buffer for mask_blend.wgsl (upload_matte.wgsl)

struct MatteUploadParams {
    width: u32,
    height: u32,
    _p0: u32,
    _p1: u32,
};

@group(0) @binding(0) var<uniform> MP: MatteUploadParams;
@group(0) @binding(1) var matteTex: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> matteOut: array<f32>;

@compute @workgroup_size(16, 16)
fn upload_matte(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= MP.width || gid.y >= MP.height) {
        return;
    }
    let px = textureLoad(matteTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0);
    matteOut[gid.y * MP.width + gid.x] = px.r;
}
