import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { useShallow } from "zustand/react/shallow";
import { useI18n } from "../i18n/context";
import { useVectorizerStore } from "../stores/vectorizerStore";
import { useConverterStore } from "../stores/converter";
import { useWidgetStore } from "../stores/widgetStore";
import { usePanZoom } from "../hooks/usePanZoom";
import { useWorkspaceMode } from "../hooks/useWorkspaceMode";
import {
  apiErrorToVisibleMessage,
  buildApiResourceUrl,
  downloadResourceBlob,
} from "../api/client";
import type { VectorizerDenoiseLevel } from "../api/types";
import ImageUpload from "./ui/ImageUpload";
import Slider from "./ui/Slider";
import Checkbox from "./ui/Checkbox";
import Switch from "./ui/Switch";
import Dropdown from "./ui/Dropdown";
import Button from "./ui/Button";
import Accordion from "./ui/Accordion";
import ZoomViewport from "./ui/ZoomViewport";
import { cx, resolvePanelSurfaceClass, resolveSectionCardClass } from "./ui/panelPrimitives";
import HelpDot from "./ui/HelpDot";
import { WIKI_DOCS } from "../utils/wikiDocs";

const ACCEPT_FORMATS = "image/png,image/jpeg,image/webp,image/bmp";
const VECTORIZER_RESET_DELAY_MS = 0;

const DENOISE_OPTIONS: readonly { value: VectorizerDenoiseLevel; labelKey: string }[] = [
  { value: "none", labelKey: "vec.denoise_none" },
  { value: "light", labelKey: "vec.denoise_light" },
  { value: "medium", labelKey: "vec.denoise_medium" },
  { value: "strong", labelKey: "vec.denoise_strong" },
];

const RESOLUTION_OPTIONS: readonly { value: string; labelKey: string }[] = [
  { value: "1000000", labelKey: "vec.res_1m" },
  { value: "2000000", labelKey: "vec.res_2m" },
  { value: "4000000", labelKey: "vec.res_4m" },
  { value: "8000000", labelKey: "vec.res_8m" },
];

let pendingVectorizerResetTimer: number | null = null;

function cancelPendingVectorizerReset(): void {
  if (pendingVectorizerResetTimer === null) {
    return;
  }

  window.clearTimeout(pendingVectorizerResetTimer);
  pendingVectorizerResetTimer = null;
}

function scheduleVectorizerReset(): void {
  cancelPendingVectorizerReset();
  pendingVectorizerResetTimer = window.setTimeout(() => {
    pendingVectorizerResetTimer = null;
    useVectorizerStore.getState().reset();
  }, VECTORIZER_RESET_DELAY_MS);
}

function toVisibleErrorMessage(error: unknown, fallback: string): string {
  return apiErrorToVisibleMessage(error, fallback);
}

/**
 * Build full URL from a relative API file path.
 * In dev mode (frontend :5173, backend :8000), apiClient.defaults.baseURL
 * points to the backend origin, so we prepend it to ensure correct resolution.
 */
export function buildFileUrl(relativePath: string): string {
  return buildApiResourceUrl(relativePath);
}

