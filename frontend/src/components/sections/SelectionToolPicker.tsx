/**
 * SelectionToolPicker — shared selection tool buttons plus the active tool's
 * size control (colour-range tolerance or brush size). Renders grid children,
 * so the parent decides the column layout. Used by Color Adjustment and the
 * Color Workspace so both pages offer the same tools.
 * 共享的选择工具按钮及当前工具的参数滑块；渲染为网格子元素，由父级决定列布局。
 * 「颜色调整」与「颜色工作台」共用，保证两个页面的工具一致。
 */

import { useShallow } from "zustand/react/shallow";
import { useI18n } from "../../i18n/context";
import {
  MAX_COLOR_RANGE_TOLERANCE,
  useConverterStore,
  type SelectionTool,
} from "../../stores/converter";
import Button from "../ui/Button";
import Slider from "../ui/Slider";

const TOOLS: { tool: SelectionTool; labelKey: string; titleKey?: string }[] = [
  { tool: "same-color", labelKey: "palette_mode_select_all", titleKey: "palette_mode_select_all" },
  { tool: "color-range", labelKey: "palette_mode_color_range", titleKey: "selection_color_range_hint" },
  { tool: "point", labelKey: "palette_mode_multi_select" },
  { tool: "brush", labelKey: "palette_mode_brush" },
  { tool: "rectangle", labelKey: "selection_rectangle" },
  { tool: "lasso", labelKey: "selection_lasso" },
];

export default function SelectionToolPicker() {
  const { t } = useI18n();
  const {
    selectionTool,
    setSelectionTool,
    colorRangeTolerance,
    setColorRangeTolerance,
    brushSizePx,
    setBrushSizePx,
    selectionCombine,
    setSelectionCombine,
    applySelectionMutation,
    sessionId,
    replacePreviewLoading,
  } = useConverterStore(
    useShallow((s) => ({
      selectionTool: s.selectionTool,
      setSelectionTool: s.setSelectionTool,
      colorRangeTolerance: s.colorRangeTolerance,
      setColorRangeTolerance: s.setColorRangeTolerance,
      brushSizePx: s.brushSizePx,
      setBrushSizePx: s.setBrushSizePx,
      selectionCombine: s.selectionCombine,
      setSelectionCombine: s.setSelectionCombine,
      applySelectionMutation: s.applySelectionMutation,
      sessionId: s.sessionId,
      replacePreviewLoading: s.replacePreviewLoading,
    })),
  );

  return (
    <>
      {TOOLS.map(({ tool, labelKey, titleKey }) => (
        <Button
          key={tool}
          label={t(labelKey)}
          variant="ghost"
          size="sm"
          active={selectionTool === tool}
          onClick={() => setSelectionTool(tool)}
          className="selection-tool-control w-full"
          title={titleKey ? t(titleKey) : undefined}
        />
      ))}
      <Button label={t("selection_invert")} variant="ghost" size="sm"
        className="selection-tool-control w-full" disabled={!sessionId || replacePreviewLoading}
        onClick={() => { void applySelectionMutation({ operation: "invert" }); }} />
      {(selectionTool === "rectangle" || selectionTool === "lasso") && (
        <div className="col-span-full flex gap-1" role="group" aria-label={t("selection_combine")}>
          {(["replace", "add", "subtract"] as const).map((mode) => (
            <Button key={mode} label={t(`selection_combine_${mode}`)} variant="ghost" size="sm"
              className="selection-tool-control flex-1" active={selectionCombine === mode}
              onClick={() => setSelectionCombine(mode)} />
          ))}
        </div>
      )}
      {selectionTool === "color-range" && (
        <div className="col-span-full px-1" data-testid="color-range-tolerance-control">
          <Slider
            label={t("selection_color_range_tolerance")}
            min={0}
            max={MAX_COLOR_RANGE_TOLERANCE}
            step={0.5}
            value={colorRangeTolerance}
            onChange={setColorRangeTolerance}
            unit="ΔE00"
            tooltip={t("selection_color_range_hint")}
          />
        </div>
      )}
      {selectionTool === "brush" && (
        <Slider
          className="col-span-full px-1"
          label={t("selection_brush_size")}
          min={2}
          max={160}
          step={1}
          value={brushSizePx}
          onChange={setBrushSizePx}
          unit="px"
        />
      )}
    </>
  );
}
