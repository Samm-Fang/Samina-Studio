import DisclosureChevron from "./ui/DisclosureChevron";
/**
 * SettingsPanel - System settings page.
 * 系统设置页面，按清晰层级分组管理打印设备、界面外观、工作流、转换精度与系统维护。
 */

import { motion } from "framer-motion";
import { useState, useEffect, useCallback, useMemo, useRef, type ChangeEvent, type ReactNode } from "react";
import { useI18n } from "../i18n/context";
import { apiErrorToVisibleMessage } from "../api/client";
import {
  clearCache,
  getPrinters,
  getSlicers,
  getStats,
  migrateLegacyBackendSettings,
} from "../api/system";
import {
  DEFAULT_SETTINGS,
  MATERIAL_DELTA_E00_TOLERANCE_MAX,
  MATERIAL_DELTA_E00_TOLERANCE_MIN,
  MATERIAL_DELTA_E00_TOLERANCE_STEP,
  SVG_PIXELS_PER_MM_DEFAULT,
  SVG_PIXELS_PER_MM_MAX,
  SVG_PIXELS_PER_MM_MIN,
  SVG_PIXELS_PER_MM_STEP,
  SOLVER_CACHE_GRID_RESOLUTIONS,
  resolveBuildPlateSelection,
  useSettingsStore,
  type LegacySettingsMigrationReport,
  type NozzleSize,
  type SolverCacheGridResolution,
  type ThemePreference,
} from "../stores/settingsStore";
import { usePresetStore } from "../stores/presetStore";
import { useSlicerStore } from "../stores/slicerStore";
import type { PrinterInfo, SlicerOption, StatsResponse } from "../api/types";
import {
  filterCompatiblePrinters,
  getDetectedSlicerIdForSoftware,
  getPrinterNozzleSizeOptions,
  resolveDeviceProfileOptionId,
  resolveNozzleSizeOption,
  resolvePrinterOptionId,
  resolveSlicerOptionId,
  supportsLayerConfigRanges,
} from "../utils/settingsOptionIds";
import {
  getBrowserNotificationPermission,
  requestBrowserNotificationPermission,
  type BrowserNotificationPermission,
} from "../utils/browserNotifications";
import { retryAsync } from "../utils/retryAsync";
import { MD3_PANEL_TRANSITION } from "../utils/motion";
import Button from "./ui/Button";
import Dropdown from "./ui/Dropdown";
import HelpDot from "./ui/HelpDot";
import RadioGroup from "./ui/RadioGroup";
import Slider from "./ui/Slider";
import { UpdateCheckSection } from "./UpdateCheckPanel";
import Switch from "./ui/Switch";
import SlicerLogo from "./slicer/SlicerLogo";
import MachineSelectionDialog from "./settings/MachineSelectionDialog";
import PrinterThumbnail from "./settings/PrinterThumbnail";
import BuildPlateSelector from "./settings/BuildPlateSelector";
import Custom3mfTemplateSettings from "./settings/Custom3mfTemplateSettings";
import GeneratedFileDirectorySetting from "./settings/GeneratedFileDirectorySetting";
import HeaderNavAlignmentSetting from "./settings/HeaderNavAlignmentSetting";
import InterfaceScaleSetting from "./settings/InterfaceScaleSetting";
import SvgHoleCompensationSettings from "./sections/SvgHoleCompensationSettings";
import SettingsCategoryNav, {
  type SettingsCategory,
  type SettingsCategoryId,
  type SettingsSearchMatch,
} from "./settings/SettingsCategoryNav";
import {
  StatusBanner,
  cx,
  dependentGroupClass,
  workstationInputClass,
} from "./ui/panelPrimitives";
import { WIKI_DOCS } from "../utils/wikiDocs";

const SETTINGS_OPTIONS_RETRY_ATTEMPTS = 6;
const SETTINGS_OPTIONS_RETRY_DELAY_MS = 1000;
const SETTINGS_OPTIONS_NOT_CANCELLED = () => false;
const SUPPORTED_QUICK_NOZZLES = new Set<NozzleSize>(["0.2", "0.25", "0.4"]);
const SETTINGS_BACKUP_SCHEMA = "samina-settings-backup-v1";

const COMPLETION_NOTIFICATION_STATUS: Record<
  BrowserNotificationPermission,
  {
    tone: "info" | "success" | "warning" | "error";
    translationKey: string;
  }
> = {
  granted: {
    tone: "success",
    translationKey: "settings.completion_notifications_granted",
  },
  denied: {
    tone: "error",
    translationKey: "settings.completion_notifications_denied",
  },
  default: {
    tone: "info",
    translationKey: "settings.completion_notifications_default",
  },
  unsupported: {
    tone: "warning",
    translationKey: "settings.completion_notifications_unsupported",
  },
  error: {
    tone: "error",
    translationKey: "settings.completion_notifications_request_failed",
  },
};

type CancellationCheck = () => boolean;

function formatSettingsOptionsLoadError(template: string, error: unknown): string {
  return template.replace("{error}", apiErrorToVisibleMessage(error));
}

interface SettingsGroupProps {
  title: string;
  description?: string;
  testId?: string;
  children: ReactNode;
}

/**
 * Structured visual section group: clear eyebrow heading + flat MD3 tonal container
 * with hairline internal dividers, avoiding heavy nested bordered card clutter.
 */
function SettingsGroup({ title, description, testId, children }: SettingsGroupProps) {
  return (
    <div data-testid={testId} className="flex flex-col gap-2.5">
      <div className="px-0.5">
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--md-on-surface-variant)]">
          {title}
        </p>
        {description && (
          <p className="mt-1 text-xs leading-5 text-[var(--md-on-surface-variant)]/85">
            {description}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-5 rounded-2xl bg-[var(--md-surface-container-low)] px-5 py-5 [&>div:first-child]:border-t-0 [&>div:first-child]:pt-0">
        {children}
      </div>
    </div>
  );
}

