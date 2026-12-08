import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { motion } from "framer-motion";
import { useStore } from "zustand";
import { useI18n } from "../i18n/context";
import { resolveEffectiveObjectParamsForObject } from "../project/effectiveObjectParams";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import { openImageEditorView } from "./imageEditorViewStore";
import ActionBar, { type ActionBarExternalViewerRequest } from "../components/sections/ActionBar";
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
import PlateLayerPreviewSection, {
  type PlateLayerPreviewExternalRequest,
} from "./PlateLayerPreviewSection";
import PreExportChecklist from "./PreExportChecklist";
import {
  GlobalBackingSeparationSection,
  GlobalPlateGeometryAndSizeSection,
  GlobalViewDisplaySection,
  ScopedInheritableColorSection,
  ScopedInheritableCoreSection,
  type InspectorScope,
} from "./InspectorScopePanels";
import { MD3_PILL_SPRING } from "../utils/motion";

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
  scope: InspectorScope;
  render: () => ReactNode;
}

export default function ObjectInspector({
  onObjectContainer,
  collapsed = false,
  onCollapseSidebar,
}: {
  onObjectContainer: (element: HTMLDivElement | null) => void;
  collapsed?: boolean;
  onCollapseSidebar?: () => void;
}) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const projectId = useStore(workspace.project, state => state.document.id);
  const projectEpoch = useStore(workspace.project, state => state.projectEpoch);
  const plate = useStore(workspace.project, state => state.document.plate);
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
  const hasActiveObject = Boolean(current || imageFile);
  const activeObjectOwnedPreviewUrl =
    (selectedObjectId !== null || imageFile !== null) && sessionId
      ? previewDisplayUrl
      : null;

  const [scope, setScope] = useState<InspectorScope>(() =>
    hasActiveObject ? "object" : "global",
  );
  const prevHasActiveRef = useRef(hasActiveObject);
  useEffect(() => {
    if (!prevHasActiveRef.current && hasActiveObject) {
      setScope("object");
    }
    prevHasActiveRef.current = hasActiveObject;
  }, [hasActiveObject]);

  useEffect(() => {
    if (scope !== "global") {
      setPlateViewerRequest(null);
    }
  }, [scope]);

  const [tab, setTab] = useState<InspectorTab>("object");
  const [openFeatureCards, setOpenFeatureCards] = useState<Record<string, boolean>>({
    outline: true,
    coating: true,
  });
  const [previewContainer, setPreviewContainer] = useState<HTMLDivElement | null>(null);
  const [outputContainer, setOutputContainer] = useState<HTMLDivElement | null>(null);
  const [externalViewerRequest, setExternalViewerRequest] = useState<ActionBarExternalViewerRequest | null>(null);
  const [plateViewerRequest, setPlateViewerRequest] = useState<PlateLayerPreviewExternalRequest | null>(null);
  const [checklistAutoOpen, setChecklistAutoOpen] = useState(false);
  const viewerRequestNonceRef = useRef(0);
  const plateViewerRequestNonceRef = useRef(0);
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

  const resolution = useMemo(
    () => (current ? resolveEffectiveObjectParamsForObject(current, plate) : null),
    [current, plate],
  );

  const featureCards: FeatureCardDescriptor[] = [
    { id: "outline", titleKey: "widget.outlineSettings", enabled: enableOutline, scope: "object", render: () => <OutlineSettings /> },
    { id: "coating", titleKey: "widget.coatingSettings", enabled: enableCoating, globalPlateBadge: true, scope: "global", render: () => <CoatingSettings /> },
    { id: "loop", titleKey: "widget.keychainLoop", enabled: addLoop, scope: "object", render: () => <KeychainLoopSettings /> },
    { id: "magnet", titleKey: "widget.fridgeMagnetSettings", enabled: enableFridgeMagnet, scope: "object", render: () => <FridgeMagnetSettings /> },
    { id: "puzzle", titleKey: "widget.puzzleSettings", enabled: puzzleEnabled, scope: "object", render: () => <PuzzleSettings /> },
    { id: "relief", titleKey: "widget.reliefSettings", enabled: enableRelief, scope: "object", render: () => <ReliefSettings /> },
    { id: "cloisonne", titleKey: "widget.cloisonneSettings", enabled: enableCloisonne, scope: "object", render: () => <CloisonneSettings /> },
  ];

  const scopedFeatureCards = featureCards.filter((card) => card.scope === scope);
  const showObjectEmptyGuide = scope === "object" && !hasActiveObject;

  const renderFeatureCards = (cards: FeatureCardDescriptor[]) => (
    <div className="studio-feature-list" data-testid="studio-advanced-feature-list">
      {cards.map((feature) => (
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
  );

  return (
    <aside
      className="studio-inspector"
      aria-label={t("project_objects")}
      aria-hidden={collapsed || undefined}
      inert={collapsed || undefined}
      data-collapsed={collapsed || undefined}
    >
      <div className="studio-inspector-heading">
        {onCollapseSidebar && (
          <button
            type="button"
            className="studio-sidebar-collapse-btn"
            data-testid="studio-collapse-right-sidebar"
            aria-label={t("studio_collapse_right_sidebar")}
            onClick={onCollapseSidebar}
          >
            <ChevronRightIcon className="size-3.5" aria-hidden="true" />
          </button>
        )}
        <strong
          title={
            scope === "global"
              ? t("inspector_scope_global")
              : (current?.name ?? imageFile?.name ?? t("project_objects"))
          }
        >
          {scope === "global"
            ? t("inspector_scope_global")
            : (current?.name ?? imageFile?.name ?? t("project_objects"))}
        </strong>
      </div>

      <div
        className="studio-scope-switch"
        data-testid="inspector-scope-switch"
        role="group"
        aria-label={t("inspector_scope_switch_label")}
      >
        {(
          [
            { id: "global", testId: "inspector-scope-global", labelKey: "inspector_scope_global" },
            { id: "object", testId: "inspector-scope-object", labelKey: "inspector_scope_object" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={item.testId}
            aria-pressed={scope === item.id}
            onClick={() => setScope(item.id)}
          >
            {scope === item.id && (
              <motion.span
                layoutId="studio-scope-switch-pill"
                className="studio-segmented-pill"
                transition={MD3_PILL_SPRING}
              />
            )}
            {t(item.labelKey)}
          </button>
        ))}
      </div>

      {scope === "object" && hasActiveObject && current && resolution?.hasOverrides && (
        <div
          data-testid="object-override-summary"
          className="studio-override-summary"
          role="status"
        >
          <span className="min-w-0 truncate font-medium">
            {t("inspector_override_summary_count").replace(
              "{count}",
              String(resolution.overrideKeys.length),
            )}
          </span>
          <button
            type="button"
            data-testid="object-restore-all-inheritance-btn"
            disabled={busy}
            onClick={() => void workspace.clearObjectParameterOverrides(current.id)}
            className="studio-restore-inherit-btn shrink-0"
          >
            {t("inspector_restore_all_inheritance_btn")}
          </button>
        </div>
      )}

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
                transition={MD3_PILL_SPRING}
              />
            )}
            {t(item.key)}
          </button>
        ))}
      </div>

      <div className="studio-inspector-content">
        {showObjectEmptyGuide && (
          <div
            data-testid="inspector-object-empty-guide"
            className="studio-inspector-empty flex flex-col gap-2"
            role="status"
          >
            <strong className="text-xs font-semibold text-[var(--studio-text)]">
              {t("inspector_object_empty_guide_title")}
            </strong>
            <p className="m-0 text-xs leading-5 text-[var(--studio-muted)]">
              {t("inspector_object_empty_guide_body")}
            </p>
            <div>
              <Button
                variant="tonal"
                size="sm"
                data-testid="inspector-object-empty-to-global-btn"
                label={t("inspector_object_switch_to_global")}
                onClick={() => setScope("global")}
              />
            </div>
          </div>
        )}

        <div
          role="tabpanel"
          id={`${id}-object-panel`}
          aria-labelledby={`${id}-object-tab`}
          hidden={tab !== "object" || showObjectEmptyGuide}
          tabIndex={0}
          className="studio-tab-panel"
        >
          {scope === "global" ? (
            <>
              <div className="studio-inspector-empty">{t("inspector_global_banner")}</div>
              <ScopedInheritableCoreSection mode="global" />
              <GlobalPlateGeometryAndSizeSection />
              <GlobalViewDisplaySection />
            </>
          ) : (
            hasActiveObject && (
              <>
                <ObjectTransformPanel />
                <ScopedInheritableCoreSection mode="object" />
              </>
            )
          )}
          <div
            ref={onObjectContainer}
            className="studio-settings-slot"
            hidden={scope !== "object" || !hasActiveObject}
          />
        </div>

        <div
          role="tabpanel"
          id={`${id}-outline-panel`}
          aria-labelledby={`${id}-outline-tab`}
          hidden={tab !== "outline" || showObjectEmptyGuide}
          tabIndex={0}
          className="studio-tab-panel"
        >
          {scope === "global" ? (
            <>
              <div
                data-testid="global-advanced-object-features-hint"
                className="studio-inspector-empty"
              >
                {t("inspector_global_advanced_hint")}
              </div>
              {renderFeatureCards(scopedFeatureCards)}
            </>
          ) : (
            hasActiveObject && (
              <>
                <div
                  data-testid="object-advanced-coating-hint"
                  className="studio-inspector-empty"
                >
                  {t("inspector_object_coating_hint")}
                </div>
                {renderFeatureCards(scopedFeatureCards)}
              </>
            )
          )}
        </div>

        <div
          role="tabpanel"
          id={`${id}-advanced-panel`}
          aria-labelledby={`${id}-advanced-tab`}
          hidden={tab !== "advanced" || showObjectEmptyGuide}
          tabIndex={0}
          className="studio-tab-panel"
        >
          {scope === "global" ? (
            <>
              <ScopedInheritableColorSection mode="global" />
              <GlobalBackingSeparationSection />
            </>
          ) : (
            hasActiveObject && (
              <>
                <div className="mb-3">
                  <Button
                    variant="tonal"
                    size="sm"
                    data-testid="inspector-open-color-2d-btn"
                    label={t("studio_open_color_2d_editor")}
                    title={!hasActiveObject ? t("studio_open_color_2d_editor_hint") : undefined}
                    disabled={!hasActiveObject}
                    onClick={() => openImageEditorView("color2d")}
                    className="w-full"
                  />
                </div>
                <ScopedInheritableColorSection mode="object" />
              </>
            )
          )}
        </div>

        <div
          role="tabpanel"
          id={`${id}-stack-panel`}
          aria-labelledby={`${id}-stack-tab`}
          hidden={tab !== "stack" || showObjectEmptyGuide}
          tabIndex={0}
          className="studio-tab-panel"
        >
          {scope === "global" ? (
            <div className="flex flex-col">
              <details
                open
                data-testid="inspector-presets-details"
                className="studio-config-disclosure"
              >
                <summary>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <svg className="studio-feature-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                      <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
                    </svg>
                    <span className="min-w-0 truncate">{t("export_presets_section_title")}</span>
                  </span>
                </summary>
                <div className="studio-config-disclosure-body">
                  <ExportPresetsPanel />
                </div>
              </details>
              <details
                data-testid="inspector-effective-params-details"
                className="studio-config-disclosure"
              >
                <summary>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <svg className="studio-feature-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                      <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
                    </svg>
                    <span className="min-w-0 truncate">{t("effective_params_section_title")}</span>
                  </span>
                </summary>
                <div className="studio-config-disclosure-body">
                  <EffectiveParamsTable />
                </div>
              </details>
              <details
                open={checklistAutoOpen || undefined}
                data-testid="inspector-pre-export-checklist-details"
                className="studio-config-disclosure"
              >
                <summary>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <svg className="studio-feature-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                      <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
                    </svg>
                    <span className="min-w-0 truncate">{t("pre_export_checklist_section_title")}</span>
                  </span>
                </summary>
                <div className="studio-config-disclosure-body">
                  <PreExportChecklist onAlertStateChange={setChecklistAutoOpen} />
                </div>
              </details>
              <div data-testid="inspector-stack-bottom-section" className="studio-scoped-section">
                <ObjectStackTab
                  key={`${projectId}:${projectEpoch}:${selectedObjectId ?? "none"}`}
                  hidePlateZPlan={false}
                />
              </div>
            </div>
          ) : (
            hasActiveObject && (
              <div className="flex flex-col gap-2">
                <div
                  data-testid="object-z-plan-hidden-hint"
                  className="studio-inspector-empty mb-0"
                >
                  {t("inspector_object_z_plan_hidden_hint")}
                </div>
                <div data-testid="inspector-stack-bottom-section" className="mt-1">
                  <ObjectStackTab
                    key={`${projectId}:${projectEpoch}:${selectedObjectId ?? "none"}`}
                    hidePlateZPlan={true}
                  />
                </div>
              </div>
            )
          )}
        </div>

        <div
          role="tabpanel"
          id={`${id}-preview-panel`}
          aria-labelledby={`${id}-preview-tab`}
          hidden={tab !== "preview" || showObjectEmptyGuide}
          tabIndex={0}
          className="studio-tab-panel"
        >
          {scope === "global" && (
            <PlateLayerPreviewSection
              externalViewerRequest={plateViewerRequest}
              onExternalViewerRequestHandled={() => setPlateViewerRequest(null)}
            />
          )}
          {scope === "object" && activeObjectOwnedPreviewUrl && (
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
            hideSingleObjectPreview={scope === "global"}
            onOpenGlobalPreview={() => {
              plateViewerRequestNonceRef.current += 1;
              setPlateViewerRequest({
                nonce: plateViewerRequestNonceRef.current,
                mode: "overall",
              });
            }}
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
