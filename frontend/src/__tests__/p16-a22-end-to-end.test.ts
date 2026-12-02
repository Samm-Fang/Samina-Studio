import { webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColorMode, ModelingMode } from "../api/types";
import { decodeProjectArchive, encodeProjectArchive } from "../project/archive";
import { joinConverterSettings, splitConverterSettings } from "../project/converterSettings";
import { createProject } from "../project/document";
import {
  buildClearObjectParameterOverrideCommand,
  buildSetGlobalObjectDefaultsCommand,
  buildSetObjectParameterOverrideCommand,
  buildSetPlateViewDisplayCommand,
  DEFAULT_INHERITABLE_OBJECT_SETTINGS,
  DEFAULT_PLATE_VIEW_DISPLAY,
  migrateLegacyProjectScopedSettings,
  resolveEffectiveObjectParams,
} from "../project/effectiveObjectParams";
import { ProjectAssets } from "../project/importFiles";
import { computeObjectPreviewSignature } from "../project/platePreview";
import { createProjectStore } from "../project/store";
import type {
  InheritableObjectSettings,
  ObjectDocument,
  PlatePlan,
  SourceAsset,
} from "../project/types";
import { DEFAULT_CONVERTER_RECIPE_PUZZLE, type ConverterRecipe } from "../recipe/types";

function makeRecipe(
  inheritableOverrides: Partial<InheritableObjectSettings> = {},
): ConverterRecipe {
  const effective: InheritableObjectSettings = {
    ...DEFAULT_INHERITABLE_OBJECT_SETTINGS,
    ...inheritableOverrides,
  };
  return {
    base: {
      lut: { name: "TestLUT.npy", color_mode: ColorMode.FOUR_COLOR_RYBW },
      color_mode: ColorMode.FOUR_COLOR_RYBW,
      modeling_mode: effective.modeling_mode,
      target_width_mm: 50,
      target_height_mm: 40,
      quantize_colors: effective.quantize_colors,
      quantize_colors_unlocked: effective.quantize_colors_unlocked,
      color_allocation_mode: effective.color_allocation_mode,
      color_budget: effective.color_budget,
      high_precision_3d_preview: effective.high_precision_3d_preview,
      enable_cleanup: effective.enable_cleanup,
      svg_pixels_per_mm: effective.svg_pixels_per_mm,
      svg_hole_compensation_enabled: effective.svg_hole_compensation_enabled,
      svg_hole_max_area_mm2: effective.svg_hole_max_area_mm2,
      svg_hole_max_width_mm: effective.svg_hole_max_width_mm,
      hue_enable: effective.hue_enable,
      use_lut_constrained: effective.use_lut_constrained,
      auto_dynamic_range: effective.auto_dynamic_range,
      chroma_gate: effective.chroma_gate,
    },
    geometry: {
      spacer_thick: 1.2,
      structure_mode: "Double-sided",
      separate_backing: false,
      add_loop: false,
      loop_width: 4,
      loop_length: 8,
      loop_hole: 2.5,
      loop_angle: 0,
      loop_offset_x: 0,
      loop_offset_y: 0,
      loop_position_preset: "top-center",
    },
    relief: {
      enable_relief: false,
      auto_height_mode: "darker-higher",
      color_height_map: {},
      heightmap_max_height: 5,
    },
    outline: {
      enable_outline: effective.enable_outline,
      outline_width: effective.outline_width,
    },
    cloisonne: {
      enable_cloisonne: false,
      wire_width_mm: 0.4,
      wire_height_mm: 0.4,
    },
    coating: {
      enable_coating: false,
      coating_height_mm: 0.08,
    },
    color_ops: {
      replacement_regions: [],
      free_color_set: [],
    },
    large_format: {
      large_format_enabled: false,
      tile_width_mm: 120,
      tile_height_mm: 120,
    },
    puzzle: { ...DEFAULT_CONVERTER_RECIPE_PUZZLE },
    fridge_magnet: {
      enable_fridge_magnet: false,
      fridge_magnets: [],
    },
    device: {
      printer_id: "bambu-h2d",
      slicer: "BambuStudio",
      nozzle_size: "0.4",
    },
  };
}

