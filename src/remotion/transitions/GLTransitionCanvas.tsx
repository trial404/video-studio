import React, { useEffect, useRef, useState } from "react";
import {
  AbsoluteFill,
  continueRender,
  delayRender,
  useCurrentFrame,
  useRemotionEnvironment,
  useVideoConfig,
} from "remotion";

export interface GLTransitionCanvasProps {
  shaderType: "zoom_blur_punch" | "luma_mist_fade";
  fromSrc?: string;
  fromIsVideo?: boolean;
  fromTimeSec?: number;
  toSrc?: string;
  toIsVideo?: boolean;
  toTimeSec?: number;
  durationInFrames: number;
  zoomMode?: "in" | "out";
  /** Fallback React nodes when WebGL2 or direct media texture upload is unavailable */
  outgoingFallback: React.ReactNode;
  incomingFallback: React.ReactNode;
}

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 1.0 - (a_pos.y * 0.5 + 0.5));
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// CrossZoom radial blur adapted for 9:16 alpine footage (center 0.5, 0.48)
const CROSS_ZOOM_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_from;
uniform sampler2D u_to;
uniform float u_progress;
uniform float u_zoomDir; // 1.0 = zoom in, -1.0 = zoom out
uniform vec2 u_fromScale;
uniform vec2 u_toScale;

const float PI = 3.141592653589793;

vec2 coverUv(vec2 uv, vec2 scale) {
  return clamp((uv - 0.5) * scale + 0.5, 0.0, 1.0);
}

float expEase(float t) {
  return t < 0.5 ? 0.5 * pow(2.0, 14.0 * t - 7.0) : 1.0 - 0.5 * pow(2.0, -14.0 * t + 7.0);
}

vec4 sampleCross(vec2 uv, float p, float dissolve) {
  vec2 center = vec2(0.5, 0.48);
  // Exponential scale punch: outgoing 1.0 -> 1.42, incoming 0.76 -> 1.0
  float outScale = u_zoomDir > 0.0 ? mix(1.0, 1.42, p) : mix(1.0, 0.76, p);
  float inScale = u_zoomDir > 0.0 ? mix(0.76, 1.0, p) : mix(1.42, 1.0, p);
  vec2 uvA = (uv - center) / outScale + center;
  vec2 uvB = (uv - center) / inScale + center;
  vec4 colA = texture(u_from, coverUv(uvA, u_fromScale));
  vec4 colB = texture(u_to, coverUv(uvB, u_toScale));
  return mix(colA, colB, dissolve);
}

