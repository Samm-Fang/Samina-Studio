import { useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { motion } from "framer-motion";
import { useStore } from "zustand";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import { useWidgetStore } from "../stores/widgetStore";
import ActionBar, { type ActionBarExternalViewerRequest } from "../components/sections/ActionBar";
import AdvancedSettings from "../components/sections/AdvancedSettings";
import CloisonneSettings from "../components/sections/CloisonneSettings";
import CoatingSettings from "../components/sections/CoatingSettings";
import FridgeMagnetSettings from "../components/sections/FridgeMagnetSettings";
import KeychainLoopSettings from "../components/sections/KeychainLoopSettings";
import OutlineSettings from "../components/sections/OutlineSettings";
import PuzzleSettings from "../components/sections/PuzzleSettings";
import ReliefSettings from "../components/sections/ReliefSettings";
import Button from "../components/ui/Button";
import ObjectTransformPanel from "./ObjectTransformPanel";
import ObjectStackTab from "./ObjectStackTab";
import ExportPresetsPanel from "./ExportPresetsPanel";
import EffectiveParamsTable from "./EffectiveParamsTable";
import PreExportChecklist from "./PreExportChecklist";

const INSPECTOR_TABS = [
  { id: "object", key: "tab.converterCore", testId: "inspector-tab-object" },
  { id: "outline", key: "studio.tab.advanced", testId: "inspector-tab-advanced" },
  { id: "advanced", key: "studio.tab.color", testId: "inspector-tab-color" },
  { id: "stack", key: "studio.tab.config", testId: "inspector-tab-stack" },
  { id: "preview", key: "action_preview", testId: "inspector-tab-preview" },
] as const;
type InspectorTab = typeof INSPECTOR_TABS[number]["id"];

interface FeatureCardDescriptor {
  id: string;
  titleKey: string;
  enabled: boolean;
  globalPlateBadge?: boolean;
  render: () => ReactNode;
}

export default function ObjectInspector({ onObjectContainer }: { onObjectContainer: (element: HTMLDivElement | null) => void }) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const projectId = useStore(workspace.project, state => state.document.id);
  const projectEpoch = useStore(workspace.project, state => state.projectEpoch);
  const selectedObjectId = useStore(workspace.project, state => state.selectedObjectId);
  const current = useStore(workspace.project, state => state.document.objects.find(object => object.id === state.selectedObjectId));
  const objectCount = useStore(workspace.project, state => state.document.objects.length);
  const busy = useStore(workspace.ui, state => state.busy);
  const imageFile = useConverterStore(state => state.imageFile);
  const previewImageUrl = useConverterStore(state => state.previewImageUrl);
  const previewBaseImageUrl = useConverterStore(state => state.previewBaseImageUrl);
  const sessionId = useConverterStore(state => state.sessionId);
  const enableOutline = useConverterStore(state => state.enable_outline);
  const enableCoating = useConverterStore(state => state.enable_coating);
  const addLoop = useConverterStore(state => state.add_loop);
  const enableFridgeMagnet = useConverterStore(state => state.enable_fridge_magnet);
  const puzzleEnabled = useConverterStore(state => state.puzzleEnabled);
  const enableRelief = useConverterStore(state => state.enable_relief);
  const enableCloisonne = useConverterStore(state => state.enable_cloisonne);
  const previewDisplayUrl = previewBaseImageUrl ?? previewImageUrl;
  const noActiveObjectInProject = objectCount > 0 && selectedObjectId === null && imageFile === null;
  const hasPreview = Boolean(previewDisplayUrl && sessionId && !noActiveObjectInProject);
  const activeObjectOwnedPreviewUrl =
    (selectedObjectId !== null || imageFile !== null) && sessionId
      ? previewDisplayUrl
      : null;
  const [tab, setTab] = useState<InspectorTab>("object");
  const [openFeatureCards, setOpenFeatureCards] = useState<Record<string, boolean>>({
    outline: true,
    coating: true,
  });
  const [previewContainer, setPreviewContainer] = useState<HTMLDivElement | null>(null);
  const [outputContainer, setOutputContainer] = useState<HTMLDivElement | null>(null);
  const [externalViewerRequest, setExternalViewerRequest] = useState<ActionBarExternalViewerRequest | null>(null);
  const [checklistAutoOpen, setChecklistAutoOpen] = useState(false);
  const viewerRequestNonceRef = useRef(0);
  const tabButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const id = useId();
  const handleTabKeys = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % INSPECTOR_TABS.length;
    else if (event.key === "ArrowLeft") next = (index + INSPECTOR_TABS.length - 1) % INSPECTOR_TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = INSPECTOR_TABS.length - 1;
    else return;
    event.preventDefault();
    setTab(INSPECTOR_TABS[next].id);
    tabButtons.current[next]?.focus();
  };

  const hasActiveObject = Boolean(current || imageFile);

  const featureCards: FeatureCardDescriptor[] = [
    { id: "outline", titleKey: "widget.outlineSettings", enabled: enableOutline, render: () => <OutlineSettings /> },
    { id: "coating", titleKey: "widget.coatingSettings", enabled: enableCoating, globalPlateBadge: true, render: () => <CoatingSettings /> },
    { id: "loop", titleKey: "widget.keychainLoop", enabled: addLoop, render: () => <KeychainLoopSettings /> },
    { id: "magnet", titleKey: "widget.fridgeMagnetSettings", enabled: enableFridgeMagnet, render: () => <FridgeMagnetSettings /> },
    { id: "puzzle", titleKey: "widget.puzzleSettings", enabled: puzzleEnabled, render: () => <PuzzleSettings /> },
    { id: "relief", titleKey: "widget.reliefSettings", enabled: enableRelief, render: () => <ReliefSettings /> },
    { id: "cloisonne", titleKey: "widget.cloisonneSettings", enabled: enableCloisonne, render: () => <CloisonneSettings /> },
  ];

  return (
    <aside className="studio-inspector" aria-label={t("project_objects")}>
      <div className="studio-inspector-heading"><strong title={current?.name ?? imageFile?.name}>{current?.name ?? imageFile?.name ?? t("project_objects")}</strong></div>
      <div className="studio-inspector-tabs" role="tablist" aria-label={t("project_objects")}>
        {INSPECTOR_TABS.map((item, index) => (
          <button
            key={item.id}
            ref={element => { tabButtons.current[index] = element; }}
            type="button"
            id={`${id}-${item.id}-tab`}
            data-testid={item.testId}
            role="tab"
            aria-selected={tab === item.id}
            aria-controls={`${id}-${item.id}-panel`}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => setTab(item.id)}
            onKeyDown={event => handleTabKeys(event, index)}
          >
            {tab === item.id && (
              <motion.span
                layoutId="studio-inspector-tab-pill"
                className="studio-inspector-tab-pill"
                transition={{ type: "spring", stiffness: 560, damping: 38, mass: 0.55 }}
              />
            )}
            {t(item.key)}
          </button>
        ))}
      </div>
      <div className="studio-inspector-content">
        <div role="tabpanel" id={`${id}-object-panel`} aria-labelledby={`${id}-object-tab`} hidden={tab !== "object"} tabIndex={0} className="studio-tab-panel">
          {!hasActiveObject && (
            <div data-testid="studio-inspector-empty-state" className="studio-inspector-empty">
              {t("layout_empty")}
            </div>
          )}
          <ObjectTransformPanel />
          <div ref={onObjectContainer} className="studio-settings-slot" />
        </div>
        <div role="tabpanel" id={`${id}-outline-panel`} aria-labelledby={`${id}-outline-tab`} hidden={tab !== "outline"} tabIndex={0} className="studio-tab-panel">
          {!hasActiveObject && (
            <div className="studio-inspector-empty">{t("layout_empty")}</div>
          )}
          <div className="studio-feature-list" data-testid="studio-advanced-feature-list">
            {featureCards.map((feature) => (
              <details
                key={feature.id}
                data-testid={`studio-feature-card-${feature.id}`}
                className="studio-feature-card"
                open={Boolean(openFeatureCards[feature.id])}
                onToggle={(event) => {
                  const isOpen = event.currentTarget.open;
                  setOpenFeatureCards((prev) =>
                    prev[feature.id] === isOpen ? prev : { ...prev, [feature.id]: isOpen },
                  );
                }}
              >
                <summary>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <svg className="studio-feature-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                      <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
                    </svg>
                    <span className="min-w-0 truncate">{t(feature.titleKey)}</span>
                  </span>
                  <span className="studio-feature-badges">
                    {feature.globalPlateBadge && (
                      <span
                        data-testid="studio-feature-coating-global-badge"
                        className="studio-global-badge"
                      >
                        {t("coating_global_plate_badge")}
                      </span>
                    )}
                    <span
                      data-testid={`studio-feature-status-${feature.id}`}
                      data-active={feature.enabled ? "true" : "false"}
                      className="studio-status-pill"
                    >
                      {t(feature.enabled ? "studio_feature_enabled" : "studio_feature_disabled")}
                    </span>
                  </span>
                </summary>
                <div className="studio-feature-card-body">
                  {feature.render()}
                </div>
              </details>
            ))}
          </div>
        </div>
        <div role="tabpanel" id={`${id}-advanced-panel`} aria-labelledby={`${id}-advanced-tab`} hidden={tab !== "advanced"} tabIndex={0} className="studio-tab-panel">
          {!hasActiveObject && (
            <div className="studio-inspector-empty">{t("layout_empty")}</div>
          )}
          <div className="mb-3">
            <Button
              variant="tonal"
              size="sm"
              data-testid="inspector-open-color-2d-btn"
              label={t("studio_open_color_2d_editor")}
              title={!hasPreview ? t("studio_open_color_2d_editor_hint") : undefined}
              disabled={!hasPreview}
              onClick={() => useWidgetStore.getState().openColor2DOverlay()}
              className="w-full"
            />
          </div>
          <AdvancedSettings />
        </div>
        <div role="tabpanel" id={`${id}-stack-panel`} aria-labelledby={`${id}-stack-tab`} hidden={tab !== "stack"} tabIndex={0} className="studio-tab-panel">
          <div className="flex flex-col gap-2">
            <details
              open
              data-testid="inspector-presets-details"
              className="rounded-lg border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2"
            >
              <summary className="cursor-pointer select-none text-xs font-semibold text-[var(--studio-text)]">
                {t("export_presets_section_title")}
              </summary>
              <div className="mt-2">
                <ExportPresetsPanel />
              </div>
            </details>
            <details
              data-testid="inspector-effective-params-details"
              className="rounded-lg border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2"
            >
              <summary className="cursor-pointer select-none text-xs font-semibold text-[var(--studio-text)]">
                {t("effective_params_section_title")}
              </summary>
              <div className="mt-2">
                <EffectiveParamsTable />
              </div>
            </details>
            <details
              open={checklistAutoOpen || undefined}
              data-testid="inspector-pre-export-checklist-details"
              className="rounded-lg border border-[var(--studio-line)] bg-[var(--studio-surface)] p-2"
            >
              <summary className="cursor-pointer select-none text-xs font-semibold text-[var(--studio-text)]">
                {t("pre_export_checklist_section_title")}
              </summary>
              <div className="mt-2">
                <PreExportChecklist onAlertStateChange={setChecklistAutoOpen} />
              </div>
            </details>
            <div data-testid="inspector-stack-bottom-section" className="mt-1">
              <ObjectStackTab key={`${projectId}:${projectEpoch}:${selectedObjectId ?? "none"}`} />
            </div>
          </div>
        </div>
        <div role="tabpanel" id={`${id}-preview-panel`} aria-labelledby={`${id}-preview-tab`} hidden={tab !== "preview"} tabIndex={0} className="studio-tab-panel">
          {activeObjectOwnedPreviewUrl && (
            <button
              type="button"
              data-testid="studio-overall-preview-thumb"
              className="studio-preview-image block w-full cursor-pointer border-0 text-left"
              title={t("viewer_overall_open_btn")}
              onClick={() => {
                viewerRequestNonceRef.current += 1;
                setExternalViewerRequest({
                  nonce: viewerRequestNonceRef.current,
                  mode: "overall",
                });
              }}
            >
              <img src={activeObjectOwnedPreviewUrl} alt={current?.name ?? imageFile?.name ?? t("action_preview")} />
            </button>
          )}
          <ActionBar
            previewContainer={previewContainer}
            outputContainer={outputContainer}
            externalViewerRequest={externalViewerRequest}
          />
        </div>
      </div>
      <div className="studio-inspector-footer">
        <div className="studio-footer-secondary-row">
          <div ref={setPreviewContainer} className="studio-preview-action-slot" />
          <Button label={t("project_save")} disabled={busy || (!imageFile && objectCount === 0)} onClick={() => void workspace.save()} />
        </div>
        <div ref={setOutputContainer} className="studio-output-actions" />
      </div>
    </aside>
  );
}
