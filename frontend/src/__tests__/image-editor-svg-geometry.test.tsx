// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as workspaceModule from "../project/workspace";
import { createProjectWorkspace } from "../project/workspace";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import ImageEditorWorkspacePage from "../studio/ImageEditorWorkspacePage";
import {
  createDefaultImageEditAdjustments,
  imageEditorDraftStore,
  renderEditedSvgWithMetadata,
  transformSvgGeometry,
} from "../studio/imageEditorProcessor";

vi.mock("../api/system", () => ({
  getMachineRegistry: vi.fn(async () => ({
    machines: [],
    slicers: [],
    default_machine_id: "",
    default_slicer_id: "",
  })),
  uploadImagePreview: vi.fn(),
}));

vi.mock("../api/converter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/converter")>();
  return {
    ...actual,
    decodeEditorRasterRgba: vi.fn(),
    getEditorSelectionMask: vi.fn(),
    transformEditorProject: vi.fn(),
  };
});

function makeSvgFile(
  name = "badge.svg",
  svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 20 100 50"><rect x="10" y="20" width="100" height="50" fill="#e6442c"/><circle cx="60" cy="45" r="10" fill="#ffffff"/></svg>',
): File {
  return new File([svg], name, { type: "image/svg+xml" });
}

describe("Native SVG geometry editing (crop, rotate, flip)", () => {
  let workspace: ReturnType<typeof createProjectWorkspace>;
  let createdUrls: string[];
  let revokedUrls: string[];

  beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto);
    createdUrls = [];
    revokedUrls = [];
    let counter = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const url = `blob:svg-test-${++counter}`;
      createdUrls.push(url);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
      revokedUrls.push(url);
    });
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, language: "zh" });
    useConverterStore.setState(DEFAULT_STATE);
    imageEditorDraftStore.getState()._resetAllForTests();
    workspace = createProjectWorkspace();
    vi.spyOn(workspaceModule, "getProjectWorkspace").mockReturnValue(workspace);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    imageEditorDraftStore.getState()._resetAllForTests();
  });

  it("transforms SVG natively for 90° CW rotation, flips, and crop with clipPath and non-zero viewBox preserved", () => {
    const source =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 20 100 50"><path d="M10 20 L110 70" fill="#123456"/></svg>';
    const result = transformSvgGeometry(source, {
      rotationDeg: 90,
      flipHorizontal: true,
      flipVertical: false,
      crop: { x: 0.2, y: 0.25, width: 0.5, height: 0.5 },
    });

    // Source 100x50 rotated 90° CW -> geom 50x100; cropped 50% x 50% -> output 25x50
    expect(result.sourceWidth).toBe(100);
    expect(result.sourceHeight).toBe(50);
    expect(result.geomWidth).toBe(50);
    expect(result.geomHeight).toBe(100);
    expect(result.cropX).toBe(10);
    expect(result.cropY).toBe(25);
    expect(result.outputWidth).toBe(25);
    expect(result.outputHeight).toBe(50);

    const parsed = new DOMParser().parseFromString(result.svgText, "image/svg+xml");
    expect(parsed.querySelector("parsererror")).toBeNull();
    const outer = parsed.documentElement;
    expect(outer.getAttribute("viewBox")).toBe("0 0 25 50");
    expect(outer.getAttribute("width")).toBe("25");
    expect(outer.getAttribute("height")).toBe("50");

    const clipRect = parsed.querySelector("clipPath rect");
    expect(clipRect?.getAttribute("width")).toBe("25");
    expect(clipRect?.getAttribute("height")).toBe("50");

    const innerSvg = parsed.querySelector("svg svg");
    expect(innerSvg?.getAttribute("viewBox")).toBe("10 20 100 50");
    expect(innerSvg?.querySelector("path")?.getAttribute("fill")).toBe("#123456");

    const transformGroup = parsed.querySelector("g[transform]");
    expect(transformGroup?.getAttribute("transform")).toContain("translate(-10 -25)");
    expect(transformGroup?.getAttribute("transform")).toContain("translate(50 0) scale(-1 1)");
    expect(transformGroup?.getAttribute("transform")).toContain("translate(50 0) rotate(90)");
  });

  it("rejects pixel-only tone/color edits on SVG files while allowing pure geometry edits", async () => {
    const svgFile = makeSvgFile();
    await expect(
      renderEditedSvgWithMetadata(svgFile, {
        ...createDefaultImageEditAdjustments(),
        brightness: 20,
      }),
    ).rejects.toThrow("SVG vector files must not be silently overwritten with pixel edits");

    const rotated = await renderEditedSvgWithMetadata(svgFile, {
      ...createDefaultImageEditAdjustments(),
      rotationDeg: 270,
      flipVertical: true,
    });
    expect(rotated.file.type).toBe("image/svg+xml");
    expect(rotated.file.name).toBe("badge-edited.svg");
    expect(rotated.outputWidthPx).toBe(50);
    expect(rotated.outputHeightPx).toBe(100);
  });

  it("applies native SVG rotate, flip, and crop through ImageEditorWorkspacePage and supports project undo", async () => {
    const svgFile = makeSvgFile("crest.svg");
    expect(await workspace.importFiles([svgFile])).toBe(true);
    const initialObj = workspace.project.getState().document.objects[0];
    const initialAssetId = initialObj.workingImage.assetId;
    const initialWidthMm = initialObj.transform.widthMm;
    const initialHeightMm = initialObj.transform.heightMm;

    render(<ImageEditorWorkspacePage onBack={vi.fn()} />);

    // Pixel tone controls remain disabled for SVG
    expect(screen.getByTestId("slider-brightness")).toBeDisabled();

    // Switch to Crop & Geometry tab — geometry controls are enabled for SVG
    fireEvent.click(screen.getByTestId("editor-tool-tab-geometry"));
    const rotateCwBtn = screen.getByTestId("rotate-cw-90-btn");
    const flipHBtn = screen.getByTestId("flip-horizontal-btn");
    expect(rotateCwBtn).not.toBeDisabled();
    expect(flipHBtn).not.toBeDisabled();

    fireEvent.click(rotateCwBtn);
    fireEvent.click(flipHBtn);
    fireEvent.click(screen.getByTestId("crop-ratio-1:1"));

    // Local undo/redo & apply are enabled for SVG geometry drafts
    expect(screen.getByTestId("image-editor-undo-btn")).not.toBeDisabled();
    expect(screen.getByTestId("image-editor-apply-btn")).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByTestId("image-editor-apply-btn"));
    });

    await waitFor(() => {
      const updated = workspace.project.getState().document.objects[0];
      expect(updated.workingImage.revision).toBe(1);
    });

    const updatedObj = workspace.project.getState().document.objects[0];
    const updatedSource = workspace.project.getState().document.sources.find(
      s => s.id === updatedObj.sourceId,
    );
    expect(updatedSource?.kind).toBe("svg");
    expect(updatedObj.workingImage.assetId).not.toBe(initialAssetId);

    const updatedFile = workspace.assets.get(updatedObj.workingImage.assetId);
    expect(updatedFile.type).toBe("image/svg+xml");
    const updatedSvgText = await updatedFile.text();
    expect(updatedSvgText).toContain("clipPath");
    expect(updatedSvgText).toContain("rotate(90)");
    expect(updatedSvgText).toContain("scale(-1 1)");

    // Physical dimensions updated: 100x50 rotated 90° -> 50x100, then 1:1 crop -> 50x50 square
    expect(updatedObj.transform.widthMm).toBeCloseTo(updatedObj.transform.heightMm, 2);
    expect(updatedObj.transform.widthMm).toBeCloseTo(initialHeightMm, 2);
    expect(updatedObj.transform.heightMm).toBeLessThan(initialWidthMm);

    // Project undo cleanly restores original unmodified SVG asset & dimensions
    await act(async () => {
      await workspace.undo();
    });
    const undoneObj = workspace.project.getState().document.objects[0];
    expect(undoneObj.workingImage.assetId).toBe(initialAssetId);
    expect(undoneObj.transform.widthMm).toBeCloseTo(initialWidthMm, 2);
    expect(undoneObj.transform.heightMm).toBeCloseTo(initialHeightMm, 2);
  });

  it("keeps ModelingMode.VECTOR on imported SVG even when plate global default is high-fidelity", async () => {
    const { resolveEffectiveObjectParamsForObject } = await import("../project/effectiveObjectParams");
    const { ModelingMode } = await import("../api/types");

    // Set explicit P16 plate global default to high-fidelity (bitmap mode)
    const currentPlate = workspace.project.getState().document.plate;
    workspace.project.getState().execute({
      type: "set-plate",
      plate: {
        ...currentPlate,
        globalObjectDefaults: {
          modeling_mode: ModelingMode.HIGH_FIDELITY,
          quantize_colors: 16,
          quantize_colors_unlocked: false,
          enable_cleanup: true,
          hue_enable: false,
          use_lut_constrained: false,
          auto_dynamic_range: false,
          high_precision_3d_preview: false,
          chroma_gate: 0.1,
          svg_pixels_per_mm: 20,
          svg_hole_compensation_enabled: false,
          svg_hole_max_area_mm2: 0.25,
          svg_hole_max_width_mm: 0.4,
          enable_outline: false,
          outline_width: 1.5,
        },
      },
    });

    expect(await workspace.importFiles([makeSvgFile("vector-kept.svg")])).toBe(true);
    const doc = workspace.project.getState().document;
    const svgObj = doc.objects[0];
    const resolved = resolveEffectiveObjectParamsForObject(svgObj, doc.plate);
    expect(resolved.values.modeling_mode).toBe(ModelingMode.VECTOR);
    expect(resolved.sources.modeling_mode).toBe("override");
  });
});
