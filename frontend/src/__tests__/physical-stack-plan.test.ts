import { describe, expect, it } from "vitest";
import { ColorMode, StructureMode } from "../api/types";
import {
  buildOpticalLayerZMap,
  buildOwnedLayerImagesKey,
  buildPhysicalStackPlan,
  formatOpticalSliceZSummary,
  normalizeRecipeToTopToBottom,
  quantizeAutoBackingThicknessUm,
  resolveEffectivePhysicalFace,
  serializePreviewArtifactOwnerKey,
  stripLayerImagesOwnerSuffix,
} from "../project/physicalStackPlan";
import { buildLayerImagesSourceKey } from "../stores/converter/previewArtifacts";

describe("physicalStackPlan", () => {
  it("resolves physical face orientation matching backend s06/vector_engine rules", () => {
    expect(
      resolveEffectivePhysicalFace({
        colorMode: ColorMode.FOUR_COLOR_CMYW,
        structureMode: StructureMode.SINGLE_SIDED,
      }),
    ).toBe("down");

    expect(
      resolveEffectivePhysicalFace({
        colorMode: ColorMode.FIVE_COLOR_EXT,
        structureMode: StructureMode.DOUBLE_SIDED,
      }),
    ).toBe("up");

    expect(
      resolveEffectivePhysicalFace({
        colorMode: ColorMode.FOUR_COLOR_CMYW,
        structureMode: StructureMode.SINGLE_SIDED,
        enableRelief: true,
      }),
    ).toBe("up");

    expect(
      resolveEffectivePhysicalFace({
        colorMode: ColorMode.FOUR_COLOR_CMYW,
        structureMode: StructureMode.SINGLE_SIDED,
        enableCloisonne: true,
      }),
    ).toBe("up");

    expect(
      resolveEffectivePhysicalFace({
        colorMode: ColorMode.FOUR_COLOR_CMYW,
        structureMode: StructureMode.DOUBLE_SIDED,
      }),
    ).toBe("double");

    // Material Archive must NEVER flip to face-up from a lingering 5-Color Extended colorMode.
    expect(
      resolveEffectivePhysicalFace({
        sourceVersion: "material",
        colorMode: ColorMode.FIVE_COLOR_EXT,
        structureMode: StructureMode.SINGLE_SIDED,
      }),
    ).toBe("down");
    expect(
      resolveEffectivePhysicalFace({
        sourceVersion: "material",
        colorMode: ColorMode.FIVE_COLOR_EXT,
        structureMode: StructureMode.DOUBLE_SIDED,
      }),
    ).toBe("double");
    expect(
      resolveEffectivePhysicalFace({
        sourceVersion: "material",
        colorMode: ColorMode.FIVE_COLOR_EXT,
        structureMode: StructureMode.SINGLE_SIDED,
        enableRelief: true,
      }),
    ).toBe("up");
  });

  it("quantizes Auto-Z backing thickness identically to Python round(spacer_thick / layer_h)", () => {
    // 0.60 / 0.08 = 7.5 -> half-to-even = 8 -> 0.64 mm
    expect(quantizeAutoBackingThicknessUm(600, 80)).toEqual({
      backingLayerCount: 8,
      backingThicknessUm: 640,
    });
    // 1.00 / 0.08 = 12.5 -> half-to-even = 12 -> 0.96 mm
    expect(quantizeAutoBackingThicknessUm(1000, 80)).toEqual({
      backingLayerCount: 12,
      backingThicknessUm: 960,
    });
    // 1.60 / 0.12 = 13.333 -> 13 -> 1.56 mm
    expect(quantizeAutoBackingThicknessUm(1600, 120)).toEqual({
      backingLayerCount: 13,
      backingThicknessUm: 1560,
    });
    // Exact multiple stays exact: 0.60 / 0.10 = 6 -> 0.60 mm
    expect(quantizeAutoBackingThicknessUm(600, 100)).toEqual({
      backingLayerCount: 6,
      backingThicknessUm: 600,
    });
  });

  it("places optical Top2Bottom at Z=0 and quantized backing on top for default face-down mode", () => {
    // Top2Bottom recipe: [Cyan(1), Magenta(2), Yellow(3), White(0), White(0)]
    // Auto-Z backing: round(0.60 / 0.08) = 8 layers = 0.64 mm -> total 1.04 mm
    const plan = buildPhysicalStackPlan({
      printRecipeTopToBottom: [1, 2, 3, 0, 0],
      backingChannelIdx: 0,
      opticalLayerHeightMm: 0.08,
      backingThicknessMm: 0.6,
      face: "down",
    });

    expect(plan.face).toBe("down");
    expect(plan.isExplicitZPlan).toBe(false);
    expect(plan.backingLayerCount).toBe(8);
    expect(plan.backingThicknessUm).toBe(640);
    expect(plan.totalHeightUm).toBe(1040);
    expect(plan.slices).toHaveLength(6);

    // Slice 1: Z=0..0.08mm is optical[0] = Cyan(1) = E2, viewing surface AND build plate.
    expect(plan.slices[0]).toMatchObject({
      physicalSliceIndex: 1,
      opticalLayerIndex: 0,
      opticalLayerNumber: 1,
      channelIdx: 1,
      extruderIndex: 2,
      role: "optical",
      zStartUm: 0,
      zEndUm: 80,
      isViewingSurface: true,
      isBuildPlate: true,
    });

    // Slice 5: Z=0.32..0.40mm is optical[4] = White(0) = E1.
    expect(plan.slices[4]).toMatchObject({
      physicalSliceIndex: 5,
      opticalLayerIndex: 4,
      channelIdx: 0,
      extruderIndex: 1,
      role: "optical",
      zStartUm: 320,
      zEndUm: 400,
      isViewingSurface: false,
      isBuildPlate: false,
    });

    // Slice 6: Quantized backing on TOP at Z=0.40..1.04mm.
    expect(plan.slices[5]).toMatchObject({
      physicalSliceIndex: 6,
      opticalLayerIndex: null,
      channelIdx: 0,
      extruderIndex: 1,
      role: "backing",
      zStartUm: 400,
      zEndUm: 1040,
      isViewingSurface: false,
      isBuildPlate: false,
    });
  });

  it("honors custom Auto-Z layerHeightMm (e.g. 0.10mm) identically to vector/raster Auto-Z", () => {
    const plan = buildPhysicalStackPlan({
      printRecipeTopToBottom: [1, 2, 0],
      backingChannelIdx: 0,
      opticalLayerHeightMm: 0.1,
      backingThicknessMm: 0.6,
      face: "down",
    });
    expect(plan.slices[0].zStartUm).toBe(0);
    expect(plan.slices[0].zEndUm).toBe(100);
    expect(plan.slices[2].zStartUm).toBe(200);
    expect(plan.slices[2].zEndUm).toBe(300);
    expect(plan.slices[3]).toMatchObject({
      role: "backing",
      zStartUm: 300,
      zEndUm: 900,
    });
    expect(plan.totalHeightUm).toBe(900);
  });

  it("places quantized backing at Z=0 and reversed Bottom2Top optical layers above for face-up mode", () => {
    const plan = buildPhysicalStackPlan({
      printRecipeTopToBottom: [1, 2, 0], // Top2Bottom: viewing surface = Cyan(1)
      backingChannelIdx: 0,
      opticalLayerHeightMm: 0.08,
      backingThicknessMm: 0.6,
      face: "up",
    });

    expect(plan.slices).toHaveLength(4);
    expect(plan.slices[0]).toMatchObject({
      role: "backing",
      zStartUm: 0,
      zEndUm: 640,
      isBuildPlate: true,
      isViewingSurface: false,
    });
    expect(plan.slices[1]).toMatchObject({
      opticalLayerIndex: 2,
      channelIdx: 0,
      zStartUm: 640,
      zEndUm: 720,
      isViewingSurface: false,
    });
    expect(plan.slices[3]).toMatchObject({
      opticalLayerIndex: 0,
      channelIdx: 1,
      zStartUm: 800,
      zEndUm: 880,
      isViewingSurface: true,
    });

    // 1.00mm backing at 0.08mm -> 12 layers = 0.96mm (matches Python round(1.0/0.08))
    const plan1mm = buildPhysicalStackPlan({
      printRecipeTopToBottom: [1, 2, 0],
      backingChannelIdx: 0,
      opticalLayerHeightMm: 0.08,
      backingThicknessMm: 1.0,
      face: "up",
    });
    expect(plan1mm.slices[0]).toMatchObject({ role: "backing", zStartUm: 0, zEndUm: 960 });
    expect(plan1mm.slices[1]).toMatchObject({ zStartUm: 960, zEndUm: 1040 });
    expect(plan1mm.slices[3]).toMatchObject({ zStartUm: 1120, zEndUm: 1200 });
  });

  it("handles -1 air entries in 5-Color Extended base-1024 recipes without shifting Z ranges", () => {
    // 5-Color Extended base-1024: [-1 (top air), 1, 2, 3, 0, 0] with 0.40mm backing (5 * 0.08mm)
    const plan = buildPhysicalStackPlan({
      printRecipeTopToBottom: [-1, 1, 2, 3, 0, 0],
      backingChannelIdx: 0,
      opticalLayerHeightMm: 0.08,
      backingThicknessMm: 0.4,
      face: "up",
    });

    expect(plan.opticalLayerCount).toBe(6);
    expect(plan.slices).toHaveLength(7); // 1 backing + 6 optical (including 1 air at top)
    expect(plan.totalHeightUm).toBe(880);
    // Physical slice #6 (optical[1] = ch 1) is the highest printed solid layer -> viewing surface
    expect(plan.slices[5]).toMatchObject({
      physicalSliceIndex: 6,
      opticalLayerIndex: 1,
      channelIdx: 1,
      extruderIndex: 2,
      role: "optical",
      zStartUm: 720,
      zEndUm: 800,
      isViewingSurface: true,
    });
    // Physical slice #7 (optical[0] = -1) is air at top 0.80..0.88mm, no extruder
    expect(plan.slices[6]).toMatchObject({
      physicalSliceIndex: 7,
      opticalLayerIndex: 0,
      channelIdx: -1,
      extruderIndex: null,
      role: "air",
      zStartUm: 800,
      zEndUm: 880,
      isViewingSurface: false,
    });
  });

  it("renders bottom optical -> quantized middle backing -> top mirrored optical for double-sided mode", () => {
    const plan = buildPhysicalStackPlan({
      printRecipeTopToBottom: [1, 2],
      backingChannelIdx: 0,
      opticalLayerHeightMm: 0.08,
      backingThicknessMm: 0.6,
      face: "double",
    });

    expect(plan.slices).toHaveLength(5);
    expect(plan.slices.map((s) => [s.role, s.channelIdx, s.zStartUm, s.zEndUm, s.isViewingSurface])).toEqual([
      ["optical", 1, 0, 80, true],
      ["optical", 2, 80, 160, false],
      ["backing", 0, 160, 800, false],
      ["optical-top", 2, 800, 880, false],
      ["optical-top", 1, 880, 960, true],
    ]);

    const zSummaryLayer0 = formatOpticalSliceZSummary(
      plan.opticalSlicesByMatrixIndex.get(0),
    );
    expect(zSummaryLayer0).toBe("0.00–0.08 mm / 0.88–0.96 mm");
  });

  it("honors locked plateZBoundariesUm with exact multi-slice backing intervals", () => {
    const plan = buildPhysicalStackPlan({
      printRecipeTopToBottom: [1, 2, 3, 0, 0],
      backingChannelIdx: 0,
      opticalLayerHeightMm: 0.08,
      backingThicknessMm: 0.6,
      face: "down",
      plateZBoundariesUm: [0, 80, 160, 240, 320, 400, 700, 1000],
    });

    expect(plan.isExplicitZPlan).toBe(true);
    expect(plan.backingLayerCount).toBe(2);
    expect(plan.slices).toHaveLength(7);
    expect(plan.slices[5]).toMatchObject({
      role: "backing",
      zStartUm: 400,
      zEndUm: 700,
    });
    expect(plan.slices[6]).toMatchObject({
      role: "backing",
      zStartUm: 700,
      zEndUm: 1000,
    });
  });

  it("preserves all dynamic material-archive print_recipe_top_to_bottom padding slices", () => {
    // 3 actual optical layers [1, 1, 0] + 2 backing-padding layers [0, 0]
    const plan = buildPhysicalStackPlan({
      printRecipeTopToBottom: [1, 1, 0, 0, 0],
      actualLayerCount: 3,
      backingChannelIdx: 0,
      opticalLayerHeightMm: 0.08,
      backingThicknessMm: 0.6,
      face: "down",
    });

    expect(plan.opticalLayerCount).toBe(5);
    expect(plan.actualOpticalLayerCount).toBe(3);
    expect(plan.paddingLayerCount).toBe(2);
    expect(plan.totalHeightUm).toBe(1040);
    expect(plan.slices.map((s) => s.role)).toEqual([
      "optical",
      "optical",
      "optical",
      "padding",
      "padding",
      "backing",
    ]);
    expect(plan.slices[3]).toMatchObject({
      opticalLayerIndex: 3,
      channelIdx: 0,
      zStartUm: 240,
      zEndUm: 320,
      role: "padding",
    });
    expect(plan.slices[4]).toMatchObject({
      opticalLayerIndex: 4,
      channelIdx: 0,
      zStartUm: 320,
      zEndUm: 400,
      role: "padding",
    });

    // Optical Z map for /layer-images matches slice-for-slice.
    const zMap = buildOpticalLayerZMap({
      opticalLayerCount: 5,
      opticalLayerHeightMm: 0.08,
      backingThicknessMm: 0.6,
      face: "down",
    });
    for (let i = 0; i < 5; i += 1) {
      expect(zMap.opticalSlicesByMatrixIndex.get(i)?.[0].zStartUm).toBe(
        plan.opticalSlicesByMatrixIndex.get(i)?.[0].zStartUm,
      );
      expect(zMap.opticalSlicesByMatrixIndex.get(i)?.[0].zEndUm).toBe(
        plan.opticalSlicesByMatrixIndex.get(i)?.[0].zEndUm,
      );
    }
  });

  it("normalizes Bottom2Top recipes to Top2Bottom cleanly", () => {
    expect(normalizeRecipeToTopToBottom([0, 2, 1], "Bottom2Top")).toEqual([1, 2, 0]);
    expect(normalizeRecipeToTopToBottom([1, 2, 0], "Top2Bottom")).toEqual([1, 2, 0]);
  });

  it("keeps layerImagesSourceKey stable across async previewGlbUrl updates while invalidating on owner/optical changes", () => {
    const baseA = buildLayerImagesSourceKey({
      sessionId: "sid-1",
      previewBaseImageUrl: "/api/files/p1.png",
      previewImageUrl: "/api/files/p1.png",
      previewGlbUrl: "/api/files/a.glb",
      color_layers: 5,
      layer_height_mm: 0.08,
      color_mode: ColorMode.FOUR_COLOR_CMYW,
    });
    const baseAfterGlb = buildLayerImagesSourceKey({
      sessionId: "sid-1",
      previewBaseImageUrl: "/api/files/p1.png",
      previewImageUrl: "/api/files/p1.png",
      previewGlbUrl: "/api/files/b.glb",
      color_layers: 5,
      layer_height_mm: 0.08,
      color_mode: ColorMode.FOUR_COLOR_CMYW,
    });
    const baseAfterLayersChange = buildLayerImagesSourceKey({
      sessionId: "sid-1",
      previewBaseImageUrl: "/api/files/p1.png",
      previewImageUrl: "/api/files/p1.png",
      previewGlbUrl: "/api/files/b.glb",
      color_layers: 8,
      layer_height_mm: 0.08,
      color_mode: ColorMode.FOUR_COLOR_CMYW,
    });

    expect(baseA).toBe(baseAfterGlb);
    expect(baseAfterLayersChange).not.toBe(baseA);

    const ownedObjA = buildOwnedLayerImagesKey(baseA, {
      projectId: "proj-1",
      projectEpoch: 1,
      objectId: "obj-a",
      workingImageRevision: 0,
      plateZBoundariesUm: [],
    });
    const ownedObjB = buildOwnedLayerImagesKey(baseA, {
      projectId: "proj-1",
      projectEpoch: 1,
      objectId: "obj-b",
      workingImageRevision: 0,
      plateZBoundariesUm: [],
    });
    const ownedEdited = buildOwnedLayerImagesKey(baseA, {
      projectId: "proj-1",
      projectEpoch: 1,
      objectId: "obj-a",
      workingImageRevision: 1,
      plateZBoundariesUm: [],
    });
    const ownedLockedZ = buildOwnedLayerImagesKey(baseA, {
      projectId: "proj-1",
      projectEpoch: 1,
      objectId: "obj-a",
      workingImageRevision: 0,
      plateZBoundariesUm: [0, 80, 160, 240, 320, 400, 600, 800, 1000],
    });

    expect(ownedObjA).not.toBe(ownedObjB);
    expect(ownedObjA).not.toBe(ownedEdited);
    expect(ownedObjA).not.toBe(ownedLockedZ);
    expect(stripLayerImagesOwnerSuffix(ownedObjA)).toBe(baseA);

    const owner1 = serializePreviewArtifactOwnerKey({
      projectId: "proj-1",
      projectEpoch: 0,
      objectId: "obj-a",
      workingImageRevision: 0,
      sessionId: "sid-1",
      editorContentRevision: 1,
      contentRevision: 1,
      previewBaseImageUrl: "/p.png",
      colorMode: ColorMode.FOUR_COLOR_CMYW,
      structureMode: StructureMode.SINGLE_SIDED,
      colorLayers: 5,
      layerHeightMm: 0.08,
      backingThicknessMm: 0.6,
      plateZBoundariesUm: [],
    });
    const owner2 = serializePreviewArtifactOwnerKey({
      projectId: "proj-1",
      projectEpoch: 0,
      objectId: "obj-a",
      workingImageRevision: 0,
      sessionId: "sid-1",
      editorContentRevision: 1,
      contentRevision: 1,
      previewBaseImageUrl: "/p.png",
      colorMode: ColorMode.FOUR_COLOR_CMYW,
      structureMode: StructureMode.SINGLE_SIDED,
      colorLayers: 5,
      layerHeightMm: 0.1,
      backingThicknessMm: 0.6,
      plateZBoundariesUm: [],
    });
    expect(owner1).not.toBe(owner2);
  });
});
