import { useMemo, useState } from "react";
import { useStore } from "zustand";
import type { EffectiveParamEntry, EffectiveParamSource } from "../api/types";
import { useI18n } from "../i18n/context";
import {
  BUILTIN_PROCESS_PRESETS,
  LUMINA_TUNABLE_PROCESS_KEYS,
  resolveEffectiveExportParams,
} from "../project/effectiveExportParams";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import { usePresetStore } from "../stores/presetStore";
import { useSettingsStore } from "../stores/settingsStore";

const INFILL_PATTERN_LABEL_KEYS: Record<string, string> = {
  line: "preset_enum_line",
  rectilinear: "preset_enum_rectilinear",
  alignedrectilinear: "preset_enum_alignedrectilinear",
  concentric: "preset_enum_concentric",
  "zig-zag": "preset_enum_zigzag",
  monotonic: "preset_enum_monotonic",
  monotonicline: "preset_enum_monotonicline",
};

const SOURCE_LABEL_KEYS: Record<EffectiveParamSource, string> = {
  engine_default: "effective_params_source_engine_default",
  device_preset: "effective_params_source_device_preset",
  filament_preset: "effective_params_source_filament_preset",
  process_preset: "effective_params_source_process_preset",
  user_override: "effective_params_source_user_override",
  project_z_plan: "effective_params_source_project_z_plan",
  hard_constraint: "effective_params_source_hard_constraint",
};

function IssueAlertIcon({ severity }: { severity: "error" | "warning" }) {
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {severity === "error" ? (
        <>
          <circle cx="12" cy="12" r="10" />
          <line x1="15" y1="9" x2="9" y2="15" />
          <line x1="9" y1="9" x2="15" y2="15" />
        </>
      ) : (
        <>
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </>
      )}
    </svg>
  );
}

