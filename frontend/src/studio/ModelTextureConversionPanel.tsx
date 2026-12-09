import { useEffect, useState } from "react";
import { listGradientCardMaterials } from "../api/extractor";
import { getPrinters, getSlicers } from "../api/system";
import { ModelingMode } from "../api/types";
import type { PrinterInfo, SavedMaterialLibraryItem, SlicerOption } from "../api/types";
import Button from "../components/ui/Button";
import Checkbox from "../components/ui/Checkbox";
import Slider from "../components/ui/Slider";
import MaterialLayerUnlockDialog from "../components/sections/MaterialLayerUnlockDialog";
import { MATERIAL_LAYER_COUNT_LOCKED_MAX, materialLayerCountLimit } from "../stores/converter/sources";
import MaterialPickerDialog from "../components/ui/MaterialPickerDialog";
import { workstationInputClass } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";
import type { ModelTextureCatalog } from "../modelTexture/requests";
import type { ConverterRecipe, ConverterRecipeSource } from "../recipe/types";
import StudioNumberField from "./StudioNumberField";

const MATERIAL_LAYER_HEIGHTS = [0.04, 0.08, 0.1];
const MODEL_TEXTURE_SLICERS = ["BambuStudio", "OrcaSlicer", "PrusaSlicer"] as const;
const MODEL_TEXTURE_NOZZLES = ["0.2", "0.25", "0.4"] as const;

