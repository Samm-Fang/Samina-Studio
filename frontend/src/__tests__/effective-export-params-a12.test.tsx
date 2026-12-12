import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColorMode, ModelingMode, StructureMode } from "../api/types";
import { I18nProvider } from "../i18n/context";
import {
  BUILTIN_PROCESS_PRESET_DRAFT_ID,
  BUILTIN_PROCESS_PRESET_PRECISION_ID,
  BUILTIN_PROCESS_PRESET_STANDARD_ID,
  BUILTIN_PROCESS_PRESETS,
  LUMINA_TUNABLE_PROCESS_KEYS,
  resolveEffectiveExportParams,
} from "../project/effectiveExportParams";
import type { ObjectDocument } from "../project/types";
import { getProjectWorkspace } from "../project/workspace";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { SAMINA_PRESETS_STORAGE_KEY, usePresetStore } from "../stores/presetStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import EffectiveParamsTable from "../studio/EffectiveParamsTable";
import ExportPresetsPanel from "../studio/ExportPresetsPanel";
import ObjectInspector from "../studio/ObjectInspector";
import PreExportChecklist from "../studio/PreExportChecklist";

function makePlacedObject(
  id: string,
  xMm: number,
  yMm: number,
  widthMm = 40,
  heightMm = 40,
): ObjectDocument {
  const sha = "a".repeat(64);
  return {
    id,
    sourceId: "src-1",
    name: `Obj-${id}`,
    placement: "plate",
    transform: {
      xMm,
      yMm,
      widthMm,
      heightMm,
      rotationDeg: 0,
      lockAspectRatio: true,
    },
    outline: { enabled: false, widthMm: 0 },
    workingImage: { assetId: sha, revision: 1 },
    colorEdits: [],
    toolDrafts: {},
    editorCheckpointAssetId: null,
  };
}

function resetStores(): void {
  localStorage.removeItem(SAMINA_PRESETS_STORAGE_KEY);
  useSettingsStore.setState({
    ...DEFAULT_SETTINGS,
    language: "en",
    printerModel: "bambu-h2d",
    slicerSoftware: "BambuStudio",
    nozzleSize: "0.4",
    deviceProfileId: "BambuStudio:bbl:bambu-lab-h2d:0.4",
    buildPlateId: "textured-pei",
    custom3mfTemplateId: null,
    materialDeltaE00Tolerance: 0.5,
  });
  usePresetStore.setState({
    activeDevicePresetId: null,
    activeFilamentPresetId: null,
    activeProcessPresetId: BUILTIN_PROCESS_PRESET_STANDARD_ID,
    activeProcessOverrides: {},
    devicePresets: [],
    filamentPresets: [],
    userProcessPresets: [],
    combos: [],
  });
  useConverterStore.setState({
    ...DEFAULT_STATE,
    source_version: "legacy",
    lut_name: "TestLUT",
    lut_names: ["TestLUT"],
    lutListFull: [
      {
        name: "TestLUT",
        path: "TestLUT.npy",
        color_mode: ColorMode.FOUR_COLOR_CMYW,
      },
    ],
    color_mode: ColorMode.FOUR_COLOR_CMYW,
    modeling_mode: ModelingMode.HIGH_FIDELITY,
    layer_height_mm: null,
    enable_relief: false,
    structure_mode: StructureMode.SINGLE_SIDED,
    backing_infill_density_percent: 96,
    contentCommitStatus: "committed",
  });
  const workspace = getProjectWorkspace();
  const doc = workspace.project.getState().document;
  workspace.project.getState().replace({
    ...doc,
    sources: [
      {
        id: "src-1",
        sha256: "a".repeat(64),
        filename: "test.png",
        mimeType: "image/png",
        byteLength: 100,
        kind: "raster",
        width: 100,
        height: 100,
      },
    ],
    objects: [],
    plate: {
      ...doc.plate,
      widthMm: 256,
      heightMm: 256,
      materialSlots: [],
      zBoundariesUm: [],
    },
  });
  workspace.ui.setState({ plateExportStale: false });
}

