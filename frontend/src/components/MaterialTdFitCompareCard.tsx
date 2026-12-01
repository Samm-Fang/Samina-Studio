import { useEffect, useState } from "react";
import { compareRawMaterialTdFit, compareSavedMaterialTdFit } from "../api/extractor";
import type { MaterialTdFitCompareResponse } from "../api/types";
import { useI18n } from "../i18n/context";
import Button from "./ui/Button";
import { StatusBanner } from "./ui/panelPrimitives";

export interface MaterialTdFitCompareCardProps {
  /** Saved material archive directory name (library detail view). */
  directoryName?: string | null;
  /** Unsaved extraction session ID (post-extraction preview view). */
  sessionId?: string | null;
  /** Default equilibrium hex color to pre-fill the input. */
  defaultHex?: string | null;
  /** Default layer height (mm) for comparison. */
  layerHeightMm?: number | null;
  /** Compact layout mode when nested inside a narrow drawer/card. */
  compact?: boolean;
}

const QUICK_TD_PRESETS = [0.6, 2.0, 3.5, 4.0, 5.0, 6.0];

function normalizeHexDraft(raw: string): string {
  const cleaned = raw.trim().replace(/^#/, "").toUpperCase();
  return /^[0-9A-F]{6}$/.test(cleaned) ? `#${cleaned}` : "#808080";
}

function fitGradeStyle(grade: string): { badgeClass: string; labelKey: string } {
  switch (grade) {
    case "excellent":
      return {
        badgeClass:
          "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
        labelKey: "material_td_compare_grade_excellent",
      };
    case "good":
      return {
        badgeClass:
          "border-sky-500/30 bg-sky-500/12 text-sky-700 dark:text-sky-300",
        labelKey: "material_td_compare_grade_good",
      };
    case "fair":
      return {
        badgeClass:
          "border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300",
        labelKey: "material_td_compare_grade_fair",
      };
    default:
      return {
        badgeClass:
          "border-rose-500/30 bg-rose-500/12 text-rose-700 dark:text-rose-300",
        labelKey: "material_td_compare_grade_divergent",
      };
  }
}

export default function MaterialTdFitCompareCard({
  directoryName,
  sessionId,
  defaultHex,
  layerHeightMm,
  compact = false,
}: MaterialTdFitCompareCardProps) {
  const { t } = useI18n();
  const [hexColor, setHexColor] = useState<string>(() => normalizeHexDraft(defaultHex || "#C96F78"));
  const [tdInput, setTdInput] = useState<string>("4.0");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MaterialTdFitCompareResponse | null>(null);

  // Reset result & sync default hex when switching to a different material/session.
  useEffect(() => {
    setHexColor(normalizeHexDraft(defaultHex || "#C96F78"));
    setResult(null);
    setError(null);
  }, [directoryName, sessionId, defaultHex]);

  const handleCompare = async () => {
    const cleanedHex = hexColor.trim();
    const td = Number(tdInput);
    if (!/^#?[0-9a-fA-F]{6}$/.test(cleanedHex)) {
      setError(t("material_td_compare_invalid_input"));
      return;
    }
    if (!Number.isFinite(td) || td <= 0 || td > 100) {
      setError(t("material_td_compare_invalid_input"));
      return;
    }
    if (!directoryName && !sessionId) {
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const response = directoryName
        ? await compareSavedMaterialTdFit(directoryName, {
            hex_color: cleanedHex,
            td_mm: td,
            layer_height_mm: layerHeightMm ?? undefined,
            max_layers: 10,
          })
        : await compareRawMaterialTdFit({
            session_id: sessionId,
            hex_color: cleanedHex,
            td_mm: td,
            layer_height_mm: layerHeightMm ?? 0.08,
            max_layers: 10,
          });
      setResult(response);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("material_td_compare_failed"));
    } finally {
      setLoading(false);
    }
  };

  const gradeMeta = result ? fitGradeStyle(result.fit_grade) : null;
  const safePickerHex = /^#[0-9a-fA-F]{6}$/.test(hexColor.trim()) ? hexColor.trim() : "#808080";

  return (
    <section
      data-testid="material-td-fit-compare-card"
      className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-xs font-semibold text-[var(--md-on-surface)]">
              {t("material_td_compare_title")}
            </h4>
            <span className="inline-flex items-center rounded-full bg-[var(--md-surface-container-high)] px-2 py-0.5 text-[10px] font-medium text-[var(--md-on-surface-variant)]">
              {t("material_td_compare_readonly_badge")}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] leading-4 text-[var(--md-on-surface-variant)]">
            {t("material_td_compare_desc")}
          </p>
        </div>
      </div>

      <div
        className={`mt-3 grid gap-2 ${
          compact ? "grid-cols-1" : "grid-cols-1 md:grid-cols-[minmax(0,1.2fr)_minmax(0,0.9fr)_auto] items-end"
        }`}
      >
        <div className={compact ? "grid grid-cols-[minmax(0,1.25fr)_minmax(0,0.85fr)] gap-2" : "contents"}>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
              {t("material_td_compare_hex_label")}
            </span>
            <div className="flex items-center gap-1.5">
              <input
                type="color"
                aria-label={t("material_td_compare_hex_label")}
                value={safePickerHex}
                onChange={(e) => setHexColor(e.target.value.toUpperCase())}
                className="h-8 w-8 shrink-0 cursor-pointer rounded-lg border border-[var(--md-outline-variant)] bg-transparent p-0.5"
              />
              <input
                type="text"
                data-testid="td-compare-hex-input"
                value={hexColor}
                onChange={(e) => setHexColor(e.target.value.toUpperCase())}
                placeholder="#FE3D36"
                className="h-8 w-full min-w-[5.5rem] rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2 font-mono text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
              />
            </div>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
              {t("material_td_compare_td_label")}
            </span>
            <input
              type="number"
              data-testid="td-compare-td-input"
              min={0.05}
              max={100}
              step={0.1}
              value={tdInput}
              onChange={(e) => setTdInput(e.target.value)}
              className="h-8 w-full rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2 font-mono text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
            />
          </label>
        </div>

        <Button
          label={loading ? t("material_td_compare_running") : t("material_td_compare_action")}
          onClick={() => void handleCompare()}
          disabled={loading}
          variant="primary"
          size="sm"
          className={compact ? "w-full" : "shrink-0 whitespace-nowrap"}
          data-testid="td-compare-submit-btn"
        />
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1">
        <span className="text-[10px] text-[var(--md-on-surface-variant)]">
          {t("material_td_compare_presets")}:
        </span>
        {QUICK_TD_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => setTdInput(String(preset))}
            className={`rounded-full px-2 py-0.5 font-mono text-[10px] transition-colors ${
              Number(tdInput) === preset
                ? "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] font-semibold"
                : "bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-high)]"
            }`}
          >
            {preset.toFixed(1)}mm
          </button>
        ))}
      </div>

      {error && (
        <StatusBanner tone="error" role="alert" className="mt-2.5 py-1.5 text-xs">
          {error}
        </StatusBanner>
      )}

      {result && gradeMeta && (
        <div
          data-testid="material-td-fit-compare-result"
          className="mt-3 space-y-3 border-t border-[var(--md-outline-variant)] pt-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${gradeMeta.badgeClass}`}
              >
                {t(gradeMeta.labelKey)}
              </span>
              <span className="font-mono text-xs text-[var(--md-on-surface)]">
                {t("material_td_compare_mean_de")}: <strong>{result.mean_delta_e00.toFixed(2)}</strong>
              </span>
              <span className="font-mono text-[11px] text-[var(--md-on-surface-variant)]">
                ({t("material_td_compare_max_de")} {result.max_delta_e00.toFixed(2)})
              </span>
            </div>
            <span className="font-mono text-[10px] text-[var(--md-on-surface-variant)]">
              {result.layer_height_mm}mm × 1–{result.max_layers}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl bg-[var(--md-surface-container)] px-2.5 py-2">
              <div className="text-[10px] text-[var(--md-on-surface-variant)]">
                {t("material_td_compare_eq_diff")}
              </div>
              <div className="mt-1 flex items-center gap-1.5">
                <span
                  className="h-3.5 w-3.5 rounded-sm border border-black/15"
                  style={{ backgroundColor: result.real_equilibrium_hex }}
                  title={result.real_equilibrium_hex}
                />
                <span className="text-[10px] text-[var(--md-on-surface-variant)]">vs</span>
                <span
                  className="h-3.5 w-3.5 rounded-sm border border-black/15"
                  style={{ backgroundColor: result.reference_hex }}
                  title={result.reference_hex}
                />
                <span className="ml-auto font-mono text-xs font-semibold text-[var(--md-on-surface)]">
                  ΔE {result.equilibrium_delta_e00.toFixed(2)}
                </span>
              </div>
            </div>

            <div className="rounded-xl bg-[var(--md-surface-container)] px-2.5 py-2">
              <div className="text-[10px] text-[var(--md-on-surface-variant)]">
                {t("material_td_compare_estimated_td")}
              </div>
              <div className="mt-1 font-mono text-xs font-semibold text-[var(--md-on-surface)]">
                {result.estimated_td_mm.toFixed(2)} mm
              </div>
              <div className="font-mono text-[10px] text-[var(--md-on-surface-variant)]">
                {t("material_td_compare_input_td_short")} {result.input_td_mm.toFixed(2)} mm
              </div>
            </div>

            <div className="rounded-xl bg-[var(--md-surface-container)] px-2.5 py-2">
              <div className="text-[10px] text-[var(--md-on-surface-variant)]">
                {t("material_td_compare_substrate_de")}
              </div>
              <div className="mt-1 font-mono text-xs font-semibold text-[var(--md-on-surface)]">
                W {result.white_mean_delta_e00.toFixed(2)} / B {result.black_mean_delta_e00.toFixed(2)}
              </div>
              <div className="font-mono text-[10px] text-[var(--md-on-surface-variant)]">
                CIEDE2000
              </div>
            </div>

            <div className="rounded-xl bg-[var(--md-surface-container)] px-2.5 py-2">
              <div className="text-[10px] text-[var(--md-on-surface-variant)]">
                {t("material_td_compare_k_anisotropy")}
              </div>
              <div className="mt-1 font-mono text-xs font-semibold text-[var(--md-on-surface)]">
                {result.real_anisotropy_ratio.toFixed(1)}× / {result.reference_anisotropy_ratio.toFixed(1)}×
              </div>
              <div
                className="break-all font-mono text-[9.5px] leading-tight text-[var(--md-on-surface-variant)]"
                title={`Real k=[${result.real_k.join(", ")}] vs Ref k=[${result.reference_k.join(", ")}]`}
              >
                k={result.real_k.map((v) => v.toFixed(1)).join("/")}
              </div>
            </div>
          </div>

          {[
            { label: t("material_td_compare_white_strip"), rows: result.white_layers },
            { label: t("material_td_compare_black_strip"), rows: result.black_layers },
          ].map((strip) => (
            <div key={strip.label} className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-[var(--md-on-surface-variant)]">
                <span className="font-medium">{strip.label}</span>
                <span>{t("material_td_compare_strip_legend")}</span>
              </div>
              <div className="overflow-hidden rounded-xl border border-[var(--md-outline-variant)]">
                <div className="grid" style={{ gridTemplateColumns: `repeat(${strip.rows.length}, minmax(0, 1fr))` }}>
                  {strip.rows.map((row) => (
                    <div
                      key={`real-${row.layer}`}
                      className="h-4"
                      style={{ backgroundColor: row.real_hex }}
                      title={`L${row.layer} (${row.thickness_mm}mm) Real ${row.real_hex} vs Ref ${row.reference_hex} (ΔE00=${row.delta_e00})`}
                    />
                  ))}
                </div>
                <div className="grid border-t border-black/10" style={{ gridTemplateColumns: `repeat(${strip.rows.length}, minmax(0, 1fr))` }}>
                  {strip.rows.map((row) => (
                    <div
                      key={`ref-${row.layer}`}
                      className="h-4"
                      style={{ backgroundColor: row.reference_hex }}
                      title={`L${row.layer} (${row.thickness_mm}mm) Ref ${row.reference_hex} vs Real ${row.real_hex} (ΔE00=${row.delta_e00})`}
                    />
                  ))}
                </div>
                <div
                  className="grid bg-[var(--md-surface-container-lowest)] text-center font-mono text-[9px] text-[var(--md-on-surface-variant)]"
                  style={{ gridTemplateColumns: `repeat(${strip.rows.length}, minmax(0, 1fr))` }}
                >
                  {strip.rows.map((row) => (
                    <div key={`de-${row.layer}`} className="py-0.5">
                      {row.delta_e00.toFixed(1)}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ))}

          <p className="text-[10px] leading-4 text-[var(--md-on-surface-variant)]">
            {t("material_td_compare_readonly_footnote")}
          </p>
        </div>
      )}
    </section>
  );
}
