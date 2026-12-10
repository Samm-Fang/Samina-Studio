import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listGradientCardMaterials, matchMaterialGamut, queryMaterialGamut } from "../api/extractor";
import type {
  MaterialGamutMatchResponse,
  MaterialGamutResponse,
  SavedMaterialLibraryItem,
} from "../api/types";
import { useI18n } from "../i18n/context";
import { useMaterialGamutIntentStore } from "../stores/materialGamutIntentStore";
import {
  buildHueChromaPoints,
  buildHueLightnessPoints,
  getReferenceAsset,
  HUE_CHROMA_REFERENCE_BOUNDS,
  HUE_LIGHTNESS_REFERENCE_BOUNDS,
  LAB_REFERENCE_BOUNDS,
  projectRgbToHueLightnessChroma,
  RGB_REFERENCE_BOUNDS,
} from "./LutDetailsPanel";
import { LutScatterChart, type LutScatterTargetMarker } from "./lutDetails/LutScatterChart";
import Button from "./ui/Button";
import MaterialPickerDialog from "./ui/MaterialPickerDialog";
import Slider from "./ui/Slider";
import { StatusBanner } from "./ui/panelPrimitives";

const LabPointCloud3D = lazy(() => import("./lutDetails/LabPointCloud3D"));

const MAX_GAMUT_RECIPES = 10_000_000;
const LAYER_HEIGHT_OPTIONS = [0.04, 0.08, 0.1] as const;
const SUBSTRATE_OPTIONS = ["white", "black"] as const;
type GamutChartTab = "2d" | "hue" | "3d" | "all";

interface DeferredReferenceImages {
  labImage?: string;
  rgbImage?: string;
  hueLightnessImage?: string;
  hueChromaImage?: string;
}

function formatRgbCss(item: SavedMaterialLibraryItem): string {
  const rgb = item.estimated_rgb ?? [148, 163, 184];
  return `rgb(${rgb[0] ?? 148}, ${rgb[1] ?? 163}, ${rgb[2] ?? 184})`;
}

