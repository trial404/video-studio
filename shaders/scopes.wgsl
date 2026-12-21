// GPU Live Video Scopes Accumulator (scopes.wgsl)
// Inspired by storytold/filmcraft crates/scopes — computes Luma Waveform + RGB Parade
// directly from graded pixels on GPU with zero CPU pixel loops.

struct ScopeParams {
    width: u32,
    height: u32,
    cols: u32,   // e.g. 256 horizontal bins
    rows: u32,   // e.g. 128 vertical IRE bins (0=black, 127=white)
};

@group(0) @binding(0) var<uniform> P: ScopeParams;
@group(0) @binding(1) var<storage, read> src: array<vec4<f32>>;
// 4 planes packed consecutively: [0]=Luma, [1]=R, [2]=G, [3]=B, each cols*rows u32
@group(0) @binding(2) var<storage, read_write> bins: array<atomic<u32>>;

@compute @workgroup_size(16, 16)
fn accumulate(@builtin(global_invocation_id) gid: vec3<u32>) {
    // Subsample by 2x2 for <0.15ms scope updates at 1080p
    let x = gid.x * 2u;
    let y = gid.y * 2u;
    if (x >= P.width || y >= P.height) {
        return;
    }
    let px = clamp(src[y * P.width + x].xyz, vec3<f32>(0.0), vec3<f32>(1.0));
    let col = min(u32(f32(x) / f32(P.width) * f32(P.cols)), P.cols - 1u);
    let planeSize = P.cols * P.rows;
    let maxRow = f32(P.rows - 1u);

    let luma = dot(px, vec3<f32>(0.2126, 0.7152, 0.0722));
    let rL = min(u32(luma * maxRow + 0.5), P.rows - 1u);
    let rR = min(u32(px.r * maxRow + 0.5), P.rows - 1u);
    let rG = min(u32(px.g * maxRow + 0.5), P.rows - 1u);
    let rB = min(u32(px.b * maxRow + 0.5), P.rows - 1u);

    atomicAdd(&bins[0u * planeSize + rL * P.cols + col], 1u);
    atomicAdd(&bins[1u * planeSize + rR * P.cols + col], 1u);
    atomicAdd(&bins[2u * planeSize + rG * P.cols + col], 1u);
    atomicAdd(&bins[3u * planeSize + rB * P.cols + col], 1u);
}