function makePlate(options: {
  includeGlobalDefaults?: boolean;
  globalObjectDefaults?: Partial<InheritableObjectSettings>;
  viewDisplay?: PlatePlan["viewDisplay"];
} = {}): PlatePlan {
  const split = splitConverterSettings(makeRecipe());
  return {
    widthMm: 256,
    heightMm: 256,
    materialSlots: [],
    recipeLibraryVersion: null,
    zBoundariesUm: [0, 200, 400, 480],
    stackingDirection: "bottom-to-top",
    presets: { device: null, material: null, process: null },
    converterSettings: split.plate,
    ...(options.includeGlobalDefaults !== false
      ? {
          globalObjectDefaults: {
            ...DEFAULT_INHERITABLE_OBJECT_SETTINGS,
            ...options.globalObjectDefaults,
          },
        }
      : {}),
    ...(options.viewDisplay !== undefined ? { viewDisplay: options.viewDisplay } : {}),
  };
}

function makeObject(
  id: string,
  source: SourceAsset,
  options: {
    placement: "plate" | "pending";
    xMm: number;
    yMm?: number;
    inheritable?: Partial<InheritableObjectSettings>;
    parameterOverrides?: Partial<InheritableObjectSettings>;
  },
): ObjectDocument {
  const split = splitConverterSettings(makeRecipe(options.inheritable));
  const outlineEnabled =
    options.inheritable?.enable_outline ?? DEFAULT_INHERITABLE_OBJECT_SETTINGS.enable_outline;
  const outlineWidth =
    options.inheritable?.outline_width ?? DEFAULT_INHERITABLE_OBJECT_SETTINGS.outline_width;
  return {
    id,
    sourceId: source.id,
    name: source.filename,
    placement: options.placement,
    transform: {
      xMm: options.xMm,
      yMm: options.yMm ?? 80,
      widthMm: 50,
      heightMm: 40,
      rotationDeg: 0,
      lockAspectRatio: true,
    },
    outline: {
      enabled: outlineEnabled,
      widthMm: outlineWidth,
    },
    workingImage: {
      assetId: source.sha256,
      revision: 0,
    },
    colorEdits: [],
    toolDrafts: {},
    editorCheckpointAssetId: null,
    converterSettings: {
      ...split.object,
      heightmapAssetId: null,
      workshopSource: null,
    },
    ...(options.parameterOverrides ? { parameterOverrides: options.parameterOverrides } : {}),
  };
}

