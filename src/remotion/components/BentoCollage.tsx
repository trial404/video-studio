import React from "react";
import { AbsoluteFill, Img, useCurrentFrame } from "remotion";
import type { GraphicClipItem, MediaAsset } from "../../../shared/schema";

export interface BentoCollageProps {
  item: GraphicClipItem;
  assets: Record<string, MediaAsset>;
  renderMode: "proxy" | "master";
  resolveUrl: (filePath: string) => string;
}

interface PhotoSlot {
  src: string;
  cx: number;
  cy: number;
}

function getPhotoSlots(
  item: GraphicClipItem,
  assets: Record<string, MediaAsset>,
  renderMode: "proxy" | "master",
  resolveUrl: (filePath: string) => string
): PhotoSlot[] {
  const ids = item.assetIds ?? [];
  const focals = item.focalPoints ?? [];
  return ids
    .map((id, idx) => {
      const asset = assets[id];
      if (!asset) return null;
      const raw =
        renderMode === "master" && asset.masterPath
          ? asset.masterPath
          : asset.proxyPath;
      const fp = focals[idx];
      return {
        src: resolveUrl(raw),
        cx: fp?.cx ?? 0.5,
        cy: fp?.cy ?? 0.5,
      };
    })
    .filter((s): s is PhotoSlot => Boolean(s && s.src));
}

const PortraitPrintCard: React.FC<{
  slot: PhotoSlot | undefined;
  durationInFrames: number;
  shutterFlashOnEntry: boolean;
}> = ({ slot, durationInFrames, shutterFlashOnEntry }) => {
  const frame = useCurrentFrame();
  const safeDur = Math.max(1, durationInFrames - 1);
  const u = Math.max(0, Math.min(1, frame / safeDur));
  const eased = u * u * (3 - 2 * u);

  // Subtle slow push 1.00 -> 1.038 + gentle drift
  const innerScale = 1.0 + 0.038 * eased;
  const innerDxPct = Math.sin(2 * Math.PI * u * 0.6) * 0.4;

  const flashOpacity =
    shutterFlashOnEntry && frame === 0
      ? 0.24
      : shutterFlashOnEntry && frame === 1
        ? 0.09
        : 0;

  if (!slot) {
    return <AbsoluteFill style={{ backgroundColor: "#0B0C0F" }} />;
  }

  return (
    <AbsoluteFill style={{ backgroundColor: "#0B0C0F", overflow: "hidden" }}>
      {/* Blurred dimmed photo backdrop */}
      <Img
        src={slot.src}
        style={{
          position: "absolute",
          inset: -60,
          width: "calc(100% + 120px)",
          height: "calc(100% + 120px)",
          objectFit: "cover",
          filter: "blur(42px) brightness(0.36)",
          transform: "scale(1.06)",
        }}
      />

      {/* Framed print card centered at y = 44.5% */}
      <div
        style={{
          position: "absolute",
          left: "5%",
          width: "90%",
          top: "44.5%",
          transform: "translateY(-50%)",
          backgroundColor: "#F6F4EE",
          padding: 12,
          boxShadow: "0 20px 56px rgba(0, 0, 0, 0.68)",
        }}
      >
        <div
          style={{
            width: "100%",
            aspectRatio: "3 / 4",
            maxHeight: 1320,
            overflow: "hidden",
            backgroundColor: "#13151A",
          }}
        >
          <Img
            src={slot.src}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              objectPosition: `${Math.round(slot.cx * 100)}% ${Math.round(slot.cy * 100)}%`,
              transform: `translate3d(${innerDxPct.toFixed(3)}%, 0, 0) scale(${innerScale.toFixed(4)})`,
              transformOrigin: "center center",
              display: "block",
            }}
          />
        </div>
      </div>

      {/* 2-frame warm film shutter flash */}
      {flashOpacity > 0 && (
        <AbsoluteFill
          style={{
            backgroundColor: `rgba(255, 250, 240, ${flashOpacity})`,
            mixBlendMode: "screen",
            pointerEvents: "none",
          }}
        />
      )}
    </AbsoluteFill>
  );
};

const PhotoTile: React.FC<{ slot: PhotoSlot; style?: React.CSSProperties }> = ({
  slot,
  style,
}) => (
  <div
    style={{
      position: "relative",
      overflow: "hidden",
      width: "100%",
      height: "100%",
      ...style,
    }}
  >
    <Img
      src={slot.src}
      style={{
        width: "100%",
        height: "100%",
        objectFit: "cover",
        objectPosition: `${Math.round(slot.cx * 100)}% ${Math.round(slot.cy * 100)}%`,
        display: "block",
      }}
    />
  </div>
);

/**
 * Full-bleed 2..5 photo Bento Masonry Collage & Portrait Print Card.
 * Matches render_day3_v1_main.py: 1.05x overscan slow push, focal cx/cy crop,
 * bottom 17% contrast feather for subtitle legibility, and 2-frame shutter flash.
 */
