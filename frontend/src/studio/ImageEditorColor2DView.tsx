import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { SparklesIcon } from "@heroicons/react/24/outline";
import { useI18n } from "../i18n/context";
import { useConverterStore } from "../stores/converter";
import ColorPreview2D from "../components/sections/ColorPreview2D";
import PalettePanel from "../components/sections/PalettePanel";
import ColorQuickReplacePanel from "../components/colorQuickReplace/ColorQuickReplacePanel";
import LutColorGrid from "../components/sections/LutColorGrid";
import Button from "../components/ui/Button";

export interface ImageEditorColor2DViewProps {
  hasActiveObject: boolean;
  workingFile: File | null;
  onImportClick: () => void;
}

type Color2DInspectorTab = "palette" | "lut";

export default function ImageEditorColor2DView({
  hasActiveObject,
  workingFile,
  onImportClick,
}: ImageEditorColor2DViewProps) {
  const { t } = useI18n();
  const [showHoverMagnifier, setShowHoverMagnifier] = useState(true);
  const [showHoverLayerDetails, setShowHoverLayerDetails] = useState(true);
  const [workingPreviewUrl, setWorkingPreviewUrl] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<Color2DInspectorTab>("palette");

  const sessionId = useConverterStore((s) => s.sessionId);
  const previewImageUrl = useConverterStore((s) => s.previewImageUrl);
  const isLoading = useConverterStore((s) => s.isLoading);
  const errorMessage = useConverterStore((s) => s.error);
  const submitPreview = useConverterStore((s) => s.submitPreview);

  useEffect(() => {
    if (!workingFile) {
      setWorkingPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(workingFile);
    setWorkingPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [workingFile]);

  if (!hasActiveObject || !workingFile) {
    return (
      <div
        data-testid="image-editor-color2d-view"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <p className="text-sm font-medium text-[var(--studio-text)]">
          {t("image_editor_color2d_empty_title")}
        </p>
        <p className="max-w-md text-xs text-[var(--studio-muted)]">
          {t("image_editor_color2d_empty_hint")}
        </p>
        <Button
          size="sm"
          variant="tonal"
          label={t("project_import")}
          onClick={onImportClick}
        />
      </div>
    );
  }

  const hasReadyPreview = Boolean(sessionId && previewImageUrl);

  if (!hasReadyPreview) {
    return (
      <div
        data-testid="image-editor-color2d-view"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto p-6 text-center"
      >
        {workingPreviewUrl && (
          <div className="max-h-[46vh] max-w-[540px] overflow-hidden rounded-xl border border-[var(--studio-line)] bg-[var(--studio-surface)] p-3">
            <img
              src={workingPreviewUrl}
              alt={workingFile.name}
              className="max-h-[42vh] w-auto max-w-full object-contain"
            />
          </div>
        )}
        <div className="flex max-w-md flex-col items-center gap-2">
          <p className="text-sm font-semibold text-[var(--studio-text)]">
            {t("image_editor_color2d_need_preview_title")}
          </p>
          <p className="text-xs text-[var(--studio-muted)]">
            {t("image_editor_color2d_need_preview_hint")}
          </p>
          {errorMessage && (
            <p role="alert" className="text-xs text-[var(--error-text)]">
              {errorMessage}
            </p>
          )}
          <Button
            size="sm"
            variant="primary"
            data-testid="image-editor-color2d-match-btn"
            leadingIcon={<SparklesIcon className="size-4" />}
            loading={isLoading}
            disabled={isLoading}
            label={t("image_editor_color2d_match_now")}
            onClick={() => void submitPreview()}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="image-editor-color2d-view"
      className="color-adjustment-workspace grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(310px,28vw,390px)] grid-rows-[minmax(0,1fr)] overflow-hidden bg-[var(--studio-canvas)]"
    >
      {/* Center: 2D preview image (click to select color/region) */}
      <div className="min-h-0 min-w-0">
        <ColorPreview2D
          showMagnifier={showHoverMagnifier}
          showLayerDetails={showHoverLayerDetails}
        />
      </div>

      {/* Right Inspector: Quick Recolor + Horizontal Tabs (Palette | LUT Grid) */}
      <aside className="studio-inspector">
        <div className="flex-none border-b border-[var(--studio-line)]">
          <ColorQuickReplacePanel />
        </div>

        <div
          className="studio-inspector-tabs mt-2"
          role="group"
          aria-label={t("image_editor_view_color2d")}
        >
          {(
            [
              { id: "palette", key: "image_editor_color2d_tab_palette" },
              { id: "lut", key: "image_editor_color2d_tab_lut" },
            ] as const
          ).map((item) => {
            const active = rightTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                data-testid={`color2d-tab-${item.id}`}
                onClick={() => setRightTab(item.id)}
              >
                {active && (
                  <motion.span
                    layoutId="color2d-inspector-pill"
                    className="studio-inspector-tab-pill"
                    transition={{ type: "spring", stiffness: 560, damping: 38, mass: 0.55 }}
                  />
                )}
                {t(item.key)}
              </button>
            );
          })}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain border-t border-[var(--studio-line)]">
          {rightTab === "palette" ? (
            <PalettePanel
              showHoverMagnifier={showHoverMagnifier}
              showHoverLayerDetails={showHoverLayerDetails}
              onToggleHoverMagnifier={setShowHoverMagnifier}
              onToggleHoverLayerDetails={setShowHoverLayerDetails}
            />
          ) : (
            <LutColorGrid />
          )}
        </div>
      </aside>
    </div>
  );
}