async function createSampleAssets(): Promise<{
  assets: ProjectAssets;
  srcPng: SourceAsset;
  srcSvg: SourceAsset;
  srcPending: SourceAsset;
}> {
  const assets = new ProjectAssets();
  const pngFile = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])], "artwork.png", {
    type: "image/png",
  });
  const svgFile = new File(
    ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90"><rect width="120" height="90"/></svg>'],
    "badge.svg",
    { type: "image/svg+xml" },
  );
  const pendingPngFile = new File(
    [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7])],
    "pending-art.png",
    { type: "image/png" },
  );

  const pngHash = await assets.add(pngFile);
  const svgHash = await assets.add(svgFile);
  const pendingHash = await assets.add(pendingPngFile);

  const srcPng: SourceAsset = {
    id: "src-png",
    sha256: pngHash,
    filename: pngFile.name,
    mimeType: pngFile.type,
    byteLength: pngFile.size,
    kind: "raster",
    width: 120,
    height: 90,
  };
  const srcSvg: SourceAsset = {
    id: "src-svg",
    sha256: svgHash,
    filename: svgFile.name,
    mimeType: svgFile.type,
    byteLength: svgFile.size,
    kind: "svg",
    width: 120,
    height: 90,
    viewport: { x: 0, y: 0, width: 120, height: 90 },
  };
  const srcPending: SourceAsset = {
    id: "src-pending",
    sha256: pendingHash,
    filename: pendingPngFile.name,
    mimeType: pendingPngFile.type,
    byteLength: pendingPngFile.size,
    kind: "raster",
    width: 100,
    height: 100,
  };

  return { assets, srcPng, srcSvg, srcPending };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("P16 / R22 / A22 full-chain acceptance (2 plate objects PNG+SVG + 1 pending object)", () => {
  it("runs Steps A-F across global edits, single-object overrides, pending->plate, undo/redo, and archive cold reopen", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const { assets, srcPng, srcSvg, srcPending } = await createSampleAssets();

    const plate = makePlate({
      globalObjectDefaults: { ...DEFAULT_INHERITABLE_OBJECT_SETTINGS },
      viewDisplay: { ...DEFAULT_PLATE_VIEW_DISPLAY },
    });
    const initialDoc = createProject("proj-p16-a22", "P16 A22 E2E", plate);
    initialDoc.sources = [srcPng, srcSvg, srcPending];
    initialDoc.objects = [
      makeObject("obj-png", srcPng, { placement: "plate", xMm: 60 }),
      makeObject("obj-svg", srcSvg, { placement: "plate", xMm: 140 }),
      makeObject("obj-pending", srcPending, { placement: "pending", xMm: 300 }),
    ];

    const store = createProjectStore(initialDoc, {
      getAssetSize: (id) => assets.sizeOf(id),
    });

    const sigBeforeA = {
      png: computeObjectPreviewSignature(initialDoc.objects[0], initialDoc.plate),
      svg: computeObjectPreviewSignature(initialDoc.objects[1], initialDoc.plate),
      pending: computeObjectPreviewSignature(initialDoc.objects[2], initialDoc.plate),
    };

    // ── Step A: Global edit propagates to ALL 3 objects (plate PNG + plate SVG + pending) ──
    store.getState().execute(
      buildSetGlobalObjectDefaultsCommand(store.getState().document, {
        quantize_colors: 24,
        enable_outline: true,
        outline_width: 3.0,
        color_allocation_mode: "gradient_priority",
      }),
    );

    const docAfterA = store.getState().document;
    for (const obj of docAfterA.objects) {
      const resolved = resolveEffectiveObjectParams(docAfterA, obj.id);
      expect(resolved.values.quantize_colors).toBe(24);
      expect(resolved.values.enable_outline).toBe(true);
      expect(resolved.values.outline_width).toBe(3.0);
      expect(resolved.values.color_allocation_mode).toBe("gradient_priority");
      expect(resolved.sources.quantize_colors).toBe("global");
      expect(resolved.sources.enable_outline).toBe("global");
      expect(resolved.sources.outline_width).toBe("global");
      expect(resolved.sources.color_allocation_mode).toBe("global");

      const joined = joinConverterSettings(obj, docAfterA.plate);
      expect(joined.base.quantize_colors).toBe(24);
      expect(joined.base.color_allocation_mode).toBe("gradient_priority");
      expect(joined.outline).toEqual({ enable_outline: true, outline_width: 3.0 });
    }

    const sigAfterA = {
      png: computeObjectPreviewSignature(docAfterA.objects[0], docAfterA.plate),
      svg: computeObjectPreviewSignature(docAfterA.objects[1], docAfterA.plate),
      pending: computeObjectPreviewSignature(docAfterA.objects[2], docAfterA.plate),
    };
    expect(sigAfterA.png).not.toBe(sigBeforeA.png);
    expect(sigAfterA.svg).not.toBe(sigBeforeA.svg);
    expect(sigAfterA.pending).not.toBe(sigBeforeA.pending);

    // ── Step B: Single-object override on obj-png ──
    store.getState().execute(
      buildSetObjectParameterOverrideCommand(docAfterA, "obj-png", {
        quantize_colors: 64,
        outline_width: 1.5,
      }),
    );

    const docAfterB = store.getState().document;
    const resPngB = resolveEffectiveObjectParams(docAfterB, "obj-png");
    const resSvgB = resolveEffectiveObjectParams(docAfterB, "obj-svg");
    const resPendingB = resolveEffectiveObjectParams(docAfterB, "obj-pending");

    expect(resPngB.values.quantize_colors).toBe(64);
    expect(resPngB.values.outline_width).toBe(1.5);
    expect(resPngB.sources.quantize_colors).toBe("override");
    expect(resPngB.sources.outline_width).toBe("override");
    expect(resPngB.sources.enable_outline).toBe("global");
    expect(joinConverterSettings(docAfterB.objects[0], docAfterB.plate).base.quantize_colors).toBe(64);
    expect(joinConverterSettings(docAfterB.objects[0], docAfterB.plate).outline).toEqual({
      enable_outline: true,
      outline_width: 1.5,
    });

    for (const res of [resSvgB, resPendingB]) {
      expect(res.values.quantize_colors).toBe(24);
      expect(res.values.outline_width).toBe(3.0);
      expect(res.sources.quantize_colors).toBe("global");
      expect(res.sources.outline_width).toBe("global");
    }

    const sigAfterB = {
      png: computeObjectPreviewSignature(docAfterB.objects[0], docAfterB.plate),
      svg: computeObjectPreviewSignature(docAfterB.objects[1], docAfterB.plate),
      pending: computeObjectPreviewSignature(docAfterB.objects[2], docAfterB.plate),
    };
    expect(sigAfterB.png).not.toBe(sigAfterA.png);
    expect(sigAfterB.svg).toBe(sigAfterA.svg);
    expect(sigAfterB.pending).toBe(sigAfterA.pending);

    // ── Step C: Subsequent global edit updates obj-svg + obj-pending, leaves obj-png locked ──
    store.getState().execute(
      buildSetGlobalObjectDefaultsCommand(docAfterB, {
        quantize_colors: 16,
      }),
    );

    const docAfterC = store.getState().document;
    const resPngC = resolveEffectiveObjectParams(docAfterC, "obj-png");
    const resSvgC = resolveEffectiveObjectParams(docAfterC, "obj-svg");
    const resPendingC = resolveEffectiveObjectParams(docAfterC, "obj-pending");

    expect(resPngC.values.quantize_colors).toBe(64);
    expect(resPngC.sources.quantize_colors).toBe("override");
    expect(resSvgC.values.quantize_colors).toBe(16);
    expect(resSvgC.sources.quantize_colors).toBe("global");
    expect(resPendingC.values.quantize_colors).toBe(16);
    expect(resPendingC.sources.quantize_colors).toBe("global");

    expect(joinConverterSettings(docAfterC.objects[0], docAfterC.plate).base.quantize_colors).toBe(64);
    expect(joinConverterSettings(docAfterC.objects[1], docAfterC.plate).base.quantize_colors).toBe(16);
    expect(joinConverterSettings(docAfterC.objects[2], docAfterC.plate).base.quantize_colors).toBe(16);

    const sigAfterC = {
      png: computeObjectPreviewSignature(docAfterC.objects[0], docAfterC.plate),
      svg: computeObjectPreviewSignature(docAfterC.objects[1], docAfterC.plate),
      pending: computeObjectPreviewSignature(docAfterC.objects[2], docAfterC.plate),
    };
    expect(sigAfterC.png).toBe(sigAfterB.png);
    expect(sigAfterC.svg).not.toBe(sigAfterB.svg);
    expect(sigAfterC.pending).not.toBe(sigAfterB.pending);

    // ── Step D: Pending -> Plate retains inherited global quantize_colors === 16 ──
    store.getState().execute({
      type: "edit-object",
      objectId: "obj-pending",
      changes: {
        placement: "plate",
        transform: {
          ...docAfterC.objects[2].transform,
          xMm: 200,
          yMm: 140,
        },
      },
    });

    const docAfterD = store.getState().document;
    const movedPending = docAfterD.objects.find((obj) => obj.id === "obj-pending")!;
    expect(movedPending.placement).toBe("plate");
    const resPendingD = resolveEffectiveObjectParams(docAfterD, "obj-pending");
    expect(resPendingD.values.quantize_colors).toBe(16);
    expect(resPendingD.sources.quantize_colors).toBe("global");
    expect(joinConverterSettings(movedPending, docAfterD.plate).base.quantize_colors).toBe(16);

    // ── Step E: Restore inheritance + Undo/Redo ──
    store
      .getState()
      .execute(buildClearObjectParameterOverrideCommand(docAfterD, "obj-png"));

    const docAfterE = store.getState().document;
    const resPngCleared = resolveEffectiveObjectParams(docAfterE, "obj-png");
    expect(resPngCleared.values.quantize_colors).toBe(16);
    expect(resPngCleared.sources.quantize_colors).toBe("global");
    expect(resPngCleared.hasOverrides).toBe(false);

    store.getState().undo();
    const resPngUndo = resolveEffectiveObjectParams(store.getState().document, "obj-png");
    expect(resPngUndo.values.quantize_colors).toBe(64);
    expect(resPngUndo.sources.quantize_colors).toBe("override");
    expect(resPngUndo.values.outline_width).toBe(1.5);
    expect(resPngUndo.sources.outline_width).toBe("override");

    store.getState().redo();
    const resPngRedo = resolveEffectiveObjectParams(store.getState().document, "obj-png");
    expect(resPngRedo.values.quantize_colors).toBe(16);
    expect(resPngRedo.sources.quantize_colors).toBe("global");
    expect(resPngRedo.values.outline_width).toBe(3.0);
    expect(resPngRedo.sources.outline_width).toBe("global");

    // ── Step F: Save & Cold Reopen lossless round-trip ──
    store.getState().execute(
      buildSetPlateViewDisplayCommand(store.getState().document, {
        backgroundColor: "#1E293B",
        opacity: 0.72,
      }),
    );
    store.getState().execute(
      buildSetObjectParameterOverrideCommand(store.getState().document, "obj-svg", {
        quantize_colors: 32,
        enable_outline: false,
      }),
    );

    const savedState = store.getState();
    const savedDoc = savedState.document;
    const blob = await encodeProjectArchive(savedDoc, assets, {
      past: savedState.past,
      future: savedState.future,
    });
    const decoded = await decodeProjectArchive(blob);

    expect(decoded.document.plate.globalObjectDefaults).toEqual(savedDoc.plate.globalObjectDefaults);
    expect(decoded.document.plate.viewDisplay).toEqual({
      backgroundColor: "#1e293b",
      opacity: 0.72,
    });
    expect(decoded.document.objects[0].parameterOverrides).toBeUndefined();
    expect(decoded.document.objects[1].parameterOverrides).toEqual({
      quantize_colors: 32,
      enable_outline: false,
    });
    expect(decoded.document.objects[2].parameterOverrides).toBeUndefined();

    for (const obj of savedDoc.objects) {
      expect(resolveEffectiveObjectParams(decoded.document, obj.id)).toEqual(
        resolveEffectiveObjectParams(savedDoc, obj.id),
      );
      const decodedObj = decoded.document.objects.find((item) => item.id === obj.id)!;
      expect(joinConverterSettings(decodedObj, decoded.document.plate)).toEqual(
        joinConverterSettings(obj, savedDoc.plate),
      );
    }
  });

  it("Step G: migrates legacy pre-P16 document with differing object params preserving 100% deeply equal joinConverterSettings", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const { srcPng, srcSvg, srcPending } = await createSampleAssets();

    const legacyPlate = makePlate({ includeGlobalDefaults: false });
    expect(legacyPlate.globalObjectDefaults).toBeUndefined();

    const legacyDoc = createProject("proj-legacy-a22", "Legacy A22", legacyPlate);
    legacyDoc.sources = [srcPng, srcSvg, srcPending];
    legacyDoc.objects = [
      makeObject("legacy-png", srcPng, {
        placement: "plate",
        xMm: 60,
        inheritable: {
          modeling_mode: ModelingMode.HIGH_FIDELITY,
          quantize_colors: 40,
          color_allocation_mode: "detail_hue_priority",
          enable_outline: true,
          outline_width: 2.5,
          chroma_gate: 22,
        },
      }),
      makeObject("legacy-svg", srcSvg, {
        placement: "plate",
        xMm: 140,
        inheritable: {
          modeling_mode: ModelingMode.VECTOR,
          quantize_colors: 18,
          color_allocation_mode: "gradient_priority",
          enable_outline: false,
          outline_width: 1.0,
          svg_pixels_per_mm: 16,
          svg_hole_compensation_enabled: true,
        },
      }),
      makeObject("legacy-pending", srcPending, {
        placement: "pending",
        xMm: 300,
        inheritable: {
          quantize_colors: 64,
          hue_enable: true,
          enable_cleanup: false,
          enable_outline: true,
          outline_width: 4.0,
        },
      }),
    ];

    const joinedBeforeById = new Map<string, ConverterRecipe>(
      legacyDoc.objects.map((obj) => [obj.id, joinConverterSettings(obj, legacyDoc.plate)]),
    );

    const migrated = migrateLegacyProjectScopedSettings(legacyDoc);
    expect(migrated.plate.globalObjectDefaults).toBeDefined();

    for (const obj of migrated.objects) {
      const joinedAfter = joinConverterSettings(obj, migrated.plate);
      expect(joinedAfter).toEqual(joinedBeforeById.get(obj.id));
    }

    // Idempotent once migrated
    expect(migrateLegacyProjectScopedSettings(migrated)).toBe(migrated);
  });
});
