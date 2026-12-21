// Modular Perceptual Color Grading Compute Shader (grade.wgsl)
// Shared identically between Chrome WebGPU (60fps live preview) and wgpu-py (Metal master export).
// Pipeline order adapted from storytold/filmcraft (GradeSpace) & storytold/effectcraft (fxc_lumetri + fxt_tone):
//   WB -> Exposure -> Contrast -> Dehaze -> Highlights/Shadows/Whites/Blacks -> Tone Curve ->
//   3-Way + Master Wheels -> 6-Band Selective HSL -> Pie-Slice Color Remapper ->
//   Vibrance & Saturation -> Soft Filmic Knee -> Isolate Color.

struct GradeParams {
    width: u32,
    height: u32,
    enabled: u32,
    _pad0: u32,

    // Basic: x=temp (-1..1), y=tint (-1..1), z=exposure EV (-3..3), w=contrast (-1..1)
    basic0: vec4<f32>,
    // Basic2: x=highlights (-1..1), y=shadows (-1..1), z=whites (-1..1), w=blacks (-1..1)
    basic1: vec4<f32>,
    // Basic3: x=dehaze (-1..1), y=vibrance (-1..1), z=saturation (-1..1), w=kneeStart (0.75..1.0)
    basic2: vec4<f32>,

    // 4 Color Wheels: (rOff, gOff, bOff, lumaOff)
    wheelShadow: vec4<f32>,
    wheelMidtone: vec4<f32>,
    wheelHighlight: vec4<f32>,
    wheelMaster: vec4<f32>,

    // 6-Band Selective HSL: (hueDeg, satDelta, lumaDelta, unused)
    // Order: Red(0), Orange(30), Yellow(60), Green(120), Blue(215), Purple(290)
    hsl0: vec4<f32>,
    hsl1: vec4<f32>,
    hsl2: vec4<f32>,
    hsl3: vec4<f32>,
    hsl4: vec4<f32>,
    hsl5: vec4<f32>,

    // Byte 224: Pie-Slice Remapper control (x = isolateSlot: 0=off, 1..10=B&W outside slot; y = remapCount 0..10)
    remapCtrl: vec4<f32>,
};

@group(0) @binding(0) var<uniform> P: GradeParams;
@group(0) @binding(1) var<storage, read> src: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec4<f32>>;
// 256-entry precomputed monotone-cubic master tone curve LUT (0..1 -> 0..1)
@group(0) @binding(3) var<storage, read> curveLut: array<f32>;
// Up to 10 Pie-Slice Color Remap slots (3 x vec4<f32> per slot = 480 bytes):
//   slot[0] = (centerHueDeg 0..360, halfWidthDeg 4..180, featherDeg 0..60, minSat 0..0.8)
//   slot[1] = (targetOrDeltaDeg, satShift -1..1.5, lumShift -1..1, enabled 0/1)
//   slot[2] = (uniformity 0..1, isRelativeMode 0/1, 0, 0)
@group(0) @binding(4) var<storage, read> remaps: array<vec4<f32>>;

