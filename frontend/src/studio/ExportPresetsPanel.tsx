import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { StructureMode } from "../api/types";
import HelpDot from "../components/ui/HelpDot";
import Switch from "../components/ui/Switch";
import { useI18n } from "../i18n/context";
import {
  BUILTIN_PROCESS_PRESETS,
  INNER_AND_INFILL_SPEED_KEYS,
  UNIFIED_LINE_WIDTH_KEYS,
  resolveEffectiveExportParams,
  type ProcessPresetDefinition,
} from "../project/effectiveExportParams";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import { usePresetStore } from "../stores/presetStore";
import { useSettingsStore } from "../stores/settingsStore";

interface OverrideFieldConfig {
  key: string;
  labelKey: string;
  unit?: string;
  kind: "number" | "text" | "select";
  step?: string;
  min?: number;
  max?: number;
  hintKey?: string;
  options?: Array<{ value: string; labelKey: string }>;
}

type GroupConfigMode = "merged" | "individual";

const UNIT_MM_S = "mm/s";
const UNIT_MM = "mm";

const SPEED_ALWAYS_FIELDS: readonly OverrideFieldConfig[] = [
  { key: "initial_layer_speed", labelKey: "export_param_initial_layer_speed", unit: "mm/s", kind: "number", step: "5" },
  { key: "initial_layer_infill_speed", labelKey: "export_param_initial_layer_infill_speed", unit: "mm/s", kind: "number", step: "5" },
  { key: "outer_wall_speed", labelKey: "export_param_outer_wall_speed", unit: "mm/s", kind: "number", step: "10" },
  { key: "top_surface_speed", labelKey: "export_param_top_surface_speed", unit: "mm/s", kind: "number", step: "10" },
  { key: "travel_speed", labelKey: "export_param_travel_speed", unit: "mm/s", kind: "number", step: "10" },
];

const SPEED_INDIVIDUAL_FIELDS: readonly OverrideFieldConfig[] = [
  { key: "inner_wall_speed", labelKey: "export_param_inner_wall_speed", unit: "mm/s", kind: "number", step: "10" },
  { key: "sparse_infill_speed", labelKey: "export_param_sparse_infill_speed", unit: "mm/s", kind: "number", step: "10" },
  { key: "internal_solid_infill_speed", labelKey: "export_param_internal_solid_infill_speed", unit: "mm/s", kind: "number", step: "10" },
];

const LINE_WIDTH_OUTER_FIELD: OverrideFieldConfig = {
  key: "outer_wall_line_width",
  labelKey: "export_param_outer_wall_line_width",
  unit: "mm",
  kind: "number",
  step: "0.01",
};

const LINE_WIDTH_INDIVIDUAL_FIELDS: readonly OverrideFieldConfig[] = [
  { key: "line_width", labelKey: "export_param_line_width", unit: "mm", kind: "number", step: "0.01" },
  { key: "initial_layer_line_width", labelKey: "export_param_initial_layer_line_width", unit: "mm", kind: "number", step: "0.01" },
  { key: "inner_wall_line_width", labelKey: "export_param_inner_wall_line_width", unit: "mm", kind: "number", step: "0.01" },
  { key: "top_surface_line_width", labelKey: "export_param_top_surface_line_width", unit: "mm", kind: "number", step: "0.01" },
  { key: "sparse_infill_line_width", labelKey: "export_param_sparse_infill_line_width", unit: "mm", kind: "number", step: "0.01" },
  { key: "internal_solid_infill_line_width", labelKey: "export_param_internal_solid_infill_line_width", unit: "mm", kind: "number", step: "0.01" },
];

const FLOW_ARACHNE_FIELDS: readonly OverrideFieldConfig[] = [
  { key: "initial_layer_flow_ratio", labelKey: "export_param_initial_layer_flow_ratio", kind: "number", step: "0.01" },
  { key: "top_solid_infill_flow_ratio", labelKey: "export_param_top_solid_infill_flow_ratio", kind: "number", step: "0.005" },
  {
    key: "wall_generator",
    labelKey: "export_param_wall_generator",
    kind: "select",
    options: [
      { value: "arachne", labelKey: "preset_enum_arachne" },
      { value: "classic", labelKey: "preset_enum_classic" },
    ],
  },
  { key: "min_bead_width", labelKey: "export_param_min_bead_width", unit: "%", kind: "text" },
  { key: "min_feature_size", labelKey: "export_param_min_feature_size", unit: "%", kind: "text" },
  {
    key: "elefant_foot_compensation",
    labelKey: "export_param_elefant_foot_compensation",
    unit: "mm",
    kind: "number",
    step: "0.02",
  },
];