export default function SettingsPanel() {
  const { t } = useI18n();

  const [clearing, setClearing] = useState(false);
  const [cacheResult, setCacheResult] = useState<string | null>(null);
  const [customSlicerPathInput, setCustomSlicerPathInput] = useState("");
  const [notificationPermission, setNotificationPermission] =
    useState<BrowserNotificationPermission>(() =>
      getBrowserNotificationPermission(),
    );
  const [notificationPermissionLoading, setNotificationPermissionLoading] =
    useState(false);
  const [activeCategory, setActiveCategory] =
    useState<SettingsCategoryId>("device");
  const [searchQuery, setSearchQuery] = useState("");
  const [machineDialogOpen, setMachineDialogOpen] = useState(false);
  const [manualSetupOpen, setManualSetupOpen] = useState(false);
  const [legacyMigrationReport, setLegacyMigrationReport] =
    useState<LegacySettingsMigrationReport | null>(null);

  // Maintenance overview & backup feedback states
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [backupFeedback, setBackupFeedback] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const backupFileInputRef = useRef<HTMLInputElement>(null);

  // Printer list state
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [printersLoading, setPrintersLoading] = useState(true);
  const [printerOptionsError, setPrinterOptionsError] = useState<string | null>(null);

  // Slicer list state
  const [slicers, setSlicers] = useState<SlicerOption[]>([]);
  const [slicersLoading, setSlicersLoading] = useState(true);
  const [slicerOptionsError, setSlicerOptionsError] = useState<string | null>(null);

  // Settings store state
  const printerModel = useSettingsStore((s) => s.printerModel);
  const language = useSettingsStore((s) => s.language);
  const setLanguage = useSettingsStore((s) => s.setLanguage);
  const themePreference = useSettingsStore((s) => s.themePreference);
  const setThemePreference = useSettingsStore((s) => s.setThemePreference);
  const enableBlur = useSettingsStore((s) => s.enableBlur);
  const setEnableBlur = useSettingsStore((s) => s.setEnableBlur);
  const enableFancyLoading = useSettingsStore((s) => s.enableFancyLoading);
  const setEnableFancyLoading = useSettingsStore((s) => s.setEnableFancyLoading);
  const enableViewTransitionAnimations = useSettingsStore(
    (s) => s.enableViewTransitionAnimations,
  );
  const setEnableViewTransitionAnimations = useSettingsStore(
    (s) => s.setEnableViewTransitionAnimations,
  );
  const cropEnabled = useSettingsStore((s) => s.cropEnabled);
  const setCropEnabled = useSettingsStore((s) => s.setCropEnabled);
  const paletteMode = useSettingsStore((s) => s.paletteMode);
  const setPaletteMode = useSettingsStore((s) => s.setPaletteMode);
  const hasLegacyLuminaSettings = useSettingsStore((s) =>
    s.hasLegacyLuminaSettings(),
  );
  const importLegacyLuminaSettings = useSettingsStore(
    (s) => s.importLegacyLuminaSettings,
  );
  const setPrinterModel = useSettingsStore((s) => s.setPrinterModel);
  const slicerSoftware = useSettingsStore((s) => s.slicerSoftware);
  const setSlicerSoftware = useSettingsStore((s) => s.setSlicerSoftware);
  const deviceProfileId = useSettingsStore((s) => s.deviceProfileId);
  const setDeviceProfileId = useSettingsStore((s) => s.setDeviceProfileId);
  const buildPlateId = useSettingsStore((s) => s.buildPlateId);
  const buildPlateSelections = useSettingsStore((s) => s.buildPlateSelections);
  const setBuildPlateForMachine = useSettingsStore(
    (s) => s.setBuildPlateForMachine,
  );
  const customSlicerPath = useSettingsStore((s) => s.customSlicerPath);
  const nozzleSize = useSettingsStore((s) => s.nozzleSize);
  const setNozzleSize = useSettingsStore((s) => s.setNozzleSize);
  const enableBaseLayerHeightModifier = useSettingsStore(
    (s) => s.enableBaseLayerHeightModifier,
  );
  const setEnableBaseLayerHeightModifier = useSettingsStore(
    (s) => s.setEnableBaseLayerHeightModifier,
  );
  const enableWipeTowerAutoPlacement = useSettingsStore(
    (s) => s.enableWipeTowerAutoPlacement,
  );
  const setEnableWipeTowerAutoPlacement = useSettingsStore(
    (s) => s.setEnableWipeTowerAutoPlacement,
  );
  const setLastBedLabel = useSettingsStore((s) => s.setLastBedLabel);
  const syncToBackend = useSettingsStore((s) => s.syncToBackend);
  const enableWittyLoading = useSettingsStore((s) => s.enableWittyLoading);
  const setEnableWittyLoading = useSettingsStore((s) => s.setEnableWittyLoading);
  const enableCompletionNotifications = useSettingsStore(
    (s) => s.enableCompletionNotifications,
  );
  const setEnableCompletionNotifications = useSettingsStore(
    (s) => s.setEnableCompletionNotifications,
  );
  const enableSmoothVectorPreview = useSettingsStore(
    (s) => s.enableSmoothVectorPreview,
  );
  const setEnableSmoothVectorPreview = useSettingsStore(
    (s) => s.setEnableSmoothVectorPreview,
  );
  const preserveUploadFilenameFor3mf = useSettingsStore(
    (s) => s.preserveUploadFilenameFor3mf,
  );
  const setPreserveUploadFilenameFor3mf = useSettingsStore(
    (s) => s.setPreserveUploadFilenameFor3mf,
  );
  const enableSolverCacheGridSelection = useSettingsStore(
    (s) => s.enableSolverCacheGridSelection,
  );
  const setEnableSolverCacheGridSelection = useSettingsStore(
    (s) => s.setEnableSolverCacheGridSelection,
  );
  const solverCacheGridResolution = useSettingsStore(
    (s) => s.solverCacheGridResolution,
  );
  const setSolverCacheGridResolution = useSettingsStore(
    (s) => s.setSolverCacheGridResolution,
  );
  const svgPixelsPerMm = useSettingsStore((s) => s.svgPixelsPerMm);
  const setSvgPixelsPerMm = useSettingsStore((s) => s.setSvgPixelsPerMm);
  const resetSvgPixelsPerMm = useSettingsStore(
    (s) => s.resetSvgPixelsPerMm,
  );
  const materialDeltaE00Tolerance = useSettingsStore(
    (s) => s.materialDeltaE00Tolerance,
  );
  const setMaterialDeltaE00Tolerance = useSettingsStore(
    (s) => s.setMaterialDeltaE00Tolerance,
  );
  const autoReplaceGradientBanding = useSettingsStore(
    (s) => s.autoReplaceGradientBanding,
  );
  const setAutoReplaceGradientBanding = useSettingsStore(
    (s) => s.setAutoReplaceGradientBanding,
  );

  // Local preset counts for Maintenance overview
  const materialPresetCount = usePresetStore(
    (s) => s.filamentPresets.filter((p) => p.sourceVersion === "material").length,
  );
  const customProcessPresetCount = usePresetStore(
    (s) => s.userProcessPresets.length,
  );

  // Slicer store state
  const isDetectingSlicers = useSlicerStore((s) => s.isDetecting);
  const detectSlicers = useSlicerStore((s) => s.detectSlicers);
  const isValidatingCustomPath = useSlicerStore(
    (s) => s.isValidatingCustomPath,
  );
  const detectedSlicers = useSlicerStore((s) => s.slicers);
  const selectedDetectedSlicerId = useSlicerStore((s) => s.selectedSlicerId);
  const setSelectedDetectedSlicerId = useSlicerStore((s) => s.setSelectedSlicerId);
  const customPathMessage = useSlicerStore((s) => s.customPathMessage);
  const customPathError = useSlicerStore((s) => s.customPathError);
  const validateAndSaveCustomSlicerPath = useSlicerStore(
    (s) => s.validateAndSaveCustomSlicerPath,
  );
  const clearCustomSlicerPath = useSlicerStore((s) => s.clearCustomSlicerPath);

  useEffect(() => {
    setCustomSlicerPathInput(customSlicerPath);
  }, [customSlicerPath]);

  useEffect(() => {
    if (
      enableCompletionNotifications &&
      notificationPermission !== "granted"
    ) {
      setEnableCompletionNotifications(false);
    }
  }, [
    enableCompletionNotifications,
    notificationPermission,
    setEnableCompletionNotifications,
  ]);

  const loadPrinterOptions = useCallback(async (
    isCancelled: CancellationCheck = SETTINGS_OPTIONS_NOT_CANCELLED,
  ) => {
    setPrintersLoading(true);
    setPrinterOptionsError(null);
    try {
      const list = await retryAsync(getPrinters, {
        attempts: SETTINGS_OPTIONS_RETRY_ATTEMPTS,
        delayMs: SETTINGS_OPTIONS_RETRY_DELAY_MS,
      });
      if (!isCancelled()) {
        setPrinters(list);
      }
    } catch (error) {
      console.warn("[SettingsPanel] Failed to load printer options", error);
      if (!isCancelled()) {
        setPrinterOptionsError(
          formatSettingsOptionsLoadError(t("settings.printer_options_load_failed"), error),
        );
      }
    } finally {
      if (!isCancelled()) {
        setPrintersLoading(false);
      }
    }
  }, [t]);

  const loadSlicerOptions = useCallback(async (
    isCancelled: CancellationCheck = SETTINGS_OPTIONS_NOT_CANCELLED,
  ) => {
    setSlicersLoading(true);
    setSlicerOptionsError(null);
    try {
      const list = await retryAsync(getSlicers, {
        attempts: SETTINGS_OPTIONS_RETRY_ATTEMPTS,
        delayMs: SETTINGS_OPTIONS_RETRY_DELAY_MS,
      });
      if (!isCancelled()) {
        setSlicers(list);
      }
    } catch (error) {
      console.warn("[SettingsPanel] Failed to load slicer options", error);
      if (!isCancelled()) {
        setSlicerOptionsError(
          formatSettingsOptionsLoadError(t("settings.slicer_options_load_failed"), error),
        );
      }
    } finally {
      if (!isCancelled()) {
        setSlicersLoading(false);
      }
    }
  }, [t]);

  const loadSystemStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const data = await getStats();
      setStats(data);
    } catch {
      /* Offline or mocked test environment — keep graceful fallback */
    } finally {
      setStatsLoading(false);
    }
  }, []);

  // Load printers and slicers on mount.
  useEffect(() => {
    let cancelled = false;

    void loadPrinterOptions(() => cancelled);
    void loadSlicerOptions(() => cancelled);

    return () => { cancelled = true; };
  }, [loadPrinterOptions, loadSlicerOptions]);

  const resolvedSlicerSoftware = resolveSlicerOptionId(slicerSoftware, slicers);
  const resolvedPrinterModel = resolvePrinterOptionId(
    printerModel,
    printers,
    resolvedSlicerSoftware,
  );
  const selectedPrinter = printers.find((p) => p.id === resolvedPrinterModel);
  const resolvedNozzleSize = resolveNozzleSizeOption(
    nozzleSize,
    selectedPrinter,
    resolvedSlicerSoftware,
  );
  const resolvedDeviceProfileId = resolveDeviceProfileOptionId(
    deviceProfileId,
    selectedPrinter,
    resolvedSlicerSoftware,
    resolvedNozzleSize,
  );
  const selectedDeviceProfile =
    selectedPrinter?.device_profiles?.find(
      (profile) => profile.device_profile_id === resolvedDeviceProfileId,
    ) ?? null;
  const selectedSlicer =
    slicers.find((slicer) => slicer.id === resolvedSlicerSoftware) ?? null;
  const selectedPrinterThumbnail = selectedPrinter?.thumbnail?.trim();
  const availableBuildPlates = selectedDeviceProfile?.build_plates ?? [];
  const buildPlateSelection = resolveBuildPlateSelection(
    selectedDeviceProfile?.machine_profile_id ?? "",
    availableBuildPlates.map((plate) => plate.id),
    selectedDeviceProfile?.default_build_plate_id ?? "",
    buildPlateSelections,
  );

  const quickNozzleOptions = useMemo(() => {
    const supported = getPrinterNozzleSizeOptions(
      selectedPrinter,
      resolvedSlicerSoftware,
    );
    return supported.filter((size): size is NozzleSize =>
      SUPPORTED_QUICK_NOZZLES.has(size as NozzleSize),
    );
  }, [resolvedSlicerSoftware, selectedPrinter]);

  useEffect(() => {
    const machineProfileId = selectedDeviceProfile?.machine_profile_id ?? "";
    if (!machineProfileId) {
      return;
    }
    if (!buildPlateSelection.plateId) {
      if (buildPlateId) {
        setBuildPlateForMachine(machineProfileId, "");
        void syncToBackend();
      }
      return;
    }
    if (
      buildPlateId !== buildPlateSelection.plateId ||
      buildPlateSelections[machineProfileId] !== buildPlateSelection.plateId
    ) {
      setBuildPlateForMachine(machineProfileId, buildPlateSelection.plateId);
      void syncToBackend();
    }
  }, [
    buildPlateSelection.plateId,
    buildPlateId,
    buildPlateSelections,
    selectedDeviceProfile?.machine_profile_id,
    setBuildPlateForMachine,
    syncToBackend,
  ]);

  const handleBuildPlateSelect = (plateId: string) => {
    const machineProfileId = selectedDeviceProfile?.machine_profile_id ?? "";
    if (!machineProfileId) {
      return;
    }
    setBuildPlateForMachine(machineProfileId, plateId);
    void syncToBackend();
  };

  useEffect(() => {
    if (slicersLoading || printersLoading || slicers.length === 0 || printers.length === 0) {
      return;
    }

    const nextSlicer = resolveSlicerOptionId(slicerSoftware, slicers);
    const nextPrinter = resolvePrinterOptionId(printerModel, printers, nextSlicer);
    const nextPrinterInfo = printers.find((printer) => printer.id === nextPrinter);
    const nextNozzleSize = resolveNozzleSizeOption(nozzleSize, nextPrinterInfo, nextSlicer);
    const nextDeviceProfileId = resolveDeviceProfileOptionId(
      deviceProfileId,
      nextPrinterInfo,
      nextSlicer,
      nextNozzleSize,
    );

    let didNormalize = false;

    if (nextSlicer && nextSlicer !== slicerSoftware) {
      setSlicerSoftware(nextSlicer);
      didNormalize = true;
    }

    if (nextPrinter && nextPrinter !== printerModel) {
      setPrinterModel(nextPrinter);
      if (nextPrinterInfo) {
        setLastBedLabel(`${nextPrinterInfo.bed_width}×${nextPrinterInfo.bed_depth} mm`);
      }
      didNormalize = true;
    }

    if (nextNozzleSize !== nozzleSize) {
      setNozzleSize(nextNozzleSize as NozzleSize);
      didNormalize = true;
    }

    if (nextDeviceProfileId !== deviceProfileId) {
      setDeviceProfileId(nextDeviceProfileId);
      didNormalize = true;
    }

    if (didNormalize) {
      void syncToBackend();
    }
  }, [
    deviceProfileId,
    printerModel,
    printers,
    printersLoading,
    setDeviceProfileId,
    setLastBedLabel,
    setPrinterModel,
    setNozzleSize,
    setSlicerSoftware,
    nozzleSize,
    slicerSoftware,
    slicers,
    slicersLoading,
    syncToBackend,
  ]);

  const filteredPrinters = filterCompatiblePrinters(printers, resolvedSlicerSoftware);

  const handlePrinterChange = (id: string) => {
    setPrinterModel(id);
    const selected = printers.find((p) => p.id === id);
    if (selected) {
      setLastBedLabel(`${selected.bed_width}×${selected.bed_depth} mm`);
      const nextNozzleSize = resolveNozzleSizeOption(nozzleSize, selected, resolvedSlicerSoftware);
      if (nextNozzleSize !== nozzleSize) {
        setNozzleSize(nextNozzleSize as NozzleSize);
      }
      const nextDeviceProfileId = resolveDeviceProfileOptionId(
        deviceProfileId,
        selected,
        resolvedSlicerSoftware,
        nextNozzleSize,
      );
      if (nextDeviceProfileId !== deviceProfileId) {
        setDeviceProfileId(nextDeviceProfileId);
      }
    }
    syncToBackend();
  };

  const handleSlicerChange = (id: string) => {
    setSlicerSoftware(id);
    const preferredDetectedSlicerId = getDetectedSlicerIdForSoftware(id);
    const nextDetectedSlicerId =
      preferredDetectedSlicerId &&
      detectedSlicers.some((slicer) => slicer.id === preferredDetectedSlicerId)
        ? preferredDetectedSlicerId
        : null;
    if (nextDetectedSlicerId !== selectedDetectedSlicerId) {
      setSelectedDetectedSlicerId(nextDetectedSlicerId);
    }
    const compatible = filterCompatiblePrinters(printers, id);
    const currentStillValid = compatible.some((p) => p.id === resolvedPrinterModel);
    let resolvedPrinter =
      compatible.find((p) => p.id === resolvedPrinterModel) ?? compatible[0];
    if (!currentStillValid && compatible.length > 0) {
      setPrinterModel(compatible[0].id);
      setLastBedLabel(
        `${compatible[0].bed_width}×${compatible[0].bed_depth} mm`,
      );
      resolvedPrinter = compatible[0];
    }
    const nextNozzleSize = resolveNozzleSizeOption(nozzleSize, resolvedPrinter, id);
    if (nextNozzleSize !== nozzleSize) {
      setNozzleSize(nextNozzleSize as NozzleSize);
    }
    const nextDeviceProfileId = resolveDeviceProfileOptionId(
      deviceProfileId,
      resolvedPrinter,
      id,
      nextNozzleSize,
    );
    if (nextDeviceProfileId !== deviceProfileId) {
      setDeviceProfileId(nextDeviceProfileId);
    }
    syncToBackend();
  };

  const handlePrinterNozzleChange = (printer: PrinterInfo, value: string) => {
    if (printer.id !== printerModel) {
      setPrinterModel(printer.id);
      setLastBedLabel(`${printer.bed_width}×${printer.bed_depth} mm`);
    }
    if (value !== nozzleSize) {
      setNozzleSize(value as NozzleSize);
    }
    const nextDeviceProfileId = resolveDeviceProfileOptionId(
      deviceProfileId,
      printer,
      resolvedSlicerSoftware,
      value,
    );
    if (nextDeviceProfileId !== deviceProfileId) {
      setDeviceProfileId(nextDeviceProfileId);
    }
    void syncToBackend();
  };

  const handleSaveCustomSlicerPath = () => {
    void validateAndSaveCustomSlicerPath(customSlicerPathInput);
  };

  const handleClearCustomSlicerPath = () => {
    setCustomSlicerPathInput("");
    clearCustomSlicerPath();
  };

  const handleClearCache = async () => {
    setClearing(true);
    setCacheResult(null);
    try {
      const res = await clearCache();
      const size = res.freed_bytes < 1024 * 1024
        ? `${(res.freed_bytes / 1024).toFixed(1)} KB`
        : `${(res.freed_bytes / (1024 * 1024)).toFixed(1)} MB`;
      setCacheResult(
        t("settings.cache_cleared_detail")
          .replace("{count}", String(res.deleted_files))
          .replace("{size}", size),
      );
    } catch {
      setCacheResult(t("settings.cache_clear_failed"));
    } finally {
      setClearing(false);
    }
  };

  const handleCompletionNotificationsChange = async (enabled: boolean) => {
    if (!enabled) {
      setEnableCompletionNotifications(false);
      return;
    }

    setNotificationPermissionLoading(true);
    const permission = await requestBrowserNotificationPermission();
    setNotificationPermission(permission);
    setEnableCompletionNotifications(permission === "granted");
    setNotificationPermissionLoading(false);
  };

  const handleExportSettingsBackup = () => {
    const s = useSettingsStore.getState();
    const payload = {
      schema: SETTINGS_BACKUP_SCHEMA,
      exportedAt: new Date().toISOString(),
      settings: {
        language: s.language,
        themePreference: s.themePreference,
        headerNavAlignment: s.headerNavAlignment,
        enableBlur: s.enableBlur,
        enableFancyLoading: s.enableFancyLoading,
        enableViewTransitionAnimations: s.enableViewTransitionAnimations,
        enableWittyLoading: s.enableWittyLoading,
        cropEnabled: s.cropEnabled,
        paletteMode: s.paletteMode,
        preserveUploadFilenameFor3mf: s.preserveUploadFilenameFor3mf,
        enableBaseLayerHeightModifier: s.enableBaseLayerHeightModifier,
        enableWipeTowerAutoPlacement: s.enableWipeTowerAutoPlacement,
        enableSolverCacheGridSelection: s.enableSolverCacheGridSelection,
        solverCacheGridResolution: s.solverCacheGridResolution,
        svgPixelsPerMm: s.svgPixelsPerMm,
        materialDeltaE00Tolerance: s.materialDeltaE00Tolerance,
        autoReplaceGradientBanding: s.autoReplaceGradientBanding,
        enableSmoothVectorPreview: s.enableSmoothVectorPreview,
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "samina-settings-backup.json";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    setBackupFeedback({
      tone: "success",
      message: t("settings.backup_exported_msg"),
    });
  };

  const handleImportSettingsBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        schema?: unknown;
        settings?: Record<string, unknown>;
      };
      if (
        !parsed ||
        parsed.schema !== SETTINGS_BACKUP_SCHEMA ||
        !parsed.settings ||
        typeof parsed.settings !== "object"
      ) {
        setBackupFeedback({
          tone: "error",
          message: t("settings.backup_invalid_msg"),
        });
        return;
      }
      const data = parsed.settings;
      const store = useSettingsStore.getState();
      if (data.language === "zh" || data.language === "en") store.setLanguage(data.language);
      if (
        data.themePreference === "light" ||
        data.themePreference === "dark" ||
        data.themePreference === "system"
      ) {
        store.setThemePreference(data.themePreference);
      }
      if (data.headerNavAlignment === "center" || data.headerNavAlignment === "left") {
        store.setHeaderNavAlignment(data.headerNavAlignment);
      }
      if (typeof data.enableBlur === "boolean") store.setEnableBlur(data.enableBlur);
      if (typeof data.enableFancyLoading === "boolean") store.setEnableFancyLoading(data.enableFancyLoading);
      if (typeof data.enableViewTransitionAnimations === "boolean") {
        store.setEnableViewTransitionAnimations(data.enableViewTransitionAnimations);
      }
      if (typeof data.enableWittyLoading === "boolean") store.setEnableWittyLoading(data.enableWittyLoading);
      if (typeof data.cropEnabled === "boolean") store.setCropEnabled(data.cropEnabled);
      if (data.paletteMode === "swatch" || data.paletteMode === "card") {
        store.setPaletteMode(data.paletteMode);
      }
      if (typeof data.preserveUploadFilenameFor3mf === "boolean") {
        store.setPreserveUploadFilenameFor3mf(data.preserveUploadFilenameFor3mf);
      }
      if (typeof data.enableBaseLayerHeightModifier === "boolean") {
        store.setEnableBaseLayerHeightModifier(data.enableBaseLayerHeightModifier);
      }
      if (typeof data.enableWipeTowerAutoPlacement === "boolean") {
        store.setEnableWipeTowerAutoPlacement(data.enableWipeTowerAutoPlacement);
      }
      if (typeof data.enableSolverCacheGridSelection === "boolean") {
        store.setEnableSolverCacheGridSelection(data.enableSolverCacheGridSelection);
      }
      if (
        typeof data.solverCacheGridResolution === "number" &&
        SOLVER_CACHE_GRID_RESOLUTIONS.includes(
          data.solverCacheGridResolution as SolverCacheGridResolution,
        )
      ) {
        store.setSolverCacheGridResolution(
          data.solverCacheGridResolution as SolverCacheGridResolution,
        );
      }
      if (typeof data.svgPixelsPerMm === "number") {
        store.setSvgPixelsPerMm(data.svgPixelsPerMm);
      }
      if (typeof data.materialDeltaE00Tolerance === "number") {
        store.setMaterialDeltaE00Tolerance(data.materialDeltaE00Tolerance);
      }
      if (typeof data.autoReplaceGradientBanding === "boolean") {
        store.setAutoReplaceGradientBanding(data.autoReplaceGradientBanding);
      }
      if (typeof data.enableSmoothVectorPreview === "boolean") {
        store.setEnableSmoothVectorPreview(data.enableSmoothVectorPreview);
      }
      void store.syncToBackend();
      setBackupFeedback({
        tone: "success",
        message: t("settings.backup_imported_msg"),
      });
    } catch {
      setBackupFeedback({
        tone: "error",
        message: t("settings.backup_invalid_msg"),
      });
    }
  };

  const handleResetDefaults = () => {
    const store = useSettingsStore.getState();
    store.setThemePreference(DEFAULT_SETTINGS.themePreference);
    store.setHeaderNavAlignment(DEFAULT_SETTINGS.headerNavAlignment);
    store.setEnableBlur(DEFAULT_SETTINGS.enableBlur);
    store.setEnableFancyLoading(DEFAULT_SETTINGS.enableFancyLoading);
    store.setEnableViewTransitionAnimations(
      DEFAULT_SETTINGS.enableViewTransitionAnimations,
    );
    store.setEnableWittyLoading(DEFAULT_SETTINGS.enableWittyLoading);
    store.setCropEnabled(DEFAULT_SETTINGS.cropEnabled);
    store.setPaletteMode(DEFAULT_SETTINGS.paletteMode);
    store.setPreserveUploadFilenameFor3mf(DEFAULT_SETTINGS.preserveUploadFilenameFor3mf);
    store.setEnableBaseLayerHeightModifier(DEFAULT_SETTINGS.enableBaseLayerHeightModifier);
    store.setEnableWipeTowerAutoPlacement(DEFAULT_SETTINGS.enableWipeTowerAutoPlacement);
    store.setEnableSolverCacheGridSelection(DEFAULT_SETTINGS.enableSolverCacheGridSelection);
    store.setSolverCacheGridResolution(DEFAULT_SETTINGS.solverCacheGridResolution);
    store.resetSvgPixelsPerMm();
    store.setMaterialDeltaE00Tolerance(DEFAULT_SETTINGS.materialDeltaE00Tolerance);
    store.setAutoReplaceGradientBanding(DEFAULT_SETTINGS.autoReplaceGradientBanding);
    store.setEnableSmoothVectorPreview(DEFAULT_SETTINGS.enableSmoothVectorPreview);
    void store.syncToBackend();
    setConfirmingReset(false);
    setBackupFeedback({
      tone: "success",
      message: t("settings.reset_defaults_done_msg"),
    });
  };

  const completionNotificationStatus =
    COMPLETION_NOTIFICATION_STATUS[notificationPermission];

  const settingsCategories: SettingsCategory[] = useMemo(
    () => [
      {
        id: "device",
        label: t("settings.category_device"),
        description: t("settings.category_device_desc"),
      },
      {
        id: "general",
        label: t("settings.category_general"),
        description: t("settings.category_general_desc"),
      },
      {
        id: "conversion",
        label: t("settings.category_conversion"),
        description: t("settings.category_conversion_desc"),
      },
      {
        id: "maintenance",
        label: t("settings.category_maintenance"),
        description: t("settings.category_maintenance_desc"),
      },
    ],
    [t],
  );

  const searchIndex = useMemo<SettingsSearchMatch[]>(() => {
    const labelByCat = new Map(settingsCategories.map((c) => [c.id, c.label]));
    const item = (
      id: string,
      category: SettingsCategoryId,
      groupKey: string,
      titleKey: string,
    ): SettingsSearchMatch => ({
      id,
      category,
      categoryLabel: labelByCat.get(category) ?? category,
      groupTitle: t(groupKey),
      title: t(titleKey),
    });
    return [
      item("current-device", "device", "settings.group_device_hardware", "settings.current_device_heading"),
      item("quick-nozzle", "device", "settings.group_device_hardware", "settings.quick_nozzle_label"),
      item("build-plate", "device", "settings.group_device_hardware", "settings.build_plate"),
      item("wipe-tower", "device", "settings.group_device_export", "settings.wipe_tower_auto_placement"),
      item("base-modifier", "device", "settings.group_device_export", "settings.base_layer_height_modifier"),
      item("slicer-detect", "device", "settings.group_device_slicer_app", "settings.detected_slicers_label"),
      item("manual-slicer", "device", "settings.group_device_slicer_app", "settings.manual_setup_heading"),
      item("theme", "general", "settings.group_general_appearance", "settings.theme_mode_heading"),
      item("language", "general", "settings.group_general_appearance", "settings.language_label"),
      item("nav-align", "general", "settings.group_general_appearance", "settings.header_nav_alignment_heading"),
      item("blur", "general", "settings.group_general_appearance", "settings.enable_blur_heading"),
      item("fancy-loading", "general", "settings.group_general_appearance", "settings.enable_fancy_loading_heading"),
      item("view-transition", "general", "settings.group_general_appearance", "settings.enable_view_transition_heading"),
      item("witty-loading", "general", "settings.group_general_appearance", "settings.witty_loading"),
      item("crop", "general", "settings.group_general_workflow", "settings.crop_enabled_heading"),
      item("palette-mode", "general", "settings.group_general_workflow", "settings.palette_mode_heading"),
      item("notifications", "general", "settings.group_general_workflow", "settings.completion_notifications_heading"),
      item("preserve-filename", "general", "settings.group_general_files", "settings.preserve_upload_filename_heading"),
      item("delta-e", "conversion", "settings.group_conversion_color", "settings.material_delta_e00_tolerance_heading"),
      item("solver-density", "conversion", "settings.group_conversion_color", "settings.solver_cache_density_heading"),
      item("gradient-banding", "conversion", "settings.group_conversion_color", "settings.auto_replace_gradient_heading"),
      item("svg-clarity", "conversion", "settings.group_conversion_geometry", "settings.svg_pixels_per_mm_heading"),
      item("smooth-vector", "conversion", "settings.group_conversion_preview", "settings.smooth_vector_preview_heading"),
      item("check-update", "maintenance", "settings.group_maintenance_updates", "update_check_btn"),
      item("backup-reset", "maintenance", "settings.group_maintenance_backup", "settings.export_settings_btn"),
      item("cache", "maintenance", "settings.group_maintenance_cache", "settings.cache"),
    ];
  }, [settingsCategories, t]);

  const searchMatches = useMemo(() => {
    const q = searchQuery.normalize("NFKC").trim().toLocaleLowerCase();
    if (!q) return [];
    return searchIndex.filter((entry) =>
      `${entry.title} ${entry.groupTitle} ${entry.categoryLabel}`
        .normalize("NFKC")
        .toLocaleLowerCase()
        .includes(q),
    );
  }, [searchIndex, searchQuery]);

  const handleCategoryChange = (category: SettingsCategoryId) => {
    setActiveCategory(category);
    setMachineDialogOpen(false);
    setConfirmingReset(false);
  };

  return (
    <motion.aside
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={MD3_PANEL_TRANSITION}
      data-testid="settings-panel"
      className="settings-workspace flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] sm:grid-cols-[13rem_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)] lg:grid-cols-[15.5rem_minmax(0,1fr)]">
        <SettingsCategoryNav
          ariaLabel={t("settings.category_nav_label")}
          categories={settingsCategories}
          activeCategory={activeCategory}
          onChange={handleCategoryChange}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t("settings.search_placeholder")}
          searchClearLabel={t("settings.search_clear")}
          searchMatches={searchMatches}
          searchEmptyLabel={t("settings.search_empty")}
          onSelectSearchMatch={(match) => {
            handleCategoryChange(match.category);
            setSearchQuery("");
          }}
        />

        <div
          key={activeCategory}
          id={`settings-category-panel-${activeCategory}`}
          role="region"
          aria-labelledby={`settings-category-${activeCategory}`}
          tabIndex={0}
          className="dock-scrollbar min-h-0 min-w-0 overflow-auto overscroll-y-contain px-5 py-6 sm:px-7 lg:px-10"
        >
          <header className="mx-auto mb-7 w-full max-w-4xl border-b panel-divider pb-5">
            <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
              {settingsCategories.find((category) => category.id === activeCategory)?.label}
            </h2>
            <p className="mt-1.5 text-sm leading-6 text-slate-500 dark:text-slate-400">
              {settingsCategories.find((category) => category.id === activeCategory)?.description}
            </p>
          </header>

          {(hasLegacyLuminaSettings || legacyMigrationReport) && (
            <div
              data-testid="legacy-settings-migration-banner"
              className="mx-auto mb-6 w-full max-w-4xl"
            >
              <StatusBanner
                tone={
                  legacyMigrationReport?.status === "invalid"
                    ? "warning"
                    : legacyMigrationReport?.status === "migrated"
                      ? "success"
                      : "info"
                }
                title={
                  legacyMigrationReport
                    ? legacyMigrationReport.status === "migrated"
                      ? t("settings.legacy_migration_done_title")
                      : legacyMigrationReport.status === "invalid"
                        ? t("settings.legacy_migration_invalid")
                        : t("settings.legacy_migration_not_found")
                    : t("settings.legacy_migration_title")
                }
                action={
                  legacyMigrationReport ? (
                    <Button
                      data-testid="dismiss-legacy-migration-btn"
                      label={t("settings.legacy_migration_dismiss")}
                      variant="secondary"
                      size="sm"
                      onClick={() => setLegacyMigrationReport(null)}
                    />
                  ) : (
                    <Button
                      data-testid="import-legacy-settings-btn"
                      label={t("settings.legacy_migration_import_btn")}
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        const report = importLegacyLuminaSettings();
                        setLegacyMigrationReport(report);
                        void migrateLegacyBackendSettings().catch(() => {
                          /* best effort backend migration alongside localStorage import */
                        });
                      }}
                    />
                  )
                }
              >
                {legacyMigrationReport ? (
                  <div
                    data-testid="legacy-settings-migration-report"
                    className="mt-1 space-y-1 text-xs"
                  >
                    <div className="flex flex-wrap gap-3">
                      <span>
                        {t("settings.legacy_migration_migrated_count").replace(
                          "{count}",
                          String(legacyMigrationReport.migratedFields.length),
                        )}
                      </span>
                      <span>
                        {t("settings.legacy_migration_unknown_count").replace(
                          "{count}",
                          String(legacyMigrationReport.unknownFields.length),
                        )}
                      </span>
                      {legacyMigrationReport.legacyPreserved && (
                        <span>{t("settings.legacy_migration_preserved")}</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="mt-1 text-xs">
                    {t("settings.legacy_migration_desc")}
                  </p>
                )}
              </StatusBanner>
            </div>
          )}

          {/* ==================== 1. DEVICE & SLICER ==================== */}
          {activeCategory === "device" && (
            <section
              data-tutorial="device-settings"
              className="settings-content md3-reveal mx-auto flex w-full max-w-4xl flex-col gap-7 pb-8"
            >
              {/* Group 1.1: Hardware & Build Plate */}
              <SettingsGroup
                testId="settings-group-device-hardware"
                title={t("settings.group_device_hardware")}
                description={t("settings.group_device_hardware_desc")}
              >
                <div className="flex flex-col gap-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-50">
                      <span>{t("settings.current_device_heading")}</span>
                      <HelpDot
                        title={t("settings.current_device_heading")}
                        description={t("settings.current_device_description")}
                        wikiPath={WIKI_DOCS.deviceAndSlicer}
                      />
                    </h3>
                  </div>

                  {slicerOptionsError && (
                    <StatusBanner
                      role="alert"
                      tone="error"
                      action={(
                        <Button
                          label={t("widget_retry")}
                          variant="secondary"
                          size="sm"
                          loading={slicersLoading}
                          onClick={() => { void loadSlicerOptions(); }}
                        />
                      )}
                    >
                      {slicerOptionsError}
                    </StatusBanner>
                  )}
                  {printerOptionsError && (
                    <StatusBanner
                      role="alert"
                      tone="error"
                      action={(
                        <Button
                          label={t("widget_retry")}
                          variant="secondary"
                          size="sm"
                          loading={printersLoading}
                          onClick={() => { void loadPrinterOptions(); }}
                        />
                      )}
                    >
                      {printerOptionsError}
                    </StatusBanner>
                  )}

                  <div
                    data-testid="machine-adapter-summary"
                    className="grid gap-4 py-1 md:grid-cols-[minmax(0,1fr)_auto] md:items-center"
                  >
                    <div className="flex min-w-0 items-center gap-4">
                      <div
                        className={`flex size-24 shrink-0 items-center justify-center ${
                          selectedPrinterThumbnail
                            ? "rounded-none bg-transparent"
                            : "rounded-[8px] bg-[var(--surface-card)]"
                        }`}
                      >
                        {selectedPrinterThumbnail ? (
                          <PrinterThumbnail
                            path={selectedPrinterThumbnail}
                            alt={selectedPrinter?.display_name ?? ""}
                          />
                        ) : (
                          <span className="text-sm font-semibold text-slate-400 dark:text-slate-500">
                            {printersLoading
                              ? t("settings.machine_options_loading")
                              : t("settings.machine_thumbnail_fallback")}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                          {selectedSlicer && (
                            <SlicerLogo slicerId={selectedSlicer.id} />
                          )}
                          <span className="truncate">
                            {selectedSlicer?.display_name ??
                              resolvedSlicerSoftware ??
                              t("settings.machine_options_loading")}
                          </span>
                        </div>
                        <h4 className="mt-1 truncate text-base font-semibold text-slate-900 dark:text-slate-50">
                          {selectedPrinter?.display_name ??
                            resolvedPrinterModel ??
                            t("settings.machine_options_loading")}
                        </h4>
                        {selectedPrinter && (
                          <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-600 dark:text-slate-300">
                            <span className="rounded-full bg-[var(--md-surface-container)] px-2.5 py-0.5 tabular-nums">
                              {t("settings.bed_size")}: {selectedPrinter.bed_width}
                              &times;{selectedPrinter.bed_depth} {t("common_unit_mm")}
                            </span>
                            <span className="rounded-full bg-[var(--md-surface-container)] px-2.5 py-0.5 tabular-nums">
                              {t("settings.nozzle_size")}: {resolvedNozzleSize}{" "}
                              {t("common_unit_mm")}
                            </span>
                          </div>
                        )}
                        {selectedDeviceProfile && (
                          <p className="mt-2 truncate text-xs text-slate-500 dark:text-slate-400">
                            {t("settings.device_profile")}:{" "}
                            {selectedDeviceProfile.source_profile_name}
                          </p>
                        )}
                        {resolvedSlicerSoftware === "PrusaSlicer" && (
                          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                            {t("settings.prusa_preview_help")}
                          </p>
                        )}
                      </div>
                    </div>
                    <Button
                      label={t("settings.change_device")}
                      onClick={() => setMachineDialogOpen(true)}
                      disabled={
                        printersLoading ||
                        slicersLoading ||
                        filteredPrinters.length === 0
                      }
                      className="w-full md:w-auto"
                    />
                  </div>
                </div>

                {/* Quick Nozzle Switcher */}
                {selectedPrinter && quickNozzleOptions.length > 1 && (
                  <div
                    data-testid="settings-quick-nozzle-row"
                    className="flex flex-wrap items-center justify-between gap-3 border-t panel-divider pt-5"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                        {t("settings.quick_nozzle_label")}
                      </span>
                      <HelpDot
                        title={t("settings.quick_nozzle_label")}
                        description={t("settings.quick_nozzle_hint")}
                      />
                    </div>
                    <div
                      role="group"
                      aria-label={t("settings.quick_nozzle_label")}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--md-surface-container)] p-1"
                    >
                      {quickNozzleOptions.map((size) => {
                        const active = resolvedNozzleSize === size;
                        return (
                          <button
                            key={size}
                            type="button"
                            data-testid={`settings-quick-nozzle-${size}`}
                            aria-pressed={active}
                            onClick={() => handlePrinterNozzleChange(selectedPrinter, size)}
                            className={cx(
                              "rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
                              active
                                ? "bg-[var(--md-pink)] font-semibold text-[var(--md-on-pink)]"
                                : "text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]",
                            )}
                          >
                            {`${size} ${t("common_unit_mm")}`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <BuildPlateSelector
                  label={t("settings.build_plate")}
                  hint={t("settings.build_plate_hint")}
                  plates={availableBuildPlates}
                  selectedId={buildPlateSelection.plateId}
                  onSelect={handleBuildPlateSelect}
                  language={language}
                />

                {buildPlateSelection.fellBack && (
                  <StatusBanner tone="warning">
                    {t("settings.build_plate_fallback")}
                  </StatusBanner>
                )}
              </SettingsGroup>

              {/* Group 1.2: 3MF Export Behavior */}
              <SettingsGroup
                testId="settings-group-device-export"
                title={t("settings.group_device_export")}
                description={t("settings.group_device_export_desc")}
              >
                <Custom3mfTemplateSettings />

                <div
                  data-testid="wipe-tower-auto-placement-row"
                  className="flex items-center justify-between gap-4 border-t panel-divider pt-5"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {t("settings.wipe_tower_auto_placement")}
                    </span>
                    <HelpDot
                      title={t("settings.wipe_tower_auto_placement")}
                      description={t("settings.wipe_tower_auto_placement_desc")}
                      placement="left"
                    />
                  </div>
                  <Switch
                    checked={enableWipeTowerAutoPlacement}
                    onChange={(enabled) => {
                      setEnableWipeTowerAutoPlacement(enabled);
                      void syncToBackend();
                    }}
                    ariaLabel={t("settings.wipe_tower_auto_placement")}
                  />
                </div>

                {supportsLayerConfigRanges(resolvedSlicerSoftware) && (
                  <div
                    data-testid="base-layer-height-modifier-row"
                    className="flex items-center justify-between gap-4 border-t panel-divider pt-5"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                        {t("settings.base_layer_height_modifier")}
                      </span>
                      <HelpDot
                        title={t("settings.base_layer_height_modifier")}
                        description={t("settings.base_layer_height_modifier_desc")}
                        wikiPath={WIKI_DOCS.baseLayerModifier}
                        placement="left"
                      />
                    </div>
                    <Switch
                      checked={enableBaseLayerHeightModifier}
                      onChange={(enabled) => {
                        setEnableBaseLayerHeightModifier(enabled);
                        void syncToBackend();
                      }}
                      ariaLabel={t("settings.base_layer_height_modifier")}
                    />
                  </div>
                )}
              </SettingsGroup>

              {/* Group 1.3: Local Slicer Integration */}
              <SettingsGroup
                testId="settings-group-device-slicer-app"
                title={t("settings.group_device_slicer_app")}
                description={t("settings.group_device_slicer_app_desc")}
              >
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {t("settings.detected_slicers_label")}
                    </span>
                    <Button
                      data-testid="settings-detect-slicers-btn"
                      label={t("settings.detect_slicers_btn")}
                      variant="secondary"
                      size="sm"
                      loading={isDetectingSlicers}
                      onClick={() => { void detectSlicers(); }}
                    />
                  </div>
                  {detectedSlicers.length === 0 ? (
                    <p className="text-xs leading-5 text-[var(--md-on-surface-variant)]">
                      {t("settings.detected_slicers_none")}
                    </p>
                  ) : (
                    <ul className="flex flex-wrap gap-2">
                      {detectedSlicers.map((item) => (
                        <li
                          key={item.id}
                          className="inline-flex items-center gap-2 rounded-full bg-[var(--md-surface-container)] px-3 py-1 text-xs font-medium text-[var(--md-on-surface)]"
                        >
                          <span>{item.display_name}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="border-t panel-divider pt-5">
                  <div className="relative flex min-h-11 items-center gap-1.5 pr-7">
                    <button
                      type="button"
                      aria-label={t("settings.manual_setup_heading")}
                      aria-expanded={manualSetupOpen}
                      aria-controls="settings-manual-slicer-setup"
                      onClick={() => setManualSetupOpen((open) => !open)}
                      className="absolute inset-0 flex items-center justify-end text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <DisclosureChevron expanded={manualSetupOpen} />
                    </button>
                    <h3 className="pointer-events-none relative min-w-0 text-sm font-medium text-slate-700 dark:text-slate-200">
                      {t("settings.manual_setup_heading")}
                    </h3>
                    <div className="relative shrink-0">
                      <HelpDot
                        title={t("settings.manual_setup_heading")}
                        ariaLabel={t("settings.manual_setup_description")}
                        description={`${t("settings.manual_setup_description")}\n\n${t("settings.custom_slicer_path_help")}`}
                        wikiPath={WIKI_DOCS.deviceAndSlicer}
                      />
                    </div>
                  </div>

                  {manualSetupOpen && (
                    <div
                      id="settings-manual-slicer-setup"
                      className="md3-reveal mt-3 flex flex-col gap-3"
                    >
                      <div>
                        <label
                          htmlFor="custom-slicer-path"
                          className="text-sm font-medium text-slate-700 dark:text-slate-200"
                        >
                          {t("settings.custom_slicer_path")}
                        </label>
                      </div>
                      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto]">
                        <input
                          id="custom-slicer-path"
                          value={customSlicerPathInput}
                          onChange={(event) =>
                            setCustomSlicerPathInput(event.target.value)
                          }
                          placeholder={t("settings.custom_slicer_path_placeholder")}
                          className={workstationInputClass}
                        />
                        <Button
                          label={t("settings.custom_slicer_save")}
                          onClick={handleSaveCustomSlicerPath}
                          loading={isValidatingCustomPath}
                          disabled={!customSlicerPathInput.trim()}
                          variant="primary"
                        />
                        <Button
                          label={t("settings.custom_slicer_clear")}
                          onClick={handleClearCustomSlicerPath}
                          variant="secondary"
                          disabled={!customSlicerPath && !customSlicerPathInput}
                        />
                      </div>
                      {customPathMessage && (
                        <StatusBanner tone="success">
                          {customPathMessage}
                        </StatusBanner>
                      )}
                      {customPathError && (
                        <StatusBanner tone="error">
                          {customPathError}
                        </StatusBanner>
                      )}
                    </div>
                  )}
                </div>
              </SettingsGroup>
            </section>
          )}

          {/* ==================== 2. APPEARANCE & GENERAL ==================== */}
          {activeCategory === "general" && (
            <section
              className="settings-content md3-reveal mx-auto flex w-full max-w-4xl flex-col gap-7 pb-8"
            >
              {/* Group 2.1: Appearance & Layout */}
              <SettingsGroup
                testId="settings-group-general-appearance"
                title={t("settings.group_general_appearance")}
                description={t("settings.group_general_appearance_desc")}
              >
                <div
                  data-testid="settings-theme-section"
                  className="flex flex-col gap-3"
                >
                  <div className="flex items-center gap-1.5">
                    <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {t("settings.theme_mode_heading")}
                    </h3>
                    <HelpDot
                      title={t("settings.theme_mode_heading")}
                      description={t("settings.theme_mode_desc")}
                    />
                  </div>
                  <RadioGroup
                    label={t("settings.theme_mode_heading")}
                    value={themePreference}
                    options={[
                      { value: "light", label: t("settings.theme_light") },
                      { value: "dark", label: t("settings.theme_dark") },
                      { value: "system", label: t("settings.theme_system") },
                    ]}
                    onChange={(value) => {
                      if (value === "light" || value === "dark" || value === "system") {
                        setThemePreference(value as ThemePreference);
                      }
                    }}
                  />
                </div>

                <div
                  data-testid="settings-language-section"
                  className="border-t panel-divider pt-5"
                >
                  <Dropdown
                    label={t("settings.language_label")}
                    value={language}
                    options={[
                      { value: "zh", label: t("settings.language_zh") },
                      { value: "en", label: t("settings.language_en") },
                    ]}
                    onChange={(value) => {
                      if (value === "zh" || value === "en") setLanguage(value);
                    }}
                  />
                </div>

                <InterfaceScaleSetting />

                <HeaderNavAlignmentSetting />

                <div
                  data-testid="settings-blur-section"
                  className="flex items-center justify-between gap-4 border-t panel-divider pt-5"
                >
                  <div className="min-w-0">
                    <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                      <span>{t("settings.enable_blur_heading")}</span>
                      <HelpDot
                        title={t("settings.enable_blur_heading")}
                        description={t("settings.enable_blur_desc")}
                      />
                    </h3>
                  </div>
                  <Switch
                    checked={enableBlur}
                    onChange={setEnableBlur}
                    ariaLabel={t("settings.enable_blur_heading")}
                  />
                </div>

                <div
                  data-testid="settings-fancy-loading-section"
                  className="flex items-center justify-between gap-4 border-t panel-divider pt-5"
                >
                  <div className="min-w-0">
                    <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                      <span>{t("settings.enable_fancy_loading_heading")}</span>
                      <HelpDot
                        title={t("settings.enable_fancy_loading_heading")}
                        description={t("settings.enable_fancy_loading_desc")}
                      />
                    </h3>
                  </div>
                  <Switch
                    checked={enableFancyLoading}
                    onChange={setEnableFancyLoading}
                    ariaLabel={t("settings.enable_fancy_loading_heading")}
                  />
                </div>

                <div
                  data-testid="settings-view-transition-section"
                  className="flex items-center justify-between gap-4 border-t panel-divider pt-5"
                >
                  <div className="min-w-0">
                    <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                      <span>{t("settings.enable_view_transition_heading")}</span>
                      <HelpDot
                        title={t("settings.enable_view_transition_heading")}
                        description={t("settings.enable_view_transition_desc")}
                      />
                    </h3>
                  </div>
                  <Switch
                    checked={enableViewTransitionAnimations}
                    onChange={setEnableViewTransitionAnimations}
                    ariaLabel={t("settings.enable_view_transition_heading")}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 border-t panel-divider pt-5">
                  <div className="min-w-0">
                    <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                      <span>{t("settings.witty_loading")}</span>
                      <HelpDot
                        title={t("settings.witty_loading")}
                        description={t("settings.witty_loading_desc")}
                        wikiPath={WIKI_DOCS.wittyLoading}
                      />
                    </h3>
                  </div>
                  <Switch
                    checked={enableWittyLoading}
                    onChange={setEnableWittyLoading}
                    ariaLabel={t("settings.witty_loading")}
                  />
                </div>
              </SettingsGroup>

              {/* Group 2.2: Workflow & Interaction */}
              <SettingsGroup
                testId="settings-group-general-workflow"
                title={t("settings.group_general_workflow")}
                description={t("settings.group_general_workflow_desc")}
              >
                <div
                  data-testid="settings-crop-enabled-section"
                  className="flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                      <span>{t("settings.crop_enabled_heading")}</span>
                      <HelpDot
                        title={t("settings.crop_enabled_heading")}
                        description={t("settings.crop_enabled_desc")}
                      />
                    </h3>
                  </div>
                  <Switch
                    checked={cropEnabled}
                    onChange={setCropEnabled}
                    ariaLabel={t("settings.crop_enabled_heading")}
                  />
                </div>

                <div
                  data-testid="settings-palette-mode-section"
                  className="flex flex-col gap-3 border-t panel-divider pt-5"
                >
                  <div className="flex items-center gap-1.5">
                    <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {t("settings.palette_mode_heading")}
                    </h3>
                    <HelpDot
                      title={t("settings.palette_mode_heading")}
                      description={t("settings.palette_mode_desc")}
                    />
                  </div>
                  <RadioGroup
                    label={t("settings.palette_mode_heading")}
                    value={paletteMode}
                    options={[
                      { value: "swatch", label: t("settings.palette_mode_swatch") },
                      { value: "card", label: t("settings.palette_mode_card") },
                    ]}
                    onChange={(value) => {
                      if (value === "swatch" || value === "card") {
                        setPaletteMode(value);
                      }
                    }}
                  />
                </div>

                <div
                  data-testid="settings-completion-notifications-section"
                  className="flex flex-col gap-4 border-t panel-divider pt-5"
                >
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
                          {t("settings.completion_notifications_heading")}
                        </h3>
                        <HelpDot
                          title={t("settings.completion_notifications_heading")}
                          description={[
                            t("settings.completion_notifications_description"),
                            t("settings.completion_notifications_hint"),
                            ...(["info", "success"].includes(completionNotificationStatus.tone)
                              ? [t(completionNotificationStatus.translationKey)]
                              : []),
                          ].join("\n\n")}
                        />
                      </div>
                    </div>
                    <Switch
                      checked={enableCompletionNotifications}
                      onChange={(enabled) => {
                        void handleCompletionNotificationsChange(enabled);
                      }}
                      disabled={
                        notificationPermissionLoading ||
                        notificationPermission === "unsupported"
                      }
                      ariaLabel={t("settings.completion_notifications_heading")}
                    />
                  </div>
                  {(completionNotificationStatus.tone === "warning" ||
                    completionNotificationStatus.tone === "error") && (
                    <StatusBanner
                      tone={completionNotificationStatus.tone}
                      role={
                        completionNotificationStatus.tone === "error"
                          ? "alert"
                          : undefined
                      }
                    >
                      {t(completionNotificationStatus.translationKey)}
                    </StatusBanner>
                  )}
                </div>
              </SettingsGroup>

              {/* Group 2.3: Export Files & Save Directory */}
              <SettingsGroup
                testId="settings-group-general-files"
                title={t("settings.group_general_files")}
                description={t("settings.group_general_files_desc")}
              >
                <div
                  data-testid="settings-preserve-upload-filename-section"
                  className="flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                      <span>{t("settings.preserve_upload_filename_heading")}</span>
                      <HelpDot
                        title={t("settings.preserve_upload_filename_heading")}
                        description={t("settings.preserve_upload_filename_description")}
                      />
                    </h3>
                  </div>
                  <Switch
                    checked={preserveUploadFilenameFor3mf}
                    onChange={setPreserveUploadFilenameFor3mf}
                    ariaLabel={t("settings.preserve_upload_filename_heading")}
                  />
                </div>

                <GeneratedFileDirectorySetting />
              </SettingsGroup>
            </section>
          )}

          {/* ==================== 3. CONVERSION & PRECISION ==================== */}
          {activeCategory === "conversion" && (
            <section
              data-testid="settings-advanced-section"
              className="settings-content md3-reveal mx-auto flex w-full max-w-4xl flex-col gap-7 pb-8"
            >
              {/* Group 3.1: Color Matching & Solver */}
              <SettingsGroup
                testId="settings-group-conversion-color"
                title={t("settings.group_conversion_color")}
                description={t("settings.group_conversion_color_desc")}
              >
                <div
                  data-testid="settings-material-delta-e00-tolerance-section"
                  className="flex flex-col gap-4"
                >
                  <div>
                    <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {t("settings.material_delta_e00_tolerance_heading")}
                    </h3>
                  </div>
                  <Slider
                    label={t("settings.material_delta_e00_tolerance_label")}
                    tooltip={`${t("settings.material_delta_e00_tolerance_description")}\n\n${t("settings.material_delta_e00_tolerance_hint")}`}
                    value={materialDeltaE00Tolerance}
                    min={MATERIAL_DELTA_E00_TOLERANCE_MIN}
                    max={MATERIAL_DELTA_E00_TOLERANCE_MAX}
                    step={MATERIAL_DELTA_E00_TOLERANCE_STEP}
                    displayDecimals={1}
                    minInputWidthCh={4}
                    onChange={setMaterialDeltaE00Tolerance}
                  />
                </div>

                <div
                  data-testid="settings-solver-cache-density-section"
                  className="flex flex-col gap-4 border-t panel-divider pt-5"
                >
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                        <span>{t("settings.solver_cache_density_heading")}</span>
                        <HelpDot
                          title={t("settings.solver_cache_density_heading")}
                          description={`${t("settings.solver_cache_density_description")}\n\n${t("settings.solver_cache_density_tip")}`}
                          wikiPath={WIKI_DOCS.solverCacheDensity}
                          placement="left"
                        />
                      </h3>
                    </div>
                    <Switch
                      checked={enableSolverCacheGridSelection}
                      onChange={setEnableSolverCacheGridSelection}
                      ariaLabel={t("settings.solver_cache_density_heading")}
                    />
                  </div>
                  {enableSolverCacheGridSelection ? (
                    <div
                      data-testid="settings-solver-cache-density-dropdown-row"
                      className={dependentGroupClass}
                    >
                      <Dropdown
                        label={t("settings.solver_cache_density_select_label")}
                        value={String(solverCacheGridResolution)}
                        onChange={(value) =>
                          setSolverCacheGridResolution(
                            Number(value) as SolverCacheGridResolution,
                          )
                        }
                        options={SOLVER_CACHE_GRID_RESOLUTIONS.map((grid) => ({
                          value: String(grid),
                          label: t(`settings.solver_cache_density_option_${grid}`),
                        }))}
                      />
                    </div>
                  ) : (
                    <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">
                      {t("settings.solver_cache_density_default_hint")}
                    </p>
                  )}
                </div>

                <div
                  data-testid="settings-auto-replace-gradient-section"
                  className="flex flex-col gap-4 border-t panel-divider pt-5"
                >
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                        <span>{t("settings.auto_replace_gradient_heading")}</span>
                        <HelpDot
                          title={t("settings.auto_replace_gradient_heading")}
                          description={`${t("settings.auto_replace_gradient_description")}\n\n${t("settings.auto_replace_gradient_tip")}`}
                          wikiPath={WIKI_DOCS.autoGradientReplacement}
                          placement="left"
                        />
                      </h3>
                    </div>
                    <Switch
                      checked={autoReplaceGradientBanding}
                      onChange={setAutoReplaceGradientBanding}
                      ariaLabel={t("settings.auto_replace_gradient_heading")}
                    />
                  </div>
                </div>
              </SettingsGroup>

              {/* Group 3.2: Vector Sampling & Micro-Hole Geometry */}
              <SettingsGroup
                testId="settings-group-conversion-geometry"
                title={t("settings.group_conversion_geometry")}
                description={t("settings.group_conversion_geometry_desc")}
              >
                <div
                  data-testid="settings-svg-raster-density-section"
                  className="flex flex-col gap-4"
                >
                  <div>
                    <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {t("settings.svg_pixels_per_mm_heading")}
                    </h3>
                  </div>
                  <div className="grid gap-3 min-[960px]:grid-cols-[minmax(0,1fr)_max-content]">
                    <Slider
                      label={t("settings.svg_pixels_per_mm_label")}
                      tooltip={`${t("settings.svg_pixels_per_mm_tip")}\n\n${t("settings.svg_pixels_per_mm_default_hint")}`}
                      wikiPath={WIKI_DOCS.svgRasterDensity}
                      value={svgPixelsPerMm}
                      min={SVG_PIXELS_PER_MM_MIN}
                      max={SVG_PIXELS_PER_MM_MAX}
                      step={SVG_PIXELS_PER_MM_STEP}
                      displayDecimals={1}
                      minInputWidthCh={4}
                      unit={t("common_unit_px_per_mm")}
                      onChange={setSvgPixelsPerMm}
                    />
                    <Button
                      label={t("settings.svg_pixels_per_mm_reset")}
                      onClick={resetSvgPixelsPerMm}
                      variant="secondary"
                      disabled={svgPixelsPerMm === SVG_PIXELS_PER_MM_DEFAULT}
                      className="w-full min-[960px]:w-auto min-[960px]:min-w-max min-[960px]:self-end"
                    />
                  </div>
                </div>

                <SvgHoleCompensationSettings />
              </SettingsGroup>

              {/* Group 3.3: 3D Preview Rendering */}
              <SettingsGroup
                testId="settings-group-conversion-preview"
                title={t("settings.group_conversion_preview")}
                description={t("settings.group_conversion_preview_desc")}
              >
                <div
                  data-testid="settings-smooth-vector-preview-section"
                  className="flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
                        {t("settings.smooth_vector_preview_heading")}
                      </h3>
                      <HelpDot
                        title={t("settings.smooth_vector_preview_heading")}
                        description={`${t("settings.smooth_vector_preview_description")}\n\n${t("settings.smooth_vector_preview_hint")}`}
                        ariaLabel={t("settings.smooth_vector_preview_help_aria")}
                      />
                    </div>
                  </div>
                  <Switch
                    checked={enableSmoothVectorPreview}
                    onChange={setEnableSmoothVectorPreview}
                    ariaLabel={t("settings.smooth_vector_preview_heading")}
                  />
                </div>
              </SettingsGroup>
            </section>
          )}

          {/* ==================== 4. STORAGE & MAINTENANCE ==================== */}
          {activeCategory === "maintenance" && (
            <section
              className="settings-content md3-reveal mx-auto flex w-full max-w-4xl flex-col gap-7 pb-8"
            >
              {/* Group 4.0: Software Updates (GitHub Releases) */}
              <SettingsGroup
                testId="settings-group-maintenance-updates"
                title={t("settings.group_maintenance_updates")}
                description={t("settings.group_maintenance_updates_desc")}
              >
                <UpdateCheckSection testIdPrefix="settings-update" />
              </SettingsGroup>

              {/* Group 4.1: Local Data & Usage Overview */}
              <SettingsGroup
                testId="settings-group-maintenance-overview"
                title={t("settings.group_maintenance_overview")}
                description={t("settings.group_maintenance_overview_desc")}
              >
                <div className="flex flex-col gap-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-xl bg-[var(--md-surface-container)] px-4 py-3">
                      <p className="text-xs text-[var(--md-on-surface-variant)]">
                        {t("settings.stat_material_presets")}
                      </p>
                      <p
                        data-testid="settings-stat-material-presets"
                        className="mt-1 text-xl font-semibold tabular-nums text-[var(--md-on-surface)]"
                      >
                        {materialPresetCount}
                      </p>
                    </div>
                    <div className="rounded-xl bg-[var(--md-surface-container)] px-4 py-3">
                      <p className="text-xs text-[var(--md-on-surface-variant)]">
                        {t("settings.stat_process_presets")}
                      </p>
                      <p
                        data-testid="settings-stat-process-presets"
                        className="mt-1 text-xl font-semibold tabular-nums text-[var(--md-on-surface)]"
                      >
                        {customProcessPresetCount}
                      </p>
                    </div>
                    <div className="rounded-xl bg-[var(--md-surface-container)] px-4 py-3">
                      <p className="text-xs text-[var(--md-on-surface-variant)]">
                        {t("settings.stat_total_conversions")}
                      </p>
                      <p
                        data-testid="settings-stat-conversions"
                        className="mt-1 text-xl font-semibold tabular-nums text-[var(--md-on-surface)]"
                      >
                        {stats ? stats.conversions : "—"}
                      </p>
                    </div>
                  </div>
                  <div>
                    <Button
                      data-testid="settings-refresh-stats-btn"
                      label={t("settings.stat_refresh_btn")}
                      variant="secondary"
                      size="sm"
                      loading={statsLoading}
                      onClick={() => { void loadSystemStats(); }}
                    />
                  </div>
                </div>
              </SettingsGroup>

              {/* Group 4.2: Settings Backup & Reset */}
              <SettingsGroup
                testId="settings-group-maintenance-backup"
                title={t("settings.group_maintenance_backup")}
                description={t("settings.group_maintenance_backup_desc")}
              >
                <div className="flex flex-col gap-3">
                  <input
                    ref={backupFileInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(event) => { void handleImportSettingsBackup(event); }}
                  />
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button
                      data-testid="settings-export-json-btn"
                      label={t("settings.export_settings_btn")}
                      variant="secondary"
                      size="sm"
                      onClick={handleExportSettingsBackup}
                    />
                    <Button
                      data-testid="settings-import-json-btn"
                      label={t("settings.import_settings_btn")}
                      variant="secondary"
                      size="sm"
                      onClick={() => backupFileInputRef.current?.click()}
                    />
                    {confirmingReset ? (
                      <>
                        <Button
                          data-testid="settings-reset-defaults-confirm-btn"
                          label={t("settings.reset_defaults_confirm_btn")}
                          variant="primary"
                          size="sm"
                          onClick={handleResetDefaults}
                        />
                        <Button
                          label={t("basic_lut_picker_cancel")}
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmingReset(false)}
                        />
                      </>
                    ) : (
                      <Button
                        data-testid="settings-reset-defaults-btn"
                        label={t("settings.reset_defaults_btn")}
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setConfirmingReset(true);
                          setBackupFeedback(null);
                        }}
                      />
                    )}
                  </div>
                  {backupFeedback && (
                    <StatusBanner tone={backupFeedback.tone}>
                      {backupFeedback.message}
                    </StatusBanner>
                  )}
                </div>
              </SettingsGroup>

              {/* Group 4.3: Cache Cleanup */}
              <SettingsGroup
                testId="settings-group-maintenance-cache"
                title={t("settings.group_maintenance_cache")}
                description={t("settings.group_maintenance_cache_desc")}
              >
                <div className="flex flex-col gap-4">
                  <div>
                    <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                      <span>{t("settings.cache")}</span>
                      <HelpDot
                        title={t("settings.cache")}
                        description={t("settings.cache_summary")}
                        wikiPath={WIKI_DOCS.cacheMaintenance}
                      />
                    </h3>
                  </div>
                  <div>
                    <Button
                      label={t("settings.clear_cache")}
                      onClick={handleClearCache}
                      loading={clearing}
                      variant="secondary"
                      className="w-full sm:w-auto"
                    />
                  </div>
                  {cacheResult && (
                    <StatusBanner
                      tone={
                        cacheResult === t("settings.cache_clear_failed")
                          ? "error"
                          : "success"
                      }
                    >
                      {cacheResult}
                    </StatusBanner>
                  )}
                </div>
              </SettingsGroup>
            </section>
          )}
        </div>
      </div>

      <MachineSelectionDialog
        open={machineDialogOpen}
        printers={filteredPrinters}
        slicers={slicers}
        printersLoading={printersLoading}
        slicersLoading={slicersLoading}
        slicerSoftware={resolvedSlicerSoftware}
        printerModel={resolvedPrinterModel}
        nozzleSize={resolvedNozzleSize}
        onSlicerChange={handleSlicerChange}
        onPrinterChange={handlePrinterChange}
        onPrinterNozzleChange={handlePrinterNozzleChange}
        onClose={() => setMachineDialogOpen(false)}
      />
    </motion.aside>
  );
}