fn luma709(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn sstep(e0: f32, e1: f32, x: f32) -> f32 {
    let t = clamp((x - e0) / max(e1 - e0, 1e-6), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

fn eval_curve(x: f32) -> f32 {
    if (x <= 0.0) { return curveLut[0]; }
    if (x >= 1.0) { return curveLut[255] + (x - 1.0); }
    let pos = x * 255.0;
    let i0 = min(u32(floor(pos)), 254u);
    let f = pos - f32(i0);
    return mix(curveLut[i0], curveLut[i0 + 1u], f);
}

fn rgb_to_hsv(c: vec3<f32>) -> vec3<f32> {
    let cmax = max(max(c.r, c.g), c.b);
    let cmin = min(min(c.r, c.g), c.b);
    let d = cmax - cmin;
    var h = 0.0;
    if (d > 1e-6) {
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
    let s = select(0.0, d / max(cmax, 1e-6), cmax > 1e-6);
    return vec3<f32>(h, s, cmax);
}

fn hsv_to_rgb(hsv: vec3<f32>) -> vec3<f32> {
    let h = ((hsv.x % 360.0) + 360.0) % 360.0;
    let s = clamp(hsv.y, 0.0, 1.5);
    let v = max(hsv.z, 0.0);
    let c = v * s;
    let x = c * (1.0 - abs(((h / 60.0) % 2.0) - 1.0));
    let m = v - c;
    var rgb = vec3<f32>(0.0);
    if (h < 60.0) { rgb = vec3<f32>(c, x, 0.0); }
    else if (h < 120.0) { rgb = vec3<f32>(x, c, 0.0); }
    else if (h < 180.0) { rgb = vec3<f32>(0.0, c, x); }
    else if (h < 240.0) { rgb = vec3<f32>(0.0, x, c); }
    else if (h < 300.0) { rgb = vec3<f32>(x, 0.0, c); }
    else { rgb = vec3<f32>(c, 0.0, x); }
    return rgb + vec3<f32>(m);
}

fn hue_band_weight(h: f32, center: f32, halfWidth: f32) -> f32 {
    var d = abs(h - center);
    d = min(d, 360.0 - d);
    return 1.0 - sstep(0.0, halfWidth, d);
}

fn wrap_signed_deg(a: f32) -> f32 {
    return ((((a + 180.0) % 360.0) + 360.0) % 360.0) - 180.0;
}

fn remap_slot_weight(hsv: vec3<f32>, ra: vec4<f32>) -> f32 {
    let center = ((ra.x % 360.0) + 360.0) % 360.0;
    let halfW = ra.y;
    let feather = max(ra.z, 1.0);
    let minSat = ra.w;
    var hueW = 1.0;
    if (halfW < 179.0) {
        var dh = abs(hsv.x - center);
        dh = min(dh, 360.0 - dh);
        hueW = 1.0 - sstep(halfW, halfW + feather, dh);
    }
    let satW = sstep(minSat, minSat + 0.12, hsv.y);
    return clamp(hueW * satW, 0.0, 1.0);
}

// Soft exponential highlight knee (adapted from effectcraft fxt_knee)
fn soft_knee(v: f32, start: f32, limit: f32) -> f32 {
    if (v <= start || limit <= start) {
        return min(v, limit);
    }
    let r = limit - start;
    return start + r * (1.0 - exp(-(v - start) / r));
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x >= P.width || gid.y >= P.height) {
        return;
    }
    let idx = gid.y * P.width + gid.x;
    let px = src[idx];
    if (P.enabled == 0u) {
        dst[idx] = px;
        return;
    }

    var c = max(px.xyz, vec3<f32>(0.0));

    // 1. White Balance (Temperature & Tint) — luminance-preserving gain
    let temp = P.basic0.x;
    let tint = P.basic0.y;
    if (abs(temp) > 1e-4 || abs(tint) > 1e-4) {
        let l_before = luma709(c);
        let wb = vec3<f32>(
            1.0 + 0.22 * temp + 0.06 * tint,
            1.0 - 0.18 * tint,
            1.0 - 0.22 * temp + 0.06 * tint
        );
        c = max(c * wb, vec3<f32>(0.0));
        let l_after = luma709(c);
        if (l_after > 1e-5) {
            c *= mix(1.0, l_before / l_after, 0.65);
        }
    }

    // 2. Exposure in linear-like photographic stops (scaled gently in perceptual signal)
    let expo = P.basic0.z;
    if (abs(expo) > 1e-4) {
        c = c * pow(2.0, expo * 0.52);
    }

    // 3. Contrast around perceptual midpoint 0.45
    let contrast = P.basic0.w;
    if (abs(contrast) > 1e-4) {
        let pivot = 0.45;
        c = pivot + (c - pivot) * (1.0 + contrast * 0.72);
    }

    // 4. Dehaze (atmospheric dark-channel veil removal / mist addition)
    let dehaze = P.basic2.x;
    if (abs(dehaze) > 1e-4) {
        let minC = min(min(c.r, c.g), c.b);
        let hazeMask = sstep(0.08, 0.85, minC);
        if (dehaze > 0.0) {
            let k = dehaze * 0.42;
            let t = max(0.32, 1.0 - k * hazeMask);
            let airlight = vec3<f32>(0.88, 0.91, 0.96);
            c = (c - airlight * (1.0 - t)) / t;
            // Subtle saturation recovery when cutting alpine haze
            let lh = luma709(max(c, vec3<f32>(0.0)));
            c = lh + (c - lh) * (1.0 + dehaze * 0.16);
        } else {
            let mist = (-dehaze) * 0.35;
            c = mix(c, vec3<f32>(0.78, 0.82, 0.88), mist * (0.35 + 0.65 * hazeMask));
        }
    }

    // 5. Highlights / Shadows / Whites / Blacks (adapted from effectcraft fxc_lumetri)
    let hi = P.basic1.x;
    let sh = P.basic1.y;
    let wh = P.basic1.z;
    let bl = P.basic1.w;
    if (abs(hi) > 1e-4 || abs(sh) > 1e-4 || abs(wh) > 1e-4 || abs(bl) > 1e-4) {
        let lt = clamp(luma709(max(c, vec3<f32>(0.0))), 0.0, 1.0);
        let il = 1.0 - lt;
        let delta =
            0.25 * hi * sstep(0.45, 1.0, lt) +
            0.25 * sh * (1.0 - sstep(0.0, 0.55, lt)) +
            0.22 * wh * (lt * lt) +
            0.22 * bl * (il * il);
        c = c + vec3<f32>(delta);
    }

    // 6. Master Tone Curve (monotone-cubic 256-entry LUT)
    c = vec3<f32>(eval_curve(c.r), eval_curve(c.g), eval_curve(c.b));

    // 7. 3-Way Color Wheels + Master Wheel (filmcraft/effectcraft smooth luma bands)
    let ws = P.wheelShadow;
    let wm = P.wheelMidtone;
    let wh3 = P.wheelHighlight;
    let wAll = P.wheelMaster;
    let lWheel = clamp(luma709(max(c, vec3<f32>(0.0))), 0.0, 1.0);
    let ka = 1.0 - sstep(0.0, 0.52, lWheel);
    let kz = sstep(0.48, 1.0, lWheel);
    let km = max(0.0, 1.0 - ka - kz);
    c = c
        + (ws.xyz * 0.35 + vec3<f32>(ws.w * 0.25)) * ka
        + (wm.xyz * 0.35 + vec3<f32>(wm.w * 0.25)) * km
        + (wh3.xyz * 0.35 + vec3<f32>(wh3.w * 0.25)) * kz
        + (wAll.xyz * 0.30 + vec3<f32>(wAll.w * 0.25));

    // 8. 6-Band Selective HSL (smooth hue weights; skips zero-cost when all neutral)
    let hslActive =
        dot(abs(P.hsl0.xyz), vec3<f32>(1.0)) + dot(abs(P.hsl1.xyz), vec3<f32>(1.0)) +
        dot(abs(P.hsl2.xyz), vec3<f32>(1.0)) + dot(abs(P.hsl3.xyz), vec3<f32>(1.0)) +
        dot(abs(P.hsl4.xyz), vec3<f32>(1.0)) + dot(abs(P.hsl5.xyz), vec3<f32>(1.0));
    if (hslActive > 1e-3) {
        let clampedC = max(c, vec3<f32>(0.0));
        let hsv = rgb_to_hsv(clampedC);
        if (hsv.y > 0.015) {
            let w0 = hue_band_weight(hsv.x, 0.0, 32.0);
            let w1 = hue_band_weight(hsv.x, 30.0, 30.0);
            let w2 = hue_band_weight(hsv.x, 60.0, 34.0);
            let w3 = hue_band_weight(hsv.x, 120.0, 54.0);
            let w4 = hue_band_weight(hsv.x, 215.0, 56.0);
            let w5 = hue_band_weight(hsv.x, 290.0, 50.0);

            let dH = w0 * P.hsl0.x + w1 * P.hsl1.x + w2 * P.hsl2.x + w3 * P.hsl3.x + w4 * P.hsl4.x + w5 * P.hsl5.x;
            let dS = w0 * P.hsl0.y + w1 * P.hsl1.y + w2 * P.hsl2.y + w3 * P.hsl3.y + w4 * P.hsl4.y + w5 * P.hsl5.y;
            let dV = w0 * P.hsl0.z + w1 * P.hsl1.z + w2 * P.hsl2.z + w3 * P.hsl3.z + w4 * P.hsl4.z + w5 * P.hsl5.z;

            let satGate = sstep(0.015, 0.14, hsv.y);
            let newH = hsv.x + dH * satGate;
            let newS = clamp(hsv.y * (1.0 + dS * satGate), 0.0, 1.35);
            let newV = max(0.0, hsv.z * (1.0 + dV * 0.35 * satGate));
            c = hsv_to_rgb(vec3<f32>(newH, newS, newV));
        }
    }

    // 8B. Pie-Slice Color Remapper (up to 10 Target-Color-First slots + Hue Uniformity + Isolate Color)
    var isoWeight = 1.0;
    let isoSlot = u32(round(P.remapCtrl.x));
    let remapCount = min(u32(round(P.remapCtrl.y)), 10u);
    if (remapCount > 0u || isoSlot > 0u) {
        let baseHsv = rgb_to_hsv(max(c, vec3<f32>(0.0)));
        if (isoSlot > 0u && isoSlot <= remapCount) {
            isoWeight = remap_slot_weight(baseHsv, remaps[(isoSlot - 1u) * 3u]);
        }
        if (remapCount > 0u) {
            var wSum = 0.0;
            var sumDH = 0.0;
            var sumDS = 0.0;
            var sumDV = 0.0;
            for (var i = 0u; i < remapCount; i = i + 1u) {
                let ra = remaps[i * 3u];
                let rb = remaps[i * 3u + 1u];
                let rc = remaps[i * 3u + 2u];
                if (rb.w <= 0.5) {
                    continue;
                }
                let w = remap_slot_weight(baseHsv, ra);
                if (w <= 1e-4) {
                    continue;
                }
                var slotDeltaH = 0.0;
                if (rc.y > 0.5) {
                    // Explicit relative rotation mode (used by mask layer local Hue Rotate)
                    slotDeltaH = rb.x;
                } else {
                    // Target-Color-First mode: map captured wedge toward exact targetHue with Hue Uniformity
                    let center = ((ra.x % 360.0) + 360.0) % 360.0;
                    let targetH = ((rb.x % 360.0) + 360.0) % 360.0;
                    let centerDelta = wrap_signed_deg(targetH - center);
                    if (abs(centerDelta) >= 0.05) {
                        let origOff = wrap_signed_deg(baseHsv.x - center);
                        let unif = clamp(rc.x, 0.0, 1.0);
                        let desiredH = targetH + origOff * (1.0 - unif);
                        slotDeltaH = wrap_signed_deg(desiredH - baseHsv.x);
                    }
                }
                wSum += w;
                sumDH += w * slotDeltaH;
                sumDS += w * rb.y;
                sumDV += w * rb.z;
            }
            if (wSum > 1e-4) {
                let norm = min(1.0, 1.0 / wSum);
                let dH = sumDH * norm;
                let dS = sumDS * norm;
                let dV = sumDV * norm;
                if (abs(dH) > 1e-4 || abs(dS) > 1e-4 || abs(dV) > 1e-4) {
                    let newH = baseHsv.x + dH;
                    let newS = clamp(baseHsv.y * max(0.0, 1.0 + dS), 0.0, 1.35);
                    let newV = max(0.0, baseHsv.z * max(0.0, 1.0 + dV * 0.45));
                    c = hsv_to_rgb(vec3<f32>(newH, newS, newV));
                }
            }
        }
    }

    // 9. Vibrance (skin/high-sat protected) + Master Saturation
    let vib = P.basic2.y;
    let sat = P.basic2.z;
    if (abs(vib) > 1e-4) {
        let mx = max(max(c.r, c.g), c.b);
        let mn = min(min(c.r, c.g), c.b);
        let curSat = select(0.0, (mx - mn) / max(mx, 1e-6), mx > 1e-6);
        let lv = luma709(max(c, vec3<f32>(0.0)));
        let k = 1.0 + vib * (1.0 - clamp(curSat, 0.0, 1.0));
        c = lv + (c - lv) * k;
    }
    if (abs(sat) > 1e-4) {
        let ls = luma709(max(c, vec3<f32>(0.0)));
        c = ls + (c - ls) * max(0.0, 1.0 + sat);
    }

    // 10. Soft Filmic Highlight Knee (preserves cloud texture above kneeStart instead of hard clipping)
    c = max(c, vec3<f32>(0.0));
    let kneeStart = clamp(P.basic2.w, 0.72, 0.999);
    if (kneeStart < 0.995) {
        c = vec3<f32>(
            soft_knee(c.r, kneeStart, 1.0),
            soft_knee(c.g, kneeStart, 1.0),
            soft_knee(c.b, kneeStart, 1.0)
        );
    }

    // 11. Isolate Selected Color (B&W outside selected pie-slice wedge)
    if (P.remapCtrl.x > 0.5) {
        let lIso = luma709(max(c, vec3<f32>(0.0)));
        c = mix(vec3<f32>(lIso), c, clamp(isoWeight, 0.0, 1.0));
    }

    dst[idx] = vec4<f32>(c, px.w);
}