export default function VectorizerPanel() {
  const { t } = useI18n();
  const workspace = useWorkspaceMode();

  const {
    imagePreviewUrl,
    params,
    isProcessing,
    error,
    result,
  } = useVectorizerStore(
    useShallow((s) => ({
      imagePreviewUrl: s.imagePreviewUrl,
      params: s.params,
      isProcessing: s.isProcessing,
      error: s.error,
      result: s.result,
    })),
  );

  const setImageFile = useVectorizerStore((s) => s.setImageFile);
  const setParam = useVectorizerStore((s) => s.setParam);
  const submit = useVectorizerStore((s) => s.submit);
  const cancel = useVectorizerStore((s) => s.cancel);

  const compareZoom = usePanZoom();

  useEffect(() => {
    cancelPendingVectorizerReset();
    return () => {
      scheduleVectorizerReset();
    };
  }, []);

  const handleFileSelect = useCallback(
    (file: File) => setImageFile(file),
    [setImageFile],
  );

  const handleSubmit = useCallback(() => {
    if (isProcessing) {
      cancel();
    } else {
      submit();
    }
  }, [isProcessing, cancel, submit]);

  const svgUrl = result?.svg_url ?? null;
  const [isDownloading, setIsDownloading] = useState(false);
  const [resultActionError, setResultActionError] = useState<string | null>(null);

  useEffect(() => {
    setResultActionError(null);
  }, [svgUrl]);

  const handleDownload = useCallback(async () => {
    if (!svgUrl) return;
    setIsDownloading(true);
    setResultActionError(null);
    let objectUrl: string | null = null;
    try {
      const blob = await downloadResourceBlob(buildFileUrl(svgUrl));
      objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = "vectorized.svg";
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setResultActionError(toVisibleErrorMessage(err, t("vec.resource_action_failed")));
    } finally {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
      setIsDownloading(false);
    }
  }, [svgUrl, t]);

  const [isSending, setIsSending] = useState(false);
  const handleSendToConverter = useCallback(async () => {
    if (!svgUrl) return;
    setIsSending(true);
    setResultActionError(null);
    try {
      const blob = await downloadResourceBlob(buildFileUrl(svgUrl));
      const file = new File([blob], "vectorized.svg", { type: "image/svg+xml" });
      const converterStore = useConverterStore.getState();
      converterStore.loadVectorizedSvgIntoConverter(file);
      useWidgetStore.getState().setActiveTab("converter");
    } catch (err) {
      setResultActionError(toVisibleErrorMessage(err, t("vec.resource_action_failed")));
    } finally {
      setIsSending(false);
    }
  }, [svgUrl, t]);

  const resolutionOptions = useMemo(
    () =>
      RESOLUTION_OPTIONS.map((opt) => ({
        value: opt.value,
        label: t(opt.labelKey),
      })),
    [t],
  );

  return (
    <motion.div
      initial={{ opacity: 0, y: 30 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, ease: "easeOut" }}
      className={cx(resolvePanelSurfaceClass(workspace.mode), "flex flex-col gap-5")}
    >
      <div className={`mx-auto w-full ${workspace.isCompact ? "max-w-none" : "max-w-[96rem]"}`}>
        <div className="grid min-h-0 gap-5 xl:grid-cols-[minmax(22rem,30rem)_minmax(0,1fr)] xl:items-start">
            <div className="flex min-w-0 flex-col gap-5">

        {/* Upload */}
        <ImageUpload
          onFileSelect={handleFileSelect}
          accept={ACCEPT_FORMATS}
          preview={imagePreviewUrl ?? undefined}
        />

        {/* ===== Basic Parameters (Core 4 Controls) ===== */}
        <div className={cx(resolveSectionCardClass(workspace.mode), "flex flex-col gap-3")}>
          <h3 className="flex items-center gap-1.5 text-sm font-medium text-slate-500 dark:text-slate-400">
            <span>{t("vec.basic_params")}</span>
            <HelpDot
              title={t("vec.title")}
              description={t("vec.upload_hint")}
              wikiPath={WIKI_DOCS.vectorizerOverview}
            />
          </h3>

          {/* 1. Color Mode */}
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
              {t("vec.color_mode")}
            </span>
            <div
              role="group"
              aria-label={t("vec.color_mode")}
              className="grid grid-cols-2 rounded-xl bg-[var(--md-surface-container)] p-1"
            >
              {(
                [
                  { id: "auto", labelKey: "vec.color_mode_auto" },
                  { id: "fixed", labelKey: "vec.color_mode_fixed" },
                ] as const
              ).map((mode) => {
                const active = params.color_mode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setParam("color_mode", mode.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? "bg-[var(--md-surface-container-lowest)] text-slate-900 shadow-xs dark:text-slate-100"
                        : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    {t(mode.labelKey)}
                  </button>
                );
              })}
            </div>
            {params.color_mode === "auto" ? (
              <Slider
                label={t("vec.color_delta_e")}
                tooltip={t("vec.hint_color_delta_e")}
                wikiPath={WIKI_DOCS.vectorizerColorAndDetail}
                value={params.color_delta_e}
                min={2}
                max={35}
                step={0.5}
                displayDecimals={1}
                unit="ΔE"
                onChange={(v) => setParam("color_delta_e", v)}
              />
            ) : (
              <Slider
                label={t("vec.num_colors")}
                tooltip={t("vec.hint_num_colors_fixed")}
                wikiPath={WIKI_DOCS.vectorizerColorAndDetail}
                value={params.num_colors}
                min={2}
                max={64}
                step={1}
                onChange={(v) => setParam("num_colors", v)}
              />
            )}
          </div>

          {/* 2. Detail Fidelity */}
          <Slider
            label={t("vec.detail_fidelity")}
            tooltip={t("vec.hint_detail_fidelity")}
            wikiPath={WIKI_DOCS.vectorizerColorAndDetail}
            value={Math.round(params.detail_level * 100)}
            min={0}
            max={100}
            step={1}
            unit="%"
            onChange={(v) => setParam("detail_level", Number((v / 100).toFixed(2)))}
          />

          {/* 3. Edge Smoothness */}
          <Slider
            label={t("vec.edge_smoothness")}
            tooltip={t("vec.hint_edge_smoothness")}
            wikiPath={WIKI_DOCS.vectorizerColorAndDetail}
            value={Math.round(params.smoothness * 100)}
            min={0}
            max={100}
            step={1}
            unit="%"
            onChange={(v) => setParam("smoothness", Number((v / 100).toFixed(2)))}
          />

          {/* 4. Denoise + Remove Solid Background */}
          <div className="flex flex-col gap-2 border-t border-slate-200/70 pt-2.5 dark:border-slate-700/70">
            <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
              {t("vec.denoise")}
            </span>
            <div
              role="group"
              aria-label={t("vec.denoise")}
              className="grid grid-cols-4 rounded-xl bg-[var(--md-surface-container)] p-1"
            >
              {DENOISE_OPTIONS.map((opt) => {
                const active = params.denoise === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setParam("denoise", opt.value)}
                    className={`rounded-lg px-2 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? "bg-[var(--md-surface-container-lowest)] text-slate-900 shadow-xs dark:text-slate-100"
                        : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    {t(opt.labelKey)}
                  </button>
                );
              })}
            </div>
            <Checkbox
              appearance="checkbox"
              label={t("vec.remove_background")}
              tooltip={t("vec.hint_remove_background")}
              checked={params.remove_background}
              onChange={(v) => setParam("remove_background", v)}
            />
            {params.remove_background && (
              <Slider
                label={t("vec.background_tolerance")}
                tooltip={t("vec.hint_background_tolerance")}
                value={params.background_tolerance}
                min={2}
                max={40}
                step={0.5}
                displayDecimals={1}
                unit="ΔE"
                onChange={(v) => setParam("background_tolerance", v)}
              />
            )}
          </div>
        </div>

        {/* Submit Button */}
        <Button
          label={isProcessing ? t("vec.processing") : t("vec.submit")}
          onClick={handleSubmit}
          loading={isProcessing}
          disabled={!imagePreviewUrl}
          variant="primary"
        />

        {/* Error */}
        {error && (
          <div className="rounded-[22px] border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-900/20">
            <p className="text-sm text-red-600 dark:text-red-400">
              {t("vec.error")}: {error}
            </p>
          </div>
        )}

            </div>
            <div className="flex min-w-0 flex-col gap-5">

        {/* ===== Advanced Parameters (4 Clear Parameters) ===== */}
        <Accordion title={t("vec.advanced_params")}>
          <div className="flex flex-col gap-4 pt-1">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {t("vec.min_region_area_px")}
                </span>
                <Switch
                  checked={params.min_region_area === null}
                  onChange={(isAuto) =>
                    setParam("min_region_area", isAuto ? null : 40)
                  }
                  checkedLabel={t("vec.auto")}
                  uncheckedLabel={t("vec.custom")}
                  ariaLabel={t("vec.min_region_area_px")}
                />
              </div>
              {params.min_region_area !== null && (
                <Slider
                  label={t("vec.min_region_area_px")}
                  tooltip={t("vec.hint_min_region_area")}
                  wikiPath={WIKI_DOCS.vectorizerCurveAndFiltering}
                  value={params.min_region_area}
                  min={2}
                  max={500}
                  step={1}
                  unit="px²"
                  onChange={(v) => setParam("min_region_area", v)}
                />
              )}
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {t("vec.curve_fit_error_px")}
                </span>
                <Switch
                  checked={params.curve_fit_error === null}
                  onChange={(isAuto) =>
                    setParam("curve_fit_error", isAuto ? null : 0.6)
                  }
                  checkedLabel={t("vec.auto")}
                  uncheckedLabel={t("vec.custom")}
                  ariaLabel={t("vec.curve_fit_error_px")}
                />
              </div>
              {params.curve_fit_error !== null && (
                <Slider
                  label={t("vec.curve_fit_error_px")}
                  tooltip={t("vec.hint_curve_fit_error")}
                  wikiPath={WIKI_DOCS.vectorizerCurveAndFiltering}
                  value={params.curve_fit_error}
                  min={0.1}
                  max={3.0}
                  step={0.05}
                  displayDecimals={2}
                  unit="px"
                  onChange={(v) => setParam("curve_fit_error", v)}
                />
              )}
            </div>

            <Dropdown
              label={t("vec.max_working_resolution")}
              tooltip={t("vec.hint_max_working_pixels")}
              wikiPath={WIKI_DOCS.vectorizerPreprocessing}
              value={String(params.max_working_pixels)}
              options={resolutionOptions}
              onChange={(v) => setParam("max_working_pixels", Number(v))}
            />

            <div className="flex flex-col gap-1">
              <Checkbox
                appearance="checkbox"
                label={t("vec.anti_seam_stroke")}
                checked={params.anti_seam_stroke}
                onChange={(v) => setParam("anti_seam_stroke", v)}
              />
              <p className="px-1 text-xs text-slate-500 dark:text-slate-400">
                {t("vec.anti_seam_stroke_note")}
              </p>
            </div>
          </div>
        </Accordion>

        {/* Result */}
        {result && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, ease: "easeOut" }}
            className="flex flex-col gap-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium text-slate-500 dark:text-slate-400">
                {t("vec.result_title")}
              </h3>
              <button
                type="button"
                onClick={compareZoom.reset}
                className="action-control rounded-xl px-2.5 py-1 text-xs transition-colors"
              >
                {t("zoom_reset")}
              </button>
            </div>

            {/* Synced side-by-side comparison */}
            <div className={`grid grid-cols-1 gap-4 ${workspace.isWide ? "2xl:grid-cols-2" : ""}`}>
              {/* Original */}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t("vec.original")}
                </span>
                <ZoomViewport
                  src={imagePreviewUrl ?? undefined}
                  alt={t("vec.original")}
                  scale={compareZoom.scale}
                  translate={compareZoom.translate}
                  zoom={compareZoom.zoom}
                  mouseHandlers={compareZoom.mouseHandlers}
                />
              </div>

              {/* SVG Preview */}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t("vec.svg_preview")}
                </span>
                <ZoomViewport
                  src={svgUrl ?? undefined}
                  alt={t("vec.svg_preview")}
                  scale={compareZoom.scale}
                  translate={compareZoom.translate}
                  zoom={compareZoom.zoom}
                  mouseHandlers={compareZoom.mouseHandlers}
                />
              </div>
            </div>

            {/* Stats & Download */}
            <div className={`flex flex-col gap-3 rounded-[24px] border border-slate-200 bg-slate-100 px-4 py-3 dark:border-slate-700 dark:bg-slate-800/60 ${workspace.isWide ? "xl:flex-row xl:items-center xl:justify-between" : ""}`}>
              <div className={`text-sm text-slate-600 dark:text-slate-300 ${workspace.isCompact ? "grid gap-2" : "flex flex-wrap items-center gap-6"}`}>
                <span>
                  {t("vec.shapes")}: <strong>{result.num_shapes}</strong>
                </span>
                <span>
                  {t("vec.colors")}: <strong>{result.num_colors}</strong>
                </span>
                <span>
                  {result.width} × {result.height} {t("common_unit_px")}
                </span>
              </div>

              {/* Palette swatches */}
              {result.palette.length > 0 && (
                <div className="flex items-center gap-1">
                  {result.palette.slice(0, 16).map((hex, i) => (
                    <div
                      key={i}
                      className="h-4 w-4 rounded-md border border-slate-300 dark:border-slate-600"
                      style={{ backgroundColor: hex }}
                      title={hex}
                    />
                  ))}
                  {result.palette.length > 16 && (
                    <span className="text-xs text-slate-400 ml-1">
                      +{result.palette.length - 16}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className={`flex gap-3 ${workspace.isCompact ? "flex-col" : "flex-wrap"}`}>
              <Button
                label={t("vec.send_to_converter")}
                onClick={handleSendToConverter}
                loading={isSending}
                variant="primary"
              />
              <Button
                label={t("vec.download_svg")}
                onClick={handleDownload}
                loading={isDownloading}
                variant="secondary"
              />
            </div>
            {resultActionError && (
              <div
                role="alert"
                className="rounded-[18px] border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400"
              >
                {resultActionError}
              </div>
            )}
          </motion.div>
        )}
            </div>
          </div>
      </div>
    </motion.div>
  );
}
