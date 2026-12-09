import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColorMode, ModelingMode } from "../api/types";
import { I18nProvider } from "../i18n/context";
import { splitConverterSettings } from "../project/converterSettings";
import { createProject } from "../project/document";
import {
  DEFAULT_INHERITABLE_OBJECT_SETTINGS,
  resolveEffectiveObjectParams,
} from "../project/effectiveObjectParams";
import type { ObjectDocument, ProjectDocument } from "../project/types";
import { getProjectWorkspace } from "../project/workspace";
import { DEFAULT_CONVERTER_RECIPE_PUZZLE, type ConverterRecipe } from "../recipe/types";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import { usePresetStore } from "../stores/presetStore";
import ObjectInspector from "../studio/ObjectInspector";
import StudioWorkspacePage from "../studio/StudioWorkspacePage";

vi.mock("../hooks/useConverterDataInit", () => ({
  useConverterDataInit: () => {},
}));

vi.mock("../hooks/useConverterDropRouting", () => ({
  useConverterDropRouting: () => ({ dropImportIntent: null }),
  ConverterDropIntentBanner: () => null,
}));

vi.mock("../components/sections/BasicSettings", () => ({
  default: () => null,
}));

vi.mock("../studio/ProjectLayoutCanvas", () => ({
  default: () => <div data-testid="mock-layout-canvas" />,
}));

