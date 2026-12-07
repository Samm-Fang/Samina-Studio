import { useMemo, useState } from "react";
import { useStore } from "zustand";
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
import {
  usePresetStore,
  type DevicePreset,
  type FilamentPreset,
} from "../stores/presetStore";
import { useSettingsStore } from "../stores/settingsStore";

type PendingSwitchAction =
  | { kind: "process"; presetId: string }
  | { kind: "combo"; comboId: string };

interface OverrideFieldConfig {
  key: string;
  labelKey: string;
  unit?: string;
  kind: "number" | "text" | "select";
  step?: string;
  options?: Array<{ value: string; labelKey: string }>;
}

type GroupConfigMode = "merged" | "individual";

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

function applyDevicePresetToSettings(preset: DevicePreset): void {
  const s = useSettingsStore.getState();
  s.setPrinterModel(preset.printerModel);
  s.setSlicerSoftware(preset.slicerSoftware);
  s.setNozzleSize(preset.nozzleSize);
  s.setDeviceProfileId(preset.deviceProfileId);
  s.setBuildPlateForMachine(
    preset.deviceProfileId || preset.printerModel,
    preset.buildPlateId,
  );
  s.setCustom3mfTemplateId(preset.custom3mfTemplateId);
}

function applyFilamentPresetToConverter(preset: FilamentPreset): void {
  const c = useConverterStore.getState();
  c.setSourceVersion(preset.sourceVersion);
  if (preset.sourceVersion === "material") {
    c.setSelectedMaterialDirNames([...preset.selectedMaterialDirNames]);
    c.setMaterialBackingMaterialDirName(preset.materialBackingMaterialDirName);
  } else if (preset.sourceVersion === "legacy") {
    c.setLegacyLutNames([...preset.lutNames]);
  } else if (preset.sourceVersion === "native") {
    c.setNativeBrandKey(preset.selectedNativeBrandKey);
    c.setNativeDbNames([...preset.selectedNativeDbNames]);
  }
  useSettingsStore
    .getState()
    .setMaterialDeltaE00Tolerance(preset.materialDeltaE00Tolerance);
}

function resolveLocalizedPresetName(
  preset: ProcessPresetDefinition,
  lang: "zh" | "en",
): string {
  return lang === "en"
    ? (preset.nameEn ?? preset.name)
    : (preset.nameZh ?? preset.name);
}

