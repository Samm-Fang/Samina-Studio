import { afterEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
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
  FIELD_SCOPE_REGISTRY,
  INHERITABLE_PARAM_KEYS,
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
  ProjectDocument,
  SourceAsset,
} from "../project/types";
import { DEFAULT_CONVERTER_RECIPE_PUZZLE, type ConverterRecipe } from "../recipe/types";

const ASSET_HASH_1 = "a".repeat(64);
const ASSET_HASH_2 = "b".repeat(64);

function makeConverterRecipe(
  overrides: Partial<InheritableObjectSettings> = {},
): ConverterRecipe {
  const effective: InheritableObjectSettings = {
    ...DEFAULT_INHERITABLE_OBJECT_SETTINGS,
    ...overrides,
  };
  return {
    base: {
      lut: { name: "test.npy", color_mode: "4-Color (RYBW)" },
      color_mode: "4-Color (RYBW)",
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

function makeSource(id: string, sha256: string, filename: string, byteLength = 128): SourceAsset {
  return {
    id,
    sha256,
    filename,
    mimeType: "image/svg+xml",
    byteLength,
    kind: "svg",
    width: 100,
    height: 80,
  };
}

function makeObject(
  id: string,
  source: SourceAsset,
  options: {
    placement?: "plate" | "pending";
    inheritable?: Partial<InheritableObjectSettings>;
    parameterOverrides?: Partial<InheritableObjectSettings>;
    xMm?: number;
  } = {},
): ObjectDocument {
  const split = splitConverterSettings(makeConverterRecipe(options.inheritable));
  const outlineEnabled = options.inheritable?.enable_outline ?? DEFAULT_INHERITABLE_OBJECT_SETTINGS.enable_outline;
  const outlineWidth = options.inheritable?.outline_width ?? DEFAULT_INHERITABLE_OBJECT_SETTINGS.outline_width;
  return {
    id,
    sourceId: source.id,
    name: `${id}.svg`,
    placement: options.placement ?? "plate",
    transform: {
      xMm: options.xMm ?? 60,
      yMm: 60,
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

function makePlate(options: {
  includeGlobalDefaults?: boolean;
  globalObjectDefaults?: Partial<InheritableObjectSettings>;
  viewDisplay?: PlatePlan["viewDisplay"];
} = {}): PlatePlan {
  const split = splitConverterSettings(makeConverterRecipe());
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

function buildMultiObjectProject(): ProjectDocument {
  const source1 = makeSource("src-1", ASSET_HASH_1, "one.svg");
  const source2 = makeSource("src-2", ASSET_HASH_2, "two.svg");
  const plate = makePlate({
    globalObjectDefaults: {
      quantize_colors: 32,
      chroma_gate: 18,
      enable_outline: false,
      outline_width: 2.0,
    },
    viewDisplay: { ...DEFAULT_PLATE_VIEW_DISPLAY },
  });
  const doc = createProject("proj-p16", "P16 Test Project", plate);
  doc.sources = [source1, source2];
  doc.objects = [
    makeObject("plate-obj-1", source1, {
      placement: "plate",
      inheritable: { quantize_colors: 32, chroma_gate: 18 },
    }),
    makeObject("plate-obj-2", source2, {
      placement: "plate",
      inheritable: { quantize_colors: 32, chroma_gate: 18 },
    }),
    makeObject("pending-obj-3", source1, {
      placement: "pending",
      inheritable: { quantize_colors: 32, chroma_gate: 18 },
      xMm: 300,
    }),
  ];
  return doc;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("P16 field scope registry & effective object parameter resolution", () => {
  it("1. FIELD_SCOPE_REGISTRY marks every global entry hiddenInObjectView and registers every INHERITABLE_PARAM_KEYS key as inheritable", () => {
    const globalEntries = FIELD_SCOPE_REGISTRY.filter((entry) => entry.scope === "global");
    expect(globalEntries.length).toBeGreaterThan(0);
    for (const entry of globalEntries) {
      expect(entry.hiddenInObjectView).toBe(true);
    }

    const byKey = new Map(FIELD_SCOPE_REGISTRY.map((entry) => [entry.key, entry]));
    expect(byKey.size).toBe(FIELD_SCOPE_REGISTRY.length);
    for (const key of INHERITABLE_PARAM_KEYS) {
      const descriptor = byKey.get(key);
      expect(descriptor).toBeDefined();
      expect(descriptor?.scope).toBe("inheritable");
      expect(descriptor?.hiddenInObjectView).toBe(false);
    }
  });

  it("2. resolveEffectiveObjectParams shares plate.globalObjectDefaults across plate & pending objects, propagates global edits except overrides, and preserves values when moving pending -> plate", () => {
    const initial = buildMultiObjectProject();
    const store = createProjectStore(initial);

    // Override quantize_colors on plate-obj-2 before updating global defaults
    store
      .getState()
      .execute(
        buildSetObjectParameterOverrideCommand(store.getState().document, "plate-obj-2", {
          quantize_colors: 12,
        }),
      );

    // Update global defaults via buildSetGlobalObjectDefaultsCommand
    store
      .getState()
      .execute(
        buildSetGlobalObjectDefaultsCommand(store.getState().document, {
          quantize_colors: 64,
          enable_outline: true,
          outline_width: 3.5,
          chroma_gate: 25,
        }),
      );

    const updatedDoc = store.getState().document;
    const resPlate1 = resolveEffectiveObjectParams(updatedDoc, "plate-obj-1");
    const resPlate2 = resolveEffectiveObjectParams(updatedDoc, "plate-obj-2");
    const resPending3 = resolveEffectiveObjectParams(updatedDoc, "pending-obj-3");

    // Inheriting plate & pending objects receive the updated global defaults
    expect(resPlate1.values.quantize_colors).toBe(64);
    expect(resPlate1.values.enable_outline).toBe(true);
    expect(resPlate1.values.outline_width).toBe(3.5);
    expect(resPlate1.values.chroma_gate).toBe(25);
    expect(resPlate1.sources.quantize_colors).toBe("global");

    expect(resPending3.values.quantize_colors).toBe(64);
    expect(resPending3.values.enable_outline).toBe(true);
    expect(resPending3.values.outline_width).toBe(3.5);
    expect(resPending3.values.chroma_gate).toBe(25);
    expect(resPending3.sources.quantize_colors).toBe("global");

    // Overridden plate-obj-2 keeps its overridden quantize_colors while inheriting non-overridden keys
    expect(resPlate2.values.quantize_colors).toBe(12);
    expect(resPlate2.sources.quantize_colors).toBe("override");
    expect(resPlate2.values.enable_outline).toBe(true);
    expect(resPlate2.values.outline_width).toBe(3.5);
    expect(resPlate2.values.chroma_gate).toBe(25);
    expect(resPlate2.sources.enable_outline).toBe("global");

    // Moving pending-obj-3 to "plate" retains its inherited current global values
    store.getState().execute({
      type: "edit-object",
      objectId: "pending-obj-3",
      changes: {
        placement: "plate",
        transform: {
          ...updatedDoc.objects[2].transform,
          xMm: 120,
        },
      },
    });
    const movedDoc = store.getState().document;
    const movedObj = movedDoc.objects.find((obj) => obj.id === "pending-obj-3");
    expect(movedObj?.placement).toBe("plate");
    const resMoved = resolveEffectiveObjectParams(movedDoc, "pending-obj-3");
    expect(resMoved.values).toEqual(resPending3.values);
    expect(resMoved.sources).toEqual(resPending3.sources);
  });

  it("3. buildSetObjectParameterOverrideCommand & buildClearObjectParameterOverrideCommand isolate overrides, restore globals, and support full undo/redo", () => {
    const store = createProjectStore(buildMultiObjectProject());
    const initialDoc = store.getState().document;

    // Step 1: set two overrides on plate-obj-1
    store
      .getState()
      .execute(
        buildSetObjectParameterOverrideCommand(store.getState().document, "plate-obj-1", {
          quantize_colors: 16,
          hue_enable: true,
        }),
      );
    const afterOverride = store.getState().document;
    const res1 = resolveEffectiveObjectParams(afterOverride, "plate-obj-1");
    expect(res1.values.quantize_colors).toBe(16);
    expect(res1.values.hue_enable).toBe(true);
    expect(res1.sources.quantize_colors).toBe("override");
    expect(res1.sources.hue_enable).toBe("override");
    expect(res1.overrideKeys).toEqual(["quantize_colors", "hue_enable"]);
    expect(res1.hasOverrides).toBe(true);

    // Step 2: update global defaults; overridden keys remain isolated
    store
      .getState()
      .execute(
        buildSetGlobalObjectDefaultsCommand(store.getState().document, {
          quantize_colors: 96,
          hue_enable: false,
          chroma_gate: 30,
        }),
      );
    const afterGlobal = store.getState().document;
    const resAfterGlobal = resolveEffectiveObjectParams(afterGlobal, "plate-obj-1");
    expect(resAfterGlobal.values.quantize_colors).toBe(16);
    expect(resAfterGlobal.values.hue_enable).toBe(true);
    expect(resAfterGlobal.values.chroma_gate).toBe(30);
    expect(resAfterGlobal.sources.quantize_colors).toBe("override");
    expect(resAfterGlobal.sources.chroma_gate).toBe("global");

    // Step 3: clear single key (quantize_colors) -> immediately restores global 96 while keeping hue_enable override
    store
      .getState()
      .execute(
        buildClearObjectParameterOverrideCommand(
          store.getState().document,
          "plate-obj-1",
          ["quantize_colors"],
        ),
      );
    const afterClearSingle = store.getState().document;
    const resClearSingle = resolveEffectiveObjectParams(afterClearSingle, "plate-obj-1");
    expect(resClearSingle.values.quantize_colors).toBe(96);
    expect(resClearSingle.sources.quantize_colors).toBe("global");
    expect(resClearSingle.values.hue_enable).toBe(true);
    expect(resClearSingle.sources.hue_enable).toBe("override");
    expect(resClearSingle.overrideKeys).toEqual(["hue_enable"]);

    // Step 4: clear all remaining overrides -> restores all current globals
    store
      .getState()
      .execute(buildClearObjectParameterOverrideCommand(store.getState().document, "plate-obj-1"));
    const afterClearAll = store.getState().document;
    const resClearAll = resolveEffectiveObjectParams(afterClearAll, "plate-obj-1");
    expect(resClearAll.values.quantize_colors).toBe(96);
    expect(resClearAll.values.hue_enable).toBe(false);
    expect(resClearAll.sources.quantize_colors).toBe("global");
    expect(resClearAll.sources.hue_enable).toBe("global");
    expect(resClearAll.hasOverrides).toBe(false);
    expect(resClearAll.overrideKeys).toEqual([]);

    // Full undo/redo restores exact previous overrides & globals at every step
    store.getState().undo();
    expect(store.getState().document).toEqual(afterClearSingle);
    store.getState().undo();
    expect(store.getState().document).toEqual(afterGlobal);
    store.getState().undo();
    expect(store.getState().document).toEqual(afterOverride);
    store.getState().undo();
    expect(store.getState().document).toEqual(initialDoc);

    store.getState().redo();
    expect(store.getState().document).toEqual(afterOverride);
    store.getState().redo();
    expect(store.getState().document).toEqual(afterGlobal);
    store.getState().redo();
    expect(store.getState().document).toEqual(afterClearSingle);
    store.getState().redo();
    expect(store.getState().document).toEqual(afterClearAll);
  });

  it("4. migrateLegacyProjectScopedSettings preserves 100% identical resolved values and stores only differing keys in parameterOverrides", () => {
    const source1 = makeSource("src-1", ASSET_HASH_1, "legacy-a.svg");
    const source2 = makeSource("src-2", ASSET_HASH_2, "legacy-b.svg");
    const legacyPlate = makePlate({ includeGlobalDefaults: false });
    expect(legacyPlate.globalObjectDefaults).toBeUndefined();

    const sharedValues: Partial<InheritableObjectSettings> = {
      quantize_colors: 40,
      enable_cleanup: false,
      chroma_gate: 22,
      enable_outline: true,
      outline_width: 2.5,
      svg_pixels_per_mm: 12,
    };
    const obj2Values: Partial<InheritableObjectSettings> = {
      ...sharedValues,
      // Differing keys compared to legacy-1
      quantize_colors: 18,
      enable_outline: false,
      hue_enable: true,
      svg_pixels_per_mm: 16,
    };

    const legacyDoc = createProject("proj-legacy", "Legacy Project", legacyPlate);
    legacyDoc.sources = [source1, source2];
    legacyDoc.objects = [
      makeObject("legacy-1", source1, { inheritable: sharedValues }),
      makeObject("legacy-2", source2, { inheritable: obj2Values }),
    ];

    const beforeRes1 = resolveEffectiveObjectParams(legacyDoc, "legacy-1");
    const beforeRes2 = resolveEffectiveObjectParams(legacyDoc, "legacy-2");

    const migrated = migrateLegacyProjectScopedSettings(legacyDoc);
    expect(migrated.plate.globalObjectDefaults).toBeDefined();

    const afterRes1 = resolveEffectiveObjectParams(migrated, "legacy-1");
    const afterRes2 = resolveEffectiveObjectParams(migrated, "legacy-2");

    // Identical effective values before and after migration
    expect(afterRes1.values).toEqual(beforeRes1.values);
    expect(afterRes2.values).toEqual(beforeRes2.values);

    // Baseline object (legacy-1) needs no overrides
    expect(migrated.objects[0].parameterOverrides).toBeUndefined();
    expect(afterRes1.overrideKeys).toEqual([]);

    // Only differing keys appear in legacy-2.parameterOverrides
    expect(migrated.objects[1].parameterOverrides).toEqual({
      quantize_colors: 18,
      hue_enable: true,
      svg_pixels_per_mm: 16,
      enable_outline: false,
    });
    expect(afterRes2.overrideKeys).toEqual([
      "quantize_colors",
      "hue_enable",
      "svg_pixels_per_mm",
      "enable_outline",
    ]);

    // Idempotent once migrated
    expect(migrateLegacyProjectScopedSettings(migrated)).toBe(migrated);
  });

  it("5. buildSetPlateViewDisplayCommand clamps opacity [0.1, 1], validates hex/null, and keeps computeObjectPreviewSignature invariant to viewDisplay while tracking effective inheritable params", () => {
    const store = createProjectStore(buildMultiObjectProject());

    // Override quantize_colors on plate-obj-2
    store
      .getState()
      .execute(
        buildSetObjectParameterOverrideCommand(store.getState().document, "plate-obj-2", {
          quantize_colors: 14,
        }),
      );

    // Clamp below 0.1 & normalize uppercase hex with whitespace
    store
      .getState()
      .execute(
        buildSetPlateViewDisplayCommand(store.getState().document, {
          backgroundColor: " #A1B2C3 ",
          opacity: 0.02,
        }),
      );
    expect(store.getState().document.plate.viewDisplay).toEqual({
      backgroundColor: "#a1b2c3",
      opacity: 0.1,
    });

    // Clamp above 1 & reject invalid hex color -> null
    store
      .getState()
      .execute(
        buildSetPlateViewDisplayCommand(store.getState().document, {
          backgroundColor: "not-a-hex",
          opacity: 2.5,
        }),
      );
    expect(store.getState().document.plate.viewDisplay).toEqual({
      backgroundColor: null,
      opacity: 1,
    });

    // Partial update & valid mid-range opacity
    store
      .getState()
      .execute(
        buildSetPlateViewDisplayCommand(store.getState().document, {
          backgroundColor: "#112233",
          opacity: 0.65,
        }),
      );
    expect(store.getState().document.plate.viewDisplay).toEqual({
      backgroundColor: "#112233",
      opacity: 0.65,
    });

    const docBeforeViewChange = store.getState().document;
    const sig1BeforeView = computeObjectPreviewSignature(
      docBeforeViewChange.objects[0],
      docBeforeViewChange.plate,
    );
    const sig2BeforeView = computeObjectPreviewSignature(
      docBeforeViewChange.objects[1],
      docBeforeViewChange.plate,
    );

    // Changing viewDisplay must NOT alter computeObjectPreviewSignature
    store
      .getState()
      .execute(
        buildSetPlateViewDisplayCommand(docBeforeViewChange, {
          backgroundColor: "#fedcba",
          opacity: 0.3,
        }),
      );
    const docAfterViewChange = store.getState().document;
    expect(
      computeObjectPreviewSignature(docAfterViewChange.objects[0], docAfterViewChange.plate),
    ).toBe(sig1BeforeView);
    expect(
      computeObjectPreviewSignature(docAfterViewChange.objects[1], docAfterViewChange.plate),
    ).toBe(sig2BeforeView);

    // Changing a global inheritable param (quantize_colors) changes signature for inheriting obj-1,
    // and does NOT change signature for obj-2 which overrode quantize_colors.
    store
      .getState()
      .execute(
        buildSetGlobalObjectDefaultsCommand(docAfterViewChange, {
          quantize_colors: 72,
        }),
      );
    const docAfterGlobalParam = store.getState().document;
    expect(
      computeObjectPreviewSignature(docAfterGlobalParam.objects[0], docAfterGlobalParam.plate),
    ).not.toBe(sig1BeforeView);
    expect(
      computeObjectPreviewSignature(docAfterGlobalParam.objects[1], docAfterGlobalParam.plate),
    ).toBe(sig2BeforeView);
  });

  it("6. joinConverterSettings returns resolved effective values for base and outline", () => {
    const store = createProjectStore(buildMultiObjectProject());

    store
      .getState()
      .execute(
        buildSetGlobalObjectDefaultsCommand(store.getState().document, {
          modeling_mode: "vector-precision",
          quantize_colors: 77,
          quantize_colors_unlocked: true,
          color_allocation_mode: "gradient_priority",
          color_budget: 6,
          enable_cleanup: false,
          hue_enable: true,
          use_lut_constrained: true,
          auto_dynamic_range: true,
          high_precision_3d_preview: true,
          chroma_gate: 28,
          svg_pixels_per_mm: 15,
          svg_hole_compensation_enabled: true,
          svg_hole_max_area_mm2: 1.25,
          svg_hole_max_width_mm: 0.9,
          enable_outline: true,
          outline_width: 4.2,
        }),
      );

    store
      .getState()
      .execute(
        buildSetObjectParameterOverrideCommand(store.getState().document, "plate-obj-2", {
          quantize_colors: 11,
          enable_outline: false,
          outline_width: 1.0,
        }),
      );

    const doc = store.getState().document;
    const recipe1 = joinConverterSettings(doc.objects[0], doc.plate);
    const recipe2 = joinConverterSettings(doc.objects[1], doc.plate);

    expect(recipe1.base).toMatchObject({
      modeling_mode: "vector-precision",
      quantize_colors: 77,
      quantize_colors_unlocked: true,
      color_allocation_mode: "gradient_priority",
      color_budget: 6,
      enable_cleanup: false,
      hue_enable: true,
      use_lut_constrained: true,
      auto_dynamic_range: true,
      high_precision_3d_preview: true,
      chroma_gate: 28,
      svg_pixels_per_mm: 15,
      svg_hole_compensation_enabled: true,
      svg_hole_max_area_mm2: 1.25,
      svg_hole_max_width_mm: 0.9,
    });
    expect(recipe1.outline).toEqual({
      enable_outline: true,
      outline_width: 4.2,
    });

    expect(recipe2.base.quantize_colors).toBe(11);
    expect(recipe2.base.chroma_gate).toBe(28);
    expect(recipe2.outline).toEqual({
      enable_outline: false,
      outline_width: 1.0,
    });
  });

  it("7. encodeProjectArchive + decodeProjectArchive round-trip preserves plate.globalObjectDefaults, plate.viewDisplay, and object.parameterOverrides", async () => {
    vi.stubGlobal("crypto", webcrypto);

    const assets = new ProjectAssets();
    const file1 = new File(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80"/>'], "one.svg", {
      type: "image/svg+xml",
    });
    const file2 = new File(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 160"/>'], "two.svg", {
      type: "image/svg+xml",
    });
    const hash1 = await assets.add(file1);
    const hash2 = await assets.add(file2);

    const source1 = makeSource("src-1", hash1, file1.name, file1.size);
    const source2 = makeSource("src-2", hash2, file2.name, file2.size);
    const plate = makePlate({
      globalObjectDefaults: {
        quantize_colors: 55,
        chroma_gate: 24,
        enable_outline: true,
        outline_width: 3.0,
      },
      viewDisplay: {
        backgroundColor: "#2b303a",
        opacity: 0.75,
      },
    });
    const doc = createProject("proj-archive", "Archive P16", plate);
    doc.sources = [source1, source2];
    doc.objects = [
      makeObject("obj-inherit", source1, { placement: "plate" }),
      makeObject("obj-override", source2, {
        placement: "pending",
        xMm: 320,
        parameterOverrides: {
          quantize_colors: 10,
          enable_outline: false,
        },
      }),
    ];

    const store = createProjectStore(doc);
    const blob = await encodeProjectArchive(store.getState().document, assets, {
      past: store.getState().past,
      future: store.getState().future,
    });
    const decoded = await decodeProjectArchive(blob);

    expect(decoded.document.plate.globalObjectDefaults).toEqual(doc.plate.globalObjectDefaults);
    expect(decoded.document.plate.viewDisplay).toEqual({
      backgroundColor: "#2b303a",
      opacity: 0.75,
    });
    expect(decoded.document.objects[0].parameterOverrides).toBeUndefined();
    expect(decoded.document.objects[1].parameterOverrides).toEqual({
      quantize_colors: 10,
      enable_outline: false,
    });

    expect(resolveEffectiveObjectParams(decoded.document, "obj-inherit")).toEqual(
      resolveEffectiveObjectParams(doc, "obj-inherit"),
    );
    expect(resolveEffectiveObjectParams(decoded.document, "obj-override")).toEqual(
      resolveEffectiveObjectParams(doc, "obj-override"),
    );
  });
});
