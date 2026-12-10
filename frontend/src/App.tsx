import { useState, useEffect, useCallback, useRef, Suspense, Component, lazy } from "react";
import type { ReactNode } from "react";
import apiClient from "./api/client";
import { useApplicationMenuCommand, useApplicationMenuLanguage } from "./integrations/applicationMenu";
import type { HealthResponse } from "./api/types";
import { trackLuminaEvent } from "./analytics/umami";
import { useAutoPreview } from "./hooks/useAutoPreview";
import { useVectorPreviewRenderer } from "./hooks/useVectorPreviewRenderer";
import { useAnnouncement } from "./hooks/useAnnouncement";
import { usePuzzleLayoutPreview } from "./hooks/usePuzzleLayoutPreview";
import { useSessionLease } from "./hooks/useSessionLease";
import { usePlateSessionLease } from "./hooks/usePlateSessionLease";
import { useColorcheckerArtifactLease } from "./hooks/useColorcheckerArtifactLease";
import { useActionHistoryBootstrap } from "./hooks/useActionHistoryBootstrap";
import { useReproMode } from "./hooks/useReproMode";
import { useWorkspaceMode } from "./hooks/useWorkspaceMode";
import { useHeaderNavFit } from "./hooks/useHeaderNavFit";
import { useDocumentThemeClass } from "./hooks/useDocumentThemeClass";
import { useOutsideInteraction } from "./hooks/useOutsideInteraction";
import { useSharedSettingsPersistence } from "./hooks/useSharedSettingsPersistence";
import { useConversionPreferences } from "./hooks/useConversionPreferences";
import LoadingSpinner from "./components/LoadingSpinner";
import { I18nProvider, useI18n } from "./i18n/context";
import { ErrorTicketPrompt } from "./components/ErrorTicketPrompt";
import { buildErrorTicketDescription } from "./utils/errorTicketDescription";
import { useErrorTicketPromptCapture } from "./hooks/useErrorTicketPromptCapture";
import { useErrorTicketPromptStore } from "./stores/errorTicketPromptStore";
import { HeaderMenu } from "./components/HeaderMenu";
import { LanguageToggle } from "./components/LanguageToggle";
import { ThemeToggle } from "./components/ThemeToggle";
import { TutorialHost } from "./components/tutorial/TutorialHost";
import StudioWorkspacePage from "./studio/StudioWorkspacePage";
import { useWidgetStore, WIDGET_REGISTRY, TAB_WIDGET_MAP, CONVERTER_SUB_TAB_WIDGET_MAP } from "./stores/widgetStore";
import TabNavBar, { hasSubTabs } from "./components/widget/TabNavBar";
import SubTabBar from "./components/widget/SubTabBar";
import AlignedNavStrip from "./components/widget/AlignedNavStrip";
import {
  HEADER_NAV_GRID_CLASS,
  primaryTabsCellClass,
  primaryTabsCellShift,
  subTabRowJustifyClass,
  subTabsCenterShift,
} from "./components/widget/headerNavLayout";
import { useSettingsStore } from "./stores/settingsStore";
import { useSingleStageStore } from "./stores/singleStageStore";
import { useExtractorStore } from "./stores/extractorStore";
import { useUpdateStore } from "./stores/updateStore";
import { collectConverterKeepFileIds, useConverterStore } from "./stores/converter";
import { useShallow } from "zustand/react/shallow";
import {
  electronAPI,
  useElectronGeneratedFileDirectorySync,
  useElectronLanguageSync,
} from "./integrations/electron";
import {
  HEADER_ICON_BUTTON_CLASS,
  HEADER_MENU_PANEL_CLASS,
} from "./components/ui/headerControls";
import { HeaderTooltip } from "./components/ui/HeaderTooltip";

declare const __LUMINA_VERSION__: string | undefined;