void main() {
  float p = clamp(u_progress, 0.0, 1.0);
  float dissolve = expEase(p);
  float strength = 0.28 * sin(PI * p);
  vec2 center = vec2(0.5, 0.48);
  vec2 toCenter = center - v_uv;

  vec4 color = vec4(0.0);
  float total = 0.0;
  for (int i = 0; i <= 16; i++) {
    float t = float(i) / 16.0;
    float weight = 4.0 * (t - t * t);
    vec2 sampleUv = v_uv + toCenter * t * strength;
    color += sampleCross(sampleUv, p, dissolve) * weight;
    total += weight;
  }
  fragColor = color / max(total, 0.0001);
}
`;

// Perceptual luminance mist fade: bright alpine clouds/fog roll across first
const LUMA_MIST_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_from;
uniform sampler2D u_to;
uniform float u_progress;
uniform float u_zoomDir;
uniform vec2 u_fromScale;
uniform vec2 u_toScale;

vec2 coverUv(vec2 uv, vec2 scale) {
  return clamp((uv - 0.5) * scale + 0.5, 0.0, 1.0);
}

void main() {
  float u = clamp(u_progress, 0.0, 1.0);
  vec4 colA = texture(u_from, coverUv(v_uv, u_fromScale));
  vec4 colB = texture(u_to, coverUv(v_uv, u_toScale));
  float lumaB = dot(colB.rgb, vec3(0.2126, 0.7152, 0.0722));
  float threshold = 1.0 - u;
  float mask = smoothstep(threshold - 0.25, threshold + 0.25, lumaB);
  float blend = clamp(mix(mask, u, 0.22), 0.0, 1.0);
  fragColor = mix(colA, colB, blend);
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
    return [dstAr / srcAr, 1.0];
  }
  return [1.0, srcAr / dstAr];
}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function loadVid(src: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    const onLoad = () => {
      v.removeEventListener("loadeddata", onLoad);
      v.removeEventListener("error", onErr);
      resolve(v);
    };
    const onErr = (e: Event) => {
      v.removeEventListener("loadeddata", onLoad);
      v.removeEventListener("error", onErr);
      reject(e);
    };
    v.addEventListener("loadeddata", onLoad);
    v.addEventListener("error", onErr);
    v.src = src;
    v.load();
  });
}

function seekVid(v: HTMLVideoElement, timeSec: number): Promise<void> {
  const clamped = Math.max(
    0,
    Math.min(Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.01) : timeSec, timeSec)
  );
  if (Math.abs(v.currentTime - clamped) < 0.008 && v.readyState >= 2) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onSeeked = () => {
      v.removeEventListener("seeked", onSeeked);
      resolve();
    };
    v.addEventListener("seeked", onSeeked, { once: true });
    v.currentTime = clamped;
  });
}

interface GlState {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  fromTex: WebGLTexture;
  toTex: WebGLTexture;
  uFrom: WebGLUniformLocation | null;
  uTo: WebGLUniformLocation | null;
  uProgress: WebGLUniformLocation | null;
  uZoomDir: WebGLUniformLocation | null;
  uFromScale: WebGLUniformLocation | null;
  uToScale: WebGLUniformLocation | null;
}

function createGlTransition(
  canvas: HTMLCanvasElement,
  shaderType: "zoom_blur_punch" | "luma_mist_fade"
): GlState | null {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    preserveDrawingBuffer: true,
    antialias: true,
  });
  if (!gl) return null;

  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };

  const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
  const fs = compile(
    gl.FRAGMENT_SHADER,
    shaderType === "zoom_blur_punch" ? CROSS_ZOOM_FRAG : LUMA_MIST_FRAG
  );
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
  const loc = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const mkTex = () => {
    const t = gl.createTexture();
    if (!t) return null;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  };

  const fromTex = mkTex();
  const toTex = mkTex();
  if (!fromTex || !toTex) return null;

  return {
    gl,
    program,
    vao,
    fromTex,
    toTex,
    uFrom: gl.getUniformLocation(program, "u_from"),
    uTo: gl.getUniformLocation(program, "u_to"),
    uProgress: gl.getUniformLocation(program, "u_progress"),
    uZoomDir: gl.getUniformLocation(program, "u_zoomDir"),
    uFromScale: gl.getUniformLocation(program, "u_fromScale"),
    uToScale: gl.getUniformLocation(program, "u_toScale"),
  };
}

/**
 * WebGL2 transition runner for `zoom_blur_punch` (CrossZoom radial blur)
 * and `luma_mist_fade` (perceptual luminance alpine cloud wipe).
 * Falls back cleanly to CSS scale/dissolve if WebGL2 or media textures fail.
 */
export const GLTransitionCanvas: React.FC<GLTransitionCanvasProps> = ({
  shaderType,
  fromSrc,
  fromIsVideo = true,
  fromTimeSec = 0,
  toSrc,
  toIsVideo = true,
  toTimeSec = 0,
  durationInFrames,
  zoomMode = "in",
  outgoingFallback,
  incomingFallback,
}) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const { isRendering } = useRemotionEnvironment();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glStateRef = useRef<GlState | null>(null);
  const fromElRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const toElRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);

  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  const progress = Math.max(
    0,
    Math.min(1, (frame + 0.5) / Math.max(1, durationInFrames))
  );

  // Load media sources
  useEffect(() => {
    if (!fromSrc || !toSrc) {
      setFailed(true);
      return;
    }

    let cancelled = false;
    const handle = isRendering ? delayRender(`Loading GL transition: ${shaderType}`) : null;

    Promise.all([
      fromIsVideo ? loadVid(fromSrc) : loadImg(fromSrc),
      toIsVideo ? loadVid(toSrc) : loadImg(toSrc),
    ])
      .then(([fromEl, toEl]) => {
        if (cancelled) return;
        fromElRef.current = fromEl;
        toElRef.current = toEl;
        setFailed(false);
        setReady(true);
        if (handle !== null) continueRender(handle);
      })
      .catch(() => {
        if (cancelled) return;
        setFailed(true);
        setReady(false);
        if (handle !== null) continueRender(handle);
      });

    return () => {
      cancelled = true;
    };
  }, [fromSrc, toSrc, fromIsVideo, toIsVideo, shaderType, isRendering]);

  // Draw current frame on WebGL2 canvas
  useEffect(() => {
    if (!ready || failed) return;
    const canvas = canvasRef.current;
    const fromEl = fromElRef.current;
    const toEl = toElRef.current;
    if (!canvas || !fromEl || !toEl) return;

    if (!glStateRef.current) {
      glStateRef.current = createGlTransition(canvas, shaderType);
      if (!glStateRef.current) {
        setFailed(true);
        return;
      }
    }

    let cancelled = false;
    const seekHandle =
      isRendering && (fromIsVideo || toIsVideo)
        ? delayRender(`Seeking GL transition frame ${frame}`)
        : null;

    const frameSec = frame / Math.max(1, fps);

    const draw = () => {
      if (cancelled) return;
      const st = glStateRef.current;
      if (!st) return;
      const { gl } = st;

      gl.viewport(0, 0, width, height);
      gl.useProgram(st.program);
      gl.bindVertexArray(st.vao);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, st.fromTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fromEl);
      gl.uniform1i(st.uFrom, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, st.toTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, toEl);
      gl.uniform1i(st.uTo, 1);

      const fW = fromEl instanceof HTMLVideoElement ? fromEl.videoWidth : fromEl.naturalWidth;
      const fH = fromEl instanceof HTMLVideoElement ? fromEl.videoHeight : fromEl.naturalHeight;
      const tW = toEl instanceof HTMLVideoElement ? toEl.videoWidth : toEl.naturalWidth;
      const tH = toEl instanceof HTMLVideoElement ? toEl.videoHeight : toEl.naturalHeight;
      const [fSx, fSy] = computeCoverScale(fW, fH, width, height);
      const [tSx, tSy] = computeCoverScale(tW, tH, width, height);

      gl.uniform1f(st.uProgress, progress);
      gl.uniform1f(st.uZoomDir, zoomMode === "out" ? -1.0 : 1.0);
      gl.uniform2f(st.uFromScale, fSx, fSy);
      gl.uniform2f(st.uToScale, tSx, tSy);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (seekHandle !== null) continueRender(seekHandle);
    };

    const seeks: Promise<void>[] = [];
    if (fromEl instanceof HTMLVideoElement) {
      seeks.push(seekVid(fromEl, fromTimeSec + frameSec));
    }
    if (toEl instanceof HTMLVideoElement) {
      seeks.push(seekVid(toEl, toTimeSec + frameSec));
    }

    if (seeks.length > 0) {
      Promise.all(seeks)
        .then(draw)
        .catch(() => {
          if (seekHandle !== null) continueRender(seekHandle);
        });
    } else {
      draw();
    }

    return () => {
      cancelled = true;
    };
  }, [
    ready,
    failed,
    frame,
    fps,
    width,
    height,
    progress,
    zoomMode,
    shaderType,
    fromTimeSec,
    toTimeSec,
    fromIsVideo,
    toIsVideo,
    isRendering,
  ]);

  // Clean CSS fallback when WebGL2 is unavailable or still loading
  if (!ready || failed) {
    if (shaderType === "zoom_blur_punch") {
      const outScale = zoomMode === "out" ? 1 - 0.24 * progress : 1 + 0.42 * progress;
      const inScale = zoomMode === "out" ? 1.42 - 0.42 * progress : 0.76 + 0.24 * progress;
      const blur = Math.sin(Math.PI * progress) * 8;
      return (
        <AbsoluteFill style={{ overflow: "hidden", backgroundColor: "#0B0C0F" }}>
          <AbsoluteFill
            style={{
              opacity: 1 - progress,
              transform: `scale(${outScale.toFixed(3)})`,
              filter: blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : undefined,
            }}
          >
            {outgoingFallback}
          </AbsoluteFill>
          <AbsoluteFill
            style={{
              opacity: progress,
              transform: `scale(${inScale.toFixed(3)})`,
              filter: blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : undefined,
            }}
          >
            {incomingFallback}
          </AbsoluteFill>
        </AbsoluteFill>
      );
    }

    const cosineAlpha = 0.5 * (1 - Math.cos(Math.PI * progress));
    return (
      <AbsoluteFill style={{ overflow: "hidden", backgroundColor: "#0B0C0F" }}>
        <AbsoluteFill>{outgoingFallback}</AbsoluteFill>
        <AbsoluteFill style={{ opacity: cosineAlpha }}>{incomingFallback}</AbsoluteFill>
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill>
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        style={{ width: "100%", height: "100%", display: "block" }}
      />
    </AbsoluteFill>
  );
};
