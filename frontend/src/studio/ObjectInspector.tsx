import { useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { useStore } from "zustand";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import ActionBar from "../components/sections/ActionBar";
import AdvancedSettings from "../components/sections/AdvancedSettings";
import OutlineSettings from "../components/sections/OutlineSettings";
import Button from "../components/ui/Button";
import ObjectTransformPanel from "./ObjectTransformPanel";
import ObjectStackTab from "./ObjectStackTab";

const INSPECTOR_TABS = [
  { id: "object", key: "tab.converterCore" },
  { id: "outline", key: "widget.outlineSettings" },
  { id: "advanced", key: "widget.advancedSettings" },
  { id: "stack", key: "studio.tab.stack" },
  { id: "preview", key: "action_preview" },
] as const;
type InspectorTab = typeof INSPECTOR_TABS[number]["id"];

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
  const sessionId = useConverterStore(state => state.sessionId);
  const activeObjectOwnedPreviewUrl =
    (selectedObjectId !== null || imageFile !== null) && sessionId
      ? previewImageUrl
      : null;
  const [tab, setTab] = useState<InspectorTab>("object");
  const [outputContainer, setOutputContainer] = useState<HTMLDivElement | null>(null);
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

  return (
    <aside className="studio-inspector" aria-label={t("project_objects")}>
      <div className="studio-inspector-heading"><strong title={current?.name ?? imageFile?.name}>{current?.name ?? imageFile?.name ?? t("project_objects")}</strong></div>
      <div className="studio-inspector-tabs" role="tablist" aria-label={t("project_objects")}>
        {INSPECTOR_TABS.map((item, index) => <button key={item.id} ref={element => { tabButtons.current[index] = element; }} type="button"
          id={`${id}-${item.id}-tab`} role="tab" aria-selected={tab === item.id} aria-controls={`${id}-${item.id}-panel`}
          tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)} onKeyDown={event => handleTabKeys(event, index)}>{t(item.key)}</button>)}
      </div>
      <div className="studio-inspector-content">
        <div role="tabpanel" id={`${id}-object-panel`} aria-labelledby={`${id}-object-tab`} hidden={tab !== "object"} tabIndex={0} className="studio-tab-panel">
          <ObjectTransformPanel />
          <div ref={onObjectContainer} className="studio-settings-slot" />
        </div>
        <div role="tabpanel" id={`${id}-outline-panel`} aria-labelledby={`${id}-outline-tab`} hidden={tab !== "outline"} tabIndex={0} className="studio-tab-panel"><OutlineSettings /></div>
        <div role="tabpanel" id={`${id}-advanced-panel`} aria-labelledby={`${id}-advanced-tab`} hidden={tab !== "advanced"} tabIndex={0} className="studio-tab-panel"><AdvancedSettings /></div>
        <div role="tabpanel" id={`${id}-stack-panel`} aria-labelledby={`${id}-stack-tab`} hidden={tab !== "stack"} tabIndex={0} className="studio-tab-panel">
          <ObjectStackTab key={`${projectId}:${projectEpoch}:${selectedObjectId ?? "none"}`} />
        </div>
        <div role="tabpanel" id={`${id}-preview-panel`} aria-labelledby={`${id}-preview-tab`} hidden={tab !== "preview"} tabIndex={0} className="studio-tab-panel">
          {activeObjectOwnedPreviewUrl && <div className="studio-preview-image"><img src={activeObjectOwnedPreviewUrl} alt={current?.name ?? imageFile?.name ?? t("action_preview")} /></div>}
          <ActionBar outputContainer={outputContainer} />
        </div>
      </div>
      <div className="studio-inspector-footer">
        <Button label={t("project_save")} disabled={busy || (!imageFile && objectCount === 0)} onClick={() => void workspace.save()} />
        <div ref={setOutputContainer} className="studio-output-actions" />
      </div>
    </aside>
  );
}