const HEALTH_RECHECK_MS = 5_000;
const HEALTH_STARTUP_INITIAL_MS = 250;
const HEALTH_STARTUP_MAX_MS = 1_000;
const Scene3D = lazy(() => import("./components/Scene3D"));
const WidgetWorkspace = lazy(() =>
  import("./components/widget/WidgetWorkspace").then((m) => ({ default: m.WidgetWorkspace })),
);
const ImageEditorWorkspacePage = lazy(() => import("./studio/ImageEditorWorkspacePage"));
const ModelTextureWorkspacePage = lazy(() => import("./studio/ModelTextureWorkspacePage"));
const CalibrationPanel = lazy(() => import("./components/CalibrationPanel"));
const ExtractorPanel = lazy(() => import("./components/ExtractorPanel"));
const ExtractorCanvas = lazy(() => import("./components/ExtractorCanvas"));
const GradientCardGeneratePanel = lazy(() => import("./components/GradientCardGeneratePanel"));
const MaterialCloudSyncPanel = lazy(() => import("./components/MaterialCloudSyncPanel"));
const MaterialLibraryPanel = lazy(() => import("./components/MaterialLibraryPanel"));
const MaterialEntryViews = lazy(() =>
  import("./components/MaterialToolsViews").then((m) => ({ default: m.MaterialEntryViews })),
);
const MaterialRecipeViews = lazy(() =>
  import("./components/MaterialToolsViews").then((m) => ({ default: m.MaterialRecipeViews })),
);
const LutCloudSyncPanel = lazy(() => import("./components/LutCloudSyncPanel"));
const LutLibraryPanel = lazy(() => import("./components/LutLibraryPanel"));
const LutComparePanel = lazy(() => import("./components/LutComparePanel"));
const LutManagerPanel = lazy(() => import("./components/LutManagerPanel"));
const LutDetailsPanel = lazy(() => import("./components/LutDetailsPanel"));
const FiveColorQueryPanel = lazy(() => import("./components/FiveColorQueryPanel"));
const SettingsPanel = lazy(() => import("./components/SettingsPanel"));
const WorkshopPanel = lazy(() => import("./workshop/WorkshopPanel"));
const AboutDialog = lazy(() => import("./credits/AboutDialog"));
const UpdateCheckDialog = lazy(() =>
  import("./components/UpdateCheckPanel").then((m) => ({ default: m.UpdateCheckDialog })),
);
const AnnouncementDialog = lazy(() => import("./components/ui/AnnouncementDialog"));
const BugReportModal = lazy(() =>
  import("./components/BugReportModal").then((m) => ({ default: m.BugReportModal })),
);
const ColorcheckerConfirmDialogExtractor = lazy(() => import("./components/ColorcheckerConfirmDialog"));
const NativeMaterialSelectionDialog = lazy(() => import("./components/ui/NativeMaterialSelectionDialog"));

/* ---------- Error Boundary ---------- */

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class SceneErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

/* ---------- Widget Toggle Buttons ---------- */

import { AnimatePresence, motion } from "framer-motion";
import { MD3_POPOVER_TRANSITION } from "./utils/motion";