export default function MaterialGamutPanel() {
  const { t } = useI18n();
  const [library, setLibrary] = useState<SavedMaterialLibraryItem[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [layerCount, setLayerCount] = useState(5);
  const [layerHeight, setLayerHeight] = useState<number>(0.08);
  const [substrate, setSubstrate] = useState<"white" | "black">("white");
  const [chartTab, setChartTab] = useState<GamutChartTab>("2d");
  const [showReferenceBg, setShowReferenceBg] = useState(true);
  const [referenceImages, setReferenceImages] = useState<DeferredReferenceImages>({});

  const [result, setResult] = useState<MaterialGamutResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inspectedPresetName, setInspectedPresetName] = useState<string | null>(null);

  const pendingGamutRequest = useMaterialGamutIntentStore((s) => s.pendingRequest);
  const consumeGamutInspection = useMaterialGamutIntentStore(
    (s) => s.consumeGamutInspection,
  );

  // Target color reachability probe state
  const [targetHex, setTargetHex] = useState("#C96F78");
  const [probeLoading, setProbeLoading] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<MaterialGamutMatchResponse | null>(null);

  const gamutAbortRef = useRef<AbortController | null>(null);
  const probeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    listGradientCardMaterials({ signal: controller.signal })
      .then((res) => setLibrary(res.materials))
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(t("material_gamut_load_library_failed"));
        }
      });
    return () => controller.abort();
  }, [t]);

  useEffect(() => {
    return () => {
      gamutAbortRef.current?.abort();
      probeAbortRef.current?.abort();
    };
  }, []);

  // Build heavy reference gradient assets progressively after result renders so UI never stutters.
  useEffect(() => {
    if (!result || !showReferenceBg) {
      return;
    }
    const keys: Array<keyof DeferredReferenceImages> = [
      "labImage",
      "rgbImage",
      "hueChromaImage",
      "hueLightnessImage",
    ];
    let cancelled = false;
    let index = 0;
    let frameHandle: number | null = null;
    const step = () => {
      if (cancelled || index >= keys.length) return;
      const key = keys[index];
      index += 1;
      try {
        const href = getReferenceAsset(key);
        if (!cancelled) {
          setReferenceImages((prev) => (prev[key] === href ? prev : { ...prev, [key]: href }));
        }
      } catch {
        // Non-fatal fallback: charts render crisply without background image
      }
      if (!cancelled && index < keys.length) {
        frameHandle = window.requestAnimationFrame(step);
      }
    };
    frameHandle = window.requestAnimationFrame(step);
    return () => {
      cancelled = true;
      if (frameHandle !== null) {
        window.cancelAnimationFrame(frameHandle);
      }
    };
  }, [result, showReferenceBg]);

  const libraryByDir = useMemo(() => {
    const map = new Map<string, SavedMaterialLibraryItem>();
    for (const item of library) {
      map.set(item.directory_name, item);
    }
    return map;
  }, [library]);

  const selectedItems = useMemo(
    () =>
      selected
        .map((dir) => libraryByDir.get(dir))
        .filter((item): item is SavedMaterialLibraryItem => Boolean(item)),
    [libraryByDir, selected],
  );

  const virtualCount = useMemo(
    () => selectedItems.filter((item) => Boolean(item.virtual_material)).length,
    [selectedItems],
  );

  const recipeCount = selected.length ? selected.length ** layerCount : 0;
  const overLimit = recipeCount > MAX_GAMUT_RECIPES;

  const hueLightnessPoints = useMemo(
    () => (result ? buildHueLightnessPoints(result.lab_points) : []),
    [result],
  );

  const hueChromaPoints = useMemo(
    () => (result ? buildHueChromaPoints(result.lab_points) : []),
    [result],
  );

  const labTargetMarker = useMemo<LutScatterTargetMarker | null>(() => {
    if (!probeResult || probeResult.target_lab.length < 3) return null;
    const top = probeResult.matches[0];
    return {
      x: probeResult.target_lab[1],
      y: probeResult.target_lab[2],
      hex_color: probeResult.target_hex,
      matchedX: top?.lab?.[1],
      matchedY: top?.lab?.[2],
      matchedHex: top?.hex,
    };
  }, [probeResult]);

  const hueTargetMarkers = useMemo<{
    lightness: LutScatterTargetMarker | null;
    chroma: LutScatterTargetMarker | null;
  }>(() => {
    if (!probeResult || probeResult.target_rgb.length < 3) {
      return { lightness: null, chroma: null };
    }
    const targetProj = projectRgbToHueLightnessChroma(probeResult.target_rgb);
    const top = probeResult.matches[0];
    const matchedProj = top && top.rgb.length >= 3 ? projectRgbToHueLightnessChroma(top.rgb) : null;
    return {
      lightness: {
        x: targetProj.hue,
        y: targetProj.relativeLightness,
        hex_color: probeResult.target_hex,
        matchedX: matchedProj?.hue,
        matchedY: matchedProj?.relativeLightness,
        matchedHex: top?.hex,
      },
      chroma: {
        x: targetProj.hue,
        y: targetProj.relativeSaturation,
        hex_color: probeResult.target_hex,
        matchedX: matchedProj?.hue,
        matchedY: matchedProj?.relativeSaturation,
        matchedHex: top?.hex,
      },
    };
  }, [probeResult]);

  const runGamutWithParams = useCallback(
    async (params: {
      directoryNames: string[];
      layerCount: number;
      layerHeight: number;
      substrate: "white" | "black";
    }) => {
      if (params.directoryNames.length === 0) return;
      if (params.directoryNames.length ** params.layerCount > MAX_GAMUT_RECIPES) return;
      gamutAbortRef.current?.abort();
      const controller = new AbortController();
      gamutAbortRef.current = controller;
      setLoading(true);
      setError(null);
      try {
        const next = await queryMaterialGamut(
          {
            directory_names: params.directoryNames,
            layer_count: params.layerCount,
            layer_height_mm: params.layerHeight,
            substrate: params.substrate,
          },
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setResult(next);
        }
      } catch (queryError) {
        if (!controller.signal.aborted) {
          setError(
            queryError instanceof Error ? queryError.message : t("material_gamut_failed"),
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [t],
  );

  const runGamut = useCallback(async () => {
    if (selected.length === 0 || overLimit) return;
    await runGamutWithParams({
      directoryNames: selected,
      layerCount,
      layerHeight,
      substrate,
    });
  }, [layerCount, layerHeight, overLimit, runGamutWithParams, selected, substrate]);

  useEffect(() => {
    if (!pendingGamutRequest) return;
    let cancelled = false;
    const req = pendingGamutRequest;
    const nextDirs = [...req.directoryNames];
    const nextLayers = req.layerCount;
    const nextSubstrate = req.substrate;
    const nextLayerHeight = req.layerHeightMm;
    setSelected(nextDirs);
    setLayerCount(nextLayers);
    setSubstrate(nextSubstrate);
    setLayerHeight(nextLayerHeight);
    setInspectedPresetName(req.presetName ?? null);
    setProbeResult(null);
    setError(null);
    setPickerOpen(false);
    if (req.autoQuery && nextDirs.length > 0 && nextDirs.length ** nextLayers <= MAX_GAMUT_RECIPES) {
      void runGamutWithParams({
        directoryNames: nextDirs,
        layerCount: nextLayers,
        layerHeight: nextLayerHeight,
        substrate: nextSubstrate,
      });
    }
    queueMicrotask(() => {
      if (!cancelled) {
        consumeGamutInspection(req.requestId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [consumeGamutInspection, pendingGamutRequest, runGamutWithParams]);

  const runProbe = useCallback(async () => {
    if (selected.length === 0 || overLimit) return;
    const cleaned = targetHex.trim();
    if (!/^#?[0-9a-fA-F]{6}$/.test(cleaned)) {
      setProbeError(t("material_gamut_probe_invalid_hex"));
      return;
    }
    probeAbortRef.current?.abort();
    const controller = new AbortController();
    probeAbortRef.current = controller;
    setProbeLoading(true);
    setProbeError(null);
    try {
      const match = await matchMaterialGamut(
        {
          directory_names: selected,
          target_hex: cleaned,
          layer_count: layerCount,
          layer_height_mm: layerHeight,
          substrate,
          top_k: 4,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setProbeResult(match);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setProbeError(err instanceof Error ? err.message : t("material_gamut_probe_failed"));
      }
    } finally {
      if (!controller.signal.aborted) {
        setProbeLoading(false);
      }
    }
  }, [layerCount, layerHeight, overLimit, selected, substrate, t, targetHex]);

  const safeTargetPickerHex = /^#[0-9a-fA-F]{6}$/.test(targetHex.trim())
    ? targetHex.trim()
    : "#C96F78";

  const recipeBudgetRatio = Math.min(100, (recipeCount / MAX_GAMUT_RECIPES) * 100);
  const showLabRgb = chartTab === "2d" || chartTab === "all";
  const showHueCharts = chartTab === "2d" || chartTab === "hue" || chartTab === "all";
  const show3DChart = chartTab === "3d" || chartTab === "all";

  return (
    <div
      data-testid="material-gamut-panel"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--md-surface)] lg:flex-row"
    >
      {/* Left high-density control rail */}
      <aside className="flex w-full shrink-0 flex-col gap-3.5 overflow-y-auto overscroll-y-contain border-b border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-4 lg:w-[344px] xl:w-[376px] lg:border-b-0 lg:border-r">
        {/* 1. Material Palette Selection */}
        <section className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[var(--md-on-surface)]">
              {t("material_gamut_palette_title")}
            </h3>
            <span className="rounded-full bg-[var(--md-surface-container)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--md-on-surface-variant)]">
              {selected.length}
            </span>
          </div>

          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {selected.length === 0 ? (
              <p className="text-xs text-[var(--md-on-surface-variant)]">
                {t("material_gamut_empty_palette")}
              </p>
            ) : selectedItems.length > 0 ? (
              selectedItems.map((item) => (
                <span
                  key={item.directory_name}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] py-0.5 pl-2 pr-1.5 text-[11px] text-[var(--md-on-surface)]"
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/15"
                    style={{ backgroundColor: formatRgbCss(item) }}
                  />
                  <span className="truncate max-w-[140px] font-medium">{item.material_name}</span>
                  {item.virtual_material && (
                    <span className="rounded-full bg-[var(--md-surface-container-high)] px-1.5 text-[9px] text-[var(--md-on-surface-variant)]">
                      {t("material_virtual_short_tag")}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={`${t("material_virtual_remove")} ${item.material_name}`}
                    onClick={() => {
                      setSelected((prev) => prev.filter((dir) => dir !== item.directory_name));
                      setInspectedPresetName(null);
                      setProbeResult(null);
                    }}
                    className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-[11px] text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-highest)] hover:text-[var(--md-on-surface)]"
                  >
                    ×
                  </button>
                </span>
              ))
            ) : (
              selected.map((dir) => (
                <span
                  key={dir}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] py-0.5 pl-2 pr-1.5 text-[11px] text-[var(--md-on-surface)]"
                >
                  <span className="truncate max-w-[140px] font-medium">{dir}</span>
                </span>
              ))
            )}
          </div>

          {virtualCount > 0 && (
            <p
              data-testid="material-gamut-virtual-hint"
              className="mt-2 text-[11px] text-[var(--md-on-surface-variant)]"
            >
              {t("material_gamut_virtual_subtle").replace("{count}", String(virtualCount))}
            </p>
          )}

          <div className="mt-3 flex items-center gap-2">
            <Button
              label={t("material_gamut_select_materials")}
              variant="secondary"
              size="sm"
              className="flex-1"
              onClick={() => setPickerOpen(true)}
              data-testid="material-gamut-pick-btn"
            />
            {selected.length > 0 && (
              <Button
                label={t("basic_material_picker_deselect_all")}
                variant="secondary"
                size="sm"
                className="shrink-0 whitespace-nowrap"
                onClick={() => {
                  setSelected([]);
                  setInspectedPresetName(null);
                  setResult(null);
                  setProbeResult(null);
                }}
              />
            )}
          </div>
        </section>

        {/* 2. Stacking Parameters */}
        <section className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[var(--md-on-surface)]">
              {t("material_gamut_params_title")}
            </h3>
            <span className="font-mono text-[11px] text-[var(--md-on-surface-variant)]">
              {(layerCount * layerHeight).toFixed(2)} mm
            </span>
          </div>

          <Slider
            label={t("material_gamut_layers")}
            value={layerCount}
            min={1}
            max={10}
            step={1}
            onChange={(next) => {
              setLayerCount(next);
              setProbeResult(null);
            }}
          />

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                {t("material_gamut_layer_height")}
              </span>
              <div className="flex items-center gap-1 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-0.5">
                {LAYER_HEIGHT_OPTIONS.map((lh) => (
                  <button
                    key={lh}
                    type="button"
                    onClick={() => {
                      setLayerHeight(lh);
                      setProbeResult(null);
                    }}
                    className={`flex-1 rounded-lg py-1 font-mono text-[11px] transition-colors ${
                      layerHeight === lh
                        ? "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] font-semibold"
                        : "text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-high)]"
                    }`}
                  >
                    {lh.toFixed(2)}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                {t("material_gamut_substrate")}
              </span>
              <div className="flex items-center gap-1 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-0.5">
                {SUBSTRATE_OPTIONS.map((sub) => (
                  <button
                    key={sub}
                    type="button"
                    onClick={() => {
                      setSubstrate(sub);
                      setProbeResult(null);
                    }}
                    className={`flex-1 rounded-lg py-1 text-[11px] transition-colors ${
                      substrate === sub
                        ? "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] font-semibold"
                        : "text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-high)]"
                    }`}
                  >
                    {sub === "white" ? t("material_gamut_substrate_white") : t("material_gamut_substrate_black")}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Recipe budget bar */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--md-on-surface-variant)]">
                {t("material_gamut_recipe_budget")}
              </span>
              <span
                className={`font-mono font-medium ${
                  overLimit ? "text-rose-600 dark:text-rose-400" : "text-[var(--md-on-surface)]"
                }`}
              >
                {recipeCount.toLocaleString()} / {MAX_GAMUT_RECIPES.toLocaleString()}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--md-surface-container-high)]">
              <div
                className={`h-full rounded-full transition-all ${
                  overLimit ? "bg-rose-500" : "bg-[var(--md-primary)]"
                }`}
                style={{ width: `${overLimit ? 100 : Math.max(recipeCount > 0 ? 3 : 0, recipeBudgetRatio)}%` }}
              />
            </div>
            {overLimit && (
              <p className="text-[11px] text-rose-600 dark:text-rose-400">
                {t("material_gamut_limit").replace("{limit}", MAX_GAMUT_RECIPES.toLocaleString())}
              </p>
            )}
          </div>

          <Button
            label={loading ? t("material_gamut_loading") : t("material_gamut_query")}
            variant="primary"
            className="w-full"
            disabled={loading || selected.length === 0 || overLimit}
            loading={loading}
            onClick={() => void runGamut()}
            data-testid="material-gamut-query-btn"
          />
        </section>

        {/* 3. Target Color Reachability Probe */}
        <section
          data-testid="material-gamut-probe-card"
          className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] p-3.5 space-y-2.5"
        >
          <div>
            <h3 className="text-xs font-semibold text-[var(--md-on-surface)]">
              {t("material_gamut_probe_title")}
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--md-on-surface-variant)]">
              {t("material_gamut_probe_desc")}
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="color"
              aria-label={t("material_gamut_probe_title")}
              value={safeTargetPickerHex}
              onChange={(e) => setTargetHex(e.target.value.toUpperCase())}
              className="h-8 w-8 shrink-0 cursor-pointer rounded-lg border border-[var(--md-outline-variant)] bg-transparent p-0.5"
            />
            <input
              type="text"
              data-testid="gamut-probe-hex-input"
              value={targetHex}
              onChange={(e) => setTargetHex(e.target.value.toUpperCase())}
              placeholder="#C96F78"
              className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface)] px-2 font-mono text-xs text-[var(--md-on-surface)] outline-none focus:border-[var(--md-primary)]"
            />
            <Button
              label={probeLoading ? t("material_gamut_probe_running") : t("material_gamut_probe_action")}
              variant="secondary"
              size="sm"
              className="shrink-0 whitespace-nowrap px-3"
              disabled={probeLoading || selected.length === 0 || overLimit}
              onClick={() => void runProbe()}
              data-testid="gamut-probe-submit-btn"
            />
          </div>

          {probeError && (
            <StatusBanner tone="error" role="alert" className="py-1.5 text-xs">
              {probeError}
            </StatusBanner>
          )}

          {probeResult && (
            <div data-testid="gamut-probe-result" className="space-y-2 border-t border-[var(--md-outline-variant)] pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    probeResult.reachable
                      ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                      : probeResult.best_delta_e00 <= 5.0
                        ? "border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300"
                        : "border-rose-500/30 bg-rose-500/12 text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {probeResult.reachable
                    ? t("material_gamut_probe_reachable")
                    : probeResult.best_delta_e00 <= 5.0
                      ? t("material_gamut_probe_close")
                      : t("material_gamut_probe_out_of_gamut")}
                </span>
                <span className="font-mono text-[11px] font-semibold text-[var(--md-on-surface)]">
                  ΔE00 {probeResult.best_delta_e00.toFixed(2)}
                </span>
              </div>

              <div className="space-y-1.5">
                {probeResult.matches.map((match, idx) => (
                  <div
                    key={`${match.hex}-${idx}`}
                    className="rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] px-2.5 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-4 w-4 rounded-md border border-black/15"
                          style={{ backgroundColor: probeResult.target_hex }}
                          title={probeResult.target_hex}
                        />
                        <span className="text-[10px] text-[var(--md-on-surface-variant)]">→</span>
                        <span
                          className="h-4 w-4 rounded-md border border-black/15"
                          style={{ backgroundColor: match.hex }}
                          title={match.hex}
                        />
                        <span className="font-mono text-[11px] font-semibold text-[var(--md-on-surface)]">
                          {match.hex}
                        </span>
                      </div>
                      <span className="font-mono text-[10px] text-[var(--md-on-surface-variant)]">
                        ΔE {match.delta_e00.toFixed(2)}
                      </span>
                    </div>
                    <div
                      className="mt-1.5 grid h-2.5 overflow-hidden rounded-full border border-black/10"
                      style={{
                        gridTemplateColumns: `repeat(${match.recipe_directory_names.length}, minmax(0, 1fr))`,
                      }}
                      title={match.recipe_material_names.join(" → ")}
                    >
                      {match.recipe_directory_names.map((dir, layerIdx) => {
                        const mat = libraryByDir.get(dir);
                        return (
                          <div
                            key={`${dir}-${layerIdx}`}
                            style={{ backgroundColor: mat ? formatRgbCss(mat) : "#94a3b8" }}
                          />
                        );
                      })}
                    </div>
                    <p className="mt-1 truncate text-[10px] text-[var(--md-on-surface-variant)]">
                      {match.recipe_material_names.join(" → ")}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </aside>

      {/* Right visualization stage */}
      <section className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain p-4 sm:p-5">
        {inspectedPresetName && (
          <div
            data-testid="material-gamut-preset-banner"
            className="mb-4 flex items-center justify-between gap-2 rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-primary-container)]/45 px-4 py-2.5 text-xs font-medium text-[var(--md-on-surface)]"
          >
            <span>
              {t("material_gamut_inspecting_preset").replace("{name}", inspectedPresetName)}
            </span>
            <button
              type="button"
              onClick={() => setInspectedPresetName(null)}
              className="rounded-lg px-2 py-0.5 text-[11px] text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-high)] hover:text-[var(--md-on-surface)]"
            >
              ×
            </button>
          </div>
        )}
        {error && (
          <StatusBanner tone="error" role="alert" className="mb-4">
            {error}
          </StatusBanner>
        )}

        {!result ? (
          <div className="flex flex-1 flex-col items-center justify-center rounded-3xl border border-dashed border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)]/60 p-8 text-center">
            <div className="max-w-md space-y-2">
              <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
                {loading ? t("material_gamut_loading") : t("material_gamut_empty_stage_title")}
              </h3>
              {!loading && (
                <p className="text-xs leading-5 text-[var(--md-on-surface-variant)]">
                  {t("material_gamut_empty_stage_desc")}
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
            {/* KPI summary strip */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--md-on-surface-variant)]">
                  {t("material_gamut_kpi_unique_colors")}
                </div>
                <div
                  data-testid="gamut-kpi-unique-colors"
                  className="mt-0.5 font-mono text-lg font-semibold text-[var(--md-on-surface)]"
                >
                  {result.coverage_stats.entry_count.toLocaleString()}
                </div>
                <div className="font-mono text-[10px] text-[var(--md-on-surface-variant)]">
                  {t("material_gamut_kpi_plotted").replace(
                    "{count}",
                    result.coverage_stats.plotted_point_count.toLocaleString(),
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--md-on-surface-variant)]">
                  {t("material_gamut_kpi_recipes")}
                </div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-[var(--md-on-surface)]">
                  {result.recipe_count.toLocaleString()}
                </div>
                <div className="flex items-center gap-1.5 font-mono text-[10px] text-[var(--md-on-surface-variant)]">
                  {typeof result.elapsed_ms === "number" && (
                    <span>{result.elapsed_ms.toFixed(0)} ms</span>
                  )}
                  {result.cached && (
                    <span className="rounded-full bg-[var(--md-primary-container)] px-1.5 text-[9px] text-[var(--md-on-primary-container)]">
                      {t("material_gamut_kpi_cached")}
                    </span>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--md-on-surface-variant)]">
                  {t("material_gamut_kpi_hue_coverage")}
                </div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-[var(--md-on-surface)]">
                  {(result.hue_coverage_pct ?? 0).toFixed(1)}%
                </div>
                <div className="font-mono text-[10px] text-[var(--md-on-surface-variant)]">
                  C*max {(result.chroma_max ?? 0).toFixed(1)}
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--md-on-surface-variant)]">
                  {t("material_gamut_kpi_lightness_span")}
                </div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-[var(--md-on-surface)]">
                  {result.coverage_stats.l_range.min.toFixed(0)} – {result.coverage_stats.l_range.max.toFixed(0)}
                </div>
                <div className="font-mono text-[10px] text-[var(--md-on-surface-variant)]">
                  a* {result.coverage_stats.a_range.min.toFixed(0)}..{result.coverage_stats.a_range.max.toFixed(0)}
                </div>
              </div>
            </div>

            {/* Chart view switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-1">
                {(
                  [
                    { id: "2d", label: t("material_gamut_tab_2d") },
                    { id: "hue", label: t("material_gamut_tab_hue") },
                    { id: "3d", label: t("material_gamut_tab_3d") },
                    { id: "all", label: t("material_gamut_tab_all") },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`gamut-chart-tab-${tab.id}`}
                    onClick={() => setChartTab(tab.id)}
                    className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors ${
                      chartTab === tab.id
                        ? "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                        : "text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-high)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {chartTab !== "3d" && (
                <button
                  type="button"
                  onClick={() => setShowReferenceBg((prev) => !prev)}
                  className="rounded-lg border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] px-2.5 py-1 text-[11px] font-medium text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container-high)]"
                >
                  {showReferenceBg ? t("material_gamut_hide_ref_bg") : t("material_gamut_show_ref_bg")}
                </button>
              )}
            </div>

            {/* Hue × Saturation & Hue × Lightness wide charts */}
            {showHueCharts && (
              <div className="grid gap-4 xl:grid-cols-2">
                <LutScatterChart
                  title={t("lut_details_hue_chroma_chart_title")}
                  description={t("lut_details_hue_chroma_chart_desc")}
                  descriptionAsTooltip
                  dataTestId="material-gamut-hue-chroma-chart"
                  points={hueChromaPoints}
                  referenceImageHref={showReferenceBg ? referenceImages.hueChromaImage : undefined}
                  fixedBounds={HUE_CHROMA_REFERENCE_BOUNDS}
                  targetMarker={hueTargetMarkers.chroma}
                  xLabel={t("lut_details_hue_chroma_chart_x")}
                  yLabel={t("lut_details_hue_chroma_chart_y")}
                  emptyMessage={t("lut_details_no_chart_points")}
                  plotShape="wide"
                  className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-4"
                />
                <LutScatterChart
                  title={t("lut_details_hue_lightness_chart_title")}
                  description={t("lut_details_hue_lightness_chart_desc")}
                  descriptionAsTooltip
                  dataTestId="material-gamut-hue-lightness-chart"
                  points={hueLightnessPoints}
                  referenceImageHref={showReferenceBg ? referenceImages.hueLightnessImage : undefined}
                  fixedBounds={HUE_LIGHTNESS_REFERENCE_BOUNDS}
                  targetMarker={hueTargetMarkers.lightness}
                  xLabel={t("lut_details_hue_lightness_chart_x")}
                  yLabel={t("lut_details_hue_lightness_chart_y")}
                  emptyMessage={t("lut_details_no_chart_points")}
                  plotShape="wide"
                  className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-4"
                />
              </div>
            )}

            {/* Lab a-b plane & RGB square charts */}
            {showLabRgb && (
              <div className="grid gap-4 xl:grid-cols-2">
                <LutScatterChart
                  title={t("lut_details_lab_chart_title")}
                  description={t("lut_details_lab_chart_desc")}
                  descriptionAsTooltip
                  dataTestId="material-gamut-lab-chart"
                  points={result.lab_points}
                  hull={result.lab_hull}
                  referenceImageHref={showReferenceBg ? referenceImages.labImage : undefined}
                  fixedBounds={LAB_REFERENCE_BOUNDS}
                  targetMarker={labTargetMarker}
                  xLabel={t("lut_details_lab_chart_x")}
                  yLabel={t("lut_details_lab_chart_y")}
                  emptyMessage={t("lut_details_no_chart_points")}
                  className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-4"
                />
                <LutScatterChart
                  title={t("lut_details_rgb_chart_title")}
                  description={t("lut_details_rgb_chart_desc")}
                  descriptionAsTooltip
                  dataTestId="material-gamut-rgb-chart"
                  points={result.rgb_points}
                  referenceImageHref={showReferenceBg ? referenceImages.rgbImage : undefined}
                  fixedBounds={RGB_REFERENCE_BOUNDS}
                  xLabel={t("lut_details_rgb_chart_x")}
                  yLabel={t("lut_details_rgb_chart_y")}
                  emptyMessage={t("lut_details_no_chart_points")}
                  className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-4"
                />
              </div>
            )}

            {/* Lazy-mounted 3D Lab Point Cloud */}
            {show3DChart && (
              <div className="rounded-2xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-4">
                <Suspense
                  fallback={
                    <div className="flex h-[420px] items-center justify-center text-xs text-[var(--md-on-surface-variant)]">
                      {t("lut_details_lab_3d_loading_hull")}
                    </div>
                  }
                >
                  <LabPointCloud3D
                    dataTestId="material-gamut-lab-3d"
                    points={result.lab_points_3d}
                    emptyMessage={t("lut_details_no_chart_points")}
                    loadingHullMessage={t("lut_details_lab_3d_loading_hull")}
                    hullErrorMessage={t("lut_details_lab_3d_error_hull")}
                    axisXLabel={t("lut_details_lab_3d_axis_x")}
                    axisYLabel={t("lut_details_lab_3d_axis_y")}
                    axisZLabel={t("lut_details_lab_3d_axis_z")}
                    referenceSliceToggleLabel={t("lut_details_lab_3d_reference_toggle")}
                    referenceSliceStatusTemplate={t("lut_details_lab_3d_reference_status")}
                    referenceSliceSliderLabel={t("lut_details_lab_3d_reference_slider")}
                  />
                </Suspense>
              </div>
            )}
          </div>
        )}
      </section>

      <MaterialPickerDialog
        open={pickerOpen}
        materials={library}
        loading={false}
        initialSelected={selected}
        onConfirm={(next) => {
          setSelected(next);
          setInspectedPresetName(null);
          setProbeResult(null);
          setPickerOpen(false);
        }}
        onCancel={() => setPickerOpen(false)}
      />
    </div>
  );
}
