import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { useStore } from "zustand";
import {
  ColorMode,
  ModelingMode,
  StructureMode,
  type BackingOutput,
  type ColorAllocationMode,
} from "../api/types";
import { SwitchTrack } from "../components/ui/Switch";
import { cx, workstationInputClass } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";
import {
  normalizePlateViewDisplay,
  resolveEffectiveObjectParamsForObject,
  resolvePlateGlobalDefaults,
  type ParamValueSource,
} from "../project/effectiveObjectParams";
import type { InheritableObjectSettings, InheritableParamKey } from "../project/types";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import { MD3_PILL_SPRING } from "../utils/motion";
import { QUANTIZE_LOCKED_MAX, QUANTIZE_MIN, resolveQuantizeRange } from "../utils/quantizeRange";

export type InspectorScope = "global" | "object";

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

interface ScopedFieldProps {
  paramKey: InheritableParamKey;
  label: string;
  mode: InspectorScope;
  source?: ParamValueSource;
  busy: boolean;
  onRestore: (key: InheritableParamKey) => void;
  children: ReactNode;
}

function ScopedFieldRow({
  paramKey,
  label,
  mode,
  source,
  busy,
  onRestore,
  children,
}: ScopedFieldProps) {
  const { t } = useI18n();
  const effectiveSource: ParamValueSource = source ?? "global";
  return (
    <div className="studio-scoped-row" data-testid={`scoped-param-${paramKey}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs font-medium text-[var(--studio-text)]">
          {label}
        </span>
        {mode === "object" && (
          <div className="flex shrink-0 items-center gap-1">
            <span
              data-testid={`param-source-${paramKey}`}
              data-source={effectiveSource}
              className="studio-source-badge"
            >
              {t(
                effectiveSource === "override"
                  ? "inspector_param_source_override"
                  : "inspector_param_source_global",
              )}
            </span>
            {effectiveSource === "override" && (
              <button
                type="button"
                data-testid={`restore-inherit-${paramKey}`}
                disabled={busy}
                onClick={() => onRestore(paramKey)}
                className="studio-restore-inherit-btn"
              >
                {t("inspector_restore_inherit_btn")}
              </button>
            )}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

function ScopedNumberInput({
  testId,
  ariaLabel,
  value,
  min,
  max,
  step,
  unit,
  disabled,
  onCommit,
  maxValueLabel,
}: {
  testId: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled: boolean;
  onCommit: (next: number) => void;
  maxValueLabel?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const focusedRef = useRef(false);
  const endpointLabel = !isFocused && draft === null && value === max ? maxValueLabel : undefined;

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(null);
    }
  }, [value]);

  const commitDraft = (raw: string | null) => {
    if (raw === null) return;
    const trimmed = raw.trim();
    if (trimmed === "") return;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      const clamped = Math.min(max, Math.max(min, parsed));
      if (clamped !== value) {
        onCommit(clamped);
      }
    }
  };

  const handleChange = (raw: string) => {
    setDraft(raw);
    // Keep live typing smooth while focused; commit immediately only for
    // unfocused/programmatic changes (e.g. direct tests or external updates).
    if (!focusedRef.current) {
      if (raw.trim() === "") return;
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
        onCommit(parsed);
      }
    }
  };

  const handleFocus = () => {
    focusedRef.current = true;
    setIsFocused(true);
  };

  const handleBlur = () => {
    focusedRef.current = false;
    setIsFocused(false);
    commitDraft(draft);
    setDraft(null);
  };

  return (
    <div className="flex items-center gap-1.5">
      <input
        type={endpointLabel ? "text" : "number"}
        inputMode={maxValueLabel ? "numeric" : undefined}
        data-testid={testId}
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        disabled={disabled && !isFocused}
        value={endpointLabel ?? draft ?? String(value)}
        onFocus={handleFocus}
        onChange={(event) => handleChange(event.target.value)}
        onBlur={handleBlur}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitDraft(draft);
            setDraft(null);
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            focusedRef.current = false;
            setIsFocused(false);
            setDraft(null);
            event.currentTarget.blur();
          }
        }}
        className={cx(
          workstationInputClass,
          "!min-h-8 !rounded-lg !px-2.5 !py-1 !text-xs tabular-nums",
        )}
      />
      {unit && (
        <span className="shrink-0 text-[11px] font-medium text-[var(--studio-muted)]">{unit}</span>
      )}
    </div>
  );
}

function ScopedSwitchControl({
  testId,
  ariaLabel,
  checked,
  disabled,
  onChange,
}: {
  testId: string;
  ariaLabel: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      className={cx(
        "relative inline-flex shrink-0 items-center",
        disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer",
      )}
    >
      <input
        type="checkbox"
        role="switch"
        data-testid={testId}
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span className="inline-flex rounded-full peer-focus-visible:ring-4 peer-focus-visible:ring-[var(--focus-ring)]">
        <SwitchTrack checked={checked} />
      </span>
    </label>
  );
}

function ScopedToggleRow({
  paramKey,
  label,
  mode,
  source,
  busy,
  onRestore,
  testId,
  checked,
  disabled,
  onChange,
}: {
  paramKey: InheritableParamKey;
  label: string;
  mode: InspectorScope;
  source?: ParamValueSource;
  busy: boolean;
  onRestore: (key: InheritableParamKey) => void;
  testId: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useI18n();
  const effectiveSource: ParamValueSource = source ?? "global";
  const isDisabled = disabled ?? busy;
  return (
    <div
      className="flex items-center justify-between gap-2 py-0.5"
      data-testid={`scoped-param-${paramKey}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="min-w-0 truncate text-xs font-medium text-[var(--studio-text)]">
          {label}
        </span>
        {mode === "object" && (
          <div className="flex shrink-0 items-center gap-1">
            <span
              data-testid={`param-source-${paramKey}`}
              data-source={effectiveSource}
              className="studio-source-badge"
            >
              {t(
                effectiveSource === "override"
                  ? "inspector_param_source_override"
                  : "inspector_param_source_global",
              )}
            </span>
            {effectiveSource === "override" && (
              <button
                type="button"
                data-testid={`restore-inherit-${paramKey}`}
                disabled={busy}
                onClick={() => onRestore(paramKey)}
                className="studio-restore-inherit-btn"
              >
                {t("inspector_restore_inherit_btn")}
              </button>
            )}
          </div>
        )}
      </div>
      <ScopedSwitchControl
        testId={testId}
        ariaLabel={label}
        checked={checked}
        disabled={isDisabled}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * Global-only viewport display preferences (`plate.viewDisplay`):
 * background hex color + reset to theme default, and preview opacity (10%-100%).
 * Never sent to backend preview/generation/export.
 */
export function GlobalViewDisplaySection() {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const rawViewDisplay = useStore(workspace.project, (s) => s.document.plate.viewDisplay);
  const viewDisplay = useMemo(
    () => normalizePlateViewDisplay(rawViewDisplay),
    [rawViewDisplay],
  );
  const [bgDraft, setBgDraft] = useState<string | null>(null);

  useEffect(() => {
    setBgDraft(null);
  }, [viewDisplay.backgroundColor]);

  const opacityPercent = Math.round(viewDisplay.opacity * 100);

  const handleHexChange = (raw: string) => {
    setBgDraft(raw);
    const trimmed = raw.trim();
    if (trimmed === "") {
      workspace.updatePlateViewDisplay({ backgroundColor: null });
      return;
    }
    if (HEX_COLOR_RE.test(trimmed)) {
      workspace.updatePlateViewDisplay({ backgroundColor: trimmed.toLowerCase() });
    }
  };

  const handleHexBlur = () => {
    if (bgDraft !== null) {
      const trimmed = bgDraft.trim();
      if (trimmed === "") {
        workspace.updatePlateViewDisplay({ backgroundColor: null });
      } else if (HEX_COLOR_RE.test(trimmed)) {
        workspace.updatePlateViewDisplay({ backgroundColor: trimmed.toLowerCase() });
      }
    }
    setBgDraft(null);
  };

  return (
    <section
      data-testid="global-view-display-section"
      className="studio-scoped-section"
      aria-label={t("inspector_view_display_title")}
    >
      <h3 className="studio-group-heading !mb-0">
        {t("inspector_view_display_title")}
      </h3>

      <div className="studio-scoped-row">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="global-view-bg-input"
            className="text-xs font-medium text-[var(--studio-text)]"
          >
            {t("inspector_view_bg_label")}
          </label>
          <button
            type="button"
            data-testid="global-view-bg-reset"
            disabled={viewDisplay.backgroundColor === null}
            onClick={() => {
              setBgDraft(null);
              workspace.updatePlateViewDisplay({ backgroundColor: null });
            }}
            className="studio-restore-inherit-btn"
          >
            {t("inspector_view_bg_reset")}
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="color"
            aria-label={`${t("inspector_view_bg_label")} picker`}
            value={viewDisplay.backgroundColor ?? "#f5f5f5"}
            onChange={(event) => {
              setBgDraft(null);
              workspace.updatePlateViewDisplay({
                backgroundColor: event.target.value,
              });
            }}
            className="h-7 w-8 shrink-0 cursor-pointer rounded border border-[var(--studio-line)] bg-[var(--studio-panel)] p-0.5"
          />
          <input
            id="global-view-bg-input"
            type="text"
            data-testid="global-view-bg-input"
            placeholder={t("inspector_view_bg_placeholder")}
            value={bgDraft ?? (viewDisplay.backgroundColor ?? "")}
            onChange={(event) => handleHexChange(event.target.value)}
            onBlur={handleHexBlur}
            className="min-w-0 flex-1 rounded-lg border border-[var(--studio-line)] bg-[var(--studio-panel)] px-2 py-1 font-mono text-xs text-[var(--studio-text)]"
          />
        </div>
      </div>

      <div className="studio-scoped-row">
        <div className="flex items-center justify-between gap-2 text-xs">
          <label
            htmlFor="global-view-opacity-slider"
            className="font-medium text-[var(--studio-text)]"
          >
            {t("inspector_view_opacity_label")}
          </label>
          <span
            data-testid="global-view-opacity-value"
            className="font-mono text-[11px] font-semibold tabular-nums text-[var(--studio-muted)]"
          >
            {opacityPercent}%
          </span>
        </div>
        <input
          id="global-view-opacity-slider"
          type="range"
          data-testid="global-view-opacity-slider"
          min={10}
          max={100}
          step={1}
          value={opacityPercent}
          onChange={(event) => {
            const pct = Number(event.target.value);
            if (Number.isFinite(pct)) {
              workspace.updatePlateViewDisplay({ opacity: pct / 100 });
            }
          }}
          className="w-full accent-[var(--md-pink)]"
        />
      </div>
    </section>
  );
}

/**
 * Inheritable core settings (`modeling_mode`, `enable_outline`, `outline_width`,
 * `svg_hole_compensation_enabled`) rendered in either plate-global default mode
 * or per-object override mode with inheritance badges and per-field reset.
 */
export function ScopedInheritableCoreSection({ mode }: { mode: InspectorScope }) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const plate = useStore(workspace.project, (s) => s.document.plate);
  const current = useStore(workspace.project, (s) =>
    s.document.objects.find((obj) => obj.id === s.selectedObjectId),
  );
  const busy = useStore(workspace.ui, (s) => s.busy);

  const globalDefaults = useMemo(() => resolvePlateGlobalDefaults(plate), [plate]);
  const resolution = useMemo(
    () => (mode === "object" && current ? resolveEffectiveObjectParamsForObject(current, plate) : null),
    [current, mode, plate],
  );

  if (mode === "object" && !resolution) {
    return null;
  }

  const values = resolution ? resolution.values : globalDefaults;
  const sources = resolution?.sources;

  const updateParam = (patch: Partial<InheritableObjectSettings>) => {
    if (mode === "global") {
      void workspace.updateGlobalObjectDefaults(patch);
    } else if (current) {
      void workspace.setObjectParameterOverride(current.id, patch);
    }
  };

  const restoreParam = (key: InheritableParamKey) => {
    if (mode === "object" && current) {
      void workspace.clearObjectParameterOverrides(current.id, [key]);
    }
  };

  return (
    <section
      data-testid={`scoped-core-section-${mode}`}
      className="studio-scoped-section"
      aria-label={t(
        mode === "global" ? "inspector_global_core_title" : "inspector_object_core_title",
      )}
    >
      <h3 className="studio-group-heading !mb-0">
        {t(
          mode === "global" ? "inspector_global_core_title" : "inspector_object_core_title",
        )}
      </h3>

      <ScopedFieldRow
        paramKey="modeling_mode"
        label={t("basic_modeling_mode")}
        mode={mode}
        source={sources?.modeling_mode}
        busy={busy}
        onRestore={restoreParam}
      >
        <select
          data-testid="scoped-input-modeling_mode"
          aria-label={t("basic_modeling_mode")}
          disabled={busy}
          value={values.modeling_mode}
          onChange={(event) => updateParam({ modeling_mode: event.target.value })}
          className={cx(workstationInputClass, "!min-h-8 !rounded-lg !px-2.5 !py-1 !text-xs")}
        >
          {Object.values(ModelingMode).map((opt) => (
            <option key={opt} value={opt}>
              {t(`modeling_mode.${opt}`)}
            </option>
          ))}
        </select>
      </ScopedFieldRow>

      <ScopedToggleRow
        paramKey="enable_outline"
        label={t("outline_enable")}
        mode={mode}
        source={sources?.enable_outline}
        busy={busy}
        onRestore={restoreParam}
        testId="scoped-input-enable_outline"
        checked={values.enable_outline}
        onChange={(checked) => updateParam({ enable_outline: checked })}
      />

      <ScopedFieldRow
        paramKey="outline_width"
        label={t("outline_width")}
        mode={mode}
        source={sources?.outline_width}
        busy={busy}
        onRestore={restoreParam}
      >
        <ScopedNumberInput
          testId="scoped-input-outline_width"
          ariaLabel={t("outline_width")}
          value={values.outline_width}
          min={0.5}
          max={10}
          step={0.1}
          unit="mm"
          disabled={busy}
          onCommit={(next) => updateParam({ outline_width: next })}
        />
      </ScopedFieldRow>

      <ScopedToggleRow
        paramKey="svg_hole_compensation_enabled"
        label={t("svg_hole_compensation")}
        mode={mode}
        source={sources?.svg_hole_compensation_enabled}
        busy={busy}
        onRestore={restoreParam}
        testId="scoped-input-svg_hole_compensation_enabled"
        checked={values.svg_hole_compensation_enabled}
        onChange={(checked) => updateParam({ svg_hole_compensation_enabled: checked })}
      />
    </section>
  );
}

/**
 * Inheritable color & matching settings rendered in either plate-global default mode
 * or per-object override mode with inheritance badges and per-field reset.
 */
export function ScopedInheritableColorSection({ mode }: { mode: InspectorScope }) {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const plate = useStore(workspace.project, (s) => s.document.plate);
  const current = useStore(workspace.project, (s) =>
    s.document.objects.find((obj) => obj.id === s.selectedObjectId),
  );
  const busy = useStore(workspace.ui, (s) => s.busy);
  const sourceColors = useStore(workspace.sourceColorInventory.store, (stats) =>
    mode === "object"
      ? stats.countsByAsset.get(current?.workingImage.assetId ?? "") ?? null
      : stats.maxObjectColors,
  );
  const currentWorkingAssetId = mode === "object" ? current?.workingImage.assetId : undefined;
  useEffect(() => {
    if (currentWorkingAssetId) {
      workspace.sourceColorInventory.ensureAsset(currentWorkingAssetId);
    }
  }, [currentWorkingAssetId, workspace]);

  const globalDefaults = useMemo(() => resolvePlateGlobalDefaults(plate), [plate]);
  const resolution = useMemo(
    () => (mode === "object" && current ? resolveEffectiveObjectParamsForObject(current, plate) : null),
    [current, mode, plate],
  );

  if (mode === "object" && !resolution) {
    return null;
  }

  const values = resolution ? resolution.values : globalDefaults;
  const sources = resolution?.sources;
  const { max: quantizeMax, canUnlock, capped, reachesAllColors } = resolveQuantizeRange(
    sourceColors,
    values.quantize_colors_unlocked,
  );

  const updateParam = (patch: Partial<InheritableObjectSettings>) => {
    if (mode === "global") {
      void workspace.updateGlobalObjectDefaults(patch);
    } else if (current) {
      void workspace.setObjectParameterOverride(current.id, patch);
    }
  };

  const restoreParam = (key: InheritableParamKey) => {
    if (mode === "object" && current) {
      void workspace.clearObjectParameterOverrides(current.id, [key]);
    }
  };

  return (
    <section
      data-testid={`scoped-color-section-${mode}`}
      className="studio-scoped-section"
      aria-label={t(
        mode === "global" ? "inspector_global_color_title" : "inspector_object_color_title",
      )}
    >
      <h3 className="studio-group-heading !mb-0">
        {t(
          mode === "global" ? "inspector_global_color_title" : "inspector_object_color_title",
        )}
      </h3>

      <ScopedFieldRow
        paramKey="quantize_colors"
        label={t("adv_quantize_colors")}
        mode={mode}
        source={sources?.quantize_colors}
        busy={busy}
        onRestore={restoreParam}
      >
        <ScopedNumberInput
          testId="scoped-input-quantize_colors"
          ariaLabel={t("adv_quantize_colors")}
          value={Math.min(quantizeMax, values.quantize_colors)}
          min={QUANTIZE_MIN}
          max={quantizeMax}
          step={1}
          disabled={busy || quantizeMax === QUANTIZE_MIN}
          maxValueLabel={reachesAllColors ? t("adv_quantize_all_colors") : undefined}
          onCommit={(next) =>
            updateParam({ quantize_colors: Math.max(QUANTIZE_MIN, Math.min(quantizeMax, Math.round(next))) })
          }
        />
      </ScopedFieldRow>

      <ScopedToggleRow
        paramKey="quantize_colors_unlocked"
        label={t("adv_unlock_quantize")}
        mode={mode}
        source={sources?.quantize_colors_unlocked}
        busy={busy}
        onRestore={restoreParam}
        testId="scoped-input-quantize_colors_unlocked"
        disabled={busy || !canUnlock}
        checked={canUnlock && values.quantize_colors_unlocked}
        onChange={(checked) => updateParam({
          quantize_colors_unlocked: checked,
          ...(!checked && values.quantize_colors > QUANTIZE_LOCKED_MAX ? { quantize_colors: QUANTIZE_LOCKED_MAX } : {}),
        })}
      />

      {capped && <p className="text-xs">{t("adv_quantize_range_capped").replace("{limit}", String(quantizeMax))}</p>}

      <ScopedFieldRow
        paramKey="color_allocation_mode"
        label={t("basic_color_allocation_mode_label")}
        mode={mode}
        source={sources?.color_allocation_mode}
        busy={busy}
        onRestore={restoreParam}
      >
        <select
          data-testid="scoped-input-color_allocation_mode"
          aria-label={t("basic_color_allocation_mode_label")}
          disabled={busy}
          value={values.color_allocation_mode}
          onChange={(event) =>
            updateParam({ color_allocation_mode: event.target.value as ColorAllocationMode })
          }
          className={cx(workstationInputClass, "!min-h-8 !rounded-lg !px-2.5 !py-1 !text-xs")}
        >
          <option value="detail_hue_priority">
            {t("basic_color_allocation_detail_hue")}
          </option>
          <option value="gradient_priority">
            {t("basic_color_allocation_gradient")}
          </option>
        </select>
      </ScopedFieldRow>

      <ScopedFieldRow
        paramKey="color_budget"
        label={t("basic_color_budget_label")}
        mode={mode}
        source={sources?.color_budget}
        busy={busy}
        onRestore={restoreParam}
      >
        <div className="flex items-center justify-between gap-2">
          <ScopedSwitchControl
            testId="scoped-input-color_budget-toggle"
            ariaLabel={t("basic_color_budget_limit_toggle")}
            checked={values.color_budget !== null}
            disabled={busy}
            onChange={(checked) =>
              updateParam({
                color_budget: checked ? Math.min(16, Math.max(2, values.quantize_colors)) : null,
              })
            }
          />
          {values.color_budget !== null && (
            <div className="min-w-0 flex-1">
              <ScopedNumberInput
                testId="scoped-input-color_budget"
                ariaLabel={t("basic_color_budget_label")}
                value={values.color_budget}
                min={1}
                max={8192}
                step={1}
                disabled={busy}
                onCommit={(next) => updateParam({ color_budget: Math.round(next) })}
              />
            </div>
          )}
        </div>
      </ScopedFieldRow>

      <ScopedToggleRow
        paramKey="enable_cleanup"
        label={t("adv_isolated_pixel_cleanup")}
        mode={mode}
        source={sources?.enable_cleanup}
        busy={busy}
        onRestore={restoreParam}
        testId="scoped-input-enable_cleanup"
        checked={values.enable_cleanup}
        onChange={(checked) => updateParam({ enable_cleanup: checked })}
      />

      <ScopedToggleRow
        paramKey="use_lut_constrained"
        label={t("adv_precise_color_matching")}
        mode={mode}
        source={sources?.use_lut_constrained}
        busy={busy}
        onRestore={restoreParam}
        testId="scoped-input-use_lut_constrained"
        checked={values.use_lut_constrained}
        onChange={(checked) => updateParam({ use_lut_constrained: checked })}
      />

      <ScopedToggleRow
        paramKey="auto_dynamic_range"
        label={t("adv_auto_dynamic_range")}
        mode={mode}
        source={sources?.auto_dynamic_range}
        busy={busy}
        onRestore={restoreParam}
        testId="scoped-input-auto_dynamic_range"
        checked={values.auto_dynamic_range}
        onChange={(checked) => updateParam({ auto_dynamic_range: checked })}
      />

      <ScopedToggleRow
        paramKey="hue_enable"
        label={t("adv_hue_protection")}
        mode={mode}
        source={sources?.hue_enable}
        busy={busy}
        onRestore={restoreParam}
        testId="scoped-input-hue_enable"
        checked={values.hue_enable}
        disabled={busy || values.use_lut_constrained}
        onChange={(checked) => updateParam({ hue_enable: checked })}
      />

      <ScopedFieldRow
        paramKey="chroma_gate"
        label={t("adv_chroma_gate")}
        mode={mode}
        source={sources?.chroma_gate}
        busy={busy}
        onRestore={restoreParam}
      >
        <ScopedNumberInput
          testId="scoped-input-chroma_gate"
          ariaLabel={t("adv_chroma_gate")}
          value={values.chroma_gate}
          min={0}
          max={50}
          step={1}
          disabled={busy || values.use_lut_constrained || !values.hue_enable}
          onCommit={(next) => updateParam({ chroma_gate: Math.round(next) })}
        />
      </ScopedFieldRow>

      <ScopedToggleRow
        paramKey="high_precision_3d_preview"
        label={t("adv_high_precision_3d_preview")}
        mode={mode}
        source={sources?.high_precision_3d_preview}
        busy={busy}
        onRestore={restoreParam}
        testId="scoped-input-high_precision_3d_preview"
        checked={values.high_precision_3d_preview}
        onChange={(checked) => updateParam({ high_precision_3d_preview: checked })}
      />
    </section>
  );
}

/**
 * Global-only plate structure mode (single/double-sided), bulk print size for
 * all objects, and backing parameters (`spacer_thick`, `separate_backing`,
 * `backing_output`). Backing infill density lives in the Config (`配置`) tab
 * via `GlobalBackingInfillSection`.
 */
export function GlobalPlateGeometryAndSizeSection() {
  const { t, lang } = useI18n();
  const workspace = getProjectWorkspace();
  const plate = useStore(workspace.project, (s) => s.document.plate);
  const objectCount = useStore(workspace.project, (s) => s.document.objects.length);
  const busy = useStore(workspace.ui, (s) => s.busy);

  const liveStructureMode = useConverterStore((s) => s.structure_mode);
  const liveSpacerThick = useConverterStore((s) => s.spacer_thick);
  const liveSeparateBacking = useConverterStore((s) => s.separate_backing);
  const liveBackingOutput = useConverterStore((s) => s.backingOutput);
  const liveTargetWidthMm = useConverterStore((s) => s.target_width_mm);
  const colorMode = useConverterStore((s) => s.color_mode);
  const modelSurfaceEnabled = useConverterStore((s) => s.modelSurfaceEnabled);
  const enableRelief = useConverterStore((s) => s.enable_relief);
  const batchMode = useConverterStore((s) => s.batchMode);
  const puzzleEnabled = useConverterStore((s) => s.puzzleEnabled);
  const largeFormatEnabled = useConverterStore((s) => s.largeFormatEnabled);

  const sharedGeom = plate.converterSettings?.geometry;
  const structureMode = (sharedGeom?.structure_mode ?? liveStructureMode) as StructureMode;
  const spacerThick = sharedGeom?.spacer_thick ?? liveSpacerThick;
  const separateBacking = sharedGeom?.separate_backing ?? liveSeparateBacking;
  const backingOutput = (sharedGeom?.backing_output ?? liveBackingOutput) as BackingOutput;

  const isFiveColorExt = colorMode === ColorMode.FIVE_COLOR_EXT;
  const doubleSidedDisabled = isFiveColorExt || modelSurfaceEnabled;
  const canSeparateProjects =
    structureMode !== StructureMode.DOUBLE_SIDED &&
    !enableRelief &&
    !isFiveColorExt &&
    !batchMode &&
    !puzzleEnabled &&
    !largeFormatEnabled &&
    !modelSurfaceEnabled;

  const [widthDraft, setWidthDraft] = useState<string>(() => String(Math.round(liveTargetWidthMm * 10) / 10));
  useEffect(() => {
    setWidthDraft(String(Math.round(liveTargetWidthMm * 10) / 10));
  }, [liveTargetWidthMm]);

  const parsedWidth = Number(widthDraft);
  const canApplyWidth = !busy && widthDraft.trim() !== "" && Number.isFinite(parsedWidth) && parsedWidth >= 10 && parsedWidth <= 500;

  return (
    <section
      data-testid="global-plate-geometry-section"
      className="studio-scoped-section"
      aria-label={lang === "en" ? "Structure, Size & Backing" : "结构、尺寸与底板"}
    >
      <h3 className="studio-group-heading !mb-0">
        {lang === "en" ? "Structure, Size & Backing" : "结构、尺寸与底板"}
      </h3>

      {/* Single / Double-sided Structure Mode */}
      <div className="studio-scoped-row" data-testid="global-param-structure_mode">
        <span className="text-xs font-medium text-[var(--studio-text)]">
          {t("basic_structure_mode")}
        </span>
        <div
          className="grid grid-cols-3 gap-1 rounded-full bg-[var(--md-surface-container)] p-0.5"
          role="radiogroup"
          aria-label={t("basic_structure_mode")}
        >
          {(
            [
              { value: StructureMode.SINGLE_SIDED, label: t("structure_mode.Single-sided") },
              { value: StructureMode.SINGLE_SIDED_FACE_UP, label: t("structure_mode.Single-sided face-up") },
              { value: StructureMode.DOUBLE_SIDED, label: t("conv_structure_double") },
            ] as const
          ).map((opt) => {
            const selected = structureMode === opt.value;
            const isDisabled =
              busy || (opt.value === StructureMode.DOUBLE_SIDED && doubleSidedDisabled) ||
              (opt.value === StructureMode.SINGLE_SIDED_FACE_UP && modelSurfaceEnabled);
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid={`global-structure-${opt.value}`}
                disabled={isDisabled}
                onClick={() => void workspace.updateGlobalPlateGeometry({ structure_mode: opt.value })}
                className={cx(
                  "relative z-10 rounded-full px-2.5 py-1 text-xs font-medium transition-[color,transform] duration-150 active:scale-[0.97] disabled:opacity-45",
                  selected
                    ? "font-semibold text-[var(--md-on-pink)]"
                    : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]",
                )}
              >
                {selected && (
                  <motion.span
                    layoutId="global-structure-mode-pill"
                    className="studio-segmented-pill"
                    transition={MD3_PILL_SPRING}
                  />
                )}
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Unified Print Width for All Objects */}
      <div className="studio-scoped-row" data-testid="global-param-print_width">
        <span className="text-xs font-medium text-[var(--studio-text)]">
          {lang === "en" ? "Print Width (All Objects)" : "打印宽度（全部对象）"}
        </span>
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            data-testid="global-input-print_width"
            aria-label={lang === "en" ? "Print Width (All Objects)" : "打印宽度（全部对象）"}
            min={10}
            max={500}
            step={1}
            value={widthDraft}
            onChange={(event) => setWidthDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && canApplyWidth) {
                event.preventDefault();
                void workspace.applyGlobalPrintWidth(parsedWidth);
              }
            }}
            className={cx(
              workstationInputClass,
              "!min-h-8 min-w-0 flex-1 !rounded-lg !px-2.5 !py-1 !text-xs tabular-nums",
            )}
          />
          <span className="shrink-0 text-[11px] font-medium text-[var(--studio-muted)]">
            {t("layout_mm")}
          </span>
          <button
            type="button"
            data-testid="global-apply-print_width-btn"
            disabled={!canApplyWidth}
            onClick={() => void workspace.applyGlobalPrintWidth(parsedWidth)}
            className="h-8 shrink-0 rounded-full bg-[var(--md-pink)] px-3 text-[11px] font-semibold text-[var(--md-on-pink)] transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {objectCount > 0
              ? (lang === "en" ? `Apply (${objectCount})` : `应用全部 (${objectCount})`)
              : (lang === "en" ? "Set Default" : "设为默认")}
          </button>
        </div>
      </div>

      {/* Backing Thickness */}
      <div className="studio-scoped-row" data-testid="global-param-spacer_thick">
        <span className="text-xs font-medium text-[var(--studio-text)]">
          {t("basic_thickness")}
        </span>
        <ScopedNumberInput
          testId="global-input-spacer_thick"
          ariaLabel={t("basic_thickness")}
          value={spacerThick}
          min={0.4}
          max={5.0}
          step={0.08}
          unit="mm"
          disabled={busy}
          onCommit={(next) => {
            const snapped = Math.round(next / 0.08) * 0.08;
            void workspace.updateGlobalPlateGeometry({
              spacer_thick: Number(snapped.toFixed(2)),
            });
          }}
        />
      </div>

      {/* Separate Backing */}
      <div className="studio-scoped-row" data-testid="global-param-separate_backing">
        <div className="flex items-center justify-between gap-2 py-0.5">
          <span className="text-xs font-medium text-[var(--studio-text)]">
            {t("adv_separate_backing")}
          </span>
          <ScopedSwitchControl
            testId="global-core-separate-backing-toggle"
            ariaLabel={t("adv_separate_backing")}
            checked={separateBacking}
            disabled={busy}
            onChange={(checked) => void workspace.updateGlobalPlateGeometry({ separate_backing: checked })}
          />
        </div>
        {separateBacking && canSeparateProjects && (
          <select
            data-testid="global-core-backing-output-select"
            aria-label={t("adv_backing_output")}
            disabled={busy}
            value={backingOutput}
            onChange={(event) =>
              void workspace.updateGlobalPlateGeometry({
                backing_output: event.target.value as BackingOutput,
              })
            }
            className={cx(workstationInputClass, "!min-h-8 !rounded-lg !px-2.5 !py-1 !text-xs")}
          >
            <option value="same_project">{t("adv_backing_output_same")}</option>
            <option value="separate_project">{t("adv_backing_output_separate")}</option>
          </select>
        )}
      </div>
    </section>
  );
}

