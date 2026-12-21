import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyStudioOps } from "../ops";
import {
  createDefaultWgpuClipGrade,
  createDefaultWgpuOptical,
  createEmptyProject,
  WgpuClipGradeSchema,
  WgpuOpticalConfigSchema,
} from "../schema";

describe("WebGPU Metal Finish Integration (Schema, Undo Symmetry, Proxy Invariant #1)", () => {
  it("parses WgpuClipGradeSchema & WgpuOpticalConfigSchema with exact defaults and undo/redo symmetry", () => {
    const clipGrade = createDefaultWgpuClipGrade();
    expect(clipGrade.grade.kneeStart).toBeCloseTo(0.9, 4);
    expect(clipGrade.masks).toEqual([]);
    expect(clipGrade.lut.enabled).toBe(false);

    const parsedGrade = WgpuClipGradeSchema.parse({
      grade: {
        exposure: 0.45,
        dehaze: 0.25,
        remaps: [
          {
            enabled: true,
            center: 121,
            targetHue: 48,
            halfWidth: 63,
            feather: 18,
            minSat: 0.1,
            uniformity: 0.85,
            satShift: 0.2,
            lumShift: 0,
          },
        ],
      },
      lut: { enabled: true, path: "kodak_2383_cool.cube", intensity: 0.7 },
      masks: [
        {
          id: "mask_sky_1",
          name: "Sky Gradient",
          type: "linear",
          geom: [0.5, 0, 0.5, 0.42],
          layerGrade: { exposure: -0.4, temp: -0.15 },
        },
      ],
    });
    expect(parsedGrade.grade.remaps).toHaveLength(1);
    expect(parsedGrade.grade.remaps[0].targetHue).toBe(48);
    expect(parsedGrade.masks[0].layerGrade.exposure).toBeCloseTo(-0.4, 4);

    const parsedOptical = WgpuOpticalConfigSchema.parse({
      ...createDefaultWgpuOptical(),
      halationEnabled: true,
      halationHue: 195,
      ghostEnabled: true,
      ghostMode: 1,
      grainEnabled: true,
    });
    expect(parsedOptical.keepTitlesCrisp).toBe(true);
    expect(parsedOptical.ghostMode).toBe(1);

    // Apply set_clip_wgpu_grade and set_wgpu_optical, then verify exact undo symmetry
    const baseDoc = createEmptyProject({
      projectId: "test_wgpu_ops",
      title: "WGPU Ops Test",
      dayFolder: "/tmp/day",
      rawDayFolder: "/tmp/raw",
      editDir: "/tmp/edit",
      fps: 30,
    });
    const withClip = applyStudioOps(baseDoc, [
      {
        op: "insert_item",
        trackId: "V1_MAIN",
        item: {
          id: "v1_clip_01",
          type: "video",
          trackId: "V1_MAIN",
          assetId: "asset_01",
          startFrame: 0,
          durationInFrames: 90,
          trimBeforeFrames: 0,
          playbackRate: 1,
          transform: { scale: 1, xPct: 0, yPct: 0 },
        },
      },
    ]).nextDoc;

    const applied = applyStudioOps(withClip, [
      { op: "set_clip_wgpu_grade", itemId: "v1_clip_01", wgpuGrade: parsedGrade },
      { op: "set_wgpu_optical", wgpuOptical: parsedOptical },
    ]);

    const v1Clip = applied.nextDoc.tracks.find((t) => t.id === "V1_MAIN")?.items[0];
    expect(v1Clip?.type === "video" && v1Clip.wgpuGrade?.grade.exposure).toBeCloseTo(0.45, 4);
    expect(applied.nextDoc.meta.wgpuOptical?.halationEnabled).toBe(true);

    const undone = applyStudioOps(applied.nextDoc, applied.inverseOps);
    const v1Undone = undone.nextDoc.tracks.find((t) => t.id === "V1_MAIN")?.items[0];
    expect(v1Undone?.type === "video" ? v1Undone.wgpuGrade : "bad").toBeUndefined();
    expect(undone.nextDoc.meta.wgpuOptical).toBeUndefined();
  });

  it("enforces Hard Invariant #1 in Python fast_renderer for wgpuGrade & wgpuOptical", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const pyBin = path.join(repoRoot, ".venv", "bin", "python");
    const out = execFileSync(
      pyBin,
      [
        "-c",
        [
          "import json, struct, sys",
          `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "python"))})`,
          "from fast_renderer import resolve_proxy_safe_wgpu_finishing",
          "from wgpu_params import is_identity_wgpu_grade, is_active_wgpu_optical",
          "g = {'grade': {'exposure': 0.5, 'kneeStart': 0.9}, 'lut': {'enabled': False}, 'masks': []}",
          "o = {'halationEnabled': True, 'halation': 0.8}",
          "assert struct.calcsize('<4I56f') == 240",
          "assert struct.calcsize('<8I12f') == 80",
          "assert struct.calcsize('<8I20f') == 112",
          "assert is_identity_wgpu_grade(None) is True",
          "assert is_identity_wgpu_grade(g) is False",
          "assert is_active_wgpu_optical(o) is True",
          "res = {",
          "  'proxy': resolve_proxy_safe_wgpu_finishing('proxy', g, o),",
          "  'slice': resolve_proxy_safe_wgpu_finishing('preview_slice', g, o),",
          "  'master': [x is not None for x in resolve_proxy_safe_wgpu_finishing('master', g, o)],",
          "}",
          "print(json.dumps(res))",
        ].join("\n"),
      ],
      { encoding: "utf-8" }
    );
    const parsed = JSON.parse(out.trim());
    expect(parsed.proxy).toEqual([null, null]);
    expect(parsed.slice).toEqual([null, null]);
    expect(parsed.master).toEqual([true, true]);
  });
});
