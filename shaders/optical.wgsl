// Linear-Light Optical Film Effects Suite (optical.wgsl)
// Modular, independently toggleable passes in 32-bit float linear light:
//   1. Subject-Protected Optical MTF Softness (melts digital background sharpening while keeping masked subject crisp)
//   2. Black Pro-Mist Diffusion (neutral wide linear-light highlight veil via screen blend)
//   3. Punchy Physical 35mm Halation (perceptual-thresholded wide red/amber dispersion along bright->dark boundaries)
//   4. High-Contrast Edge Ghosting / Optical Doubling (Sobel edge-gated directional chromatic ghost)
//   5. Cool Shadows Split-Tone & Deterministic Luma-Weighted Organic Film Grain
//   + Live "Preview Halation & Edge Map" diagnostic view so you see exactly what halation/ghosting indexes on!

struct OpticalParams {
    width: u32,
    height: u32,
    halfW: u32,
    halfH: u32,
    qtrW: u32,
    qtrH: u32,
    frameIdx: u32,
    // bitmask: bit0=softness, bit1=diffusion, bit2=halation, bit3=grain, bit4=coolSplit,
    //          bit5=ghosting, bit6=previewHalationMap, bit7=hasMaskCov
    flags: u32,

    // x=softness (0..1.5), y=diffusionStrength (0..1.5), z=diffusionThreshold (0..1), w=halationStrength (0..2.0)
    opt0: vec4<f32>,
    // x=halationThreshold (0.2..0.95 perceptual), y=halationHueDeg (0..360), z=grainStrength (0..1.5), w=coolSplit (0..1.5)
    opt1: vec4<f32>,
    // x=mtfProtectSubject (0..1), y=ghostStrength (0..2.0), z=ghostOffsetPx (1..36), w=halationSpread (0.15..1.0)
    opt2: vec4<f32>,
    // x=halationSat (0..1), y=ghostAngleDeg (0..360), z=ghostMode (0=edges, 1=shadows, 2=highlights), w=ghostSpread (0..1)
    opt3: vec4<f32>,
    // x=ghostHueADeg (0..360), y=ghostHueBDeg (0..360), z=ghostSat (0..1), w=unused
    opt4: vec4<f32>,
};

@group(0) @binding(0) var<uniform> P: OpticalParams;
@group(0) @binding(1) var<storage, read> src: array<vec4<f32>>;        // Full-res sRGB graded input
@group(0) @binding(2) var<storage, read_write> outBuf: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> blurHalf: array<vec4<f32>>;   // 1/2-res linear blurred
@group(0) @binding(4) var<storage, read> blurQtr: array<vec4<f32>>;    // 1/4-res linear blurred (wide bloom/halation)
@group(0) @binding(5) var<storage, read> maskCov: array<f32>;          // Per-pixel subject mask coverage (0..1)

fn srgb_to_lin(c: vec3<f32>) -> vec3<f32> {
    let x = max(c, vec3<f32>(0.0));
    return pow(x, vec3<f32>(2.2));
}

fn lin_to_srgb(c: vec3<f32>) -> vec3<f32> {
    let x = max(c, vec3<f32>(0.0));
    return pow(x, vec3<f32>(1.0 / 2.2));
}