/**
 * Global-only backing separation option (`plate.separate_backing` & `plate.backing_output`).
 */
export function GlobalBackingSeparationSection() {
  const { t } = useI18n();
  const workspace = getProjectWorkspace();
  const busy = useStore(workspace.ui, (s) => s.busy);
  const separateBacking = useConverterStore((s) => s.separate_backing);
  const backingOutput = useConverterStore((s) => s.backingOutput);
  const canSeparateProjects = useConverterStore(
    (s) =>
      s.structure_mode !== StructureMode.DOUBLE_SIDED &&
      !s.enable_relief &&
      s.color_mode !== ColorMode.FIVE_COLOR_EXT &&
      !s.batchMode &&
      !s.puzzleEnabled &&
      !s.largeFormatEnabled &&
      !s.modelSurfaceEnabled,
  );

  return (
    <section
      data-testid="global-backing-separation-section"
      className="studio-scoped-section"
      aria-label={t("inspector_global_backing_title")}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="studio-group-heading !mb-0">
          {t("inspector_global_backing_title")}
        </h3>
        <ScopedSwitchControl
          testId="global-separate-backing-toggle"
          ariaLabel={t("adv_separate_backing")}
          checked={separateBacking}
          disabled={busy}
          onChange={(checked) => void workspace.updateGlobalPlateGeometry({ separate_backing: checked })}
        />
      </div>
      {separateBacking && canSeparateProjects && (
        <select
          data-testid="global-backing-output-select"
          aria-label={t("adv_backing_output")}
          disabled={busy}
          value={backingOutput}
          onChange={(event) =>
            void workspace.updateGlobalPlateGeometry({
              backing_output: event.target.value as BackingOutput,
            })
          }
          className={cx(workstationInputClass, "!min-h-8 !rounded-lg !px-2.5 !py-1 !text-xs")}
        >
          <option value="same_project">{t("adv_backing_output_same")}</option>
          <option value="separate_project">{t("adv_backing_output_separate")}</option>
        </select>
      )}
    </section>
  );
}
