/**
 * TargetColorPanel — choose target color B and replace the selection with
 * achievable colors searched across the full LUT / material cache.
 * 选择目标颜色 B，检索当前耗材/LUT 全量可达色库并推荐最接近的可打印颜色。
 */

import { useMemo } from "react";
import type {
  LutColorEntry,
  MaterialColorSuggestionsResponse,
  PaletteEntry,
  SimilarRecipeItem,
} from "../../api/types";
import { useI18n } from "../../i18n/context";
import { hexToRgb, sortByColorDistance } from "../../utils/colorUtils";
import Button from "../ui/Button";
import { cx, compactFieldClass, groupHeaderClass, wellPadClass } from "../ui/panelPrimitives";
import { InImageBadge, RecipeLayerChips } from "./SimilarRecipeList";
import { deltaEQualityKey, type RecipeChannel } from "./recipeSuggestionUtils";

const MAX_IMAGE_SWATCHES = 24;
const MAX_CACHE_RECOMMENDATIONS = 8;

interface CacheRecommendation {
  key: string;
  hex: string;
  deltaE: number | null;
  inImage: boolean;
  recipeItem?: SimilarRecipeItem;
}

interface TargetColorPanelProps {
  /** Raw text of the target colour input (may be invalid while typing). */
  targetInput: string;
  /** Normalised ``#rrggbb`` target, or ``null`` when the input is invalid. */
  targetHex: string | null;
  onTargetChange: (value: string) => void;
  /** Whether the next click on the 2D preview picks B from that point. */
  eyedropperActive: boolean;
  onToggleEyedropper: () => void;
  palette: PaletteEntry[];
  /** Full loaded LUT / material achievable color cache. */
  lutColors?: LutColorEntry[];
  /** Backend /similar-recipes items for targetHex (searches full session cache). */
  targetSuggestions?: SimilarRecipeItem[];
  /** Backend /material-suggestions response in material-archive mode. */
  materialSuggestions?: MaterialColorSuggestionsResponse | null;
  materialSuggestionsLoading?: boolean;
  /**
   * True: replace with the printable LUT color nearest to B. False (material
   * archive, which can print any color): replace with B itself.
   */
  snapToPrintable: boolean;
  /** Closest printable recipe to B, when ``snapToPrintable`` and loaded. */
  nearest: SimilarRecipeItem | null;
  nearestLoading: boolean;
  channels: RecipeChannel[];
  canApply: boolean;
  busy: boolean;
  onApplyNearest: (item: SimilarRecipeItem) => void;
  onApplyExact: (hex: string) => void;
}

