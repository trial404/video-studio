// Unified GPU Mask Coverage & Masked Adjustment Layer Shader (mask_blend.wgsl)
// Adapted from storytold/filmcraft crates/gpu/src/mask.wgsl.
// Shared between Chrome WebGPU (60fps live) and wgpu-py (Metal master export).
//
// Supports 5 mask types:
//   0 = Off (passthrough baseBuf)
//   1 = Linear Gradient (Sky ND filter: p0=(x0,y0) -> p1=(x1,y1))
//   2 = Radial Gradient (center=(x0,y0), radii=(x1,y1), feather)
//   3 = Luma / Color Range (minLuma, maxLuma, targetHueDeg, hueTolDeg; modeFlag: 0=luma, 1=hue)
//   4 = AI Subject / Person Matte (sampled bilinearly from matteBuf of size matteW x matteH)

struct MaskParams {
    width: u32,
    height: u32,
    matteW: u32,
    matteH: u32,

    // maskType: 0=off, 1=linear, 2=radial, 3=range, 4=ai_matte
    maskType: u32,
    invert: u32,
    showOverlay: u32,
    rangeMode: u32, // 0 = Luma Range, 1 = Color Hue Range

    // Linear: (x0, y0, x1, y1) in [0..1]
    // Radial: (cx, cy, rx, ry) in [0..1]
    // Range:  (lumaMin, lumaMax, targetHueDeg, hueTolDeg)
    geom: vec4<f32>,

    // x = feather (0..1), y = opacity (0..1), z = expansion (-0.5..0.5), w = satMin (for hue range)
    mod0: vec4<f32>,

    // Byte 64: x = accumMode (0=reset outCov, 1=max with prev outCov), y = protectMtf (0/1), z/w = reserved
    mod1: vec4<f32>,
};

@group(0) @binding(0) var<uniform> M: MaskParams;
@group(0) @binding(1) var<storage, read> baseBuf: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> layerBuf: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> matteBuf: array<f32>;
@group(0) @binding(4) var<storage, read_write> outBuf: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> outCov: array<f32>;