fn luma709(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn sstep(e0: f32, e1: f32, x: f32) -> f32 {
    let t = clamp((x - e0) / max(e1 - e0, 1e-6), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

fn hue_sat_rgb(hDeg: f32, sat: f32) -> vec3<f32> {
    let h = ((hDeg % 360.0) + 360.0) % 360.0;
    let s = clamp(sat, 0.0, 1.0);
    let c = s;
    let x = c * (1.0 - abs(((h / 60.0) % 2.0) - 1.0));
    let m = 1.0 - c;
    var rgb = vec3<f32>(0.0);
    if (h < 60.0) { rgb = vec3<f32>(c, x, 0.0); }
    else if (h < 120.0) { rgb = vec3<f32>(x, c, 0.0); }
    else if (h < 180.0) { rgb = vec3<f32>(0.0, c, x); }
    else if (h < 240.0) { rgb = vec3<f32>(0.0, x, c); }
    else if (h < 300.0) { rgb = vec3<f32>(x, 0.0, c); }
    else { rgb = vec3<f32>(c, 0.0, x); }
    return rgb + vec3<f32>(m);
}

fn load_src_clamped(x: i32, y: i32) -> vec3<f32> {
    let cx = u32(clamp(x, 0, i32(P.width) - 1));
    let cy = u32(clamp(y, 0, i32(P.height) - 1));
    return src[cy * P.width + cx].xyz;
}

fn sample_src_bilinear(u: f32, v: f32) -> vec3<f32> {
    let fx = u * f32(P.width) - 0.5;
    let fy = v * f32(P.height) - 0.5;
    let x0 = i32(floor(fx));
    let y0 = i32(floor(fy));
    let tx = fx - f32(x0);
    let ty = fy - f32(y0);
    let p00 = load_src_clamped(x0, y0);
    let p10 = load_src_clamped(x0 + 1, y0);
    let p01 = load_src_clamped(x0, y0 + 1);
    let p11 = load_src_clamped(x0 + 1, y0 + 1);
    return mix(mix(p00, p10, tx), mix(p01, p11, tx), ty);
}

fn sample_half(u: f32, v: f32) -> vec4<f32> {
    let fx = u * f32(P.halfW) - 0.5;
    let fy = v * f32(P.halfH) - 0.5;
    let x0 = i32(floor(fx));
    let y0 = i32(floor(fy));
    let tx = fx - f32(x0);
    let ty = fy - f32(y0);
    let w = i32(P.halfW) - 1;
    let h = i32(P.halfH) - 1;
    let p00 = blurHalf[u32(clamp(y0, 0, h)) * P.halfW + u32(clamp(x0, 0, w))];
    let p10 = blurHalf[u32(clamp(y0, 0, h)) * P.halfW + u32(clamp(x0 + 1, 0, w))];
    let p01 = blurHalf[u32(clamp(y0 + 1, 0, h)) * P.halfW + u32(clamp(x0, 0, w))];
    let p11 = blurHalf[u32(clamp(y0 + 1, 0, h)) * P.halfW + u32(clamp(x0 + 1, 0, w))];
    return mix(mix(p00, p10, tx), mix(p01, p11, tx), ty);
}

fn sample_qtr(u: f32, v: f32) -> vec4<f32> {
    let fx = u * f32(P.qtrW) - 0.5;
    let fy = v * f32(P.qtrH) - 0.5;
    let x0 = i32(floor(fx));
    let y0 = i32(floor(fy));
    let tx = fx - f32(x0);
    let ty = fy - f32(y0);
    let w = i32(P.qtrW) - 1;
    let h = i32(P.qtrH) - 1;
    let p00 = blurQtr[u32(clamp(y0, 0, h)) * P.qtrW + u32(clamp(x0, 0, w))];
    let p10 = blurQtr[u32(clamp(y0, 0, h)) * P.qtrW + u32(clamp(x0 + 1, 0, w))];
    let p01 = blurQtr[u32(clamp(y0 + 1, 0, h)) * P.qtrW + u32(clamp(x0, 0, w))];
    let p11 = blurQtr[u32(clamp(y0 + 1, 0, h)) * P.qtrW + u32(clamp(x0 + 1, 0, w))];
    return mix(mix(p00, p10, tx), mix(p01, p11, tx), ty);
}

fn pcg_hash(v: u32) -> u32 {
    let state = v * 747796405u + 2891336453u;
    let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn grain_noise(x: u32, y: u32, f: u32) -> f32 {
    let h1 = pcg_hash(((x * 1973u) ^ (y * 9277u)) ^ ((f + 1u) * 26699u));
    let h2 = pcg_hash(h1 ^ 0x9e3779b9u);
    let u1 = f32(h1 & 0x00ffffffu) / 16777215.0;
    let u2 = f32(h2 & 0x00ffffffu) / 16777215.0;
    return (u1 + u2) - 1.0;
}

// Pass 1: Extract linear-light image into half-res buffer (xyz = linear RGB, w = perceptual-gated highlight energy)
@compute @workgroup_size(16, 16)
fn extract_linear_half(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= P.halfW || gid.y >= P.halfH) {
        return;
    }
    let sx0 = min(gid.x * 2u, P.width - 1u);
    let sy0 = min(gid.y * 2u, P.height - 1u);
    let sx1 = min(sx0 + 1u, P.width - 1u);
    let sy1 = min(sy0 + 1u, P.height - 1u);

    let s00 = src[sy0 * P.width + sx0].xyz;
    let s10 = src[sy0 * P.width + sx1].xyz;
    let s01 = src[sy1 * P.width + sx0].xyz;
    let s11 = src[sy1 * P.width + sx1].xyz;
    let sAvg = (s00 + s10 + s01 + s11) * 0.25;
    let lin = (srgb_to_lin(s00) + srgb_to_lin(s10) + srgb_to_lin(s01) + srgb_to_lin(s11)) * 0.25;

    // Gate on perceptual sRGB luma (so Threshold=0.58 cleanly captures clouds, sunlit ridges & highlights!)
    let lSrgb = luma709(max(sAvg, vec3<f32>(0.0)));
    let th = clamp(P.opt1.x, 0.20, 0.95);
    let hiGate = pow(clamp((lSrgb - th) / max(1.0 - th, 0.06), 0.0, 2.0), 1.15);
    outBuf[gid.y * P.halfW + gid.x] = vec4<f32>(lin, hiGate);
}

// Pass 2: Composite all enabled linear-light optical effects + edge ghosting + grain back to sRGB
@compute @workgroup_size(16, 16)
fn composite_optical(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= P.width || gid.y >= P.height) {
        return;
    }
    let idx = gid.y * P.width + gid.x;
    let px = src[idx];
    if ((P.flags & 127u) == 0u) {
        outBuf[idx] = px;
        return;
    }

    let u = (f32(gid.x) + 0.5) / f32(P.width);
    let v = (f32(gid.y) + 0.5) / f32(P.height);

    var lin = srgb_to_lin(px.xyz);
    let baseSrgbLuma = luma709(max(px.xyz, vec3<f32>(0.0)));
    let baseLinLuma = luma709(lin);
    let bHalf = sample_half(u, v);
    let bQtr = sample_qtr(u, v);

    let hasMask = (P.flags & 128u) != 0u;
    let cov = select(0.0, clamp(maskCov[idx], 0.0, 1.0), hasMask);

    // 1. Subject-Protected Optical MTF Softness
    if ((P.flags & 1u) != 0u && P.opt0.x > 1e-4) {
        let protect = clamp(P.opt2.x, 0.0, 1.0);
        let effSoft = P.opt0.x * 0.42 * (1.0 - cov * protect);
        let detail = lin - bHalf.xyz;
        lin = max(lin - detail * effSoft, vec3<f32>(0.0));
    }

    // 2. Black Pro-Mist Diffusion (neutral linear-light screen veil around bright regions)
    if ((P.flags & 2u) != 0u && P.opt0.y > 1e-4) {
        let dStr = P.opt0.y * 0.34;
        let dTh = clamp(P.opt0.z, 0.0, 0.9);
        let blurLin = mix(bHalf.xyz, bQtr.xyz, 0.65);
        let bLuma = pow(max(luma709(blurLin), 0.0), 1.0 / 2.2);
        let gate = sstep(dTh * 0.75, min(1.0, dTh * 0.75 + 0.38), bLuma);
        let veil = blurLin * (dStr * gate);
        lin = lin + veil * (vec3<f32>(1.0) - clamp(lin, vec3<f32>(0.0), vec3<f32>(0.90)));
    }

    // 3. Punchy Physical Halation (full-hue 0..360° dispersion + crisp bright->dark edge bloom)
    var halVis = vec3<f32>(0.0);
    if ((P.flags & 4u) != 0u && P.opt0.w > 1e-4) {
        let hStr = P.opt0.w * 1.35;
        let spread = clamp(P.opt2.w, 0.15, 1.0);
        let hiEnergy = mix(bHalf.w, bQtr.w, spread);
        // Stronger contrast-boundary bleed: dark silhouettes adjacent to bright sky glow vividly
        let darkEdgeMask = 1.0 - sstep(0.32, 0.90, baseSrgbLuma);
        let halTint = hue_sat_rgb(P.opt1.y, clamp(P.opt3.x, 0.0, 1.0));
        let halAdd = halTint * (hiEnergy * hStr * (0.22 + 0.78 * darkEdgeMask));
        halVis += halAdd;
        lin = lin + halAdd * (vec3<f32>(1.0) - clamp(lin, vec3<f32>(0.0), vec3<f32>(0.92)));
    }

    // 4. Dual-Tone Split Ghost (0=Contrast Edges, 1=Shadows/Silhouettes, 2=Highlights)
    var ghostVis = vec3<f32>(0.0);
    if ((P.flags & 32u) != 0u && P.opt2.y > 1e-4) {
        let offPx = clamp(P.opt2.z, 1.0, 36.0);
        let ang = P.opt3.y * 0.0174532925;
        let du = cos(ang) * offPx / f32(P.width);
        let dv = sin(ang) * offPx / f32(P.height);
        let uPos = clamp(u - du, 0.0, 1.0);
        let vPos = clamp(v - dv, 0.0, 1.0);
        let uNeg = clamp(u + du, 0.0, 1.0);
        let vNeg = clamp(v + dv, 0.0, 1.0);

        let crispPos = sample_src_bilinear(uPos, vPos);
        let crispNeg = sample_src_bilinear(uNeg, vNeg);
        let halfPos = sample_half(uPos, vPos);
        let halfNeg = sample_half(uNeg, vNeg);
        let gSpread = clamp(P.opt3.w, 0.0, 1.0);

        let sPos = mix(crispPos, lin_to_srgb(halfPos.xyz), gSpread);
        let sNeg = mix(crispNeg, lin_to_srgb(halfNeg.xyz), gSpread);
        let linPos = mix(srgb_to_lin(crispPos), halfPos.xyz, gSpread);
        let linNeg = mix(srgb_to_lin(crispNeg), halfNeg.xyz, gSpread);

        let colA = hue_sat_rgb(P.opt4.x, clamp(P.opt4.z, 0.0, 1.0));
        let colB = hue_sat_rgb(P.opt4.y, clamp(P.opt4.z, 0.0, 1.0));
        let ghostMode = u32(round(P.opt3.z));

        if (ghostMode == 1u) {
            // Shadows / Silhouettes — Instagram dual-tone shadow split
            let darkPos = 1.0 - sstep(0.10, 0.58, luma709(sPos));
            let darkNeg = 1.0 - sstep(0.10, 0.58, luma709(sNeg));
            let bgBright = sstep(0.18, 0.65, baseSrgbLuma);
            let wA = clamp(darkPos * bgBright * P.opt2.y * 0.55, 0.0, 0.92);
            let wB = clamp(darkNeg * bgBright * P.opt2.y * 0.55, 0.0, 0.92);
            let colALin = srgb_to_lin(colA);
            let colBLin = srgb_to_lin(colB);
            let tintedA = mix(lin, lin * mix(vec3<f32>(1.0), colALin, 0.85) + colALin * 0.18, wA);
            let tintedAB = mix(tintedA, tintedA * mix(vec3<f32>(1.0), colBLin, 0.85) + colBLin * 0.18, wB);
            ghostVis = colALin * (darkPos * bgBright * P.opt2.y * 0.65) + colBLin * (darkNeg * bgBright * P.opt2.y * 0.65);
            lin = max(tintedAB, vec3<f32>(0.0));
        } else if (ghostMode == 2u) {
            // Highlights — Bright highlight prism split
            let hiPos = pow(clamp((luma709(sPos) - 0.55) / 0.45, 0.0, 1.0), 1.3);
            let hiNeg = pow(clamp((luma709(sNeg) - 0.55) / 0.45, 0.0, 1.0), 1.3);
            let ghostAdd = (colA * hiPos + colB * hiNeg) * (P.opt2.y * 0.55);
            ghostVis = ghostAdd;
            lin = lin + ghostAdd * (vec3<f32>(1.0) - clamp(lin, vec3<f32>(0.0), vec3<f32>(0.90)));
        } else {
            // Mode 0: Contrast Edges — Sobel edge magnitude + shifted highlight energy
            let gStr = P.opt2.y * 0.62;
            let ix = i32(gid.x);
            let iy = i32(gid.y);
            let lL = luma709(load_src_clamped(ix - 2, iy));
            let lR = luma709(load_src_clamped(ix + 2, iy));
            let lU = luma709(load_src_clamped(ix, iy - 2));
            let lD = luma709(load_src_clamped(ix, iy + 2));
            let edgeMag = min(1.0, sqrt((lR - lL) * (lR - lL) + (lD - lU) * (lD - lU)) * 2.4);
            let hiWeight = max(edgeMag, clamp((halfPos.w + halfNeg.w) * 0.75, 0.0, 1.0));
            let edgeGate = sstep(0.14, 0.65, hiWeight);
            let ghostAdd = (colA * linPos + colB * linNeg) * (gStr * 0.62 * edgeGate * (0.30 + 0.70 * (1.0 - baseLinLuma)));
            ghostVis = ghostAdd;
            lin = lin + ghostAdd * (vec3<f32>(1.0) - clamp(lin, vec3<f32>(0.0), vec3<f32>(0.90)));
        }
    }

    // Diagnostic View: Preview exact Halation & Edge Ghosting Map
    if ((P.flags & 64u) != 0u) {
        let diag = lin_to_srgb(clamp((halVis + ghostVis) * 2.2, vec3<f32>(0.0), vec3<f32>(1.0)));
        outBuf[idx] = vec4<f32>(diag, px.w);
        return;
    }

    // 5. Optional Cool Shadows / Atmospheric Split-Tone
    if ((P.flags & 16u) != 0u && P.opt1.w > 1e-4) {
        let cs = P.opt1.w * 0.10;
        let shW = 1.0 - sstep(0.0, 0.45, baseLinLuma);
        let midW = sstep(0.15, 0.65, baseLinLuma) * (1.0 - sstep(0.65, 0.98, baseLinLuma));
        lin = lin * (vec3<f32>(1.0) + vec3<f32>(-0.22, 0.04, 0.24) * (cs * shW) + vec3<f32>(-0.04, 0.02, 0.08) * (cs * midW));
    }

    let shoulder = vec3<f32>(
        select(lin.r, 0.92 + 0.08 * (1.0 - exp(-(lin.r - 0.92) / 0.18)), lin.r > 0.92),
        select(lin.g, 0.92 + 0.08 * (1.0 - exp(-(lin.g - 0.92) / 0.18)), lin.g > 0.92),
        select(lin.b, 0.92 + 0.08 * (1.0 - exp(-(lin.b - 0.92) / 0.18)), lin.b > 0.92)
    );
    var outRgb = lin_to_srgb(shoulder);

    // 6. Organic Luma-Weighted Film Grain
    if ((P.flags & 8u) != 0u && P.opt1.z > 1e-4) {
        let gStr = P.opt1.z * 0.042;
        let lOut = clamp(luma709(outRgb), 0.0, 1.0);
        let env = 0.25 + 0.75 * (4.0 * lOut * (1.0 - lOut));
        let nLuma = grain_noise(gid.x, gid.y, P.frameIdx);
        let nChroma = vec3<f32>(
            grain_noise(gid.x + 17u, gid.y + 31u, P.frameIdx),
            nLuma,
            grain_noise(gid.x + 53u, gid.y + 11u, P.frameIdx)
        );
        let grain = mix(vec3<f32>(nLuma), nChroma, 0.22) * (gStr * env);
        outRgb = clamp(outRgb + grain, vec3<f32>(0.0), vec3<f32>(1.0));
    }

    outBuf[idx] = vec4<f32>(clamp(outRgb, vec3<f32>(0.0), vec3<f32>(1.0)), px.w);
}