function makeRecipe(): ConverterRecipe {
  return {
    base: {
      lut: { name: "TestLUT", color_mode: ColorMode.FOUR_COLOR_CMYW },
      color_mode: ColorMode.FOUR_COLOR_CMYW,
      modeling_mode: ModelingMode.HIGH_FIDELITY,
      target_width_mm: 50,
      target_height_mm: 40,
      quantize_colors: 48,
      quantize_colors_unlocked: false,
      color_allocation_mode: "detail_hue_priority",
      color_budget: null,
      high_precision_3d_preview: false,
      enable_cleanup: true,
      svg_pixels_per_mm: 10,
      svg_hole_compensation_enabled: false,
      svg_hole_max_area_mm2: 0.5,
      svg_hole_max_width_mm: 0.5,
      hue_enable: false,
      use_lut_constrained: false,
      auto_dynamic_range: false,
      chroma_gate: 15,
    },
    geometry: {
      spacer_thick: 1.2,
      structure_mode: "Single-sided",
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
      enable_outline: false,
      outline_width: 2.0,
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

function makeObject(id: string, name: string, xMm: number, hexChar = "a"): ObjectDocument {
  const sha = hexChar.repeat(64);
  const split = splitConverterSettings(makeRecipe());
  return {
    id,
    sourceId: `src-${id}`,
    name,
    placement: "plate",
    transform: {
      xMm,
      yMm: 60,
      widthMm: 50,
      heightMm: 40,
      rotationDeg: 0,
      lockAspectRatio: true,
    },
    outline: { enabled: false, widthMm: 2.0 },
    workingImage: { assetId: sha, revision: 1 },
    colorEdits: [],
    toolDrafts: {},
    editorCheckpointAssetId: null,
    converterSettings: {
      ...split.object,
      heightmapAssetId: null,
      workshopSource: null,
    },
  };
}

function seedProject(objects: ObjectDocument[], selectedId: string | null): ProjectDocument {
  const split = splitConverterSettings(makeRecipe());
  const doc = createProject("proj-p16-ui", "P16 Dual Scope", {
    widthMm: 256,
    heightMm: 256,
    materialSlots: [],
    recipeLibraryVersion: null,
    zBoundariesUm: [0, 200, 400],
    stackingDirection: "bottom-to-top",
    presets: { device: null, material: null, process: null },
    converterSettings: split.plate,
    globalObjectDefaults: { ...DEFAULT_INHERITABLE_OBJECT_SETTINGS },
  });
  doc.sources = objects.map((obj) => ({
    id: obj.sourceId,
    sha256: obj.workingImage.assetId,
    filename: obj.name,
    mimeType: "image/svg+xml",
    byteLength: 120,
    kind: "svg",
    width: 100,
    height: 80,
  }));
  doc.objects = objects;

  const workspace = getProjectWorkspace();
  workspace.project.getState().replace(doc);
  workspace.project.getState().select(selectedId);
  return doc;
}

describe("P16 R22/A22 right-inspector Global / Object dual scope", () => {
  beforeEach(() => {
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, language: "zh" });
    useConverterStore.setState({
      ...DEFAULT_STATE,
      source_version: "legacy",
      lut_name: "TestLUT",
      lut_names: ["TestLUT"],
      color_mode: ColorMode.FOUR_COLOR_CMYW,
    });
    const workspace = getProjectWorkspace();
    workspace.ui.setState({ busy: false, error: null });
    seedProject([], null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("switches between Global Settings and Object Settings without mutating selection or project document", () => {
    const obj1 = makeObject("obj-1", "First.svg", 60, "a");
    const obj2 = makeObject("obj-2", "Second.svg", 140, "b");
    seedProject([obj1, obj2], "obj-1");

    const workspace = getProjectWorkspace();
    const initialDocSnapshot = workspace.project.getState().document;

    render(
      <I18nProvider>
        <ObjectInspector onObjectContainer={() => {}} />
      </I18nProvider>,
    );

    const globalBtn = screen.getByTestId("inspector-scope-global");
    const objectBtn = screen.getByTestId("inspector-scope-object");

    // Defaults to Object Settings when an object is selected
    expect(objectBtn).toHaveAttribute("aria-pressed", "true");
    expect(globalBtn).toHaveAttribute("aria-pressed", "false");
    expect(workspace.project.getState().selectedObjectId).toBe("obj-1");

    // Switching to Global Settings preserves selectedObjectId and document identity
    fireEvent.click(globalBtn);
    expect(globalBtn).toHaveAttribute("aria-pressed", "true");
    expect(objectBtn).toHaveAttribute("aria-pressed", "false");
    expect(workspace.project.getState().selectedObjectId).toBe("obj-1");
    expect(workspace.project.getState().document).toBe(initialDocSnapshot);

    // Switching back to Object Settings preserves selectedObjectId and document identity
    fireEvent.click(objectBtn);
    expect(objectBtn).toHaveAttribute("aria-pressed", "true");
    expect(workspace.project.getState().selectedObjectId).toBe("obj-1");
    expect(workspace.project.getState().document).toBe(initialDocSnapshot);
  });

  it("keeps Global Settings editable with zero objects and wires viewDisplay onto StudioWorkspacePage", async () => {
    seedProject([], null);
    const workspace = getProjectWorkspace();

    render(
      <I18nProvider>
        <StudioWorkspacePage>
          <div data-testid="mock-preview-child">preview</div>
        </StudioWorkspacePage>
      </I18nProvider>,
    );

    expect(screen.getByTestId("inspector-scope-global")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByTestId("inspector-object-empty-guide")).not.toBeInTheDocument();

    // Global viewport display edits update plate.viewDisplay and StudioWorkspacePage DOM attributes
    const bgInput = screen.getByTestId("global-view-bg-input");
    fireEvent.change(bgInput, { target: { value: "#1e293b" } });
    expect(workspace.project.getState().document.plate.viewDisplay?.backgroundColor).toBe(
      "#1e293b",
    );
    expect(screen.getByTestId("studio-canvas-boundary")).toHaveAttribute(
      "data-view-bg",
      "#1e293b",
    );

    const opacitySlider = screen.getByTestId("global-view-opacity-slider");
    fireEvent.change(opacitySlider, { target: { value: "60" } });
    expect(workspace.project.getState().document.plate.viewDisplay?.opacity).toBe(0.6);
    const previewPanel = screen.getByTestId("studio-preview-view-panel");
    expect(previewPanel).toHaveAttribute("data-view-opacity", "0.6");
    expect(previewPanel.style.opacity).toBe("0.6");

    // Reset background restores null
    fireEvent.click(screen.getByTestId("global-view-bg-reset"));
    expect(workspace.project.getState().document.plate.viewDisplay?.backgroundColor).toBeNull();
    expect(screen.getByTestId("studio-canvas-boundary")).toHaveAttribute("data-view-bg", "");

    // Global Advanced tab shows Coating only and hides object-only feature cards
    fireEvent.click(screen.getByTestId("inspector-tab-advanced"));
    expect(screen.getByTestId("studio-feature-card-coating")).toBeInTheDocument();
    for (const cardId of ["outline", "loop", "magnet", "puzzle", "relief", "cloisonne"]) {
      expect(screen.queryByTestId(`studio-feature-card-${cardId}`)).not.toBeInTheDocument();
    }

    // Global Color tab edits quantize_colors with 0 objects
    fireEvent.click(screen.getByTestId("inspector-tab-color"));
    const quantizeInput = screen.getByTestId("scoped-input-quantize_colors");
    await act(async () => {
      fireEvent.change(quantizeInput, { target: { value: "32" } });
    });
    await waitFor(() => {
      expect(workspace.project.getState().document.plate.globalObjectDefaults?.quantize_colors).toBe(
        32,
      );
    });

    // Global Config tab includes Plate Z Plan
    fireEvent.click(screen.getByTestId("inspector-tab-stack"));
    expect(screen.getByTestId("plate-z-plan-section")).toBeInTheDocument();
  });

  it("hides global-only sections in Object Settings and shows selection guide when no object is selected", () => {
    seedProject([], null);

    const { rerender } = render(
      <I18nProvider>
        <ObjectInspector onObjectContainer={() => {}} />
      </I18nProvider>,
    );

    // Switch to Object Settings with no object selected -> shows selection guide and hides global-only panels
    fireEvent.click(screen.getByTestId("inspector-scope-object"));
    expect(screen.getByTestId("inspector-object-empty-guide")).toBeInTheDocument();
    expect(screen.queryByTestId("global-view-display-section")).not.toBeInTheDocument();
    expect(screen.queryByTestId("studio-feature-card-coating")).not.toBeInTheDocument();
    expect(screen.queryByTestId("plate-z-plan-section")).not.toBeInTheDocument();

    // Now select an object and inspect every tab in Object Settings
    act(() => {
      const obj1 = makeObject("obj-1", "Selected.svg", 60);
      seedProject([obj1], "obj-1");
    });

    rerender(
      <I18nProvider>
        <ObjectInspector onObjectContainer={() => {}} />
      </I18nProvider>,
    );

    expect(screen.queryByTestId("inspector-object-empty-guide")).not.toBeInTheDocument();
    expect(screen.queryByTestId("global-view-display-section")).not.toBeInTheDocument();

    // Advanced tab in Object Settings shows object cards and hides Coating
    fireEvent.click(screen.getByTestId("inspector-tab-advanced"));
    expect(screen.queryByTestId("studio-feature-card-coating")).not.toBeInTheDocument();
    for (const cardId of ["outline", "loop", "magnet", "puzzle", "relief", "cloisonne"]) {
      expect(screen.getByTestId(`studio-feature-card-${cardId}`)).toBeInTheDocument();
    }

    // Config tab in Object Settings hides PlateZPlanSection and shows hint
    fireEvent.click(screen.getByTestId("inspector-tab-stack"));
    expect(screen.queryByTestId("plate-z-plan-section")).not.toBeInTheDocument();
    expect(screen.getByTestId("object-z-plan-hidden-hint")).toBeInTheDocument();
  });

  it("offers a working raster cloisonné control and explains the SVG native restriction", () => {
    seedProject([makeObject("obj-1", "Selected.svg", 60)], "obj-1");
    act(() => useConverterStore.setState({
      modeling_mode: ModelingMode.HIGH_FIDELITY,
      enable_relief: true,
    }));
    render(
      <I18nProvider>
        <ObjectInspector onObjectContainer={() => {}} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByTestId("inspector-tab-advanced"));
    const card = screen.getByTestId("studio-feature-card-cloisonne");
    fireEvent.click(card.querySelector("summary")!);
    const toggle = within(card).getByRole("switch", { name: "启用掐丝珐琅" });
    expect(toggle).toBeEnabled();
    expect(within(card).queryByText(/正在施工/)).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(useConverterStore.getState()).toMatchObject({ enable_cloisonne: true, enable_relief: false });
    expect(within(card).getByText(/单面朝上打印/)).toBeInTheDocument();
    expect(within(card).getByRole("slider", { name: "金属丝宽度" })).toBeEnabled();

    act(() => useConverterStore.setState({ modeling_mode: ModelingMode.VECTOR }));
    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();
    expect(within(card).getByText(/SVG 图稿请先切换到高保真模式/)).toBeInTheDocument();
  });

  it("displays global vs override badges, isolates overrides per object, and restores inheritance", async () => {
    const obj1 = makeObject("obj-1", "First.svg", 60, "a");
    const obj2 = makeObject("obj-2", "Second.svg", 140, "b");
    seedProject([obj1, obj2], "obj-1");
    const workspace = getProjectWorkspace();

    render(
      <I18nProvider>
        <ObjectInspector onObjectContainer={() => {}} />
      </I18nProvider>,
    );

    // Initially all fields show "继承全局" (data-source="global")
    expect(screen.getByTestId("param-source-enable_outline")).toHaveAttribute(
      "data-source",
      "global",
    );
    expect(screen.getByTestId("param-source-enable_outline")).toHaveTextContent("继承全局");
    expect(screen.queryByTestId("object-override-summary")).not.toBeInTheDocument();

    // Override enable_outline on obj-1
    await act(async () => {
      fireEvent.click(screen.getByTestId("scoped-input-enable_outline"));
    });
    await waitFor(() => {
      expect(screen.getByTestId("param-source-enable_outline")).toHaveAttribute(
        "data-source",
        "override",
      );
    });
    expect(screen.getByTestId("param-source-enable_outline")).toHaveTextContent("对象覆盖");
    expect(screen.getByTestId("restore-inherit-enable_outline")).toBeInTheDocument();
    expect(screen.getByTestId("object-override-summary")).toBeInTheDocument();

    // Switch to Color tab and override quantize_colors on obj-1 -> 16
    fireEvent.click(screen.getByTestId("inspector-tab-color"));
    expect(screen.getByTestId("param-source-quantize_colors")).toHaveAttribute(
      "data-source",
      "global",
    );
    await act(async () => {
      fireEvent.change(screen.getByTestId("scoped-input-quantize_colors"), {
        target: { value: "16" },
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("param-source-quantize_colors")).toHaveAttribute(
        "data-source",
        "override",
      );
    });

    // obj-2 remains untouched and inherits global defaults
    let doc = workspace.project.getState().document;
    expect(resolveEffectiveObjectParams(doc, "obj-1").values.quantize_colors).toBe(16);
    expect(resolveEffectiveObjectParams(doc, "obj-2").values.quantize_colors).toBe(48);
    expect(resolveEffectiveObjectParams(doc, "obj-2").values.enable_outline).toBe(false);

    // Switch to Global Settings and change global quantize_colors -> 64
    fireEvent.click(screen.getByTestId("inspector-scope-global"));
    await act(async () => {
      fireEvent.change(screen.getByTestId("scoped-input-quantize_colors"), {
        target: { value: "64" },
      });
    });
    await waitFor(() => {
      expect(
        workspace.project.getState().document.plate.globalObjectDefaults?.quantize_colors,
      ).toBe(64);
    });

    doc = workspace.project.getState().document;
    // obj-1 preserves override 16, obj-2 inherits new global 64
    expect(resolveEffectiveObjectParams(doc, "obj-1").values.quantize_colors).toBe(16);
    expect(resolveEffectiveObjectParams(doc, "obj-2").values.quantize_colors).toBe(64);

    // Switch back to Object Settings and restore single field quantize_colors
    fireEvent.click(screen.getByTestId("inspector-scope-object"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("restore-inherit-quantize_colors"));
    });
    await waitFor(() => {
      expect(screen.getByTestId("param-source-quantize_colors")).toHaveAttribute(
        "data-source",
        "global",
      );
    });
    expect(
      resolveEffectiveObjectParams(workspace.project.getState().document, "obj-1").values
        .quantize_colors,
    ).toBe(64);
    // enable_outline override is still active
    expect(
      resolveEffectiveObjectParams(workspace.project.getState().document, "obj-1").values
        .enable_outline,
    ).toBe(true);

    // Click "恢复全部继承" -> clears remaining overrides immediately
    await act(async () => {
      fireEvent.click(screen.getByTestId("object-restore-all-inheritance-btn"));
    });
    await waitFor(() => {
      expect(screen.queryByTestId("object-override-summary")).not.toBeInTheDocument();
    });
    expect(
      resolveEffectiveObjectParams(workspace.project.getState().document, "obj-1").hasOverrides,
    ).toBe(false);
  });

  it("defaults separate_backing to true in converter store initial state", () => {
    expect(DEFAULT_STATE.separate_backing).toBe(true);
  });

  it("controls structure mode, backing settings, and bulk print width for all objects in Global Settings", async () => {
    const obj1 = makeObject("obj-1", "First.svg", 60, "a");
    const obj2 = makeObject("obj-2", "Second.svg", 140, "b");
    seedProject([obj1, obj2], "obj-1");
    const workspace = getProjectWorkspace();

    render(
      <I18nProvider>
        <ObjectInspector onObjectContainer={() => {}} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByTestId("inspector-scope-global"));
    expect(screen.getByTestId("global-plate-geometry-section")).toBeInTheDocument();

    // Switch structure mode to Single-sided
    await act(async () => {
      fireEvent.click(screen.getByTestId("global-structure-Single-sided"));
    });
    expect(
      workspace.project.getState().document.plate.converterSettings?.geometry.structure_mode,
    ).toBe("Single-sided");
    expect(useConverterStore.getState().structure_mode).toBe("Single-sided");

    // Update backing thickness in Core tab, then switch to Config tab for backing infill density
    await act(async () => {
      fireEvent.change(screen.getByTestId("global-input-spacer_thick"), {
        target: { value: "1.6" },
      });
    });
    expect(
      workspace.project.getState().document.plate.converterSettings?.geometry.spacer_thick,
    ).toBe(1.6);

    // Backing infill density lives in the Config (`配置`) tab under Backing Process, not Core (`基础`)
    expect(
      within(screen.getByTestId("global-plate-geometry-section")).queryByTestId(
        "process-override-input-backing_infill_density",
      ),
    ).toBeNull();

    fireEvent.click(screen.getByTestId("inspector-tab-stack"));
    expect(screen.getByTestId("backing-process-overrides-group")).toBeInTheDocument();
    const backingDensityInput = screen.getByTestId(
      "process-override-input-backing_infill_density",
    ) as HTMLInputElement;
    expect(backingDensityInput.value).toBe("96");

    await act(async () => {
      fireEvent.change(backingDensityInput, {
        target: { value: "50" },
      });
    });
    expect(
      workspace.project.getState().document.plate.converterSettings?.geometry
        .backing_infill_density_percent,
    ).toBe(50);
    expect(usePresetStore.getState().activeProcessOverrides.backing_infill_density).toBe("50%");

    // Switch back to Core tab and apply unified print width 90mm to all objects in one undoable batch
    fireEvent.click(screen.getByTestId("inspector-tab-object"));
    const widthInput = screen.getByTestId("global-input-print_width");
    fireEvent.change(widthInput, { target: { value: "90" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("global-apply-print_width-btn"));
    });
    const resizedObjects = workspace.project.getState().document.objects;
    expect(resizedObjects.every((obj) => obj.transform.widthMm === 90)).toBe(true);
  });
});