function LockIcon() {
  return (
    <svg
      className="h-3 w-3 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

export default function EffectiveParamsTable() {
  const { t, lang } = useI18n();
  const workspace = getProjectWorkspace();
  const plateZBoundariesUm = useStore(
    workspace.project,
    (s) => s.document.plate.zBoundariesUm,
  );

  const printerModel = useSettingsStore((s) => s.printerModel);
  const slicerSoftware = useSettingsStore((s) => s.slicerSoftware);
  const nozzleSize = useSettingsStore((s) => s.nozzleSize);

  const sourceVersion = useConverterStore((s) => s.source_version);
  const materialLayerHeightMm = useConverterStore((s) => s.materialLayerHeightMm);
  const layerHeightMm = useConverterStore((s) => s.layer_height_mm);
  const selectedLutLayerHeightMm = useConverterStore(
    (s) => s.selectedLutInfo?.layer_height_mm ?? null,
  );
  const enableRelief = useConverterStore((s) => s.enable_relief);
  const backingInfillDensityPercent = useConverterStore(
    (s) => s.backing_infill_density_percent,
  );

  const activeProcessPresetId = usePresetStore((s) => s.activeProcessPresetId);
  const activeProcessOverrides = usePresetStore(
    (s) => s.activeProcessOverrides,
  );
  const userProcessPresets = usePresetStore((s) => s.userProcessPresets);

  const activePreset = useMemo(() => {
    const all = [...BUILTIN_PROCESS_PRESETS, ...userProcessPresets];
    return (
      all.find((p) => p.id === activeProcessPresetId) ??
      BUILTIN_PROCESS_PRESETS[0]
    );
  }, [activeProcessPresetId, userProcessPresets]);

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
        processPresetId: activePreset.id,
        processPresetName:
          lang === "en"
            ? (activePreset.nameEn ?? activePreset.name)
            : (activePreset.nameZh ?? activePreset.name),
        processPresetSettings: activePreset.settings,
        userOverrides: activeProcessOverrides,
        calibratedLayerHeightMm,
        plateZBoundariesUm,
        enableRelief,
        backingInfillDensityPercent,
      }),
    [
      activePreset,
      activeProcessOverrides,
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

  const [fixedExpanded, setFixedExpanded] = useState(false);

  const { tunableFields, fixedBaselineFields, forceOpenFixed } = useMemo(() => {
    const tunable: EffectiveParamEntry[] = [];
    const fixed: EffectiveParamEntry[] = [];
    for (const field of resolved.fields) {
      if (LUMINA_TUNABLE_PROCESS_KEYS.has(field.key)) {
        tunable.push(field);
      } else {
        fixed.push(field);
      }
    }
    const fixedKeys = new Set(fixed.map((f) => f.key));
    const hasFixedAlert =
      resolved.blocking_issues.some((issue) => issue.field != null && fixedKeys.has(issue.field)) ||
      resolved.warnings.some((warning) => warning.field != null && fixedKeys.has(warning.field));
    return {
      tunableFields: tunable,
      fixedBaselineFields: fixed,
      forceOpenFixed: hasFixedAlert,
    };
  }, [resolved.blocking_issues, resolved.fields, resolved.warnings]);

  const renderParamRows = (fields: readonly EffectiveParamEntry[]) =>
    fields.map((field) => {
      const formattedBaseValue =
        field.key === "backing_ironing_enabled"
          ? t(field.value === "1" ? "preset_backing_ironing_on" : "preset_backing_ironing_off")
          : field.key === "backing_infill_pattern" &&
              INFILL_PATTERN_LABEL_KEYS[field.value]
            ? t(INFILL_PATTERN_LABEL_KEYS[field.value])
            : field.value;
      const displayValue =
        field.unit && !formattedBaseValue.endsWith(field.unit)
          ? `${formattedBaseValue} ${field.unit}`
          : formattedBaseValue;
      return (
        <tr
          key={field.key}
          data-testid={`effective-param-row-${field.key}`}
          className="border-b border-[var(--md-outline-variant)] last:border-b-0"
        >
          <td className="px-2.5 py-1.5 align-top font-medium">
            <div className="flex flex-wrap items-center gap-1">
              <span>{t(`export_param_${field.key}`)}</span>
              {field.locked_by_z_plan && (
                <span
                  data-testid={`effective-param-lock-${field.key}`}
                  className="inline-flex items-center gap-0.5 rounded-full border border-[var(--md-outline-variant)] bg-[var(--md-surface-container)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--md-on-surface-variant)]"
                >
                  <LockIcon />
                  <span>{t("effective_params_z_locked_badge")}</span>
                </span>
              )}
            </div>
          </td>
          <td
            data-testid={`effective-param-value-${field.key}`}
            className="whitespace-nowrap px-2.5 py-1.5 align-top font-mono"
          >
            {displayValue}
          </td>
          <td
            data-testid={`effective-param-source-${field.key}`}
            data-source={field.source}
            className="px-2.5 py-1.5 align-top"
          >
            <div className="flex flex-col gap-0.5">
              <span
                className={`inline-flex w-fit items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  field.source === "user_override"
                    ? "border-[var(--md-pink-accent)]/50 bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                    : "border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] text-[var(--md-on-surface)]"
                }`}
              >
                {t(SOURCE_LABEL_KEYS[field.source])}
              </span>
              <span className="text-[10px] text-[var(--md-on-surface-variant)]">
                {field.source_label}
              </span>
              {field.overridden_from !== null && (
                <span
                  data-testid={`effective-param-override-${field.key}`}
                  className="font-mono text-[10px] text-[var(--md-on-surface-variant)]"
                >
                  {`${field.overridden_from} -> ${field.value}`}
                </span>
              )}
            </div>
          </td>
        </tr>
      );
    });

  return (
    <div className="flex flex-col gap-2 text-xs text-[var(--md-on-surface)]">
      {resolved.blocking_issues.length > 0 && (
        <div
          data-testid="effective-params-blocking-issues"
          role="alert"
          className="flex flex-col gap-1 rounded-xl border border-[var(--error-text)] bg-[var(--error-soft)] p-2.5"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--error-text)]">
            <IssueAlertIcon severity="error" />
            <span>{t("effective_params_blocking_title")}</span>
          </div>
          {resolved.blocking_issues.map((issue, idx) => (
            <div
              key={`${issue.code}-${issue.field ?? idx}`}
              data-issue-code={issue.code}
              className="flex items-start gap-1.5 text-[11px] leading-4"
            >
              <span className="shrink-0 rounded-full border border-[var(--error-text)] px-1.5 text-[10px] font-bold text-[var(--error-text)]">
                {t("effective_params_badge_error")}
              </span>
              <span className="min-w-0 break-words">{issue.message}</span>
            </div>
          ))}
        </div>
      )}

      {resolved.warnings.length > 0 && (
        <div
          data-testid="effective-params-warnings"
          role="status"
          className="flex flex-col gap-1 rounded-xl border border-[var(--warning-text)] bg-[var(--warning-soft)] p-2.5"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--warning-text)]">
            <IssueAlertIcon severity="warning" />
            <span>{t("effective_params_warnings_title")}</span>
          </div>
          {resolved.warnings.map((warning, idx) => (
            <div
              key={`${warning.code}-${warning.field ?? idx}`}
              data-issue-code={warning.code}
              className="flex items-start gap-1.5 text-[11px] leading-4"
            >
              <span className="shrink-0 rounded-full border border-[var(--warning-text)] px-1.5 text-[10px] font-bold text-[var(--warning-text)]">
                {t("effective_params_badge_warning")}
              </span>
              <span className="min-w-0 break-words">{warning.message}</span>
            </div>
          ))}
        </div>
      )}

      <div className="overflow-x-auto border-y border-[var(--studio-line)]">
        <table
          data-testid="effective-params-table"
          className="w-full border-collapse text-left text-[11px]"
        >
          <thead>
            <tr className="border-b border-[var(--studio-line)] bg-[var(--md-surface-container)]/60 text-[10px] font-semibold text-[var(--md-on-surface-variant)]">
              <th className="px-2 py-1.5">{t("effective_params_col_param")}</th>
              <th className="px-2 py-1.5">{t("effective_params_col_value")}</th>
              <th className="px-2 py-1.5">{t("effective_params_col_source")}</th>
            </tr>
          </thead>
          <tbody>{renderParamRows(tunableFields)}</tbody>
        </table>
      </div>

      {fixedBaselineFields.length > 0 && (
        <details
          data-testid="effective-params-fixed-baseline-details"
          open={fixedExpanded || forceOpenFixed}
          onToggle={(event) => setFixedExpanded(event.currentTarget.open)}
          className="studio-config-subdisclosure"
        >
          <summary>
            <span className="flex min-w-0 items-center gap-1.5">
              <svg className="studio-feature-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
              </svg>
              <span>{t("effective_params_group_fixed")}</span>
            </span>
            <span className="font-mono text-[10px] tabular-nums">{fixedBaselineFields.length}</span>
          </summary>
          <div className="studio-config-subdisclosure-body overflow-x-auto border-y border-[var(--studio-line)]">
            <table className="w-full border-collapse text-left text-[11px]">
              <thead>
                <tr className="border-b border-[var(--studio-line)] bg-[var(--md-surface-container)]/60 text-[10px] font-semibold text-[var(--md-on-surface-variant)]">
                  <th className="px-2 py-1.5">{t("effective_params_col_param")}</th>
                  <th className="px-2 py-1.5">{t("effective_params_col_value")}</th>
                  <th className="px-2 py-1.5">{t("effective_params_col_source")}</th>
                </tr>
              </thead>
              <tbody>{renderParamRows(fixedBaselineFields)}</tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