export const BentoCollage: React.FC<BentoCollageProps> = ({
  item,
  assets,
  renderMode,
  resolveUrl,
}) => {
  const frame = useCurrentFrame();
  const slots = getPhotoSlots(item, assets, renderMode, resolveUrl);
  const shutterFlash = item.shutterFlashOnEntry !== false;

  if (item.template === "portrait_print_card" || slots.length === 1) {
    return (
      <PortraitPrintCard
        slot={slots[0]}
        durationInFrames={item.durationInFrames}
        shutterFlashOnEntry={shutterFlash}
      />
    );
  }

  const gutter = item.gutterPx ?? 14;
  const gutterColor = item.gutterColor ?? "#FFFFFF";
  const bottomFeather = item.bottomContrastFeather !== false;

  const safeDur = Math.max(1, item.durationInFrames - 1);
  const u = Math.max(0, Math.min(1, frame / safeDur));
  const eased = u * u * (3 - 2 * u);
  // 1.05x overscan base with slow smoothstep push 1.00 -> 1.028
  const pushScale = 1.05 * (1.0 + 0.028 * eased);

  const flashAlpha =
    shutterFlash && frame === 0
      ? 24 / 255
      : shutterFlash && frame === 1
        ? 10 / 255
        : 0;

  if (slots.length === 0) {
    return (
      <AbsoluteFill
        style={{
          backgroundColor: "#13151A",
          justifyContent: "center",
          alignItems: "center",
          color: "#94A3B8",
          fontFamily: "'Inter', sans-serif",
          fontSize: 32,
        }}
      >
        Bento Collage (Add 2–5 photos)
      </AbsoluteFill>
    );
  }

  const renderGrid = () => {
    const count = Math.min(5, slots.length);
    if (count === 2) {
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            width: "100%",
            height: "100%",
            gap: gutter,
          }}
        >
          <div style={{ flex: 1, minHeight: 0 }}>
            <PhotoTile slot={slots[0]} />
          </div>
          <div style={{ flex: 1, minHeight: 0 }}>
            <PhotoTile slot={slots[1]} />
          </div>
        </div>
      );
    }

    if (count === 3) {
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            width: "100%",
            height: "100%",
            gap: gutter,
          }}
        >
          <div style={{ flex: "0 0 46%", minHeight: 0 }}>
            <PhotoTile slot={slots[0]} />
          </div>
          <div style={{ flex: 1, display: "flex", gap: gutter, minHeight: 0 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <PhotoTile slot={slots[1]} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <PhotoTile slot={slots[2]} />
            </div>
          </div>
        </div>
      );
    }

    if (count === 4) {
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            width: "100%",
            height: "100%",
            gap: gutter,
          }}
        >
          <div style={{ flex: "0 0 48%", display: "flex", gap: gutter, minHeight: 0 }}>
            <div style={{ flex: "0 0 54%", minWidth: 0 }}>
              <PhotoTile slot={slots[0]} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <PhotoTile slot={slots[1]} />
            </div>
          </div>
          <div style={{ flex: 1, display: "flex", gap: gutter, minHeight: 0 }}>
            <div style={{ flex: "0 0 44%", minWidth: 0 }}>
              <PhotoTile slot={slots[2]} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <PhotoTile slot={slots[3]} />
            </div>
          </div>
        </div>
      );
    }

    // Canonical 5-photo HRP masonry layout (31% hero top / 36% 46:54 mid / 33% 55:45 bottom)
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: "100%",
          height: "100%",
          gap: gutter,
        }}
      >
        <div style={{ flex: "0 0 31%", minHeight: 0 }}>
          <PhotoTile slot={slots[0]} />
        </div>
        <div style={{ flex: "0 0 36%", display: "flex", gap: gutter, minHeight: 0 }}>
          <div style={{ flex: "0 0 46%", minWidth: 0 }}>
            <PhotoTile slot={slots[1]} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <PhotoTile slot={slots[2]} />
          </div>
        </div>
        <div style={{ flex: 1, display: "flex", gap: gutter, minHeight: 0 }}>
          <div style={{ flex: "0 0 55%", minWidth: 0 }}>
            <PhotoTile slot={slots[3]} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <PhotoTile slot={slots[4]} />
          </div>
        </div>
      </div>
    );
  };

  return (
    <AbsoluteFill style={{ overflow: "hidden", backgroundColor: gutterColor }}>
      <div
        style={{
          width: "100%",
          height: "100%",
          transform: `scale(${pushScale.toFixed(4)})`,
          transformOrigin: "center center",
          backgroundColor: gutterColor,
        }}
      >
        {renderGrid()}
      </div>

      {/* Bottom 17% contrast feather (0 -> 0.24) for subtitle legibility */}
      {bottomFeather && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: "17%",
            background:
              "linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.24) 100%)",
            pointerEvents: "none",
          }}
        />
      )}

      {/* 2-frame additive shutter flash */}
      {flashAlpha > 0 && (
        <AbsoluteFill
          style={{
            backgroundColor: `rgba(255, 255, 255, ${flashAlpha.toFixed(3)})`,
            mixBlendMode: "screen",
            pointerEvents: "none",
          }}
        />
      )}
    </AbsoluteFill>
  );
};