const BACKING_SPEED_FIELDS: readonly OverrideFieldConfig[] = [
  {
    key: "backing_outer_wall_speed",
    labelKey: "export_param_backing_outer_wall_speed",
    unit: "mm/s",
    kind: "number",
    step: "10",
    min: 5,
    max: 600,
  },
  {
    key: "backing_infill_speed",
    labelKey: "export_param_backing_infill_speed",
    unit: "mm/s",
    kind: "number",
    step: "10",
    min: 5,
    max: 600,
    hintKey: "export_param_backing_infill_speed_hint",
  },
];

/** Patterns that support up to 100% sparse infill density in Bambu/Orca slicers. */
const BACKING_PATTERN_OPTIONS: ReadonlyArray<{ value: string; labelKey: string }> = [
  { value: "line", labelKey: "preset_enum_line" },
  { value: "rectilinear", labelKey: "preset_enum_rectilinear" },
  { value: "alignedrectilinear", labelKey: "preset_enum_alignedrectilinear" },
  { value: "concentric", labelKey: "preset_enum_concentric" },
  { value: "zig-zag", labelKey: "preset_enum_zigzag" },
  { value: "monotonic", labelKey: "preset_enum_monotonic" },
  { value: "monotonicline", labelKey: "preset_enum_monotonicline" },
];

function resolveLocalizedPresetName(
  preset: ProcessPresetDefinition,
  lang: "zh" | "en",
): string {
  return lang === "en"
    ? (preset.nameEn ?? preset.name)
    : (preset.nameZh ?? preset.name);
}

function stripPercentSuffix(value: string): string {
  return value.trim().replace(/%$/, "").trim();
}