export default function TargetColorPanel({
  targetInput,
  targetHex,
  onTargetChange,
  eyedropperActive,
  onToggleEyedropper,
  palette,
  lutColors = [],
  targetSuggestions = [],
  materialSuggestions = null,
  materialSuggestionsLoading = false,
  snapToPrintable,
  nearest,
  nearestLoading,
  channels,
  canApply,
  busy,
  onApplyNearest,
  onApplyExact,
}: TargetColorPanelProps) {
  const { t } = useI18n();
  const imageColorSet = useMemo(() => {
    const set = new Set<string>();
    for (const entry of palette) {
      set.add(`#${entry.matched_hex.replace(/^#/, "").toLowerCase()}`);
    }
    return set;
  }, [palette]);

  const imageColors = useMemo(
    () =>
      [...palette]
        .sort((a, b) => b.percentage - a.percentage)
        .slice(0, MAX_IMAGE_SWATCHES)
        .map((entry) => `#${entry.matched_hex.replace(/^#/, "").toLowerCase()}`),
    [palette],
  );

  // Search the FULL achievable cache (not limited to colors in the image)
  const cacheRecommendations = useMemo<CacheRecommendation[]>(() => {
    if (!targetHex) return [];
    const seen = new Set<string>();
    const results: CacheRecommendation[] = [];

    // 1. Prefer backend /similar-recipes (exact perceptual ΔE00 + recipe stack across full cache)
    for (const item of targetSuggestions) {
      const norm = `#${item.hex.replace(/^#/, "").toLowerCase()}`;
      if (seen.has(norm)) continue;
      seen.add(norm);
      results.push({
        key: `sr-${norm}`,
        hex: norm,
        deltaE: item.delta_e00,
        inImage: item.in_image || imageColorSet.has(norm),
        recipeItem: item,
      });
      if (results.length >= MAX_CACHE_RECOMMENDATIONS) return results;
    }

    // 2. Material archive backend achievable suggestions
    if (materialSuggestions?.suggestions?.length) {
      for (const item of materialSuggestions.suggestions) {
        const norm = `#${item.hex.replace(/^#/, "").toLowerCase()}`;
        if (seen.has(norm)) continue;
        seen.add(norm);
        results.push({
          key: `ms-${norm}`,
          hex: norm,
          deltaE: typeof item.delta_e === "number" ? item.delta_e : null,
          inImage: imageColorSet.has(norm),
        });
        if (results.length >= MAX_CACHE_RECOMMENDATIONS) return results;
      }
    }

    // 3. Instant local perceptual search over all loaded lutColors cache (e.g. 1024+ achievable LUT colors)
    if (lutColors.length > 0 && results.length < MAX_CACHE_RECOMMENDATIONS) {
      const targetRgb = hexToRgb(targetHex);
      if (targetRgb) {
        const sorted = sortByColorDistance(targetRgb, lutColors, MAX_CACHE_RECOMMENDATIONS * 2);
        for (const entry of sorted) {
          const norm = `#${entry.hex.replace(/^#/, "").toLowerCase()}`;
          if (seen.has(norm)) continue;
          seen.add(norm);
          results.push({
            key: `lut-${norm}`,
            hex: norm,
            deltaE: null,
            inImage: imageColorSet.has(norm),
          });
          if (results.length >= MAX_CACHE_RECOMMENDATIONS) break;
        }
      }
    }

    return results;
  }, [imageColorSet, lutColors, materialSuggestions, targetHex, targetSuggestions]);

  const showInvalid = targetInput.trim().length > 0 && targetHex === null;
  const fallbackNearestHex = cacheRecommendations[0]?.hex ?? null;
  const replaceDisabled =
    !canApply || busy || (snapToPrintable && !nearest && !fallbackNearestHex);

  const handleReplace = () => {
    if (snapToPrintable) {
      if (nearest) onApplyNearest(nearest);
      else if (fallbackNearestHex) onApplyExact(fallbackNearestHex);
    } else if (targetHex) {
      onApplyExact(targetHex);
    }
  };

  return (
    <section className="flex flex-col gap-2.5" aria-label={t("quick_replace_target_heading")}>
      <h3 className={groupHeaderClass}>{t("quick_replace_target_heading")}</h3>

      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={t("quick_replace_target_heading")}
          value={targetHex ?? "#808080"}
          onChange={(event) => onTargetChange(event.target.value)}
          className="h-9 w-10 shrink-0 cursor-pointer rounded-[10px] border border-slate-200/80 bg-transparent p-1 dark:border-slate-700/80"
          data-testid="quick-replace-target-picker"
        />
        <input
          type="text"
          inputMode="text"
          spellCheck={false}
          placeholder={t("quick_replace_target_hex_placeholder")}
          aria-label={t("quick_replace_target_heading")}
          aria-invalid={showInvalid}
          value={targetInput}
          onChange={(event) => onTargetChange(event.target.value)}
          className={cx(compactFieldClass, "min-w-0 flex-1 py-2 font-mono text-xs")}
          data-testid="quick-replace-target-hex"
        />
        <button
          type="button"
          aria-pressed={eyedropperActive}
          aria-label={t("quick_replace_eyedropper")}
          title={t("quick_replace_eyedropper_title")}
          onClick={onToggleEyedropper}
          data-testid="quick-replace-eyedropper"
          className={cx(
            "ghost-control flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-slate-600 dark:text-slate-300",
          )}
          data-active={eyedropperActive ? "true" : undefined}
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 4l5 5m-2.5-2.5L20 4M13.5 5.5l5 5L9 20H4v-5l9.5-9.5z" />
          </svg>
        </button>
      </div>
      {eyedropperActive && (
        <p className="text-[11px] text-blue-700 dark:text-blue-300" role="status">
          {t("quick_replace_eyedropper_active")}
        </p>
      )}
      {showInvalid && (
        <p className="text-[11px] text-rose-600 dark:text-rose-300">
          {t("quick_replace_target_hex_invalid")}
        </p>
      )}

      {/* Nearest achievable printable color summary */}
      {targetHex && snapToPrintable && (
        <div
          className={cx(wellPadClass, "flex flex-col gap-1.5")}
          data-testid="quick-replace-nearest-printable"
        >
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            {t("quick_replace_nearest_printable")}
          </span>
          {nearest ? (
            <div className="flex items-center gap-2.5">
              <span className="flex shrink-0 items-center gap-1">
                <span
                  className="h-6 w-6 rounded-md border border-slate-300/80 dark:border-slate-600/80"
                  style={{ backgroundColor: targetHex }}
                  title={targetHex}
                />
                <span className="text-[10px] text-slate-400">→</span>
                <span
                  className="h-6 w-6 rounded-md border border-slate-300/80 dark:border-slate-600/80"
                  style={{ backgroundColor: nearest.hex }}
                  title={nearest.hex}
                />
              </span>
              <div className="flex min-w-0 flex-col gap-0.5 text-[11px]">
                <span className="flex flex-wrap items-center gap-1 font-mono text-slate-700 dark:text-slate-200">
                  {nearest.hex} ·{" "}
                  {t("quick_replace_delta_e_value").replace("{value}", nearest.delta_e00.toFixed(1))}{" "}
                  · {t(deltaEQualityKey(nearest.delta_e00))}
                  {nearest.in_image && <InImageBadge />}
                </span>
                <RecipeLayerChips recipe={nearest.recipe} channels={channels} />
              </div>
            </div>
          ) : (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {nearestLoading ? t("quick_replace_recipes_loading") : t("quick_replace_recipes_empty")}
            </span>
          )}
        </div>
      )}

      {/* Ranked achievable colors across the ENTIRE loaded cache (not restricted to image colors) */}
      {targetHex && (cacheRecommendations.length > 0 || materialSuggestionsLoading) && (
        <div
          className="flex flex-col gap-1.5"
          data-testid="quick-replace-cache-recommendations"
        >
          <div className="flex items-center justify-between gap-1">
            <span
              className="text-[11px] font-medium text-slate-600 dark:text-slate-300"
              title={t("quick_replace_cache_recommendations_hint")}
            >
              {t("quick_replace_cache_recommendations")}
            </span>
            {(nearestLoading || materialSuggestionsLoading) && (
              <span className="text-[10px] text-slate-400">
                {t("quick_replace_recipes_loading")}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-1">
            {cacheRecommendations.map((rec) => (
              <button
                key={rec.key}
                type="button"
                disabled={!canApply || busy}
                title={`${rec.hex}${rec.deltaE !== null ? ` · ΔE ${rec.deltaE.toFixed(1)}` : ""}`}
                onClick={() => {
                  if (rec.recipeItem) {
                    onApplyNearest(rec.recipeItem);
                  } else {
                    onApplyExact(rec.hex);
                  }
                }}
                className="flex items-center gap-1.5 rounded-lg border border-[color:var(--surface-card-outline)]/70 bg-[var(--studio-surface)] px-1.5 py-1 text-left transition-colors hover:border-[var(--md-pink-accent)] hover:bg-[var(--studio-selected)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span
                  className="size-4 shrink-0 rounded border border-black/15 dark:border-white/20"
                  style={{ backgroundColor: rec.hex }}
                />
                <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-slate-700 dark:text-slate-200">
                  {rec.hex.toUpperCase()}
                </span>
                {rec.deltaE !== null && (
                  <span className="shrink-0 font-mono text-[9px] tabular-nums text-slate-500 dark:text-slate-400">
                    {`ΔE ${rec.deltaE.toFixed(1)}`}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {targetHex && (
        <Button
          label={t("quick_replace_replace_button")}
          variant="primary"
          size="sm"
          disabled={replaceDisabled}
          title={canApply ? undefined : t("quick_replace_needs_selection")}
          onClick={handleReplace}
        />
      )}

      {/* Optional compact quick-pick from existing image colors */}
      {imageColors.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-slate-500 dark:text-slate-400">
            {t("quick_replace_target_from_image")}
          </span>
          <div className="flex flex-wrap gap-1">
            {imageColors.map((hex) => (
              <button
                key={hex}
                type="button"
                title={hex}
                aria-label={hex}
                onClick={() => onTargetChange(hex)}
                className={cx(
                  "h-4 w-4 rounded border transition-transform hover:scale-110",
                  targetHex === hex
                    ? "border-2 border-amber-500"
                    : "border-slate-300/80 dark:border-slate-600/80",
                )}
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
