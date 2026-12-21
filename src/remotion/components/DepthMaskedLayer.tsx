import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AbsoluteFill,
  continueRender,
  delayRender,
  interpolate,
  spring,
  useCurrentFrame,
  useRemotionEnvironment,
  useVideoConfig,
} from "remotion";

export interface DepthMaskedLayerProps {
  /** Background video or photo URL (needed for WebGL2 3-texture compositing) */
  bgSrc?: string;
  /** Whether bgSrc is a video (otherwise treated as still image) */
  bgIsVideo?: boolean;
  /** Frame offset into bgSrc if bgSrc is a video */
  bgTrimBeforeFrames?: number;
  /** Grayscale depth map or SAM 2 luma matte URL (PNG/JPG/MP4) */
  depthSrc?: string;
  /** Whether depthSrc is a video */
  depthIsVideo?: boolean;
  /** Real-time Z-plane threshold 0..1 */
  depthCutoff: number;
  /** Smoothstep edge feather 0.005..0.25 */
  depthFeather: number;
  /** Invert foreground/background occlusion mask */
  invertMask?: boolean;
  /** When "none" or no depthSrc, renders crisp 2D typography overlay directly */
  maskMode: "mountain_depth" | "person_sam2" | "none";
  /** Typography content */
  eyebrow?: string;
  headline: string;
  subline?: string;
  /** Animation style */
  animation?: "rise_behind_ridge" | "fade_track_wide" | "parallax_drift" | "static";
  /** Typography styling */
  typography: {
    fontFamily: string;
    headlineSizePx: number;
    yPercent: number;
    colorHex: string;
    opacity: number;
  };
  /** Optional override width/height (defaults to useVideoConfig) */
  width?: number;
  height?: number;
  /** Total duration of this layer in frames */
  durationInFrames?: number;
}

const VERT_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 1.0 - (a_pos.y * 0.5 + 0.5));
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SHADER = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_videoTex;
uniform sampler2D u_textTex;
uniform sampler2D u_depthTex;
uniform float u_cutoff;
uniform float u_feather;
uniform float u_invert;
uniform vec2 u_bgScale;
uniform vec2 u_depthScale;

vec2 coverUv(vec2 uv, vec2 scale) {
  return (uv - 0.5) * scale + 0.5;
}

