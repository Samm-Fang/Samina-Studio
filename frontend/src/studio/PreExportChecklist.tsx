import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { useI18n } from "../i18n/context";
import {
  BUILTIN_PROCESS_PRESETS,
  buildPreExportChecklist,
  resolveEffectiveExportParams,
} from "../project/effectiveExportParams";
import { getProjectWorkspace } from "../project/workspace";
import {
  resolveConverterSourceSelection,
  useConverterStore,
} from "../stores/converter";
import { usePresetStore } from "../stores/presetStore";
import { useSettingsStore } from "../stores/settingsStore";

function ChecklistStatusIcon({
  status,
}: {
  status: "pass" | "warning" | "error";
}) {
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
      {status === "pass" ? (
        <>
          <circle cx="12" cy="12" r="10" />
          <polyline points="9 12 11.5 14.5 16 9.5" />
        </>
      ) : status === "warning" ? (
        <>
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="10" />
          <line x1="15" y1="9" x2="9" y2="15" />
          <line x1="9" y1="9" x2="15" y2="15" />
        </>
      )}
    </svg>
  );
}

export interface PreExportChecklistProps {
  onAlertStateChange?: (hasAlert: boolean) => void;
}

export default function PreExportChecklist({
  onAlertStateChange,
}: PreExportChecklistProps = {}) {
  const { t, lang } = useI18n();
  const workspace = getProjectWorkspace();

  const objects = useStore(workspace.project, (s) => s.document.objects);
  const plate = useStore(workspace.project, (s) => s.document.plate);
  const derived = useStore(workspace.project, (s) => s.derived);
  const plateExportStale = useStore(workspace.ui, (s) => s.plateExportStale);

  const printerModel = useSettingsStore((s) => s.printerModel);
  const slicerSoftware = useSettingsStore((s) => s.slicerSoftware);
  const nozzleSize = useSettingsStore((s) => s.nozzleSize);

  const sourceVersion = useConverterStore((s) => s.source_version);
  const lutName = useConverterStore((s) => s.lut_name);
  const lutNames = useConverterStore((s) => s.lut_names);
  const nativeBrandGroups = useConverterStore((s) => s.nativeBrandGroups);
  const selectedNativeBrandKey = useConverterStore(
    (s) => s.selectedNativeBrandKey,
  );
  const selectedNativeDbNames = useConverterStore(
    (s) => s.selectedNativeDbNames,
  );
  const colorLayers = useConverterStore((s) => s.color_layers);
  const layerHeightMm = useConverterStore((s) => s.layer_height_mm);
  const selectedMaterialDirNames = useConverterStore(
    (s) => s.selectedMaterialDirNames,
  );
  const materialLayerCount = useConverterStore((s) => s.materialLayerCount);
  const materialLayerHeightMm = useConverterStore((s) => s.materialLayerHeightMm);
  const lutListFull = useConverterStore((s) => s.lutListFull);
  const legacyCatalogGroups = useConverterStore((s) => s.legacyCatalogGroups);
  const selectedLutLayerHeightMm = useConverterStore(
    (s) => s.selectedLutInfo?.layer_height_mm ?? null,
  );
  const enableRelief = useConverterStore((s) => s.enable_relief);
  const backingInfillDensityPercent = useConverterStore(
    (s) => s.backing_infill_density_percent,
  );
  const contentCommitStatus = useConverterStore((s) => s.contentCommitStatus);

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

  const effectiveParams = useMemo(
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
        plateZBoundariesUm: plate.zBoundariesUm,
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
      plate.zBoundariesUm,
      printerModel,
      slicerSoftware,
    ],
  );

  const sourceReady = useMemo(() => {
    const resolvedSource = resolveConverterSourceSelection({
      source_version: sourceVersion,
      lut_name: lutName,
      lut_names: lutNames,
      nativeBrandGroups,
      selectedNativeBrandKey,
      selectedNativeDbNames,
      color_layers: colorLayers,
      layer_height_mm: layerHeightMm,
      selectedMaterialDirNames,
      materialLayerCount,
      materialLayerHeightMm,
      lutListFull,
      legacyCatalogGroups,
    });
    return resolvedSource.isReady || plate.materialSlots.length > 0;
  }, [
    colorLayers,
    layerHeightMm,
    legacyCatalogGroups,
    lutListFull,
    lutName,
    lutNames,
    materialLayerCount,
    materialLayerHeightMm,
    nativeBrandGroups,
    plate.materialSlots.length,
    selectedMaterialDirNames,
    selectedNativeBrandKey,
    selectedNativeDbNames,
    sourceVersion,
  ]);

  const hasFailedObjects = useMemo(
    () =>
      objects.some(
        (obj) =>
          obj.placement === "plate" && derived[obj.id]?.status === "failed",
      ),
    [derived, objects],
  );

  const hasStaleDerivedObjects = useMemo(
    () =>
      objects.some((obj) => {
        if (obj.placement !== "plate") return false;
        const item = derived[obj.id];
        return (
          item?.status === "dirty" &&
          Object.keys(item.artifacts ?? {}).length > 0
        );
      }),
    [derived, objects],
  );

  const items = useMemo(
    () =>
      buildPreExportChecklist({
        objects,
        plate,
        effectiveParams,
        sourceReady,
        contentCommitStatus,
        plateExportStale,
        hasFailedObjects,
        hasStaleDerivedObjects,
      }),
    [
      contentCommitStatus,
      effectiveParams,
      hasFailedObjects,
      hasStaleDerivedObjects,
      objects,
      plate,
      plateExportStale,
      sourceReady,
    ],
  );

  const hasAlert = useMemo(
    () => items.some((item) => item.status === "error" || item.status === "warning"),
    [items],
  );

  useEffect(() => {
    onAlertStateChange?.(hasAlert);
  }, [hasAlert, onAlertStateChange]);

  const statusBadgeKey = (status: "pass" | "warning" | "error") => {
    if (status === "error") return "pre_export_status_error";
    if (status === "warning") return "pre_export_status_warning";
    return "pre_export_status_pass";
  };

  return (
    <ul
      data-testid="pre-export-checklist"
      className="flex flex-col gap-1.5 text-xs text-[var(--md-on-surface)]"
    >
      {items.map((item) => {
        const badgeStyle =
          item.status === "error"
            ? {
                borderColor: "var(--error-text)",
                background: "var(--error-soft)",
                color: "var(--error-text)",
              }
            : item.status === "warning"
              ? {
                  borderColor: "var(--warning-text)",
                  background: "var(--warning-soft)",
                  color: "var(--warning-text)",
                }
              : {
                  borderColor: "var(--md-outline-variant)",
                  background: "var(--success-soft)",
                  color: "var(--md-on-surface)",
                };

        return (
          <li
            key={item.id}
            data-testid={`pre-export-check-${item.id}`}
            data-status={item.status}
            className="flex items-start justify-between gap-2 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-2.5"
          >
            <div className="flex min-w-0 flex-1 items-start gap-1.5">
              <span className="mt-0.5 shrink-0" style={{ color: badgeStyle.color }}>
                <ChecklistStatusIcon status={item.status} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold">
                  {t(item.titleKey)}
                </div>
                <div className="break-words text-[11px] text-[var(--md-on-surface-variant)]">
                  {item.detail}
                </div>
              </div>
            </div>
            <span
              className="shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold"
              style={badgeStyle}
            >
              {t(statusBadgeKey(item.status))}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
