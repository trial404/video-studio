import React from "react";
import {
  AbsoluteFill,
  Sequence,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { SubtitlePhraseItem, SubtitleStyle } from "../../../shared/schema";

export interface SubtitleLayerProps {
  phrases: SubtitlePhraseItem[];
  styleConfig: SubtitleStyle;
}

interface PhraseViewProps {
  phrase: SubtitlePhraseItem;
  styleConfig: SubtitleStyle;
}

const PhraseView: React.FC<PhraseViewProps> = ({ phrase, styleConfig }) => {
  const relFrame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const words = phrase.words;
  if (!words.length) return null;

  // Determine active word index at current relative frame
  let activeIdx = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const nextStart =
      i + 1 < words.length ? words[i + 1].relStartFrame : phrase.durationInFrames;
    if (relFrame >= w.relStartFrame && relFrame < Math.max(w.relEndFrame, nextStart)) {
      activeIdx = i;
      break;
    }
    if (relFrame >= w.relStartFrame) {
      activeIdx = i;
    }
  }

  const fontStack =
    styleConfig.fontFamily === "Avenir Next"
      ? "'Avenir Next', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif"
      : styleConfig.fontFamily === "SF Pro Display"
        ? "'SF Pro Display', -apple-system, BlinkMacSystemFont, 'Inter', sans-serif"
        : "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";

  const glowAlpha = Math.max(0, Math.min(1, styleConfig.glowIntensity));
  const preset = styleConfig.preset;

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        justifyContent: "flex-start",
        alignItems: "center",
      }}
    >
      <div
        style={{
          position: "absolute",
          top: `${styleConfig.yPercent}%`,
          transform: "translateY(-50%)",
          width: `${styleConfig.maxWidthPercent}%`,
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          alignItems: "center",
          columnGap: Math.round(styleConfig.fontSizePx * 0.28),
          rowGap: Math.round(styleConfig.fontSizePx * 0.2),
          fontFamily: fontStack,
          fontWeight: preset === "minimal_cinema" ? 500 : 600,
          fontSize: styleConfig.fontSizePx,
          lineHeight: 1.32,
          textAlign: "center",
          letterSpacing: preset === "minimal_cinema" ? "0.02em" : "0.005em",
        }}
      >
        {words.map((word, idx) => {
          const isActive = idx === activeIdx;
          const isSpoken = idx < activeIdx;
          const isEmphasized = Boolean(word.emphasis);

          const framesSinceWord = Math.max(0, relFrame - word.relStartFrame);
          const popSpring =
            preset === "kinetic_pop" && isActive
              ? spring({
                  frame: framesSinceWord,
                  fps,
                  config: { damping: 14, stiffness: 260, mass: 0.55 },
                })
              : 0;

          if (preset === "karaoke_pill") {
            return (
              <span
                key={word.id}
                style={{
                  display: "inline-block",
                  padding: isActive ? "4px 16px" : "4px 4px",
                  borderRadius: 14,
                  backgroundColor: isActive
                    ? styleConfig.activeColorHex
                    : "transparent",
                  color: isActive
                    ? "#0B0C0F"
                    : isSpoken
                      ? styleConfig.spokenColorRgba
                      : styleConfig.upcomingColorRgba,
                  textShadow: isActive
                    ? "none"
                    : "0 4px 10px rgba(0,0,0,0.88), 0 0 8px rgba(0,0,0,0.75)",
                  transform: isActive ? "scale(1.05)" : "scale(1)",
                }}
              >
                {word.text}
              </span>
            );
          }

          if (preset === "minimal_cinema") {
            return (
              <span
                key={word.id}
                style={{
                  display: "inline-block",
                  color: isActive
                    ? "#FEFCF8"
                    : isSpoken
                      ? "rgba(254,252,248,0.78)"
                      : "rgba(254,252,248,0.45)",
                  textShadow:
                    "0 3px 10px rgba(0,0,0,0.9), 0 1px 3px rgba(0,0,0,0.85)",
                  borderBottom:
                    isActive && isEmphasized
                      ? `3px solid ${styleConfig.activeColorHex}`
                      : "none",
                }}
              >
                {word.text}
              </span>
            );
          }

          // Default: "alpine_marigold" and "kinetic_pop"
          const color =
            isActive || isEmphasized
              ? styleConfig.activeColorHex
              : isSpoken
                ? styleConfig.spokenColorRgba
                : styleConfig.upcomingColorRgba;

          const activeShadow =
            `0 0 ${Math.round(18 * Math.max(0.4, glowAlpha))}px rgba(255, 130, 15, ${glowAlpha.toFixed(2)}), ` +
            `0 4px 10px rgba(0, 0, 0, 0.90), ` +
            `0 0 8px rgba(0, 0, 0, 0.82)`;

          const baseShadow =
            "0 4px 10px rgba(0, 0, 0, 0.88), 0 0 8px rgba(0, 0, 0, 0.80)";

          const kineticTransform =
            preset === "kinetic_pop" && isActive
              ? `translate3d(0, ${(-6 * popSpring).toFixed(1)}px, 0) scale(${(1 + 0.12 * popSpring).toFixed(3)})`
              : isActive && isEmphasized
                ? "scale(1.06)"
                : undefined;

          return (
            <span
              key={word.id}
              style={{
                display: "inline-block",
                color,
                textShadow: isActive ? activeShadow : baseShadow,
                transform: kineticTransform,
              }}
            >
              {word.text}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

export const SubtitleLayer: React.FC<SubtitleLayerProps> = ({
  phrases,
  styleConfig,
}) => {
  return (
    <>
      {phrases.map((phrase) => {
        if (phrase.muted) return null;
        return (
          <Sequence
            key={phrase.id}
            from={phrase.startFrame}
            durationInFrames={Math.max(1, phrase.durationInFrames)}
            name={`Subtitle: ${phrase.words.map((w) => w.text).join(" ").slice(0, 28)}`}
          >
            <PhraseView phrase={phrase} styleConfig={styleConfig} />
          </Sequence>
        );
      })}
    </>
  );
};