void main() {
  vec2 bgUv = clamp(coverUv(v_uv, u_bgScale), 0.0, 1.0);
  vec2 dUv = clamp(coverUv(v_uv, u_depthScale), 0.0, 1.0);
  vec4 bg = texture(u_videoTex, bgUv);
  vec4 txt = texture(u_textTex, v_uv);
  float d = texture(u_depthTex, dUv).r;
  float safeFeather = max(0.002, u_feather);
  float fgMask = smoothstep(u_cutoff - safeFeather, u_cutoff + safeFeather, d);
  if (u_invert > 0.5) {
    fgMask = 1.0 - fgMask;
  }
  // Text appears only where foreground mask is transparent (behind ridge, in front of sky)
  float effectiveTextAlpha = txt.a * (1.0 - fgMask);
  vec3 outRgb = mix(bg.rgb, txt.rgb, effectiveTextAlpha);
  fragColor = vec4(outRgb, 1.0);
}
`;

function computeCoverScale(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): [number, number] {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return [1, 1];
  const srcAr = srcW / srcH;
  const dstAr = dstW / dstH;
  if (srcAr > dstAr) {
    // Source is wider than destination: crop horizontally
    return [dstAr / srcAr, 1.0];
  }
  // Source is taller than destination: crop vertically
  return [1.0, srcAr / dstAr];
}

function isVideoUrl(url?: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  return (
    lower.includes(".mp4") ||
    lower.includes(".mov") ||
    lower.includes(".webm") ||
    lower.includes(".m4v")
  );
}

interface TypographyAnimState {
  offsetY: number;
  scale: number;
  opacity: number;
  letterSpacingPx: number;
}

function computeTypographyAnim(
  frame: number,
  fps: number,
  durationInFrames: number,
  animation: DepthMaskedLayerProps["animation"],
  baseOpacity: number
): TypographyAnimState {
  if (animation === "static") {
    return { offsetY: 0, scale: 1, opacity: baseOpacity, letterSpacingPx: 4 };
  }

  const dur = Math.max(2, durationInFrames);
  const fadeOut = interpolate(
    frame,
    [Math.max(1, dur - 10), dur],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );

  if (animation === "fade_track_wide") {
    const fadeIn = interpolate(frame, [0, 12], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    const tracking = interpolate(frame, [0, dur], [4, 22], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    return {
      offsetY: 0,
      scale: 1,
      opacity: baseOpacity * Math.min(fadeIn, fadeOut),
      letterSpacingPx: tracking,
    };
  }

  if (animation === "parallax_drift") {
    const fadeIn = interpolate(frame, [0, 10], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    const driftY = interpolate(frame, [0, dur], [26, -18], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    const driftScale = interpolate(frame, [0, dur], [0.98, 1.04], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    return {
      offsetY: driftY,
      scale: driftScale,
      opacity: baseOpacity * Math.min(fadeIn, fadeOut),
      letterSpacingPx: 8,
    };
  }

  // Default: "rise_behind_ridge"
  const rise = spring({
    frame,
    fps,
    config: { damping: 18, stiffness: 110, mass: 0.9 },
  });
  const offsetY = interpolate(rise, [0, 1], [64, 0]);
  const fadeIn = interpolate(frame, [0, 8], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return {
    offsetY,
    scale: 1,
    opacity: baseOpacity * Math.min(fadeIn, fadeOut),
    letterSpacingPx: 8,
  };
}

function drawTextWithTracking(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  trackingPx: number
) {
  if (trackingPx <= 0.5 || text.length <= 1) {
    ctx.fillText(text, centerX, y);
    return;
  }
  const chars = Array.from(text);
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const totalW =
    widths.reduce((acc, w) => acc + w, 0) + trackingPx * (chars.length - 1);
  let cursorX = centerX - totalW / 2;
  ctx.textAlign = "left";
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cursorX, y);
    cursorX += widths[i] + trackingPx;
  }
  ctx.textAlign = "center";
}

function drawTypographyToCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  props: {
    eyebrow?: string;
    headline: string;
    subline?: string;
    typography: DepthMaskedLayerProps["typography"];
    anim: TypographyAnimState;
  }
) {
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);
  if (props.anim.opacity <= 0.001) return;

  const { eyebrow, headline, subline, typography, anim } = props;
  const centerX = width / 2;
  const baseY = (typography.yPercent / 100) * height + anim.offsetY;
  const fontStack = `'${typography.fontFamily || "Avenir Next"}', 'Inter', -apple-system, sans-serif`;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, anim.opacity));
  ctx.translate(centerX, baseY);
  ctx.scale(anim.scale, anim.scale);
  ctx.translate(-centerX, -baseY);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  // Soft cinematic shadow so typography separates from alpine sky
  ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 8;

  // Eyebrow
  if (eyebrow && eyebrow.trim()) {
    const eyebrowSize = Math.max(22, Math.round(typography.headlineSizePx * 0.145));
    ctx.font = `600 ${eyebrowSize}px ${fontStack}`;
    ctx.fillStyle = "rgba(254, 252, 248, 0.92)";
    drawTextWithTracking(
      ctx,
      eyebrow.toUpperCase(),
      centerX,
      baseY - typography.headlineSizePx * 0.68,
      Math.max(4, eyebrowSize * 0.2)
    );
  }

  // Main Headline (e.g. "DAY 04")
  ctx.font = `800 ${Math.round(typography.headlineSizePx)}px ${fontStack}`;
  ctx.fillStyle = typography.colorHex || "#FFFFFF";
  drawTextWithTracking(
    ctx,
    headline,
    centerX,
    baseY,
    anim.letterSpacingPx
  );

  // Optional Subline
  if (subline && subline.trim()) {
    const subSize = Math.max(24, Math.round(typography.headlineSizePx * 0.16));
    ctx.font = `600 ${subSize}px ${fontStack}`;
    ctx.fillStyle = "#FFA526";
    drawTextWithTracking(
      ctx,
      subline.toUpperCase(),
      centerX,
      baseY + typography.headlineSizePx * 0.62,
      Math.max(3, subSize * 0.16)
    );
  }

  ctx.restore();
}

interface GlResources {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  videoTex: WebGLTexture;
  textTex: WebGLTexture;
  depthTex: WebGLTexture;
  uVideoLoc: WebGLUniformLocation | null;
  uTextLoc: WebGLUniformLocation | null;
  uDepthLoc: WebGLUniformLocation | null;
  uCutoffLoc: WebGLUniformLocation | null;
  uFeatherLoc: WebGLUniformLocation | null;
  uInvertLoc: WebGLUniformLocation | null;
  uBgScaleLoc: WebGLUniformLocation | null;
  uDepthScaleLoc: WebGLUniformLocation | null;
}

function initWebGL2(canvas: HTMLCanvasElement): GlResources | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: false,
    preserveDrawingBuffer: true,
    antialias: true,
  });
  if (!gl) return null;

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };

  const vs = compile(gl.VERTEX_SHADER, VERT_SHADER);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG_SHADER);
  if (!vs || !fs) return null;

  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  const vao = gl.createVertexArray();
  if (!vao) return null;
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW
  );
  const posLoc = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

  const makeTex = () => {
    const t = gl.createTexture();
    if (!t) return null;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  };

  const videoTex = makeTex();
  const textTex = makeTex();
  const depthTex = makeTex();
  if (!videoTex || !textTex || !depthTex) return null;

  return {
    gl,
    program,
    vao,
    videoTex,
    textTex,
    depthTex,
    uVideoLoc: gl.getUniformLocation(program, "u_videoTex"),
    uTextLoc: gl.getUniformLocation(program, "u_textTex"),
    uDepthLoc: gl.getUniformLocation(program, "u_depthTex"),
    uCutoffLoc: gl.getUniformLocation(program, "u_cutoff"),
    uFeatherLoc: gl.getUniformLocation(program, "u_feather"),
    uInvertLoc: gl.getUniformLocation(program, "u_invert"),
    uBgScaleLoc: gl.getUniformLocation(program, "u_bgScale"),
    uDepthScaleLoc: gl.getUniformLocation(program, "u_depthScale"),
  };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function loadVideo(src: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    const onLoaded = () => {
      cleanup();
      resolve(video);
    };
    const onErr = (e: Event) => {
      cleanup();
      reject(e);
    };
    const cleanup = () => {
      video.removeEventListener("loadeddata", onLoaded);
      video.removeEventListener("error", onErr);
    };
    video.addEventListener("loadeddata", onLoaded);
    video.addEventListener("error", onErr);
    video.src = src;
    video.load();
  });
}

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  const clamped = Math.max(
    0,
    Math.min(Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.01) : timeSec, timeSec)
  );
  if (Math.abs(video.currentTime - clamped) < 0.008 && video.readyState >= 2) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onSeeked = () => {
      video.removeEventListener("seeked", onSeeked);
      resolve();
    };
    video.addEventListener("seeked", onSeeked, { once: true });
    video.currentTime = clamped;
  });
}

/**
 * 60fps real-time Z-plane depth-masked title compositor.
 * Uses an offscreen 2D animated typography canvas + WebGL2 3-texture fragment shader
 * (u_videoTex, u_textTex, u_depthTex, u_cutoff, u_feather).
 * Cleanly falls back to a crisp 2D HTML overlay if depth map is absent or WebGL2 is unavailable.
 */
export const DepthMaskedLayer: React.FC<DepthMaskedLayerProps> = ({
  bgSrc,
  bgIsVideo,
  bgTrimBeforeFrames = 0,
  depthSrc,
  depthIsVideo,
  depthCutoff,
  depthFeather,
  invertMask = false,
  maskMode,
  eyebrow,
  headline,
  subline,
  animation = "rise_behind_ridge",
  typography,
  width: widthProp,
  height: heightProp,
  durationInFrames = 96,
}) => {
  const frame = useCurrentFrame();
  const { width: cfgW, height: cfgH, fps } = useVideoConfig();
  const { isRendering } = useRemotionEnvironment();

  const width = widthProp ?? cfgW;
  const height = heightProp ?? cfgH;

  const useWebGLMask = maskMode !== "none" && Boolean(depthSrc) && Boolean(bgSrc);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const glResRef = useRef<GlResources | null>(null);
  const bgSourceRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const depthSourceRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);

  const [webglReady, setWebglReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);

  const resolvedBgIsVideo = bgIsVideo ?? isVideoUrl(bgSrc);
  const resolvedDepthIsVideo = depthIsVideo ?? isVideoUrl(depthSrc);

  // Load bg & depth textures when URLs change
  useEffect(() => {
    if (!useWebGLMask || !bgSrc || !depthSrc) {
      setWebglReady(false);
      return;
    }

    let cancelled = false;
    const handle = delayRender(`Loading depth mask textures: ${headline}`);

    Promise.all([
      resolvedBgIsVideo ? loadVideo(bgSrc) : loadImage(bgSrc),
      resolvedDepthIsVideo ? loadVideo(depthSrc) : loadImage(depthSrc),
    ])
      .then(([bgEl, depthEl]) => {
        if (cancelled) return;
        bgSourceRef.current = bgEl;
        depthSourceRef.current = depthEl;
        setWebglFailed(false);
        setWebglReady(true);
        continueRender(handle);
      })
      .catch(() => {
        if (cancelled) return;
        bgSourceRef.current = null;
        depthSourceRef.current = null;
        setWebglFailed(true);
        setWebglReady(false);
        continueRender(handle);
      });

    return () => {
      cancelled = true;
    };
  }, [useWebGLMask, bgSrc, depthSrc, resolvedBgIsVideo, resolvedDepthIsVideo, headline]);

  const anim = useMemo(
    () =>
      computeTypographyAnim(
        frame,
        fps,
        durationInFrames,
        animation,
        typography.opacity ?? 1
      ),
    [frame, fps, durationInFrames, animation, typography.opacity]
  );

  // Render current frame through WebGL2 3-texture shader
  useEffect(() => {
    if (!useWebGLMask || !webglReady || webglFailed) return;
    const canvas = canvasRef.current;
    const bgEl = bgSourceRef.current;
    const depthEl = depthSourceRef.current;
    if (!canvas || !bgEl || !depthEl) return;

    if (!glResRef.current) {
      glResRef.current = initWebGL2(canvas);
      if (!glResRef.current) {
        setWebglFailed(true);
        return;
      }
    }

    if (!textCanvasRef.current) {
      textCanvasRef.current = document.createElement("canvas");
    }

    let cancelled = false;
    const seekHandle =
      isRendering && (resolvedBgIsVideo || resolvedDepthIsVideo)
        ? delayRender(`Seeking depth mask video frame ${frame}`)
        : null;

    const targetTimeSec = (bgTrimBeforeFrames + frame) / Math.max(1, fps);

    const doDraw = () => {
      if (cancelled) return;
      const res = glResRef.current;
      const textCanvas = textCanvasRef.current;
      if (!res || !textCanvas) return;

      drawTypographyToCanvas(textCanvas, width, height, {
        eyebrow,
        headline,
        subline,
        typography,
        anim,
      });

      const { gl } = res;
      gl.viewport(0, 0, width, height);
      gl.useProgram(res.program);
      gl.bindVertexArray(res.vao);

      // Upload background texture
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, res.videoTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bgEl);
      gl.uniform1i(res.uVideoLoc, 0);

      // Upload typography 2D canvas texture
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, res.textTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textCanvas);
      gl.uniform1i(res.uTextLoc, 1);

      // Upload depth map texture
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, res.depthTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, depthEl);
      gl.uniform1i(res.uDepthLoc, 2);

      const bgW =
        bgEl instanceof HTMLVideoElement ? bgEl.videoWidth : bgEl.naturalWidth;
      const bgH =
        bgEl instanceof HTMLVideoElement ? bgEl.videoHeight : bgEl.naturalHeight;
      const dW =
        depthEl instanceof HTMLVideoElement
          ? depthEl.videoWidth
          : depthEl.naturalWidth;
      const dH =
        depthEl instanceof HTMLVideoElement
          ? depthEl.videoHeight
          : depthEl.naturalHeight;

      const [bgSx, bgSy] = computeCoverScale(bgW, bgH, width, height);
      const [dSx, dSy] = computeCoverScale(dW, dH, width, height);

      gl.uniform1f(res.uCutoffLoc, depthCutoff);
      gl.uniform1f(res.uFeatherLoc, depthFeather);
      gl.uniform1f(res.uInvertLoc, invertMask ? 1.0 : 0.0);
      gl.uniform2f(res.uBgScaleLoc, bgSx, bgSy);
      gl.uniform2f(res.uDepthScaleLoc, dSx, dSy);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (seekHandle !== null) {
        continueRender(seekHandle);
      }
    };

    const seeks: Promise<void>[] = [];
    if (bgEl instanceof HTMLVideoElement) {
      seeks.push(seekVideo(bgEl, targetTimeSec));
    }
    if (depthEl instanceof HTMLVideoElement) {
      seeks.push(seekVideo(depthEl, targetTimeSec));
    }

    if (seeks.length > 0) {
      Promise.all(seeks)
        .then(doDraw)
        .catch(() => {
          if (seekHandle !== null) continueRender(seekHandle);
        });
    } else {
      doDraw();
    }

    return () => {
      cancelled = true;
    };
  }, [
    useWebGLMask,
    webglReady,
    webglFailed,
    frame,
    fps,
    width,
    height,
    bgTrimBeforeFrames,
    depthCutoff,
    depthFeather,
    invertMask,
    eyebrow,
    headline,
    subline,
    typography,
    anim,
    isRendering,
    resolvedBgIsVideo,
    resolvedDepthIsVideo,
  ]);

  // Clean 2D overlay fallback when maskMode === "none", depth map is absent, or WebGL2 unavailable
  if (!useWebGLMask || webglFailed) {
    const fontStack = `'${typography.fontFamily || "Avenir Next"}', 'Inter', -apple-system, sans-serif`;
    const eyebrowSize = Math.max(22, Math.round(typography.headlineSizePx * 0.145));
    const subSize = Math.max(24, Math.round(typography.headlineSizePx * 0.16));

    return (
      <AbsoluteFill style={{ pointerEvents: "none" }}>
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: `${typography.yPercent}%`,
            transform: `translate3d(0, calc(-50% + ${anim.offsetY.toFixed(1)}px), 0) scale(${anim.scale.toFixed(3)})`,
            opacity: anim.opacity,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            textAlign: "center",
            fontFamily: fontStack,
            textShadow: "0 8px 24px rgba(0,0,0,0.58), 0 2px 8px rgba(0,0,0,0.65)",
          }}
        >
          {eyebrow && (
            <div
              style={{
                fontSize: eyebrowSize,
                fontWeight: 600,
                letterSpacing: "0.2em",
                color: "rgba(254, 252, 248, 0.92)",
                marginBottom: Math.round(typography.headlineSizePx * 0.14),
              }}
            >
              {eyebrow.toUpperCase()}
            </div>
          )}
          <div
            style={{
              fontSize: typography.headlineSizePx,
              fontWeight: 800,
              lineHeight: 0.95,
              letterSpacing: `${anim.letterSpacingPx}px`,
              color: typography.colorHex || "#FFFFFF",
            }}
          >
            {headline}
          </div>
          {subline && (
            <div
              style={{
                fontSize: subSize,
                fontWeight: 600,
                letterSpacing: "0.16em",
                color: "#FFA526",
                marginTop: Math.round(typography.headlineSizePx * 0.14),
              }}
            >
              {subline.toUpperCase()}
            </div>
          )}
        </div>
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        style={{
          width: "100%",
          height: "100%",
          display: "block",
        }}
      />
    </AbsoluteFill>
  );
};