export default function ExportPresetsPanel() {
  const { t, lang } = useI18n();
  const workspace = getProjectWorkspace();
  const plateZBoundariesUm = useStore(
    workspace.project,
    (s) => s.document.plate.zBoundariesUm,
  );

  // Device settings (used by effective export parameter resolver)
  const printerModel = useSettingsStore((s) => s.printerModel);
  const slicerSoftware = useSettingsStore((s) => s.slicerSoftware);
  const nozzleSize = useSettingsStore((s) => s.nozzleSize);

  // Converter state
  const sourceVersion = useConverterStore((s) => s.source_version);
  const materialLayerHeightMm = useConverterStore((s) => s.materialLayerHeightMm);
  const layerHeightMm = useConverterStore((s) => s.layer_height_mm);
  const selectedLutLayerHeightMm = useConverterStore(
    (s) => s.selectedLutInfo?.layer_height_mm ?? null,
  );
  const enableRelief = useConverterStore((s) => s.enable_relief);
  const modelSurfaceEnabled = useConverterStore((s) => s.modelSurfaceEnabled);
  const structureMode = useConverterStore((s) => s.structure_mode);
  const backingInfillDensityPercent = useConverterStore(
    (s) => s.backing_infill_density_percent,
  );

  const ironingAllowed = structureMode === StructureMode.SINGLE_SIDED;
  const backingInfillDisabled = modelSurfaceEnabled || enableRelief;

  // Process preset store state
  const activeProcessPresetId = usePresetStore((s) => s.activeProcessPresetId);
  const activeProcessOverrides = usePresetStore(
    (s) => s.activeProcessOverrides,
  );
  const userProcessPresets = usePresetStore((s) => s.userProcessPresets);

  const selectProcessPreset = usePresetStore((s) => s.selectProcessPreset);
  const setProcessOverride = usePresetStore((s) => s.setProcessOverride);
  const clearProcessOverrides = usePresetStore((s) => s.clearProcessOverrides);
  const saveProcessPresetAs = usePresetStore((s) => s.saveProcessPresetAs);
  const overwriteUserProcessPreset = usePresetStore(
    (s) => s.overwriteUserProcessPreset,
  );
  const deleteUserProcessPreset = usePresetStore(
    (s) => s.deleteUserProcessPreset,
  );

  const allProcessPresets = useMemo(
    () => [...BUILTIN_PROCESS_PRESETS, ...userProcessPresets],
    [userProcessPresets],
  );
  const activeProcessPreset = useMemo(
    () =>
      allProcessPresets.find((p) => p.id === activeProcessPresetId) ??
      BUILTIN_PROCESS_PRESETS[0],
    [activeProcessPresetId, allProcessPresets],
  );
  const hasUnsaved = Object.keys(activeProcessOverrides).length > 0;

  const calibratedLayerHeightMm =
    sourceVersion === "material"
      ? materialLayerHeightMm > 0
        ? materialLayerHeightMm
        : null
      : layerHeightMm ?? selectedLutLayerHeightMm;

  const resolved = useMemo(
    () =>
      resolveEffectiveExportParams({
        printerId: printerModel,
        slicerId: slicerSoftware,
        nozzleSize,
        processPresetId: activeProcessPreset.id,
        processPresetName: resolveLocalizedPresetName(activeProcessPreset, lang),
        processPresetSettings: activeProcessPreset.settings,
        userOverrides: activeProcessOverrides,
        calibratedLayerHeightMm,
        plateZBoundariesUm,
        enableRelief,
        backingInfillDensityPercent,
      }),
    [
      activeProcessOverrides,
      activeProcessPreset,
      backingInfillDensityPercent,
      calibratedLayerHeightMm,
      enableRelief,
      lang,
      nozzleSize,
      plateZBoundariesUm,
      printerModel,
      slicerSoftware,
    ],
  );

  // Local UI draft states
  const [processSaveAsName, setProcessSaveAsName] = useState("");
  const [processError, setProcessError] = useState<string | null>(null);
  const [pendingSwitchPresetId, setPendingSwitchPresetId] = useState<string | null>(null);
  const [unsavedSaveName, setUnsavedSaveName] = useState("");
  const [speedConfigMode, setSpeedConfigMode] =
    useState<GroupConfigMode>("merged");
  const [lineWidthConfigMode, setLineWidthConfigMode] =
    useState<GroupConfigMode>("merged");

  const translateStoreError = (code: string): string => {
    if (code === "duplicate_name") return t("preset_error_duplicate_name");
    if (code === "readonly_or_missing") return t("preset_error_readonly");
    return t("preset_error_invalid_name");
  };

  const syncBackingInfillFromPreset = (presetId: string) => {
    if (backingInfillDisabled) return;
    const target = allProcessPresets.find((p) => p.id === presetId);
    const rawDensity = target?.settings.backing_infill_density ?? "96%";
    const parsed = Number.parseInt(stripPercentSuffix(rawDensity), 10);
    const nextPct = Number.isFinite(parsed)
      ? Math.max(5, Math.min(100, parsed))
      : 96;
    void workspace.updateGlobalPlateGeometry({
      backing_infill_density_percent: nextPct,
    });
  };

  const handleSelectProcessPreset = (nextId: string) => {
    setProcessError(null);
    if (nextId === activeProcessPreset.id) return;
    if (hasUnsaved) {
      setPendingSwitchPresetId(nextId);
      setUnsavedSaveName(
        `${resolveLocalizedPresetName(activeProcessPreset, lang)} Copy`,
      );
      return;
    }
    selectProcessPreset(nextId);
    syncBackingInfillFromPreset(nextId);
  };

  const inputCls =
    "min-w-0 flex-1 rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2.5 py-1 text-xs text-[var(--md-on-surface)] outline-none transition-colors focus:border-[var(--md-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]";
  const overrideInputCls =
    "min-w-0 w-full rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2 py-1 text-[11px] tabular-nums text-[var(--md-on-surface)] outline-none transition-colors focus:border-[var(--md-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50";
  const btnCls =
    "rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2.5 py-1 text-[11px] font-medium text-[var(--md-on-surface)] transition-colors hover:bg-[var(--md-surface-container)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45";
  const overrideTagCls =
    "shrink-0 rounded-full border border-[var(--md-pink-accent)]/50 bg-[var(--md-primary-container)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--md-on-primary-container)]";

  return (
    <div
      data-testid="export-presets-panel"
      className="flex flex-col text-xs text-[var(--md-on-surface)]"
    >
      {/* Process Preset & 3MF Process Overrides */}
      <section className="studio-scoped-section">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="font-semibold text-[var(--studio-text)]">
            {t("preset_process_title")}
          </span>
          <div className="flex items-center gap-1">
            {activeProcessPreset.readonly && (
              <span
                data-testid="process-preset-readonly-badge"
                className="rounded-full border border-[var(--md-outline-variant)] bg-[var(--md-surface-container)] px-2 py-0.5 text-[10px] font-medium text-[var(--md-on-surface-variant)]"
              >
                {t("preset_readonly_badge")}
              </span>
            )}
            {hasUnsaved && (
              <span
                data-testid="process-preset-unsaved-badge"
                className="md3-badge-in rounded-full border border-[var(--warning-text)] bg-[var(--warning-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--warning-text)]"
              >
                {t("preset_unsaved_badge")}
              </span>
            )}
          </div>
        </div>

        <select
          aria-label={t("preset_select_process_aria")}
          data-testid="process-preset-select"
          value={activeProcessPreset.id}
          onChange={(event) => handleSelectProcessPreset(event.target.value)}
          className={inputCls}
        >
          {allProcessPresets.map((preset) => {
            const label = resolveLocalizedPresetName(preset, lang);
            return (
              <option key={preset.id} value={preset.id}>
                {preset.readonly
                  ? `${label} (${t("preset_readonly_badge")})`
                  : label}
              </option>
            );
          })}
        </select>

        {pendingSwitchPresetId && (
          <div
            data-testid="preset-unsaved-prompt"
            role="alertdialog"
            className="md3-reveal flex flex-col gap-1.5 rounded-xl border border-[var(--warning-text)] bg-[var(--warning-soft)] p-2.5"
          >
            <div className="text-[11px] font-semibold text-[var(--md-on-surface)]">
              {t("preset_unsaved_prompt_title")}
            </div>
            <div className="text-[11px] text-[var(--md-on-surface-variant)]">
              {t("preset_unsaved_prompt_desc")}
            </div>
            <input
              type="text"
              data-testid="preset-unsaved-save-name-input"
              value={unsavedSaveName}
              placeholder={t("preset_name_placeholder")}
              onChange={(event) => {
                setUnsavedSaveName(event.target.value);
                setProcessError(null);
              }}
              className={inputCls}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="preset-unsaved-save-as-btn"
                onClick={() => {
                  const res = saveProcessPresetAs(unsavedSaveName);
                  if ("error" in res) {
                    setProcessError(translateStoreError(res.error));
                  } else {
                    setPendingSwitchPresetId(null);
                    setProcessError(null);
                  }
                }}
                className={btnCls}
              >
                {t("preset_unsaved_save_as_btn")}
              </button>
              <button
                type="button"
                data-testid="preset-unsaved-discard-btn"
                onClick={() => {
                  const nextId = pendingSwitchPresetId;
                  setPendingSwitchPresetId(null);
                  setProcessError(null);
                  selectProcessPreset(nextId);
                  syncBackingInfillFromPreset(nextId);
                }}
                className={btnCls}
              >
                {t("preset_unsaved_discard_btn")}
              </button>
              <button
                type="button"
                data-testid="preset-unsaved-cancel-btn"
                onClick={() => {
                  setPendingSwitchPresetId(null);
                  setProcessError(null);
                }}
                className={btnCls}
              >
                {t("preset_unsaved_cancel_btn")}
              </button>
            </div>
          </div>
        )}

        {/* Key 3MF Override Editors */}
        {(() => {
          const resolveFieldVal = (key: string): string =>
            activeProcessOverrides[key] ??
            resolved.effective_process_settings[key] ??
            activeProcessPreset.settings[key] ??
            "";

          const isFieldOverridden = (key: string): boolean =>
            Object.prototype.hasOwnProperty.call(activeProcessOverrides, key);

          const resolveMergedGroup = (keys: readonly string[]) => {
            const vals = keys.map((k) => resolveFieldVal(k));
            const first = vals[0] ?? "";
            const mixed = vals.some((v) => v !== first);
            const overridden = keys.some((k) => isFieldOverridden(k));
            return { mixed, value: mixed ? "" : first, overridden };
          };

          const renderOverrideField = (field: OverrideFieldConfig) => {
            const val = resolveFieldVal(field.key);
            const overridden = isFieldOverridden(field.key);
            const labelText = t(field.labelKey);
            return (
              <label
                key={field.key}
                className="flex min-w-0 flex-col gap-0.5 text-[11px]"
              >
                <span className="flex items-center justify-between gap-1 text-[var(--md-on-surface-variant)]">
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="truncate">{labelText}</span>
                    {field.hintKey && (
                      <HelpDot
                        title={labelText}
                        description={t(field.hintKey)}
                      />
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {field.unit && (
                      <span className="font-mono text-[9.5px] opacity-75">
                        {field.unit}
                      </span>
                    )}
                    {overridden && (
                      <span className={overrideTagCls}>
                        {t("preset_override_active_tag")}
                      </span>
                    )}
                  </span>
                </span>
                {field.kind === "select" && field.options ? (
                  <select
                    data-testid={`process-override-input-${field.key}`}
                    value={val}
                    onChange={(event) =>
                      setProcessOverride(field.key, event.target.value)
                    }
                    className={overrideInputCls}
                  >
                    {field.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {t(opt.labelKey)}
                      </option>
                    ))}
                  </select>
                ) : field.kind === "text" ? (
                  <input
                    type="text"
                    inputMode="decimal"
                    data-testid={`process-override-input-${field.key}`}
                    value={val}
                    onChange={(event) =>
                      setProcessOverride(field.key, event.target.value)
                    }
                    className={overrideInputCls}
                  />
                ) : (
                  <input
                    type="number"
                    step={field.step ?? "1"}
                    min={field.min}
                    max={field.max}
                    data-testid={`process-override-input-${field.key}`}
                    value={val}
                    onChange={(event) =>
                      setProcessOverride(field.key, event.target.value)
                    }
                    className={overrideInputCls}
                  />
                )}
              </label>
            );
          };

          const mergedSpeed = resolveMergedGroup(INNER_AND_INFILL_SPEED_KEYS);
          const mergedLineWidth = resolveMergedGroup(UNIFIED_LINE_WIDTH_KEYS);

          const rawBackingDensity = backingInfillDisabled
            ? "100"
            : stripPercentSuffix(resolveFieldVal("backing_infill_density") || "96%");
          const backingPattern = resolveFieldVal("backing_infill_pattern") || "line";
          const backingIroningEnabled = resolveFieldVal("backing_ironing_enabled") === "1";
          const backingIroningSpeed = resolveFieldVal("backing_ironing_speed") || "55";
          const rawBackingIroningFlow = stripPercentSuffix(
            resolveFieldVal("backing_ironing_flow") || "21%",
          );

          return (
            <div className="flex flex-col gap-2 pt-0.5">
              <div className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                {t("preset_overrides_heading")}
              </div>

              {/* Speed Group */}
              <div className="studio-config-well">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--md-on-surface)]">
                    {t("preset_speed_group_title")}
                  </span>
                  <select
                    aria-label={t("preset_speed_group_title")}
                    data-testid="speed-config-mode-select"
                    value={speedConfigMode}
                    onChange={(event) =>
                      setSpeedConfigMode(event.target.value as GroupConfigMode)
                    }
                    className="rounded-md border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-1.5 py-0.5 text-[10px] text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
                  >
                    <option value="merged">{t("preset_config_mode_merged")}</option>
                    <option value="individual">{t("preset_config_mode_individual")}</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {SPEED_ALWAYS_FIELDS.map(renderOverrideField)}
                  {speedConfigMode === "merged" ? (
                    <label className="flex min-w-0 flex-col gap-0.5 text-[11px]">
                      <span className="flex items-center justify-between gap-1 text-[var(--md-on-surface-variant)]">
                        <span className="truncate">
                          {t("preset_merged_inner_infill_speed")}
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          <span className="font-mono text-[9.5px] opacity-75">{UNIT_MM_S}</span>
                          {mergedSpeed.overridden && (
                            <span className={overrideTagCls}>
                              {t("preset_override_active_tag")}
                            </span>
                          )}
                        </span>
                      </span>
                      <input
                        type="number"
                        step="10"
                        data-testid="process-override-input-merged-inner-infill-speed"
                        value={mergedSpeed.value}
                        placeholder={
                          mergedSpeed.mixed
                            ? t("preset_mixed_value_placeholder")
                            : undefined
                        }
                        onChange={(event) => {
                          const next = event.target.value;
                          if (!next.trim()) return;
                          for (const key of INNER_AND_INFILL_SPEED_KEYS) {
                            setProcessOverride(key, next);
                          }
                        }}
                        className={overrideInputCls}
                      />
                    </label>
                  ) : (
                    SPEED_INDIVIDUAL_FIELDS.map(renderOverrideField)
                  )}
                </div>
              </div>

              {/* Line Width Group */}
              <div className="studio-config-well">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--md-on-surface)]">
                    {t("preset_line_width_group_title")}
                  </span>
                  <select
                    aria-label={t("preset_line_width_group_title")}
                    data-testid="line-width-config-mode-select"
                    value={lineWidthConfigMode}
                    onChange={(event) =>
                      setLineWidthConfigMode(event.target.value as GroupConfigMode)
                    }
                    className="rounded-md border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-1.5 py-0.5 text-[10px] text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
                  >
                    <option value="merged">{t("preset_config_mode_merged")}</option>
                    <option value="individual">{t("preset_config_mode_individual")}</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {lineWidthConfigMode === "merged" ? (
                    <label className="flex min-w-0 flex-col gap-0.5 text-[11px]">
                      <span className="flex items-center justify-between gap-1 text-[var(--md-on-surface-variant)]">
                        <span className="truncate">
                          {t("preset_merged_unified_line_width")}
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          <span className="font-mono text-[9.5px] opacity-75">{UNIT_MM}</span>
                          {mergedLineWidth.overridden && (
                            <span className={overrideTagCls}>
                              {t("preset_override_active_tag")}
                            </span>
                          )}
                        </span>
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        data-testid="process-override-input-merged-unified-line-width"
                        value={mergedLineWidth.value}
                        placeholder={
                          mergedLineWidth.mixed
                            ? t("preset_mixed_value_placeholder")
                            : undefined
                        }
                        onChange={(event) => {
                          const next = event.target.value;
                          if (!next.trim()) return;
                          for (const key of UNIFIED_LINE_WIDTH_KEYS) {
                            setProcessOverride(key, next);
                          }
                        }}
                        className={overrideInputCls}
                      />
                    </label>
                  ) : (
                    LINE_WIDTH_INDIVIDUAL_FIELDS.map(renderOverrideField)
                  )}
                  {renderOverrideField(LINE_WIDTH_OUTER_FIELD)}
                </div>
              </div>

              {/* Flow & Arachne Group */}
              <div className="studio-config-well">
                <span className="text-[11px] font-semibold text-[var(--md-on-surface)]">
                  {t("preset_flow_arachne_group_title")}
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {FLOW_ARACHNE_FIELDS.map(renderOverrideField)}
                </div>
              </div>

              {/* Backing Process Group (3MF Backing Height-Range Modifier) */}
              <div
                data-testid="backing-process-overrides-group"
                className="studio-config-well"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-[var(--md-on-surface)]">
                    <span>{t("preset_backing_group_title")}</span>
                    <HelpDot
                      title={t("preset_backing_group_title")}
                      description={t("preset_backing_group_hint")}
                    />
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  {BACKING_SPEED_FIELDS.map(renderOverrideField)}

                  {/* Backing Infill Density (default 96%) */}
                  <label className="flex min-w-0 flex-col gap-0.5 text-[11px]">
                    <span className="flex items-center justify-between gap-1 text-[var(--md-on-surface-variant)]">
                      <span className="truncate">
                        {t("export_param_backing_infill_density")}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        <span className="font-mono text-[9.5px] opacity-75">%</span>
                        {!backingInfillDisabled &&
                          isFieldOverridden("backing_infill_density") && (
                            <span className={overrideTagCls}>
                              {t("preset_override_active_tag")}
                            </span>
                          )}
                      </span>
                    </span>
                    <input
                      type="number"
                      min={5}
                      max={100}
                      step={5}
                      disabled={backingInfillDisabled}
                      data-testid="process-override-input-backing_infill_density"
                      value={rawBackingDensity}
                      onChange={(event) => {
                        const raw = event.target.value.trim();
                        if (!raw) return;
                        const num = Number(raw);
                        if (!Number.isFinite(num)) return;
                        const clamped = Math.max(5, Math.min(100, Math.round(num)));
                        setProcessOverride("backing_infill_density", `${clamped}%`);
                        void workspace.updateGlobalPlateGeometry({
                          backing_infill_density_percent: clamped,
                        });
                      }}
                      className={overrideInputCls}
                    />
                  </label>

                  {/* Backing Infill Pattern (100%-capable patterns only, default line) */}
                  <label className="flex min-w-0 flex-col gap-0.5 text-[11px]">
                    <span className="flex items-center justify-between gap-1 text-[var(--md-on-surface-variant)]">
                      <span className="truncate">
                        {t("export_param_backing_infill_pattern")}
                      </span>
                      {isFieldOverridden("backing_infill_pattern") && (
                        <span className={overrideTagCls}>
                          {t("preset_override_active_tag")}
                        </span>
                      )}
                    </span>
                    <select
                      data-testid="process-override-input-backing_infill_pattern"
                      value={backingPattern}
                      onChange={(event) =>
                        setProcessOverride(
                          "backing_infill_pattern",
                          event.target.value,
                        )
                      }
                      className={overrideInputCls}
                    >
                      {BACKING_PATTERN_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {t(opt.labelKey)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {backingInfillDisabled && (
                  <p
                    data-testid="backing-infill-disabled-hint"
                    className="text-[10.5px] leading-snug text-[var(--md-on-surface-variant)]"
                  >
                    {t(
                      modelSurfaceEnabled
                        ? "basic_backing_infill_disabled_model_surface"
                        : "basic_backing_infill_disabled_relief",
                    )}
                  </p>
                )}

                {/* Backing Ironing Toggle (Single-sided face-down only) */}
                <div
                  data-testid="backing-ironing-row"
                  className="flex flex-col gap-1 border-t border-[var(--studio-line)]/80 pt-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-[var(--md-on-surface)]">
                      <span className="truncate">
                        {t("export_param_backing_ironing_enabled")}
                      </span>
                      {ironingAllowed &&
                        isFieldOverridden("backing_ironing_enabled") && (
                          <span className={overrideTagCls}>
                            {t("preset_override_active_tag")}
                          </span>
                        )}
                    </span>
                    <Switch
                      testId="process-override-input-backing_ironing_enabled"
                      ariaLabel={t("export_param_backing_ironing_enabled")}
                      checked={ironingAllowed && backingIroningEnabled}
                      disabled={!ironingAllowed}
                      onChange={(checked) =>
                        setProcessOverride(
                          "backing_ironing_enabled",
                          checked ? "1" : "0",
                        )
                      }
                    />
                  </div>
                  {!ironingAllowed && (
                    <p
                      data-testid="backing-ironing-disabled-hint"
                      className="text-[10.5px] leading-snug text-[var(--md-on-surface-variant)]"
                    >
                      {t("preset_backing_ironing_only_single_down_hint")}
                    </p>
                  )}

                  {/* Default-collapsed Ironing Tuning Disclosure */}
                  <details
                    data-testid="backing-ironing-tuning-details"
                    className="studio-config-subdisclosure"
                  >
                    <summary>
                      <span className="flex items-center gap-1.5">
                        <svg
                          className="studio-feature-chevron"
                          viewBox="0 0 16 16"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M6 3.75L10.25 8L6 12.25"
                            stroke="currentColor"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                        <span>{t("preset_backing_ironing_tuning_summary")}</span>
                      </span>
                      <span className="font-mono text-[10px] tabular-nums text-[var(--md-on-surface-variant)]">
                        {`${backingIroningSpeed} mm/s · ${rawBackingIroningFlow}%`}
                      </span>
                    </summary>
                    <div className="studio-config-subdisclosure-body grid grid-cols-2 gap-1.5">
                      <label className="flex min-w-0 flex-col gap-0.5 text-[11px]">
                        <span className="flex items-center justify-between gap-1 text-[var(--md-on-surface-variant)]">
                          <span className="truncate">
                            {t("export_param_backing_ironing_speed")}
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            <span className="font-mono text-[9.5px] opacity-75">
                              {UNIT_MM_S}
                            </span>
                            {isFieldOverridden("backing_ironing_speed") && (
                              <span className={overrideTagCls}>
                                {t("preset_override_active_tag")}
                              </span>
                            )}
                          </span>
                        </span>
                        <input
                          type="number"
                          min={5}
                          max={300}
                          step={5}
                          disabled={!ironingAllowed}
                          data-testid="process-override-input-backing_ironing_speed"
                          value={backingIroningSpeed}
                          onChange={(event) => {
                            const next = event.target.value.trim();
                            if (!next) return;
                            setProcessOverride("backing_ironing_speed", next);
                          }}
                          className={overrideInputCls}
                        />
                      </label>

                      <label className="flex min-w-0 flex-col gap-0.5 text-[11px]">
                        <span className="flex items-center justify-between gap-1 text-[var(--md-on-surface-variant)]">
                          <span className="truncate">
                            {t("export_param_backing_ironing_flow")}
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            <span className="font-mono text-[9.5px] opacity-75">
                              %
                            </span>
                            {isFieldOverridden("backing_ironing_flow") && (
                              <span className={overrideTagCls}>
                                {t("preset_override_active_tag")}
                              </span>
                            )}
                          </span>
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          disabled={!ironingAllowed}
                          data-testid="process-override-input-backing_ironing_flow"
                          value={rawBackingIroningFlow}
                          onChange={(event) => {
                            const next = event.target.value.trim();
                            if (!next) return;
                            setProcessOverride("backing_ironing_flow", `${next}%`);
                          }}
                          className={overrideInputCls}
                        />
                      </label>
                    </div>
                  </details>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Save As / Overwrite / Reset / Delete actions */}
        <div className="flex items-center gap-1.5 pt-1">
          <input
            type="text"
            data-testid="process-preset-save-as-input"
            value={processSaveAsName}
            placeholder={t("preset_name_placeholder")}
            onChange={(event) => {
              setProcessSaveAsName(event.target.value);
              setProcessError(null);
            }}
            className={inputCls}
          />
          <button
            type="button"
            data-testid="process-preset-save-as-btn"
            onClick={() => {
              const res = saveProcessPresetAs(processSaveAsName);
              if ("error" in res) {
                setProcessError(translateStoreError(res.error));
              } else {
                setProcessSaveAsName("");
                setProcessError(null);
              }
            }}
            className={btnCls}
          >
            {t("preset_save_as_btn")}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="process-preset-overwrite-btn"
            disabled={activeProcessPreset.readonly}
            onClick={() => {
              const res = overwriteUserProcessPreset(activeProcessPreset.id);
              if ("error" in res) {
                setProcessError(translateStoreError(res.error));
              } else {
                setProcessError(null);
              }
            }}
            className={btnCls}
          >
            {t("preset_overwrite_btn")}
          </button>
          <button
            type="button"
            data-testid="process-preset-reset-btn"
            disabled={!hasUnsaved}
            onClick={() => {
              clearProcessOverrides();
              syncBackingInfillFromPreset(activeProcessPreset.id);
              setProcessError(null);
            }}
            className={btnCls}
          >
            {t("preset_reset_overrides_btn")}
          </button>
          <button
            type="button"
            data-testid="process-preset-delete-btn"
            disabled={activeProcessPreset.readonly}
            onClick={() => {
              const res = deleteUserProcessPreset(activeProcessPreset.id);
              if ("error" in res) {
                setProcessError(translateStoreError(res.error));
              } else {
                setProcessError(null);
              }
            }}
            className={btnCls}
          >
            {t("preset_delete_btn")}
          </button>
        </div>
        {processError && (
          <p role="alert" className="text-[11px] text-[var(--error-text)]">
            {processError}
          </p>
        )}
      </section>
    </div>
  );
}