function WidgetToggles() {
  const { t } = useI18n();
  const toggleVisible = useWidgetStore((s) => s.toggleVisible);
  const resetLayout = useWidgetStore((s) => s.resetLayout);
  const activeTab = useWidgetStore((s) => s.activeTab);
  const activeConverterSubTab = useWidgetStore((s) => s.activeConverterSubTab);
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const closeDropdown = useCallback(() => setIsOpen(false), []);

  useOutsideInteraction(dropdownRef, closeDropdown, isOpen);

  // Filter to only show widgets belonging to the current TAB page.
  // For the converter, narrow further by the active sub-tab so users cannot
  // toggle on a widget that the current sub-tab will not render — that was
  // confusing ("why doesn't this panel appear after I enabled it?").
  // 对于「图像转换」主 tab，再按当前二级 sub-tab 收窄；否则用户能开启一个
  // 实际不会渲染的 widget，造成「我开了为什么看不到」的困惑。
  const activeWidgetIds =
    activeTab === "converter"
      ? (CONVERTER_SUB_TAB_WIDGET_MAP[activeConverterSubTab] as readonly import("./types/widget").WidgetId[])
      : (TAB_WIDGET_MAP[activeTab] ?? []);
  const visibleWidgetIds = useWidgetStore(
    useShallow((s) => activeWidgetIds.filter((id) => s.widgets[id]?.visible))
  );
  const filteredRegistry = WIDGET_REGISTRY.filter((c) => activeWidgetIds.includes(c.id));

  const hasWidgets = filteredRegistry.length > 0;

  return (
    <div className={`relative${hasWidgets ? '' : ' invisible pointer-events-none'}`} ref={dropdownRef}>
      <button
        data-testid="panel-controls-toggle"
        className={`inline-flex h-9 shrink-0 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]
          ${isOpen ? 'border-transparent bg-[var(--md-pink)] text-[var(--md-on-pink)]' : 'border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] hover:text-[var(--md-on-surface)]'}
        `}
        style={{ WebkitTapHighlightColor: 'transparent' }}
        onClick={() => setIsOpen(!isOpen)}
        aria-label={t("app_panel_controls")}
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
        </svg>
        <span className="hidden sm:inline">{t("app_panel_controls")}</span>
        <svg
          className={`w-4 h-4 transition-transform duration-150 ease-out ${isOpen ? 'rotate-180' : ''}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {hasWidgets && (
        <AnimatePresence>
          {isOpen && (
            <motion.div
              initial={{ opacity: 0, y: -6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.97 }}
              transition={MD3_POPOVER_TRANSITION}
              className={`${HEADER_MENU_PANEL_CLASS} w-56`}
            >
              {filteredRegistry.map((config) => {
                const isActive = visibleWidgetIds.includes(config.id);
                return (
                  <button
                    key={config.id}
                    data-testid={`widget-toggle-${config.id}`}
                    className={`
                      flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium tracking-wide transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]
                      ${
                        isActive
                          ? "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                          : "bg-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-[var(--nav-chip-hover)]"
                      }
                    `}
                    onClick={() => toggleVisible(config.id)}
                  >
                    <span
                      className={`w-2 h-2 rounded-full transition-colors duration-150 ${isActive ? 'bg-[var(--md-primary)]' : 'bg-slate-300 dark:bg-slate-600'}`}
                    />
                    {t(config.titleKey)}
                  </button>
                );
              })}

              <div className="mx-2 my-2 h-0.5 shrink-0 bg-[var(--surface-divider)]" />

              <button
                data-testid="widget-reset-layout"
                className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold tracking-wide transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]
                  bg-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-[var(--nav-chip-hover)]"
                onClick={() => {
                  resetLayout();
                  setIsOpen(false);
                }}
              >
                <svg className="w-4 h-4 ml-0.5 text-slate-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                {t("app_reset_layout")}
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </div>
  );
}

/* ---------- App Content (inside I18nProvider) ---------- */

function AppContent({ connected }: { connected: boolean | null }) {
  const { t } = useI18n();
  const announcement = useAnnouncement();
  const converterSessionId = useConverterStore((s) => s.sessionId);
  const converterKeepFileIds = useConverterStore(
    useShallow((s) => collectConverterKeepFileIds(s)),
  );
  const singleStageSessionId = useSingleStageStore((s) => s.sessionId);
  useSessionLease(converterSessionId, "converter", converterKeepFileIds);
  usePlateSessionLease(converterSessionId);
  useSessionLease(singleStageSessionId, "single_stage");
  useActionHistoryBootstrap();
  useAutoPreview();
  useVectorPreviewRenderer();
  usePuzzleLayoutPreview();
  useElectronLanguageSync();
  useApplicationMenuLanguage();
  useElectronGeneratedFileDirectorySync();
  useSharedSettingsPersistence();
  useDocumentThemeClass();
  useConversionPreferences();
  const workspace = useWorkspaceMode();
  const reproMode = useReproMode();
  const headerNavAlignment = useSettingsStore((s) => s.headerNavAlignment);
  const openUpdateDialog = useUpdateStore((s) => s.openDialog);
  const updateDialogOpen = useUpdateStore((s) => s.dialogOpen);
  const hasUpdateAvailable = useUpdateStore((s) => s.status === "available");
  const mergedTitlebar = electronAPI?.platform === "darwin" || electronAPI?.platform === "win32";
  const headerRef = useRef<HTMLElement>(null);
  const headerContentProbeRef = useRef<HTMLSpanElement>(null);
  const headerBrandLogoRef = useRef<HTMLImageElement>(null);
  const headerBrandTitleRef = useRef<HTMLHeadingElement>(null);
  const headerToolsRef = useRef<HTMLDivElement>(null);
  const primaryTabsRef = useRef<HTMLElement>(null);
  const windowControlsProbeRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (electronAPI?.platform !== "darwin" || !electronAPI.alignTrafficLights) return;
    const alignTrafficLights = electronAPI.alignTrafficLights;
    const header = headerRef.current;
    const logo = headerBrandLogoRef.current;
    const controlsProbe = windowControlsProbeRef.current;
    if (!header || !logo || !controlsProbe) return;
    const align = () => {
      const bounds = logo.getBoundingClientRect();
      void alignTrafficLights(bounds.top + bounds.height / 2, controlsProbe.getBoundingClientRect().height)
        .catch(() => { /* Keep the native title bar if the host is unavailable. */ });
    };
    const observer = new ResizeObserver(align);
    observer.observe(header);
    observer.observe(logo);
    observer.observe(controlsProbe);
    window.addEventListener("resize", align);
    const unsubscribe = electronAPI.onInterfaceScaleChanged?.(align);
    align();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", align);
      unsubscribe?.();
    };
  }, []);
  const headerNavFit = useHeaderNavFit(headerNavAlignment, {
    header: headerRef,
    contentWidthProbe: headerContentProbeRef,
    brandLogo: headerBrandLogoRef,
    brandTitle: headerBrandTitleRef,
    primaryTabs: primaryTabsRef,
    tools: headerToolsRef,
  });
  const headerPaddingXClass = workspace.isCompact
    ? "px-3 sm:px-4"
    : "px-3 sm:px-4 lg:px-6";

  const [announcementReady, setAnnouncementReady] = useState(false);
  const [bugReportOpen, setBugReportOpen] = useState(false);
  const [infoPage, setInfoPage] = useState<"about" | "credits" | null>(null);
  const infoOpen = infoPage !== null;
  const restoreInfoFocus = useRef<(() => void) | null>(null);
  const openAbout = useCallback((restoreFocus?: () => void) => {
    if (!restoreInfoFocus.current) {
      const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      restoreInfoFocus.current = restoreFocus ?? (() => previous?.isConnected && previous.focus({ preventScroll: true }));
    }
    setInfoPage("about");
  }, []);
  const closeAbout = useCallback(() => setInfoPage(null), []);
  useEffect(() => {
    if (infoOpen) return;
    restoreInfoFocus.current?.();
    restoreInfoFocus.current = null;
  }, [infoOpen]);
  useApplicationMenuCommand("about", openAbout);
  const [bugReportPreset, setBugReportPreset] = useState("");
  const errorTicketPrompt = useErrorTicketPromptStore((s) => s.pending);
  const dismissErrorTicketPrompt = useErrorTicketPromptStore((s) => s.dismiss);
  const suppressErrorTicketPrompt = useErrorTicketPromptStore((s) => s.suppressForSession);
  useErrorTicketPromptCapture(!reproMode.enabled);
  const openBugReport = useCallback(
    (preset: string) => {
      dismissErrorTicketPrompt();
      setBugReportPreset(preset);
      setBugReportOpen(true);
    },
    [dismissErrorTicketPrompt],
  );
  const closeBugReport = useCallback(() => {
    // Errors raised while the report form was open are already covered by it.
    // 填写工单期间产生的错误已包含在本次工单中，关闭时一并清除提示。
    dismissErrorTicketPrompt();
    setBugReportOpen(false);
    setBugReportPreset("");
  }, [dismissErrorTicketPrompt]);
  const activeTab = useWidgetStore((s) => s.activeTab);
  const activeConverterSubTab = useWidgetStore((s) => s.activeConverterSubTab);
  const setActiveTab = useWidgetStore((s) => s.setActiveTab);
  const ConverterWorkspace = activeConverterSubTab === "advanced" ? WidgetWorkspace : StudioWorkspacePage;
  const modelTextureActive = activeTab === "model-texture";
  const [modelTextureVisited, setModelTextureVisited] = useState(modelTextureActive);
  useEffect(() => {
    if (modelTextureActive) setModelTextureVisited(true);
  }, [modelTextureActive]);
  const converterEntrySequence = useRef(0);
  const [deferredConverterEntry, setDeferredConverterEntry] = useState<number | null>(null);

  useEffect(() => {
    if (activeTab !== "converter") setDeferredConverterEntry(null);
  }, [activeTab]);

  const handleIndicatorAnimationComplete = useCallback((tab: typeof activeTab) => {
    if (tab !== "converter") return;
    // Ignore completion from an earlier entry interrupted by another click.
    setDeferredConverterEntry((current) => current === deferredConverterEntry ? null : current);
  }, [deferredConverterEntry]);
  const extractorColorcheckerFullIds = useExtractorStore(
    useShallow((s) => [
      s.colorchecker_phase === "done" ? s.calibratedFullFileId : null,
      s.colorchecker_phase === "confirming"
        ? s.previousCalibratedFullFileId
        : null,
    ]),
  );
  const extractorColorcheckerPreviewUrls = useExtractorStore(
    useShallow((s) => [
      s.colorchecker_phase === "done"
        ? s.calibratedPreviewUrl ?? s.imagePreviewUrl
        : null,
      s.colorchecker_phase === "done" && s.calibratedFullFileId
        ? s.originalPreviewUrl
        : null,
      s.colorchecker_phase === "confirming" ? s.imagePreviewUrl : null,
      s.colorchecker_phase === "confirming" ? s.calibratedPreviewUrl : null,
    ]),
  );
  const gradientColorcheckerFullIds = useSingleStageStore(
    useShallow((s) => [s.whiteColorcheckerFileId, s.blackColorcheckerFileId]),
  );
  const gradientColorcheckerPreviewUrls = useSingleStageStore(
    useShallow((s) => [
      s.whiteColorcheckerFileId ? s.whiteImagePreviewUrl : null,
      s.blackColorcheckerFileId ? s.blackImagePreviewUrl : null,
      s.whiteColorcheckerFileId ? s.originalWhitePreviewUrl : null,
      s.blackColorcheckerFileId ? s.originalBlackPreviewUrl : null,
    ]),
  );
  useColorcheckerArtifactLease([
    ...extractorColorcheckerFullIds,
    ...gradientColorcheckerFullIds,
  ], true, [
    ...extractorColorcheckerPreviewUrls,
    ...gradientColorcheckerPreviewUrls,
  ]);
  const clearMaterialVerification = useSingleStageStore(
    (s) => s.clearMaterialVerification,
  );

  // Clicking the gradient-card extract sub-tab from navigation starts a fresh
  // extraction and clears stale verification state. Re-verification from the
  // material library bypasses this handler by setting the store directly.
  // 用户从导航栏点击「提取耗材」视为全新提取，清除遗留校验状态；耗材库再次校验
  // 直接调 store，不受这里影响。
  const handleTabChange = useCallback(
    (tab: typeof activeTab) => {
      if (tab !== activeTab) {
        const entry = ++converterEntrySequence.current;
        setDeferredConverterEntry(tab === "converter" ? entry : null);
      }
      if (tab === "gradient-card-extract") {
        clearMaterialVerification();
      }
      setActiveTab(tab);
    },
    [activeTab, setActiveTab, clearMaterialVerification],
  );

  useApplicationMenuCommand('settings', () => handleTabChange('settings'));
  useApplicationMenuCommand('report', () => openBugReport(''), !reproMode.enabled);

  useEffect(() => {
    trackLuminaEvent("lumina_tab_view", {
      active_tab: activeTab,
      converter_sub_tab:
        activeTab === "converter" ? activeConverterSubTab : null,
      workspace_mode: workspace.mode,
    });
  }, [activeTab, activeConverterSubTab, workspace.mode]);

  useEffect(() => {
    const timer = window.setTimeout(() => setAnnouncementReady(true), 600);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--md-surface)] text-[var(--md-on-surface)]">
      <header
        ref={headerRef}
        inert={infoOpen}
        aria-hidden={infoOpen || undefined}
        style={electronAPI?.platform === "darwin" ? {
          paddingLeft: "calc(env(titlebar-area-x, 80px) + 12px)",
        } : electronAPI?.platform === "win32" ? {
          paddingRight: "calc(100% - env(titlebar-area-x, 0px) - env(titlebar-area-width, calc(100% - 148px)) + 12px)",
          minHeight: "max(3rem, env(titlebar-area-height, 48px))",
        } : undefined}
        className={`${mergedTitlebar ? "desktop-titlebar min-h-12" : ""} relative z-50 grid items-center gap-x-6 gap-y-2 border-b panel-divider bg-[var(--md-surface-container-low)] ${headerPaddingXClass} ${
          workspace.isCompact ? "py-1.5" : "py-2"
        } ${HEADER_NAV_GRID_CLASS}`}
      >
        {electronAPI?.platform === "darwin" && (
          <span
            ref={windowControlsProbeRef}
            aria-hidden="true"
            className="pointer-events-none invisible absolute w-0"
            style={{ height: "env(titlebar-area-height, 0px)" }}
          />
        )}
        <span
          ref={headerContentProbeRef}
          aria-hidden="true"
          className="pointer-events-none col-span-full row-start-1 h-0 self-start"
        />
        <div className="relative z-20 col-start-1 row-start-1 flex w-max items-center justify-self-start">
          <img
            ref={headerBrandLogoRef}
            src="/samina-logo.png"
            alt={t("app_logo_alt")}
            draggable={false}
            className="h-8 w-8 shrink-0 object-contain brightness-0 opacity-85 dark:brightness-100 dark:opacity-100"
          />
          {/* Collapses to zero width when the tabs need the room; the title
              keeps its natural width inside so it can still be measured. */}
          <div
            data-testid="header-brand-title"
            className={`overflow-hidden ${headerNavFit.showBrandTitle ? "" : "max-w-0"}`}
          >
            <h1
              ref={headerBrandTitleRef}
              className={`brand-serif-title w-max whitespace-nowrap pl-3 leading-none ${workspace.isCompact ? "hidden text-[1.40625rem] md:block" : "hidden text-[1.5625rem] sm:block"}`}
            >
              {t("app_header_title")}
            </h1>
          </div>
        </div>

        {/* Right Side: Controls */}
        <div
          ref={headerToolsRef}
          className="desktop-titlebar-controls relative z-20 col-start-3 row-start-1 flex w-max items-center gap-2 justify-self-end"
        >
          {!modelTextureActive && (activeTab !== "converter" || activeConverterSubTab === "advanced") && <WidgetToggles />}
          <ThemeToggle variant="header" />
          <HeaderTooltip label={t("tab.settings")}>
            <button
              type="button"
              data-testid="tab-settings"
              data-tutorial="nav-settings"
              aria-label={t("tab.settings")}
              aria-pressed={activeTab === "settings"}
              onClick={() => handleTabChange("settings")}
              className={
                activeTab === "settings"
                  ? "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-transparent bg-[var(--md-pink)] text-[var(--md-on-pink)] transition-[background-color,color,transform] duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  : `${HEADER_ICON_BUTTON_CLASS} active:scale-95 transition-[background-color,color,border-color,transform] duration-150`
              }
            >
              <svg
                aria-hidden="true"
                className="h-4 w-4"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth="1.8"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                />
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                />
              </svg>
            </button>
          </HeaderTooltip>
          <HeaderMenu
            backendStatus={connected === null ? "checking" : connected ? "ok" : "fail"}
            reproTicketId={reproMode.enabled ? reproMode.ticketId : null}
            hasUpdateAvailable={hasUpdateAvailable}
            onReportBug={() => openBugReport("")}
            onOpenAbout={openAbout}
            onCheckUpdates={() => openUpdateDialog(true)}
          />
        </div>

        {/* Primary tabs: same row as brand and tools when they fit */}
        <div className={`relative ${primaryTabsCellClass(headerNavAlignment, headerNavFit.singleRow)}`}>
          <AlignedNavStrip
            alignment={headerNavAlignment}
            centerShift={primaryTabsCellShift(headerNavFit)}
          >
            <TabNavBar
              navRef={primaryTabsRef}
              activeTab={activeTab}
              onTabChange={handleTabChange}
              onIndicatorAnimationComplete={handleIndicatorAnimationComplete}
              compact={workspace.isCompact}
            />
          </AlignedNavStrip>
          {headerNavFit.singleRow && headerNavAlignment === "left" && (
            <div
              aria-hidden="true"
              data-testid="header-brand-decal"
              className="pointer-events-none relative z-0 -my-2 ml-4 hidden min-w-0 flex-1 select-none self-stretch overflow-hidden md:block"
              style={{
                maskImage:
                  "linear-gradient(to right, transparent 0%, rgba(0,0,0,0.95) 18%, #000 94%, transparent 100%)",
                WebkitMaskImage:
                  "linear-gradient(to right, transparent 0%, rgba(0,0,0,0.95) 18%, #000 94%, transparent 100%)",
              }}
            >
              <img
                src="/samina-header-decal-light.png"
                alt=""
                draggable={false}
                className="pointer-events-none absolute right-0 top-1/2 block h-[145%] w-auto max-w-none -translate-y-1/2 opacity-85 dark:hidden"
              />
              <img
                src="/samina-header-decal.png"
                alt=""
                draggable={false}
                className="pointer-events-none absolute right-0 top-1/2 hidden h-[145%] w-auto max-w-none -translate-y-1/2 opacity-90 dark:block"
              />
            </div>
          )}
        </div>
      </header>

      <main inert={infoOpen} aria-hidden={infoOpen || undefined}
        style={{ visibility: infoOpen ? "hidden" : undefined }}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-50 dark:bg-slate-950">
        {hasSubTabs(activeTab) && (
          <div
            data-testid="sub-tab-row"
            className={`flex shrink-0 border-b panel-divider bg-slate-200 py-0.5 dark:bg-slate-950 ${headerPaddingXClass} ${subTabRowJustifyClass(headerNavAlignment)}`}
            style={
              headerNavAlignment === "left"
                ? { paddingLeft: headerNavFit.primaryTabsInsetPx }
                : { paddingLeft: headerNavFit.paddingLeft, paddingRight: headerNavFit.paddingRight }
            }
          >
            <AlignedNavStrip
              alignment={headerNavAlignment}
              centerShift={subTabsCenterShift(headerNavFit)}
            >
              <SubTabBar
                activeTab={activeTab}
                onTabChange={handleTabChange}
                compact={workspace.isCompact}
              />
            </AlignedNavStrip>
          </div>
        )}

        <div className="relative min-h-0 flex-1">
        {/* Converter: WidgetWorkspace + Scene3D */}
        {activeTab === 'converter' && (
          <div className="h-full min-h-0">
            <Suspense fallback={<LoadingSpinner />}>
              <ConverterWorkspace>
                <SceneErrorBoundary
                  fallback={
                    <div className="absolute inset-0 flex items-center justify-center bg-slate-50 dark:bg-slate-950">
                      <p className="text-red-400 text-sm">{t("app_3d_scene_error")}</p>
                    </div>
                  }
                >
                  <Suspense fallback={<LoadingSpinner />}>
                    <Scene3D deferInitialization={deferredConverterEntry !== null} suspended={infoOpen} />
                  </Suspense>
                </SceneErrorBoundary>
              </ConverterWorkspace>
            </Suspense>
          </div>
        )}

        {(modelTextureActive || modelTextureVisited) && (
          <div className="absolute inset-0" hidden={!modelTextureActive}>
            <SceneErrorBoundary fallback={<div role="alert" className="p-4 text-sm">{t("app_3d_scene_error")}</div>}>
              <Suspense fallback={<LoadingSpinner />}>
                <ModelTextureWorkspacePage active={modelTextureActive && !infoOpen} />
              </Suspense>
            </SceneErrorBoundary>
          </div>
        )}

        {(activeTab === 'image-editor' || activeTab === 'vectorizer') && (
          <div className="h-full min-h-0">
            <Suspense fallback={<LoadingSpinner />}>
              <ImageEditorWorkspacePage
                initialView={activeTab === 'vectorizer' ? 'vectorizer' : undefined}
                onBack={() => handleTabChange('converter')}
              />
            </Suspense>
          </div>
        )}

        <Suspense fallback={<LoadingSpinner />}>
          {activeTab === 'calibration' && <CalibrationPanel />}
          {activeTab === 'gradient-card-generate' && <GradientCardGeneratePanel />}
          {activeTab === 'gradient-card-extract' && <MaterialEntryViews />}
          {activeTab === 'material-library' && <MaterialLibraryPanel />}
          {activeTab === 'material-cloud-sync' && <MaterialCloudSyncPanel />}
          {activeTab === 'material-recipe' && <MaterialRecipeViews />}

          {activeTab === 'extractor' && (
            <div className="flex h-full min-h-0 flex-col xl:flex-row">
              <ExtractorPanel />
              <div className="relative min-h-[min(54vh,40rem)] flex-1 overflow-hidden border-t border-slate-200/70 dark:border-slate-800/80 xl:min-h-0 xl:border-l xl:border-t-0">
                <ExtractorCanvas />
              </div>
            </div>
          )}

          {activeTab === 'lut-library' && <LutLibraryPanel />}
          {activeTab === 'lut-manager' && <LutManagerPanel />}
          {activeTab === 'lut-cloud-sync' && <LutCloudSyncPanel />}
          {activeTab === 'lut-details' && <LutDetailsPanel />}
          {activeTab === 'lut-compare' && <LutComparePanel />}
          {activeTab === 'five-color' && (
            <div className="flex h-full min-h-0">
              <FiveColorQueryPanel />
            </div>
          )}
          {activeTab === 'workshop' && <WorkshopPanel />}
          {activeTab === 'settings' && <SettingsPanel />}
        </Suspense>
        </div>
      </main>
      {infoPage && <Suspense fallback={<LoadingSpinner />}><AboutDialog page={infoPage} onNavigate={setInfoPage} onClose={closeAbout} /></Suspense>}
      {updateDialogOpen && <Suspense fallback={null}><UpdateCheckDialog /></Suspense>}
      {!infoOpen && announcementReady && announcement.visible && (
        <Suspense fallback={null}>
          <AnnouncementDialog
            open={true}
            entries={announcement.entries}
            entry={announcement.entry}
            onClose={announcement.close}
            onDismissVersion={announcement.dismissThisVersion}
          />
        </Suspense>
      )}
      {bugReportOpen && (
        <Suspense fallback={null}>
          <BugReportModal
            open={bugReportOpen}
            onClose={closeBugReport}
            presetDescription={bugReportPreset}
          />
        </Suspense>
      )}
      {/* Ask whether to file a ticket after an unexpected error; hidden while
          the report form is open and during bug-report reproduction runs. */}
      <ErrorTicketPrompt
        info={bugReportOpen || reproMode.enabled ? null : errorTicketPrompt}
        onReport={() => {
          if (errorTicketPrompt) {
            openBugReport(buildErrorTicketDescription(errorTicketPrompt, t));
          }
        }}
        onDismiss={dismissErrorTicketPrompt}
        onSuppress={suppressErrorTicketPrompt}
      />
      {/* Beginner tutorial: offered once after the release announcement is
          gone, and never during bug-report reproduction sessions. */}
      <TutorialHost
        canAutoOffer={!infoOpen && announcementReady && !announcement.visible && !reproMode.enabled}
      />
      {/* Extractor ColorChecker calibration popup. Mounted at the app root so
          it appears regardless of whether the extractor is opened as the
          full-page tab or as a dockable widget; it self-gates on the
          extractor store's colorchecker phase. */}
      {/* 提取器 ColorChecker 校色弹窗：挂载在应用根部，无论提取器是以整页标签
          还是可停靠 widget 形式打开都能弹出；其显隐由提取器 store 的
          colorchecker 阶段自行控制。 */}
      <Suspense fallback={null}>
        <ColorcheckerConfirmDialogExtractor />
        <NativeMaterialSelectionDialog />
      </Suspense>
    </div>
  );
}

/* ---------- App ---------- */

function AppReadiness() {
  const { t } = useI18n();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [hasConnected, setHasConnected] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let checking = false;
    let everConnected = false;
    let startupDelayMs = HEALTH_STARTUP_INITIAL_MS;
    let timerId: number | null = null;
    const controller = new AbortController();

    const scheduleNext = () => {
      if (cancelled) return;
      const delay = everConnected ? HEALTH_RECHECK_MS : startupDelayMs;
      if (!everConnected) {
        startupDelayMs = Math.min(HEALTH_STARTUP_MAX_MS, Math.round(startupDelayMs * 1.5));
      }
      timerId = window.setTimeout(() => {
        timerId = null;
        void checkHealth();
      }, delay);
    };

    const checkHealth = async () => {
      if (checking || cancelled) return;
      checking = true;
      try {
        const response = await apiClient.get<HealthResponse>("/health", {
          suppressClientLog: true,
          timeout: 4_000,
          signal: controller.signal,
        });
        if (!cancelled) {
          const ready = response.data.status === "ok";
          setConnected(ready);
          if (ready) {
            everConnected = true;
            setHasConnected(true);
          }
        }
      } catch {
        if (!cancelled) setConnected(false);
      } finally {
        checking = false;
        scheduleNext();
      }
    };
    void checkHealth();
    return () => {
      cancelled = true;
      controller.abort();
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, []);

  // Mount initialization effects only after the first successful health check.
  // Later disconnects preserve the workspace and its ordinary error handling.
  if (hasConnected) return <AppContent connected={connected} />;
  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#141213] p-6 text-[#f6f3f2]">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 20% 22%, rgba(199, 51, 32, 0.16), transparent 46%), radial-gradient(circle at 80% 78%, rgba(201, 111, 120, 0.14), transparent 52%)",
        }}
      />
      <section
        role="status"
        aria-live="polite"
        className="relative z-10 flex w-full max-w-[680px] min-h-[380px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#171415] shadow-[0_28px_72px_rgba(0,0,0,0.58)] sm:flex-row"
      >
        <div className="flex flex-col justify-between border-b border-white/10 bg-gradient-to-b from-[#1b1718] to-[#131011] p-7 sm:w-[300px] sm:shrink-0 sm:border-b-0 sm:border-r">
          <div className="space-y-4">
            <div className="flex h-13 w-13 items-center justify-center rounded-2xl bg-gradient-to-br from-[#a64a46] to-[#6f2927] shadow-[0_10px_24px_rgba(111,41,39,0.42),inset_0_1px_0_rgba(255,255,255,0.24)]">
              <img
                src="/samina-logo.png"
                alt={t("app_logo_alt")}
                draggable={false}
                className="h-8 w-8 object-contain"
              />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#faf7f6]">
                {t("app_starting")}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center rounded-md border border-[#c96f78]/35 bg-[#c96f78]/15 px-2 py-0.5 text-[11px] font-semibold text-[#f3c8cd]">
                  v{typeof __LUMINA_VERSION__ === "string" ? __LUMINA_VERSION__ : "2.0.1"}
                </span>
                <span className="text-xs text-[#9e9697]">Multi-Material Color Studio</span>
              </div>
            </div>
          </div>

          <div className="mt-8 space-y-3">
            <div className="flex items-center gap-1.5" aria-hidden="true">
              <span className="h-1 w-7 rounded-full bg-[#c73320]" />
              <span className="h-1 w-5 rounded-full bg-[#c96f78]" />
              <span className="h-1 w-3.5 rounded-full bg-[#e3c2b8]" />
              <span className="h-1 w-2.5 rounded-full bg-[#585051]" />
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
              <div className="h-full w-2/3 animate-pulse rounded-full bg-gradient-to-r from-[#c96f78] to-[#c73320]" />
            </div>
            <p className="text-xs leading-5 text-[#9e9697]">{t("app_starting_detail")}</p>
            <div className="flex items-center gap-2 pt-1">
              <LanguageToggle />
              <ThemeToggle />
            </div>
          </div>
        </div>

        <div
          aria-hidden="true"
          className="relative hidden flex-1 items-center justify-center overflow-hidden sm:flex"
          style={{
            background:
              "radial-gradient(circle at 72% 24%, rgba(199, 51, 32, 0.34), transparent 58%), radial-gradient(circle at 26% 84%, rgba(201, 111, 120, 0.22), transparent 56%), linear-gradient(150deg, #241618 0%, #171213 55%, #2b181a 100%)",
          }}
        >
          <div
            className="absolute inset-0"
            style={{
              backgroundImage:
                "linear-gradient(rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.045) 1px, transparent 1px)",
              backgroundSize: "24px 24px",
              maskImage: "radial-gradient(circle at 55% 50%, #000 35%, transparent 90%)",
              WebkitMaskImage: "radial-gradient(circle at 55% 50%, #000 35%, transparent 90%)",
            }}
          />
          <img
            src="/samina-header-decal.png"
            alt=""
            draggable={false}
            className="pointer-events-none absolute right-0 top-5 h-16 w-auto max-w-none opacity-65"
            style={{
              maskImage: "linear-gradient(to right, transparent 0%, #000 22%, #000 94%, transparent 100%)",
              WebkitMaskImage: "linear-gradient(to right, transparent 0%, #000 22%, #000 94%, transparent 100%)",
            }}
          />
          <div className="relative z-10 flex flex-col items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.035] px-10 py-10 shadow-[0_20px_44px_rgba(0,0,0,0.42)]">
            <img
              src="/samina-logo.png"
              alt=""
              draggable={false}
              className="h-24 w-24 object-contain opacity-95 drop-shadow-[0_12px_28px_rgba(199,51,32,0.4)]"
            />
            <span className="text-[11px] font-medium tracking-[0.22em] text-[#d6b7bb] uppercase">
              Samina Layers
            </span>
          </div>
        </div>
      </section>
    </main>
  );
}

function App() {
  return (
    <I18nProvider>
      <AppReadiness />
    </I18nProvider>
  );
}

export default App;
