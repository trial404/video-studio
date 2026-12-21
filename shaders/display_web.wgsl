// Browser WebGPU Canvas Display Shader (display_web.wgsl)
// Renders graded f32 buffer with instant Split Wipe, Raw A/B, Zoom/Pan, and Option/Cmd Clipping Masks.

struct DisplayParams {
    width: u32,
    height: u32,
    // viewMode: 0=Graded, 1=Split Wipe, 2=Raw, 3=Clipping Whites, 4=Clipping Blacks
    viewMode: u32,
    _pad: u32,
    // x = splitX (0..1), y = zoom, z = panX, w = panY
    view: vec4<f32>,
};

@group(0) @binding(0) var<uniform> DP: DisplayParams;
@group(0) @binding(1) var<storage, read> rawBuf: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> gradedBuf: array<vec4<f32>>;

struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fullscreen(@builtin(vertex_index) vid: u32) -> VsOut {
    var pts = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(3.0, 1.0),
        vec2<f32>(-1.0, 1.0)
    );
    let p = pts[vid];
    var out: VsOut;
    out.pos = vec4<f32>(p, 0.0, 1.0);
    out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
    return out;
}

@fragment
fn fs_display(in: VsOut) -> @location(0) vec4<f32> {
    let zoom = max(1.0, DP.view.y);
    let uv = (in.uv - vec2<f32>(0.5)) / zoom + vec2<f32>(0.5) - vec2<f32>(DP.view.z, DP.view.w);
    if (uv.x < 0.0 || uv.x >= 1.0 || uv.y < 0.0 || uv.y >= 1.0) {
        return vec4<f32>(0.04, 0.045, 0.055, 1.0);
    }
    let ix = min(u32(uv.x * f32(DP.width)), DP.width - 1u);
    let iy = min(u32(uv.y * f32(DP.height)), DP.height - 1u);
    let idx = iy * DP.width + ix;

    let raw = rawBuf[idx].xyz;
    let grd = gradedBuf[idx].xyz;

    if (DP.viewMode == 2u) {
        return vec4<f32>(raw, 1.0);
    }
    if (DP.viewMode == 1u) {
        let splitX = DP.view.x;
        if (abs(in.uv.x - splitX) < 0.0025) {
            return vec4<f32>(1.0, 0.68, 0.18, 1.0);
        }
        let col = select(grd, raw, in.uv.x < splitX);
        return vec4<f32>(col, 1.0);
    }
    if (DP.viewMode == 3u) {
        let cr = select(0.0, 1.0, grd.r >= 0.988);
        let cg = select(0.0, 1.0, grd.g >= 0.988);
        let cb = select(0.0, 1.0, grd.b >= 0.988);
        return vec4<f32>(cr, cg, cb, 1.0);
    }
    if (DP.viewMode == 4u) {
        let cr = select(1.0, 0.0, grd.r <= 0.012);
        let cg = select(1.0, 0.0, grd.g <= 0.012);
        let cb = select(1.0, 0.0, grd.b <= 0.012);
        return vec4<f32>(cr, cg, cb, 1.0);
    }
    return vec4<f32>(grd, 1.0);
}