export default function ExportPresetsPanel() {
  const { t, lang } = useI18n();
  const workspace = getProjectWorkspace();
  const plateZBoundariesUm = useStore(
    workspace.project,
    (s) => s.document.plate.zBoundariesUm,
  );

  // Device settings
  const printerModel = useSettingsStore((s) => s.printerModel);
  const slicerSoftware = useSettingsStore((s) => s.slicerSoftware);
  const nozzleSize = useSettingsStore((s) => s.nozzleSize);
  const deviceProfileId = useSettingsStore((s) => s.deviceProfileId);
  const buildPlateId = useSettingsStore((s) => s.buildPlateId);
  const custom3mfTemplateId = useSettingsStore((s) => s.custom3mfTemplateId);
  const materialDeltaE00Tolerance = useSettingsStore(
    (s) => s.materialDeltaE00Tolerance,
  );

  // Filament / Converter state
  const sourceVersion = useConverterStore((s) => s.source_version);
  const selectedMaterialDirNames = useConverterStore(
    (s) => s.selectedMaterialDirNames,
  );
  const materialBackingMaterialDirName = useConverterStore(
    (s) => s.materialBackingMaterialDirName,
  );
  const lutNames = useConverterStore((s) => s.lut_names);
  const selectedNativeBrandKey = useConverterStore(
    (s) => s.selectedNativeBrandKey,
  );
  const selectedNativeDbNames = useConverterStore(
    (s) => s.selectedNativeDbNames,
  );
  const materialLayerHeightMm = useConverterStore((s) => s.materialLayerHeightMm);
  const layerHeightMm = useConverterStore((s) => s.layer_height_mm);
  const selectedLutLayerHeightMm = useConverterStore(
    (s) => s.selectedLutInfo?.layer_height_mm ?? null,
  );
  const enableRelief = useConverterStore((s) => s.enable_relief);
  const backingInfillDensityPercent = useConverterStore(
    (s) => s.backing_infill_density_percent,
  );

  // Preset store state
  const activeDevicePresetId = usePresetStore((s) => s.activeDevicePresetId);
  const activeFilamentPresetId = usePresetStore(
    (s) => s.activeFilamentPresetId,
  );
  const activeProcessPresetId = usePresetStore((s) => s.activeProcessPresetId);
  const activeProcessOverrides = usePresetStore(
    (s) => s.activeProcessOverrides,
  );
  const devicePresets = usePresetStore((s) => s.devicePresets);
  const filamentPresets = usePresetStore((s) => s.filamentPresets);
  const userProcessPresets = usePresetStore((s) => s.userProcessPresets);
  const combos = usePresetStore((s) => s.combos);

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
  const saveDevicePreset = usePresetStore((s) => s.saveDevicePreset);
  const selectDevicePreset = usePresetStore((s) => s.selectDevicePreset);
  const deleteDevicePreset = usePresetStore((s) => s.deleteDevicePreset);
  const saveFilamentPreset = usePresetStore((s) => s.saveFilamentPreset);
  const selectFilamentPreset = usePresetStore((s) => s.selectFilamentPreset);
  const deleteFilamentPreset = usePresetStore((s) => s.deleteFilamentPreset);
  const saveCombo = usePresetStore((s) => s.saveCombo);
  const applyCombo = usePresetStore((s) => s.applyCombo);
  const deleteCombo = usePresetStore((s) => s.deleteCombo);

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
  const [deviceNameInput, setDeviceNameInput] = useState("");
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [filamentNameInput, setFilamentNameInput] = useState("");
  const [filamentError, setFilamentError] = useState<string | null>(null);
  const [processSaveAsName, setProcessSaveAsName] = useState("");
  const [processError, setProcessError] = useState<string | null>(null);
  const [comboNameInput, setComboNameInput] = useState("");
  const [comboError, setComboError] = useState<string | null>(null);

  const [pendingSwitch, setPendingSwitch] =
    useState<PendingSwitchAction | null>(null);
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

  const executePendingSwitch = (action: PendingSwitchAction) => {
    if (action.kind === "process") {
      selectProcessPreset(action.presetId);
      return;
    }
    const applied = applyCombo(action.comboId);
    if (!applied) return;
    if (applied.devicePresetId) {
      const dev = devicePresets.find((d) => d.id === applied.devicePresetId);
      if (dev) applyDevicePresetToSettings(dev);
    }
    if (applied.filamentPresetId) {
      const fil = filamentPresets.find((f) => f.id === applied.filamentPresetId);
      if (fil) applyFilamentPresetToConverter(fil);
    }
  };

  const handleSelectProcessPreset = (nextId: string) => {
    setProcessError(null);
    if (nextId === activeProcessPreset.id) return;
    if (hasUnsaved) {
      setPendingSwitch({ kind: "process", presetId: nextId });
      setUnsavedSaveName(
        `${resolveLocalizedPresetName(activeProcessPreset, lang)} Copy`,
      );
      return;
    }
    selectProcessPreset(nextId);
  };

  const handleApplyCombo = (comboId: string) => {
    setComboError(null);
    if (hasUnsaved) {
      setPendingSwitch({ kind: "combo", comboId });
      setUnsavedSaveName(
        `${resolveLocalizedPresetName(activeProcessPreset, lang)} Copy`,
      );
      return;
    }
    executePendingSwitch({ kind: "combo", comboId });
  };

  const filamentSummary = useMemo(() => {
    if (sourceVersion === "material") {
      return `${t("preset_source_material")} · ${selectedMaterialDirNames.length} · ΔE ${materialDeltaE00Tolerance}`;
    }
    if (sourceVersion === "native") {
      return `${t("preset_source_native")} · ${selectedNativeDbNames.length}`;
    }
    return `${t("preset_source_legacy")} · ${lutNames.length}`;
  }, [
    lutNames.length,
    materialDeltaE00Tolerance,
    selectedMaterialDirNames.length,
    selectedNativeDbNames.length,
    sourceVersion,
    t,
  ]);

  const inputCls =
    "min-w-0 flex-1 rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2.5 py-1 text-xs text-[var(--md-on-surface)] outline-none transition-colors focus:border-[var(--md-primary)] focus:ring-2 focus:ring-[var(--focus-ring)]";
  const overrideInputCls =
    "min-w-0 rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2 py-1 text-[11px] text-[var(--md-on-surface)] outline-none transition-colors focus:border-[var(--md-primary)] focus:ring-2 focus:ring-[var(--focus-ring)]";
  const btnCls =
    "rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2.5 py-1 text-[11px] font-medium text-[var(--md-on-surface)] transition-colors hover:bg-[var(--md-surface-container)] disabled:cursor-not-allowed disabled:opacity-45";
  const sectionCardCls =
    "flex flex-col gap-1.5 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-2.5";

  return (
    <div
      data-testid="export-presets-panel"
      className="flex flex-col gap-2.5 text-xs text-[var(--md-on-surface)]"
    >
      {/* 1. Device Preset */}
      <section className={sectionCardCls}>
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">{t("preset_device_title")}</span>
          <span className="truncate font-mono text-[10px] text-[var(--md-on-surface-variant)]">
            {`${printerModel} · ${slicerSoftware} · ${nozzleSize} mm`}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <select
            aria-label={t("preset_select_device_aria")}
            data-testid="device-preset-select"
            value={activeDevicePresetId ?? ""}
            onChange={(event) => {
              const id = event.target.value;
              setDeviceError(null);
              if (!id) {
                selectDevicePreset(null);
                return;
              }
              const target = devicePresets.find((p) => p.id === id);
              if (target) {
                applyDevicePresetToSettings(target);
                selectDevicePreset(target.id);
              }
            }}
            className={inputCls}
          >
            <option value="">{t("preset_unlinked_current")}</option>
            {devicePresets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="device-preset-delete-btn"
            disabled={!activeDevicePresetId}
            onClick={() => {
              if (activeDevicePresetId) {
                deleteDevicePreset(activeDevicePresetId);
              }
            }}
            className={btnCls}
          >
            {t("preset_delete_btn")}
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            data-testid="device-preset-name-input"
            value={deviceNameInput}
            placeholder={t("preset_name_placeholder")}
            onChange={(event) => {
              setDeviceNameInput(event.target.value);
              setDeviceError(null);
            }}
            className={inputCls}
          />
          <button
            type="button"
            data-testid="device-preset-save-btn"
            onClick={() => {
              const res = saveDevicePreset({
                name: deviceNameInput,
                printerModel,
                slicerSoftware,
                nozzleSize,
                deviceProfileId,
                buildPlateId,
                custom3mfTemplateId,
              });
              if ("error" in res) {
                setDeviceError(translateStoreError(res.error));
              } else {
                setDeviceNameInput("");
                setDeviceError(null);
              }
            }}
            className={btnCls}
          >
            {t("preset_save_btn")}
          </button>
        </div>
        {deviceError && (
          <p role="alert" className="text-[11px] text-[var(--error-text)]">
            {deviceError}
          </p>
        )}
      </section>

      {/* 2. Filament Preset */}
      <section className={sectionCardCls}>
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">{t("preset_filament_title")}</span>
          <span className="truncate font-mono text-[10px] text-[var(--md-on-surface-variant)]">
            {filamentSummary}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <select
            aria-label={t("preset_select_filament_aria")}
            data-testid="filament-preset-select"
            value={activeFilamentPresetId ?? ""}
            onChange={(event) => {
              const id = event.target.value;
              setFilamentError(null);
              if (!id) {
                selectFilamentPreset(null);
                return;
              }
              const target = filamentPresets.find((p) => p.id === id);
              if (target) {
                applyFilamentPresetToConverter(target);
                selectFilamentPreset(target.id);
              }
            }}
            className={inputCls}
          >
            <option value="">{t("preset_unlinked_current")}</option>
            {filamentPresets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="filament-preset-delete-btn"
            disabled={!activeFilamentPresetId}
            onClick={() => {
              if (activeFilamentPresetId) {
                deleteFilamentPreset(activeFilamentPresetId);
              }
            }}
            className={btnCls}
          >
            {t("preset_delete_btn")}
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            data-testid="filament-preset-name-input"
            value={filamentNameInput}
            placeholder={t("preset_name_placeholder")}
            onChange={(event) => {
              setFilamentNameInput(event.target.value);
              setFilamentError(null);
            }}
            className={inputCls}
          />
          <button
            type="button"
            data-testid="filament-preset-save-btn"
            onClick={() => {
              const res = saveFilamentPreset({
                name: filamentNameInput,
                sourceVersion,
                selectedMaterialDirNames: [...selectedMaterialDirNames],
                materialBackingMaterialDirName,
                lutNames: [...lutNames],
                selectedNativeBrandKey,
                selectedNativeDbNames: [...selectedNativeDbNames],
                materialDeltaE00Tolerance,
              });
              if ("error" in res) {
                setFilamentError(translateStoreError(res.error));
              } else {
                setFilamentNameInput("");
                setFilamentError(null);
              }
            }}
            className={btnCls}
          >
            {t("preset_save_btn")}
          </button>
        </div>
        {filamentError && (
          <p role="alert" className="text-[11px] text-[var(--error-text)]">
            {filamentError}
          </p>
        )}
      </section>

      {/* 3. Process Preset */}
      <section className={`${sectionCardCls} gap-2`}>
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="font-semibold">{t("preset_process_title")}</span>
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
                className="rounded-full border border-[var(--warning-text)] bg-[var(--warning-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--warning-text)]"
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

        {pendingSwitch && (
          <div
            data-testid="preset-unsaved-prompt"
            role="alertdialog"
            className="flex flex-col gap-1.5 rounded-xl border border-[var(--warning-text)] bg-[var(--warning-soft)] p-2.5"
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
                    setPendingSwitch(null);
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
                  const action = pendingSwitch;
                  setPendingSwitch(null);
                  setProcessError(null);
                  executePendingSwitch(action);
                }}
                className={btnCls}
              >
                {t("preset_unsaved_discard_btn")}
              </button>
              <button
                type="button"
                data-testid="preset-unsaved-cancel-btn"
                onClick={() => {
                  setPendingSwitch(null);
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
            return (
              <label
                key={field.key}
                className="flex min-w-0 flex-col gap-0.5 text-[11px]"
              >
                <span className="flex items-center justify-between gap-1 text-[var(--md-on-surface-variant)]">
                  <span className="truncate">{t(field.labelKey)}</span>
                  {overridden && (
                    <span className="shrink-0 rounded-full border border-[var(--md-pink-accent)]/50 bg-[var(--md-primary-container)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--md-on-primary-container)]">
                      {t("preset_override_active_tag")}
                    </span>
                  )}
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

          return (
            <div className="flex flex-col gap-2">
              <div className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                {t("preset_overrides_heading")}
              </div>

              {/* Speed Group */}
              <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)]/60 p-2">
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
                        {mergedSpeed.overridden && (
                          <span className="shrink-0 rounded-full border border-[var(--md-pink-accent)]/50 bg-[var(--md-primary-container)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--md-on-primary-container)]">
                            {t("preset_override_active_tag")}
                          </span>
                        )}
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
              <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)]/60 p-2">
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
                        {mergedLineWidth.overridden && (
                          <span className="shrink-0 rounded-full border border-[var(--md-pink-accent)]/50 bg-[var(--md-primary-container)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--md-on-primary-container)]">
                            {t("preset_override_active_tag")}
                          </span>
                        )}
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
              <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)]/60 p-2">
                <span className="text-[11px] font-semibold text-[var(--md-on-surface)]">
                  {t("preset_flow_arachne_group_title")}
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {FLOW_ARACHNE_FIELDS.map(renderOverrideField)}
                </div>
              </div>
            </div>
          );
        })()}

        {/* Save As / Overwrite / Reset / Delete actions */}
        <div className="flex items-center gap-1.5">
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

      {/* 4. Saved Combos */}
      <section className={sectionCardCls}>
        <span className="font-semibold">{t("preset_combos_title")}</span>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            data-testid="combo-name-input"
            value={comboNameInput}
            placeholder={t("preset_combo_name_placeholder")}
            onChange={(event) => {
              setComboNameInput(event.target.value);
              setComboError(null);
            }}
            className={inputCls}
          />
          <button
            type="button"
            data-testid="combo-save-btn"
            onClick={() => {
              const res = saveCombo(comboNameInput);
              if ("error" in res) {
                setComboError(translateStoreError(res.error));
              } else {
                setComboNameInput("");
                setComboError(null);
              }
            }}
            className={btnCls}
          >
            {t("preset_save_combo_btn")}
          </button>
        </div>
        {comboError && (
          <p role="alert" className="text-[11px] text-[var(--error-text)]">
            {comboError}
          </p>
        )}
        {combos.length === 0 ? (
          <p className="text-[11px] text-[var(--md-on-surface-variant)]">
            {t("preset_no_combos")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {combos.map((combo) => (
              <li
                key={combo.id}
                data-testid={`combo-item-${combo.id}`}
                className="flex items-center justify-between gap-1.5 rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2.5 py-1.5"
              >
                <span className="min-w-0 flex-1 truncate font-medium">
                  {combo.name}
                </span>
                <button
                  type="button"
                  data-testid={`combo-apply-${combo.id}`}
                  onClick={() => handleApplyCombo(combo.id)}
                  className={btnCls}
                >
                  {t("preset_apply_btn")}
                </button>
                <button
                  type="button"
                  data-testid={`combo-delete-${combo.id}`}
                  onClick={() => deleteCombo(combo.id)}
                  className={btnCls}
                >
                  {t("preset_delete_btn")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