export default function ModelTextureConversionPanel({
  active, busy, recipe, canConfigure, artworkIsSvg, catalog, catalogLoading, catalogFailed, onRetryCatalog, onConfigure, onChange,
}: {
  active: boolean;
  busy: boolean;
  recipe: ConverterRecipe | null;
  canConfigure: boolean;
  artworkIsSvg: boolean;
  catalog: ModelTextureCatalog | null;
  catalogLoading: boolean;
  catalogFailed: boolean;
  onRetryCatalog: () => void;
  onConfigure: () => void;
  onChange: (recipe: ConverterRecipe) => void;
}) {
  const { t } = useI18n();
  const source = recipe?.source;
  const sourceVersion = source?.source_version ?? "legacy";
  const [materials, setMaterials] = useState<SavedMaterialLibraryItem[]>([]);
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [slicers, setSlicers] = useState<SlicerOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [layerUnlockRequested, setLayerUnlockRequested] = useState(false);
  const layerLimit = materialLayerCountLimit(source?.material_layers_unlocked === true ||
    Math.max(source?.material_layer_count ?? 5, source?.material_max_layer_count ?? 10) > MATERIAL_LAYER_COUNT_LOCKED_MAX);
  const isMaterial = Boolean(recipe && sourceVersion === "material");
  const hasRecipe = Boolean(recipe);

  useEffect(() => {
    if (!active || !hasRecipe) return;
    let cancelled = false;
    getPrinters()
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setPrinters(list);
      })
      .catch(() => {
        // Keep current recipe device values editable even if printer catalog fails transiently.
      });
    getSlicers()
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setSlicers(list);
      })
      .catch(() => {
        // Fallback to default slicer options if catalog fails transiently.
      });
    return () => {
      cancelled = true;
    };
  }, [active, hasRecipe]);

  useEffect(() => {
    if (!active || !isMaterial) return;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    listGradientCardMaterials({ signal: controller.signal }).then(response => {
      if (!controller.signal.aborted) setMaterials(response.materials);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [active, attempt, isMaterial]);

  const changeSource = (patch: Partial<ConverterRecipeSource>, resetProfiles = false) => {
    if (!recipe || !source) return;
    onChange({
      ...recipe, source: { ...source, ...patch },
      device: resetProfiles ? { ...recipe.device, native_filament_profiles: {} } : recipe.device,
    });
  };
  const selectedMaterials = source?.selected_material_dir_names ?? [];
  const materialLabels = new Map(materials.map(material => [material.directory_name, material.material_name]));
  const selectedLut = recipe?.base.lut.name ?? "";
  const legacyCount = source?.selected_legacy_lut_names?.length ?? 0;
  const modelingModes = [ModelingMode.HIGH_FIDELITY, ModelingMode.PIXEL];
  if (artworkIsSvg || recipe?.base.modeling_mode === ModelingMode.VECTOR) modelingModes.push(ModelingMode.VECTOR);

  const resolveDeviceTuple = (
    nextSlicer: string,
    candidatePrinterId: string,
    candidateNozzle: string,
  ) => {
    const compatiblePrinters =
      printers.length > 0
        ? printers.filter(
            (p) =>
              !Array.isArray(p.supported_slicers) ||
              p.supported_slicers.length === 0 ||
              p.supported_slicers.includes(nextSlicer),
          )
        : [];
    const matchedPrinter =
      compatiblePrinters.find((p) => p.id === candidatePrinterId) ??
      compatiblePrinters[0] ??
      printers.find((p) => p.id === candidatePrinterId);
    const resolvedPrinterId = matchedPrinter?.id ?? candidatePrinterId;
    const supportedNozzles = matchedPrinter?.supported_nozzle_sizes ?? [];
    const resolvedNozzle =
      supportedNozzles.length > 0 && !supportedNozzles.includes(candidateNozzle)
        ? supportedNozzles[0]
        : candidateNozzle;
    const matchedProfile = matchedPrinter?.device_profiles?.find(
      (dp) => dp.slicer_id === nextSlicer && dp.nozzle_size === resolvedNozzle,
    );
    return {
      slicer: nextSlicer,
      printer_id: resolvedPrinterId,
      nozzle_size: resolvedNozzle,
      device_profile_id: matchedProfile?.device_profile_id ?? "",
      build_plate_id: matchedProfile?.default_build_plate_id ?? "",
      native_filament_profiles: {},
    };
  };

  const compatiblePrintersForSlicer = recipe
    ? printers.filter(
        (p) =>
          !Array.isArray(p.supported_slicers) ||
          p.supported_slicers.length === 0 ||
          p.supported_slicers.includes(recipe.device.slicer || "BambuStudio"),
      )
    : printers;
  const visiblePrinters =
    compatiblePrintersForSlicer.length > 0 ? compatiblePrintersForSlicer : printers;
  const activePrinter = visiblePrinters.find((p) => p.id === recipe?.device.printer_id);
  const nozzleOptions = Array.from(
    new Set([
      ...(activePrinter?.supported_nozzle_sizes?.length
        ? activePrinter.supported_nozzle_sizes
        : MODEL_TEXTURE_NOZZLES),
      ...(recipe?.device.nozzle_size ? [recipe.device.nozzle_size] : []),
    ]),
  );
  const slicerOptions = Array.from(
    new Set([
      ...(slicers.length > 0 ? slicers.map((item) => item.id) : MODEL_TEXTURE_SLICERS),
      ...(recipe?.device.slicer ? [recipe.device.slicer] : []),
    ]),
  );

  return <section className="model-texture-section" aria-label={t("model_texture_conversion")}>
    <h2 className="studio-group-heading">{t("model_texture_conversion")}</h2>
    <Button size="sm" label={t(recipe ? "model_texture_recopy_configuration" : "model_texture_use_project_configuration")}
      disabled={busy || !canConfigure} onClick={onConfigure} />
    {!canConfigure && !recipe && <p className="studio-muted">{t("model_texture_project_configuration_missing")}</p>}
    {recipe && <>
      <div className="flex flex-col gap-1.5" data-testid="model-texture-device-selector">
        <p className="studio-muted model-texture-device">
          {[recipe.device.printer_id, recipe.device.slicer, recipe.device.nozzle_size ? `${recipe.device.nozzle_size} ${t("layout_mm")}` : ""]
            .filter(Boolean).join(" · ")}
        </p>
        <div className="studio-transform-grid">
          <label className="studio-transform-field">{t("settings_slicer_label")}
            <select
              data-testid="model-texture-slicer-select"
              className={workstationInputClass}
              value={recipe.device.slicer || "BambuStudio"}
              disabled={busy}
              onChange={(event) => {
                const nextSlicer = event.target.value;
                onChange({
                  ...recipe,
                  device: {
                    ...recipe.device,
                    ...resolveDeviceTuple(
                      nextSlicer,
                      recipe.device.printer_id || "bambu-h2d",
                      recipe.device.nozzle_size || "0.4",
                    ),
                  },
                });
              }}
            >
              {slicerOptions.map((slicerId) => (
                <option key={slicerId} value={slicerId}>{slicerId}</option>
              ))}
            </select>
          </label>
          <label className="studio-transform-field">{t("settings_nozzle_label")}
            <select
              data-testid="model-texture-nozzle-select"
              className={workstationInputClass}
              value={recipe.device.nozzle_size || "0.4"}
              disabled={busy}
              onChange={(event) => {
                const nextNozzle = event.target.value;
                onChange({
                  ...recipe,
                  device: {
                    ...recipe.device,
                    ...resolveDeviceTuple(
                      recipe.device.slicer || "BambuStudio",
                      recipe.device.printer_id || "bambu-h2d",
                      nextNozzle,
                    ),
                  },
                });
              }}
            >
              {nozzleOptions.map((nozzle) => (
                <option key={nozzle} value={nozzle}>{nozzle} {t("layout_mm")}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="studio-transform-field">{t("settings_printer_label")}
          <select
            data-testid="model-texture-printer-select"
            className={workstationInputClass}
            value={recipe.device.printer_id || "bambu-h2d"}
            disabled={busy}
            onChange={(event) => {
              const nextPrinterId = event.target.value;
              onChange({
                ...recipe,
                device: {
                  ...recipe.device,
                  ...resolveDeviceTuple(
                    recipe.device.slicer || "BambuStudio",
                    nextPrinterId,
                    recipe.device.nozzle_size || "0.4",
                  ),
                },
              });
            }}
          >
            {!visiblePrinters.some((p) => p.id === recipe.device.printer_id) && recipe.device.printer_id && (
              <option value={recipe.device.printer_id}>{recipe.device.printer_id}</option>
            )}
            {visiblePrinters.map((printer) => (
              <option key={printer.id} value={printer.id}>{printer.display_name}</option>
            ))}
          </select>
        </label>
      </div>
      {source && <label className="studio-transform-field">{t("basic_source_version_label")}
        <select className={workstationInputClass} value={sourceVersion} disabled={busy}
          onChange={event => changeSource({ source_version: event.target.value }, true)}>
          {sourceVersion !== "material" && sourceVersion !== "legacy" &&
            <option value={sourceVersion}>{t("model_texture_source_unavailable")}</option>}
          <option value="material">{t("basic_source_version_material")}</option>
          <option value="legacy">{t("basic_source_version_legacy")}</option>
        </select>
      </label>}
      {sourceVersion === "legacy" && <>
        <label className="studio-transform-field">{t("model_texture_select_lut")}
          <select className={workstationInputClass} value={selectedLut} disabled={busy || !catalog}
            onChange={event => {
              const lut = catalog?.luts.find(item => item.name === event.target.value);
              if (!lut) return;
              onChange({ ...recipe,
                base: { ...recipe.base, color_mode: lut.color_mode, lut: { name: lut.name, color_mode: lut.color_mode, path_hint: lut.path } },
                ...(source ? { source: { ...source, selected_legacy_lut_names: [lut.name] } } : {}),
                device: { ...recipe.device, native_filament_profiles: {} },
              });
            }}>
            <option value="" disabled>{t("model_texture_choose_lut")}</option>
            {selectedLut && !catalog?.luts.some(lut => lut.name === selectedLut) && <option value={selectedLut} disabled>{selectedLut}</option>}
            {catalog?.luts.map(lut => <option key={lut.name} value={lut.name}>{lut.name}</option>)}
          </select>
        </label>
        {legacyCount > 1 && <p className="studio-muted">{t("model_texture_multiple_luts").replace("{count}", String(legacyCount))}</p>}
        {catalogLoading && <p className="studio-muted" role="status">{t("model_texture_catalog_loading")}</p>}
        {catalogFailed && <Button size="sm" label={t("model_texture_retry_catalog")} disabled={busy} onClick={onRetryCatalog} />}
      </>}
      {isMaterial && source && <>
        <Button size="sm" label={t("basic_material_select_label")} disabled={busy} onClick={() => setPickerOpen(true)} />
        {selectedMaterials.length > 0 && <p className="studio-muted model-texture-device">
          {selectedMaterials.map(name => materialLabels.get(name) ?? name).join(" · ")}
        </p>}
        <MaterialPickerDialog open={active && pickerOpen} materials={materials} loading={loading} loadError={loadError}
          initialSelected={selectedMaterials} onRetry={() => setAttempt(value => value + 1)}
          onCancel={() => setPickerOpen(false)} onConfirm={names => {
            changeSource({ selected_material_dir_names: names,
              material_backing_material_dir_name: names.includes(source.material_backing_material_dir_name ?? "")
                ? source.material_backing_material_dir_name : null,
            }, true);
            setPickerOpen(false);
          }} />
        <label className="studio-transform-field">{t("basic_material_backing_label")}
          <select className={workstationInputClass} disabled={busy || !selectedMaterials.length}
            value={source.material_backing_material_dir_name ?? ""}
            onChange={event => changeSource({ material_backing_material_dir_name: event.target.value || null })}>
            <option value="">{t("model_texture_automatic_backing")}</option>
            {selectedMaterials.map(name => <option key={name} value={name}>{materialLabels.get(name) ?? name}</option>)}
          </select>
        </label>
        <label className="studio-transform-field">{t("basic_material_layer_height_label")}
          <select className={workstationInputClass} value={source.material_layer_height_mm} disabled={busy}
            onChange={event => changeSource({ material_layer_height_mm: Number(event.target.value) })}>
            {Array.from(new Set([...MATERIAL_LAYER_HEIGHTS, source.material_layer_height_mm])).sort((a, b) => a - b).map(height =>
              <option key={height} value={height}>{height} {t("layout_mm")}</option>)}
          </select>
        </label>
        <Checkbox label={t("basic_material_dynamic_layer_count_label")} checked={source.material_dynamic_layer_count_enabled ?? false}
          disabled={busy} onChange={material_dynamic_layer_count_enabled => changeSource({ material_dynamic_layer_count_enabled })} />
        <Checkbox label={t("adv_unlock_material_layers")} tooltip={t("adv_unlock_material_layers_hint")}
          checked={layerLimit > MATERIAL_LAYER_COUNT_LOCKED_MAX} disabled={busy}
          onChange={checked => {
            if (checked) {
              setLayerUnlockRequested(true);
              return;
            }
            const cap = MATERIAL_LAYER_COUNT_LOCKED_MAX;
            changeSource({
              material_layers_unlocked: false,
              material_layer_count: Math.min(source.material_layer_count, cap),
              material_min_layer_count: Math.min(source.material_min_layer_count ?? 5, cap),
              material_max_layer_count: Math.min(source.material_max_layer_count ?? cap, cap),
            });
          }} />
        <MaterialLayerUnlockDialog open={layerUnlockRequested}
          onCancel={() => setLayerUnlockRequested(false)}
          onConfirm={() => {
            setLayerUnlockRequested(false);
            changeSource({ material_layers_unlocked: true });
          }} />
        <div className="flex min-w-0 flex-col gap-3">
          {source.material_dynamic_layer_count_enabled ? <>
            <Slider label={t("basic_material_min_layer_count_label")} value={source.material_min_layer_count ?? 5}
              disabled={busy} min={5} max={layerLimit} step={1} scale="logarithmic"
              onChange={value => changeSource({
                material_min_layer_count: value,
                material_max_layer_count: Math.max(value, source.material_max_layer_count ?? 10),
              })} />
            <Slider label={t("basic_material_max_layer_count_label")} value={source.material_max_layer_count ?? 10}
              disabled={busy} min={5} max={layerLimit} step={1} scale="logarithmic"
              onChange={value => changeSource({
                material_min_layer_count: Math.min(value, source.material_min_layer_count ?? 5),
                material_max_layer_count: value,
              })} />
          </> : <Slider label={t("basic_material_layer_count_label")} value={source.material_layer_count}
            disabled={busy} min={5} max={layerLimit} step={1} scale="logarithmic"
            onChange={material_layer_count => changeSource({ material_layer_count })} />}
        </div>
      </>}
      <label className="studio-transform-field">{t("basic_modeling_mode")}
        <select className={workstationInputClass} value={recipe.base.modeling_mode} disabled={busy}
          onChange={event => onChange({ ...recipe, base: { ...recipe.base, modeling_mode: event.target.value } })}>
          {modelingModes.map(mode => <option key={mode} value={mode}>{t(`modeling_mode.${mode}`)}</option>)}
        </select>
      </label>
      <div className="studio-transform-grid">
        <StudioNumberField label={t("adv_quantize_colors")} value={recipe.base.quantize_colors}
          disabled={busy || recipe.base.modeling_mode !== ModelingMode.HIGH_FIDELITY} min={2} max={256}
          onCommit={value => onChange({ ...recipe, base: { ...recipe.base, quantize_colors: Math.round(value) } })} />
        <StudioNumberField label={`${t("basic_thickness")} (${t("layout_mm")})`} value={recipe.geometry.spacer_thick}
          disabled={busy} min={0.24} max={10}
          onCommit={spacer_thick => onChange({ ...recipe, geometry: { ...recipe.geometry, spacer_thick } })} />
      </div>
    </>}
  </section>;
}