describe("P10 / A12 Separated Export Presets, Effective Export Params & Pre-Export Checklist", () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("updates EffectiveParamsTable values and source badges identically to resolveEffectiveExportParams when switching built-in presets", () => {
    render(
      <I18nProvider>
        <ExportPresetsPanel />
        <EffectiveParamsTable />
      </I18nProvider>,
    );

    const processSelect = screen.getByTestId("process-preset-select");

    fireEvent.change(processSelect, {
      target: { value: BUILTIN_PROCESS_PRESET_PRECISION_ID },
    });

    const precisionPreset = BUILTIN_PROCESS_PRESETS.find(
      (p) => p.id === BUILTIN_PROCESS_PRESET_PRECISION_ID,
    )!;
    const expectedPrecision = resolveEffectiveExportParams({
      printerId: "bambu-h2d",
      slicerId: "BambuStudio",
      nozzleSize: "0.4",
      processPresetId: precisionPreset.id,
      processPresetName: precisionPreset.nameZh,
      processPresetSettings: precisionPreset.settings,
      userOverrides: {},
      calibratedLayerHeightMm: null,
      plateZBoundariesUm: [],
      enableRelief: false,
      backingInfillDensityPercent: 96,
    });

    const formatExpectedDisplay = (field: { key: string; value: string; unit: string | null }) => {
      if (field.key === "backing_ironing_enabled") {
        return field.value === "1" ? "开启" : "关闭";
      }
      if (field.key === "backing_infill_pattern" && field.value === "line") {
        return "直线";
      }
      return field.unit && !field.value.endsWith(field.unit)
        ? `${field.value} ${field.unit}`
        : field.value;
    };

    expect(expectedPrecision.effective_process_settings.top_shell_thickness).toBe("0");
    expect(expectedPrecision.effective_process_settings.prime_tower_rib_wall).toBe("0");

    for (const field of expectedPrecision.fields) {
      const valueCell = screen.getByTestId(`effective-param-value-${field.key}`);
      const sourceCell = screen.getByTestId(`effective-param-source-${field.key}`);
      expect(valueCell).toHaveTextContent(formatExpectedDisplay(field));
      expect(sourceCell).toHaveAttribute("data-source", field.source);
      expect(sourceCell).toHaveTextContent(field.source_label);
    }

    fireEvent.change(processSelect, {
      target: { value: BUILTIN_PROCESS_PRESET_DRAFT_ID },
    });

    const draftPreset = BUILTIN_PROCESS_PRESETS.find(
      (p) => p.id === BUILTIN_PROCESS_PRESET_DRAFT_ID,
    )!;
    const expectedDraft = resolveEffectiveExportParams({
      printerId: "bambu-h2d",
      slicerId: "BambuStudio",
      nozzleSize: "0.4",
      processPresetId: draftPreset.id,
      processPresetName: draftPreset.nameZh,
      processPresetSettings: draftPreset.settings,
      userOverrides: {},
      calibratedLayerHeightMm: null,
      plateZBoundariesUm: [],
      enableRelief: false,
      backingInfillDensityPercent: 96,
    });

    for (const field of expectedDraft.fields) {
      const valueCell = screen.getByTestId(`effective-param-value-${field.key}`);
      const sourceCell = screen.getByTestId(`effective-param-source-${field.key}`);
      expect(valueCell).toHaveTextContent(formatExpectedDisplay(field));
      expect(sourceCell).toHaveAttribute("data-source", field.source);
      expect(sourceCell).toHaveTextContent(field.source_label);
    }
  });

  it("guards built-in read-only presets, surfaces unsaved prompt on switch, supports Cancel, Save As New, Overwrite, and Delete", () => {
    render(
      <I18nProvider>
        <ExportPresetsPanel />
        <EffectiveParamsTable />
      </I18nProvider>,
    );

    // Built-in preset starts read-only: Overwrite and Delete disabled
    expect(screen.getByTestId("process-preset-readonly-badge")).toBeInTheDocument();
    expect(screen.getByTestId("process-preset-overwrite-btn")).toBeDisabled();
    expect(screen.getByTestId("process-preset-delete-btn")).toBeDisabled();

    // Default merged mode exposes merged 3-in-1 speed & 6-in-1 line width; switching to individual reveals all tunable keys
    expect(screen.getByTestId("process-override-input-merged-inner-infill-speed")).toBeInTheDocument();
    expect(screen.getByTestId("process-override-input-merged-unified-line-width")).toBeInTheDocument();
    expect(screen.getByTestId("process-override-input-outer_wall_line_width")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("speed-config-mode-select"), {
      target: { value: "individual" },
    });
    fireEvent.change(screen.getByTestId("line-width-config-mode-select"), {
      target: { value: "individual" },
    });
    for (const key of LUMINA_TUNABLE_PROCESS_KEYS) {
      expect(screen.getByTestId(`process-override-input-${key}`)).toBeInTheDocument();
    }
    expect(screen.queryByTestId("process-override-input-layer_height")).not.toBeInTheDocument();
    expect(screen.queryByTestId("process-override-input-wall_loops")).not.toBeInTheDocument();
    expect(screen.queryByTestId("process-override-input-skirt_loops")).not.toBeInTheDocument();

    // Fixed baseline details start collapsed when there is no issue/warning on them
    const fixedDetails = screen.getByTestId("effective-params-fixed-baseline-details");
    expect(fixedDetails).not.toHaveAttribute("open");

    // Editing initial_layer_speed & min_bead_width creates user_override without mutating built-in preset
    fireEvent.change(screen.getByTestId("process-override-input-initial_layer_speed"), {
      target: { value: "40" },
    });
    fireEvent.change(screen.getByTestId("process-override-input-min_bead_width"), {
      target: { value: "65" },
    });
    expect(screen.getByTestId("process-preset-unsaved-badge")).toBeInTheDocument();
    expect(screen.getByTestId("effective-param-value-initial_layer_speed")).toHaveTextContent("40 mm/s");
    expect(screen.getByTestId("effective-param-source-initial_layer_speed")).toHaveAttribute(
      "data-source",
      "user_override",
    );
    expect(screen.getByTestId("effective-param-value-min_bead_width")).toHaveTextContent("65%");

    // Attempt to switch preset -> shows unsaved confirmation prompt
    fireEvent.change(screen.getByTestId("process-preset-select"), {
      target: { value: BUILTIN_PROCESS_PRESET_DRAFT_ID },
    });
    const prompt = screen.getByTestId("preset-unsaved-prompt");
    expect(prompt).toBeInTheDocument();

    // Cancel keeps active preset and overrides
    fireEvent.click(screen.getByTestId("preset-unsaved-cancel-btn"));
    expect(screen.queryByTestId("preset-unsaved-prompt")).not.toBeInTheDocument();
    expect(usePresetStore.getState().activeProcessPresetId).toBe(
      BUILTIN_PROCESS_PRESET_STANDARD_ID,
    );
    expect(usePresetStore.getState().activeProcessOverrides.initial_layer_speed).toBe("40");

    // Attempt switch again -> Save As New creates an editable user preset
    fireEvent.change(screen.getByTestId("process-preset-select"), {
      target: { value: BUILTIN_PROCESS_PRESET_DRAFT_ID },
    });
    fireEvent.change(screen.getByTestId("preset-unsaved-save-name-input"), {
      target: { value: "My Custom Fine" },
    });
    fireEvent.click(screen.getByTestId("preset-unsaved-save-as-btn"));

    expect(screen.queryByTestId("preset-unsaved-prompt")).not.toBeInTheDocument();
    expect(screen.queryByTestId("process-preset-readonly-badge")).not.toBeInTheDocument();
    expect(screen.getByTestId("process-preset-overwrite-btn")).toBeEnabled();
    expect(screen.getByTestId("process-preset-delete-btn")).toBeEnabled();
    expect(usePresetStore.getState().userProcessPresets).toHaveLength(1);
    expect(usePresetStore.getState().userProcessPresets[0].settings.initial_layer_speed).toBe("40");

    // Edit user preset and Overwrite it
    fireEvent.change(screen.getByTestId("process-override-input-travel_speed"), {
      target: { value: "180" },
    });
    expect(screen.getByTestId("process-preset-unsaved-badge")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("process-preset-overwrite-btn"));
    expect(screen.queryByTestId("process-preset-unsaved-badge")).not.toBeInTheDocument();
    expect(usePresetStore.getState().userProcessPresets[0].settings.travel_speed).toBe("180");

    // Edit again and test Discard & Switch
    fireEvent.change(screen.getByTestId("process-override-input-outer_wall_speed"), {
      target: { value: "140" },
    });
    fireEvent.change(screen.getByTestId("process-preset-select"), {
      target: { value: BUILTIN_PROCESS_PRESET_PRECISION_ID },
    });
    expect(screen.getByTestId("preset-unsaved-prompt")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("preset-unsaved-discard-btn"));
    expect(usePresetStore.getState().activeProcessPresetId).toBe(
      BUILTIN_PROCESS_PRESET_PRECISION_ID,
    );
    expect(usePresetStore.getState().activeProcessOverrides).toEqual({});
  });

  it("displays project_z_plan lock badge and surfaces blocking conflict when a conflicting layer_height override is entered", () => {
    const workspace = getProjectWorkspace();
    const doc = workspace.project.getState().document;
    workspace.project.getState().replace({
      ...doc,
      plate: {
        ...doc.plate,
        zBoundariesUm: [0, 80, 160, 240],
      },
    });

    render(
      <I18nProvider>
        <ExportPresetsPanel />
        <EffectiveParamsTable />
      </I18nProvider>,
    );

    expect(screen.getByTestId("effective-param-lock-layer_height")).toBeInTheDocument();
    expect(
      screen.getByTestId("effective-param-lock-initial_layer_height"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("effective-param-source-layer_height")).toHaveAttribute(
      "data-source",
      "project_z_plan",
    );
    expect(screen.getByTestId("effective-param-value-layer_height")).toHaveTextContent(
      "0.08 mm",
    );
    expect(
      screen.queryByTestId("effective-params-blocking-issues"),
    ).not.toBeInTheDocument();

    // Enter a conflicting layer_height override programmatically (e.g. legacy imported preset)
    act(() => {
      usePresetStore.getState().setProcessOverride("layer_height", "0.12");
    });

    expect(screen.getByTestId("effective-params-fixed-baseline-details")).toHaveAttribute("open");
    const issuesBanner = screen.getByTestId("effective-params-blocking-issues");
    expect(issuesBanner).toBeInTheDocument();
    expect(
      issuesBanner.querySelector('[data-issue-code="process_layer_height_z_plan_conflict"]'),
    ).not.toBeNull();
    // Locked Z plan still wins the effective value
    expect(screen.getByTestId("effective-param-value-layer_height")).toHaveTextContent(
      "0.08 mm",
    );
    expect(screen.getByTestId("effective-param-source-layer_height")).toHaveAttribute(
      "data-source",
      "project_z_plan",
    );
  });

  it("renders PreExportChecklist pass, warning, and error states for bounds, editor commit, and blocking preset errors", () => {
    const workspace = getProjectWorkspace();
    const doc = workspace.project.getState().document;
    workspace.project.getState().replace({
      ...doc,
      objects: [makePlacedObject("obj-1", 128, 128, 40, 40)],
      plate: {
        ...doc.plate,
        widthMm: 256,
        heightMm: 256,
        zBoundariesUm: [0, 80, 160],
      },
    });

    render(
      <I18nProvider>
        <PreExportChecklist />
      </I18nProvider>,
    );

    expect(screen.getByTestId("pre-export-check-placed-objects")).toHaveAttribute(
      "data-status",
      "pass",
    );
    expect(screen.getByTestId("pre-export-check-plate-bounds")).toHaveAttribute(
      "data-status",
      "pass",
    );
    expect(screen.getByTestId("pre-export-check-material-source")).toHaveAttribute(
      "data-status",
      "pass",
    );
    expect(screen.getByTestId("pre-export-check-z-plan")).toHaveAttribute(
      "data-status",
      "pass",
    );
    expect(screen.getByTestId("pre-export-check-process-preset")).toHaveAttribute(
      "data-status",
      "pass",
    );
    expect(screen.getByTestId("pre-export-check-editor-sync")).toHaveAttribute(
      "data-status",
      "pass",
    );

    // Out-of-bounds object -> plate-bounds error; pending editor commit -> editor-sync error
    act(() => {
      const current = workspace.project.getState().document;
      workspace.project.getState().replace({
        ...current,
        objects: [makePlacedObject("obj-out", 250, 128, 40, 40)],
      });
      useConverterStore.setState({ contentCommitStatus: "pending" });
      usePresetStore.getState().setProcessOverride("layer_height", "0.16");
    });

    expect(screen.getByTestId("pre-export-check-plate-bounds")).toHaveAttribute(
      "data-status",
      "error",
    );
    expect(screen.getByTestId("pre-export-check-editor-sync")).toHaveAttribute(
      "data-status",
      "error",
    );
    expect(screen.getByTestId("pre-export-check-process-preset")).toHaveAttribute(
      "data-status",
      "error",
    );

    // Overlapping inside-plate objects + stale derived cache -> warning states
    act(() => {
      const current = workspace.project.getState().document;
      workspace.project.getState().replace({
        ...current,
        objects: [
          makePlacedObject("obj-a", 100, 100, 40, 40),
          makePlacedObject("obj-b", 110, 100, 40, 40),
        ],
      });
      useConverterStore.setState({ contentCommitStatus: "committed" });
      usePresetStore.getState().clearProcessOverrides();
      workspace.ui.setState({ plateExportStale: true });
    });

    expect(screen.getByTestId("pre-export-check-plate-bounds")).toHaveAttribute(
      "data-status",
      "warning",
    );
    expect(screen.getByTestId("pre-export-check-editor-sync")).toHaveAttribute(
      "data-status",
      "warning",
    );
    expect(screen.getByTestId("pre-export-check-process-preset")).toHaveAttribute(
      "data-status",
      "pass",
    );
  });

  it("saves/applies separated Device, Filament, and Combo presets and integrates cleanly into ObjectInspector Preview tab", () => {
    render(
      <I18nProvider>
        <ObjectInspector onObjectContainer={() => {}} />
      </I18nProvider>,
    );

    // Always-visible Preview button is rendered in the footer even on the initial tab
    expect(screen.getByRole("button", { name: "预览" })).toBeInTheDocument();

    // P16: Advanced tab ("高级设置") in Global scope (no object selected) shows Coating; object-scope feature cards are hidden
    const advancedTab = screen.getByTestId("inspector-tab-advanced");
    expect(advancedTab).toHaveTextContent("高级设置");
    fireEvent.click(advancedTab);
    expect(screen.getByTestId("studio-feature-card-coating")).toBeInTheDocument();
    for (const cardId of ["outline", "loop", "magnet", "puzzle", "relief", "cloisonne"]) {
      expect(screen.queryByTestId(`studio-feature-card-${cardId}`)).not.toBeInTheDocument();
    }
    expect(screen.getByTestId("studio-feature-coating-global-badge")).toHaveTextContent("全盘全局");
    expect(screen.getByTestId("coating-global-plate-badge")).toHaveTextContent("全盘全局");

    // P16: Color tab ("颜色") in Global scope (no object selected) hides object-only 2D Color / Magic Wand button
    fireEvent.click(screen.getByTestId("inspector-tab-color"));
    expect(screen.queryByTestId("inspector-open-color-2d-btn")).not.toBeInTheDocument();

    // P15: Presets, Effective Params, Checklist, and bottom Stack live inside the Config tab (inspector-tab-stack)
    const configTab = screen.getByTestId("inspector-tab-stack");
    expect(configTab).toHaveTextContent("配置");
    fireEvent.click(configTab);

    expect(screen.getByTestId("inspector-presets-details")).toHaveAttribute("open");
    expect(
      screen.getByTestId("inspector-effective-params-details"),
    ).not.toHaveAttribute("open");
    expect(
      screen.getByTestId("inspector-pre-export-checklist-details"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("inspector-stack-bottom-section"),
    ).toBeInTheDocument();

    // Device preset, Filament preset, and Saved Combos are removed from Config tab
    expect(screen.queryByTestId("device-preset-select")).not.toBeInTheDocument();
    expect(screen.queryByTestId("filament-preset-select")).not.toBeInTheDocument();
    expect(screen.queryByTestId("combo-save-btn")).not.toBeInTheDocument();
    expect(screen.getByTestId("process-preset-select")).toBeInTheDocument();

    const checklist = within(screen.getByTestId("pre-export-checklist"));
    expect(
      checklist.getByTestId("pre-export-check-placed-objects"),
    ).toBeInTheDocument();
  });

  it("P15/A21: supports merged/individual speed & line-width switching with Mixed preservation and nozzle*1.125 defaults", () => {
    render(
      <I18nProvider>
        <ExportPresetsPanel />
        <EffectiveParamsTable />
      </I18nProvider>,
    );

    // Default Balanced Recommended preset values & 0.4mm -> 0.45mm line width
    const mergedSpeedInput = screen.getByTestId("process-override-input-merged-inner-infill-speed") as HTMLInputElement;
    expect(mergedSpeedInput.value).toBe("150");
    expect(screen.getByTestId("effective-param-value-top_surface_speed")).toHaveTextContent("120 mm/s");
    expect(screen.getByTestId("effective-param-value-outer_wall_speed")).toHaveTextContent("100 mm/s");
    expect(screen.getByTestId("effective-param-value-travel_speed")).toHaveTextContent("500 mm/s");
    expect(screen.getByTestId("effective-param-value-initial_layer_flow_ratio")).toHaveTextContent("1.1");

    const mergedLwInput = screen.getByTestId("process-override-input-merged-unified-line-width") as HTMLInputElement;
    const outerLwInput = screen.getByTestId("process-override-input-outer_wall_line_width") as HTMLInputElement;
    expect(mergedLwInput.value).toBe("0.45");
    expect(outerLwInput.value).toBe("0.45");

    // Switching to individual speed mode and setting divergent values -> switching back shows Mixed without overwriting
    fireEvent.change(screen.getByTestId("speed-config-mode-select"), {
      target: { value: "individual" },
    });
    fireEvent.change(screen.getByTestId("process-override-input-inner_wall_speed"), {
      target: { value: "130" },
    });
    fireEvent.change(screen.getByTestId("process-override-input-sparse_infill_speed"), {
      target: { value: "170" },
    });
    fireEvent.change(screen.getByTestId("speed-config-mode-select"), {
      target: { value: "merged" },
    });

    const mixedSpeedInput = screen.getByTestId("process-override-input-merged-inner-infill-speed") as HTMLInputElement;
    expect(mixedSpeedInput.value).toBe("");
    expect(mixedSpeedInput.placeholder).toBe("混合值");
    expect(usePresetStore.getState().activeProcessOverrides.inner_wall_speed).toBe("130");
    expect(usePresetStore.getState().activeProcessOverrides.sparse_infill_speed).toBe("170");

    // Typing a new merged value unifies all 3 keys
    fireEvent.change(mixedSpeedInput, { target: { value: "160" } });
    expect(usePresetStore.getState().activeProcessOverrides.inner_wall_speed).toBe("160");
    expect(usePresetStore.getState().activeProcessOverrides.sparse_infill_speed).toBe("160");
    expect(usePresetStore.getState().activeProcessOverrides.internal_solid_infill_speed).toBe("160");

    // Unified 6-in-1 line width edit leaves outer_wall_line_width independent
    fireEvent.change(screen.getByTestId("process-override-input-merged-unified-line-width"), {
      target: { value: "0.48" },
    });
    expect(usePresetStore.getState().activeProcessOverrides.line_width).toBe("0.48");
    expect(usePresetStore.getState().activeProcessOverrides.initial_layer_line_width).toBe("0.48");
    expect(usePresetStore.getState().activeProcessOverrides.inner_wall_line_width).toBe("0.48");
    expect(usePresetStore.getState().activeProcessOverrides.outer_wall_line_width).toBeUndefined();
    expect(screen.getByTestId("effective-param-value-outer_wall_line_width")).toHaveTextContent("0.45 mm");

    // Non-0.4mm nozzles adapt by nozzle * 1.125
    const res02 = resolveEffectiveExportParams({ nozzleSize: "0.2" });
    const res06 = resolveEffectiveExportParams({ nozzleSize: "0.6" });
    expect(res02.effective_process_settings.line_width).toBe("0.23");
    expect(res06.effective_process_settings.line_width).toBe("0.68");
  });

  it("exposes dedicated 3MF Backing Process overrides with 96% default and single-sided face-down ironing gate", () => {
    render(
      <I18nProvider>
        <ExportPresetsPanel />
        <EffectiveParamsTable />
      </I18nProvider>,
    );

    expect(screen.getByTestId("backing-process-overrides-group")).toBeInTheDocument();
    expect(
      (screen.getByTestId("process-override-input-backing_outer_wall_speed") as HTMLInputElement)
        .value,
    ).toBe("200");
    expect(
      (screen.getByTestId("process-override-input-backing_infill_speed") as HTMLInputElement).value,
    ).toBe("300");
    expect(
      (screen.getByTestId("process-override-input-backing_infill_density") as HTMLInputElement)
        .value,
    ).toBe("96");
    const patternSelect = screen.getByTestId(
      "process-override-input-backing_infill_pattern",
    ) as HTMLSelectElement;
    expect(patternSelect.value).toBe("line");
    const allowedOptionValues = Array.from(patternSelect.options).map((o) => o.value);
    expect(allowedOptionValues).toEqual([
      "line",
      "rectilinear",
      "alignedrectilinear",
      "concentric",
      "zig-zag",
      "monotonic",
      "monotonicline",
    ]);
    expect(allowedOptionValues).not.toContain("grid");
    expect(allowedOptionValues).not.toContain("gyroid");
    expect(allowedOptionValues).not.toContain("cubic");
    expect(allowedOptionValues).not.toContain("honeycomb");

    const ironingSwitch = screen.getByTestId("process-override-input-backing_ironing_enabled");
    expect(ironingSwitch).toHaveAttribute("aria-checked", "false");
    expect(ironingSwitch).not.toBeDisabled();
    expect(screen.queryByTestId("backing-ironing-disabled-hint")).not.toBeInTheDocument();

    const ironingDetails = screen.getByTestId("backing-ironing-tuning-details");
    expect(ironingDetails).not.toHaveAttribute("open");
    expect(
      (screen.getByTestId("process-override-input-backing_ironing_speed") as HTMLInputElement)
        .value,
    ).toBe("55");
    expect(
      (screen.getByTestId("process-override-input-backing_ironing_flow") as HTMLInputElement).value,
    ).toBe("21");

    // Toggle ironing ON & edit backing overrides in Single-sided (face-down) mode
    fireEvent.click(ironingSwitch);
    fireEvent.change(screen.getByTestId("process-override-input-backing_outer_wall_speed"), {
      target: { value: "180" },
    });
    fireEvent.change(screen.getByTestId("process-override-input-backing_infill_speed"), {
      target: { value: "260" },
    });
    fireEvent.change(screen.getByTestId("process-override-input-backing_infill_density"), {
      target: { value: "80" },
    });
    fireEvent.change(screen.getByTestId("process-override-input-backing_infill_pattern"), {
      target: { value: "concentric" },
    });
    fireEvent.change(screen.getByTestId("process-override-input-backing_ironing_speed"), {
      target: { value: "60" },
    });
    fireEvent.change(screen.getByTestId("process-override-input-backing_ironing_flow"), {
      target: { value: "24" },
    });

    const overrides = usePresetStore.getState().activeProcessOverrides;
    expect(overrides.backing_outer_wall_speed).toBe("180");
    expect(overrides.backing_infill_speed).toBe("260");
    expect(overrides.backing_infill_density).toBe("80%");
    expect(overrides.backing_infill_pattern).toBe("concentric");
    expect(overrides.backing_ironing_enabled).toBe("1");
    expect(overrides.backing_ironing_speed).toBe("60");
    expect(overrides.backing_ironing_flow).toBe("24%");

    expect(screen.getByTestId("effective-param-value-backing_ironing_enabled")).toHaveTextContent(
      "开启",
    );
    expect(screen.getByTestId("effective-param-value-backing_ironing_speed")).toHaveTextContent(
      "60 mm/s",
    );
    expect(screen.getByTestId("effective-param-value-backing_ironing_flow")).toHaveTextContent(
      "24%",
    );

    // Switching to Single-sided face-up disables ironing switch and shows inline constraint hint
    act(() => {
      useConverterStore.setState({ structure_mode: StructureMode.SINGLE_SIDED_FACE_UP });
    });
    expect(screen.getByTestId("process-override-input-backing_ironing_enabled")).toBeDisabled();
    expect(screen.getByTestId("process-override-input-backing_ironing_enabled")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByTestId("backing-ironing-disabled-hint")).toBeInTheDocument();

    // Switching to Double-sided also keeps ironing disabled
    act(() => {
      useConverterStore.setState({ structure_mode: StructureMode.DOUBLE_SIDED });
    });
    expect(screen.getByTestId("process-override-input-backing_ironing_enabled")).toBeDisabled();
    expect(screen.getByTestId("backing-ironing-disabled-hint")).toBeInTheDocument();
  });
});
