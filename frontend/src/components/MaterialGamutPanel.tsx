import { useEffect, useRef, useState } from "react";
import { listGradientCardMaterials, queryMaterialGamut } from "../api/extractor";
import type { MaterialGamutResponse, SavedMaterialLibraryItem } from "../api/types";
import { useI18n } from "../i18n/context";
import { LutColorDistributionCharts } from "./LutDetailsPanel";
import Button from "./ui/Button";
import Dropdown from "./ui/Dropdown";
import MaterialPickerDialog from "./ui/MaterialPickerDialog";
import Slider from "./ui/Slider";
import { StatusBanner } from "./ui/panelPrimitives";

const MAX_RECIPES = 10_000_000;
const layerHeights = [0.04, 0.08, 0.1].map((height) => ({
  label: `${height.toFixed(2)} mm`,
  value: String(height),
}));

export default function MaterialGamutPanel() {
  const { t, lang } = useI18n();
  const [materials, setMaterials] = useState<SavedMaterialLibraryItem[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [layers, setLayers] = useState(5);
  const [height, setHeight] = useState("0.08");
  const [substrate, setSubstrate] = useState<"white" | "black">("white");
  const [result, setResult] = useState<MaterialGamutResponse | null>(null);
  const [querying, setQuerying] = useState(false);
  const [queryError, setQueryError] = useState(false);
  const libraryRequest = useRef<AbortController | null>(null);
  const gamutRequest = useRef<AbortController | null>(null);

  useEffect(() => () => {
    libraryRequest.current?.abort();
    gamutRequest.current?.abort();
  }, []);

  async function loadLibrary() {
    libraryRequest.current?.abort();
    const controller = new AbortController();
    libraryRequest.current = controller;
    setLibraryLoading(true);
    setLibraryError(false);
    try {
      const response = await listGradientCardMaterials({ signal: controller.signal });
      if (!controller.signal.aborted) setMaterials(response.materials);
    } catch {
      if (!controller.signal.aborted) setLibraryError(true);
    } finally {
      if (!controller.signal.aborted) setLibraryLoading(false);
    }
  }

  function invalidateQuery() {
    gamutRequest.current?.abort();
    setQuerying(false);
    setQueryError(false);
    setResult(null);
  }

  const recipeCount = selected.length ** layers;
  const overLimit = recipeCount > MAX_RECIPES || selected.length > 64;
  async function query() {
    if (selected.length === 0 || overLimit || querying) return;
    const controller = new AbortController();
    gamutRequest.current = controller;
    setQuerying(true);
    setQueryError(false);
    setResult(null);
    try {
      const response = await queryMaterialGamut({
        directory_names: selected,
        layer_count: layers,
        layer_height_mm: Number(height),
        substrate,
      }, controller.signal);
      if (!controller.signal.aborted) setResult(response);
    } catch {
      if (!controller.signal.aborted) setQueryError(true);
    } finally {
      if (!controller.signal.aborted) setQuerying(false);
    }
  }

  const selectedSet = new Set(selected);
  const selectedMaterials = materials.filter((item) => selectedSet.has(item.directory_name));
  const number = new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en");
  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6">
      <div className="mx-auto grid max-w-screen-2xl gap-5 lg:grid-cols-[minmax(230px,285px)_minmax(0,1fr)]">
        <section className="flex min-w-0 flex-col gap-4">
          <Button
            label={t("material_gamut_choose")}
            onClick={() => { setPickerOpen(true); void loadLibrary(); }}
            variant="tonal"
          />
          {selectedMaterials.length > 0 && (
            <ul aria-label={t("material_gamut_choose")} className="flex flex-wrap gap-2">
              {selectedMaterials.map((item) => {
                const rgb = item.display_rgb ?? item.estimated_rgb;
                return (
                  <li key={item.directory_name} className="panel-well flex max-w-full items-center gap-2 rounded-lg px-2 py-1 text-xs">
                    <span aria-hidden="true" className="size-3 shrink-0 rounded-sm border border-black/15" style={{ backgroundColor: `rgb(${rgb.join(",")})` }} />
                    <span className="break-words">{item.material_name}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {selectedMaterials.some((item) => item.virtual_material) && (
            <StatusBanner tone="warning">{t("material_virtual_use_warning")}</StatusBanner>
          )}
          <Slider
            label={t("material_gamut_layer_count")}
            min={1}
            max={10}
            step={1}
            minInputWidthCh={2}
            value={layers}
            onChange={(value) => {
              if (value === layers) return;
              invalidateQuery();
              setLayers(value);
            }}
          />
          <Dropdown label={t("material_recipe_layer_height_label")} value={height} options={layerHeights}
            onChange={(value) => { invalidateQuery(); setHeight(value); }} />
          <Dropdown label={t("material_gamut_substrate")} value={substrate}
            options={[
              { value: "white", label: t("material_gamut_substrate_white") },
              { value: "black", label: t("material_gamut_substrate_black") },
            ]}
            onChange={(value) => { invalidateQuery(); setSubstrate(value === "black" ? "black" : "white"); }} />
          {overLimit ? (
            <StatusBanner tone="warning">
              {t("material_gamut_limit").replace("{limit}", number.format(MAX_RECIPES))}
            </StatusBanner>
          ) : selected.length > 0 && (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {t("material_gamut_recipe_count").replace("{count}", number.format(recipeCount))}
            </p>
          )}
          <Button label={t("material_gamut_query")} variant="primary"
            disabled={selected.length === 0 || overLimit} loading={querying} onClick={() => void query()} />
        </section>
        <section className="min-w-0 space-y-4" aria-busy={querying}>
          {queryError && <StatusBanner tone="error" role="alert">{t("material_gamut_error")}</StatusBanner>}
          {querying && <StatusBanner role="status">{t("material_gamut_loading")}</StatusBanner>}
          {!result && !querying && !queryError && (
            <p className="text-sm text-slate-600 dark:text-slate-300">{t("material_gamut_empty")}</p>
          )}
          {result && (
            <>
              <div role="status" className="space-y-1">
                <p className="text-base font-semibold tabular-nums">
                  {t("material_gamut_color_count").replace("{count}", number.format(result.coverage_stats.entry_count))}
                </p>
                {result.coverage_stats.plotted_point_count < result.coverage_stats.entry_count && (
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    {t("material_gamut_preview_count").replace("{count}", number.format(result.coverage_stats.plotted_point_count))}
                  </p>
                )}
              </div>
              <LutColorDistributionCharts source={result} compactHeaders className="grid items-start gap-4 xl:grid-cols-2" />
            </>
          )}
        </section>
      </div>
      <MaterialPickerDialog
        open={pickerOpen}
        materials={materials}
        initialSelected={selected}
        loading={libraryLoading}
        loadError={libraryError}
        onRetry={() => void loadLibrary()}
        onCancel={() => setPickerOpen(false)}
        onConfirm={(names) => { invalidateQuery(); setSelected(names); setPickerOpen(false); }}
      />
    </div>
  );
}