fn sstep(e0: f32, e1: f32, x: f32) -> f32 {
    let t = clamp((x - e0) / max(e1 - e0, 1e-5), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

fn luma709(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn rgb_to_hs(c: vec3<f32>) -> vec2<f32> {
    let cmax = max(max(c.r, c.g), c.b);
    let cmin = min(min(c.r, c.g), c.b);
    let d = cmax - cmin;
    var h = 0.0;
    if (d > 1e-5) {
        if (cmax == c.r) {
            h = ((c.g - c.b) / d) % 6.0;
            if (h < 0.0) { h += 6.0; }
        } else if (cmax == c.g) {
            h = (c.b - c.r) / d + 2.0;
        } else {
            h = (c.r - c.g) / d + 4.0;
        }
        h *= 60.0;
    }
    let s = select(0.0, d / max(cmax, 1e-5), cmax > 1e-5);
    return vec2<f32>(h, s);
}

fn sample_matte(u: f32, v: f32) -> f32 {
    if (M.matteW == 0u || M.matteH == 0u) {
        return 0.0;
    }
    let fx = u * f32(M.matteW) - 0.5;
    let fy = v * f32(M.matteH) - 0.5;
    let x0 = i32(floor(fx));
    let y0 = i32(floor(fy));
    let tx = fx - f32(x0);
    let ty = fy - f32(y0);
    let mw = i32(M.matteW) - 1;
    let mh = i32(M.matteH) - 1;
    let m00 = matteBuf[u32(clamp(y0, 0, mh)) * M.matteW + u32(clamp(x0, 0, mw))];
    let m10 = matteBuf[u32(clamp(y0, 0, mh)) * M.matteW + u32(clamp(x0 + 1, 0, mw))];
    let m01 = matteBuf[u32(clamp(y0 + 1, 0, mh)) * M.matteW + u32(clamp(x0, 0, mw))];
    let m11 = matteBuf[u32(clamp(y0 + 1, 0, mh)) * M.matteW + u32(clamp(x0 + 1, 0, mw))];
    return mix(mix(m00, m10, tx), mix(m01, m11, tx), ty);
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= M.width || gid.y >= M.height) {
        return;
    }
    let idx = gid.y * M.width + gid.x;
    let basePx = baseBuf[idx];
    if (M.maskType == 0u) {
        outBuf[idx] = basePx;
        if (M.mod1.x <= 0.5) {
            outCov[idx] = 0.0;
        }
        return;
    }

    let u = (f32(gid.x) + 0.5) / f32(M.width);
    let v = (f32(gid.y) + 0.5) / f32(M.height);
    let feather = clamp(M.mod0.x, 0.01, 1.0);
    let opacity = clamp(M.mod0.y, 0.0, 1.0);
    let expand = M.mod0.z;

    var cov = 0.0;

    if (M.maskType == 1u) {
        // Linear Gradient: 1.0 at p0 -> 0.0 at p1
        let p0 = M.geom.xy;
        let p1 = M.geom.zw;
        let dir = p1 - p0;
        let len2 = max(dot(dir, dir), 1e-4);
        let proj = dot(vec2<f32>(u, v) - p0, dir) / len2;
        cov = 1.0 - sstep(0.0, 1.0, proj);
    } else if (M.maskType == 2u) {
        // Radial Gradient: ellipse at (cx, cy) with radii (rx, ry)
        let d = (vec2<f32>(u, v) - M.geom.xy) / max(M.geom.zw, vec2<f32>(0.02));
        let dist = length(d);
        let inner = max(0.0, 1.0 - feather);
        cov = 1.0 - sstep(inner, 1.0 + 0.02, dist);
    } else if (M.maskType == 3u) {
        // Luma or Color Hue Range Mask computed from basePx
        let c = max(basePx.xyz, vec3<f32>(0.0));
        if (M.rangeMode == 0u) {
            let l = clamp(luma709(c), 0.0, 1.0);
            let lo = M.geom.x;
            let hi = max(lo + 0.02, M.geom.y);
            let f = feather * 0.25 + 0.01;
            let inLo = sstep(lo - f, lo + f, l);
            let inHi = 1.0 - sstep(hi - f, hi + f, l);
            cov = clamp(inLo * inHi, 0.0, 1.0);
        } else {
            let hs = rgb_to_hs(c);
            var dh = abs(hs.x - M.geom.z);
            dh = min(dh, 360.0 - dh);
            let tol = max(5.0, M.geom.w);
            let f = tol * feather + 4.0;
            let hueCov = 1.0 - sstep(max(0.0, tol - f * 0.5), tol + f * 0.5, dh);
            let satCov = sstep(M.mod0.w, M.mod0.w + 0.14, hs.y);
            cov = clamp(hueCov * satCov, 0.0, 1.0);
        }
    } else if (M.maskType == 4u) {
        // AI Subject / Person Matte with expansion + feather shaping
        let rawM = sample_matte(u, v);
        let shifted = clamp(rawM + expand, 0.0, 1.0);
        let halfW = max(0.02, feather * 0.48);
        cov = sstep(0.5 - halfW, 0.5 + halfW, shifted);
    }

    if (M.invert != 0u) {
        cov = 1.0 - cov;
    }

    let prevCov = select(0.0, outCov[idx], M.mod1.x > 0.5);
    let addCov = select(0.0, clamp(cov, 0.0, 1.0), M.mod1.y > 0.5);
    outCov[idx] = max(prevCov, addCov);
    let wMix = clamp(cov * opacity, 0.0, 1.0);
    var blended = mix(basePx.xyz, layerBuf[idx].xyz, wMix);

    // Lightroom 'O'-key Red Rubylith Mask Overlay (shows exact selection clearly while grading!)
    if (M.showOverlay != 0u) {
        let ruby = vec3<f32>(0.95, 0.16, 0.20);
        blended = mix(blended, ruby, cov * 0.45);
    }

    outBuf[idx] = vec4<f32>(blended, basePx.w);
}
