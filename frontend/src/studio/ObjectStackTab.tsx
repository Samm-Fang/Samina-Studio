import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { fetchRegionRecipe } from "../api/converter";
import { listGradientCardMaterials } from "../api/extractor";
import type {
  DynamicMaterialRecipe,
  RecipeOverrideItem,
  RegionRecipeEntry,
  SavedMaterialLibraryItem,
} from "../api/types";
import Button from "../components/ui/Button";
import CustomRecipeDialog from "../components/ui/CustomRecipeDialog";
import { useI18n } from "../i18n/context";
import { getProjectWorkspace } from "../project/workspace";
import { useConverterStore } from "../stores/converter";
import { inferDefaultMaterialBackingDirName } from "../stores/converter/sources";
import PlateZPlanSection from "./PlateZPlanSection";

type StackSourceKind = "override" | "material" | "lut" | "unavailable";

interface ResolvedChannelVisual {
  name: string;
  hex: string | null;
}

interface StackLayerRow {
  layerNumber: number;
  channelIdx: number;
  materialName: string;
  swatchHex: string | null;
  zStartMm: number;
  zEndMm: number;
  isBottomBoundary: boolean;
  isViewingSurface: boolean;
}

const DEFAULT_FALLBACK_SWATCH = "#9E9E9E";

function normalizeHex6(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/^#/, "").trim().toLowerCase();
  if (/^[0-9a-f]{6}$/.test(cleaned)) {
    return cleaned;
  }
  if (/^[0-9a-f]{3}$/.test(cleaned)) {
    return `${cleaned[0]}${cleaned[0]}${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}`;
  }
  return null;
}

function normalizeHexWithHash(value: string | null | undefined): string | null {
  const hex6 = normalizeHex6(value);
  return hex6 ? `#${hex6.toUpperCase()}` : null;
}

function rgbTupleToHex6(rgb: readonly number[] | undefined): string | null {
  if (!rgb || rgb.length < 3) return null;
  const channels = rgb.slice(0, 3);
  if (channels.some((c) => typeof c !== "number" || !Number.isFinite(c))) {
    return null;
  }
  return channels
    .map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0"))
    .join("")
    .toLowerCase();
}

function formatMm(valueMm: number): string {
  if (!Number.isFinite(valueMm)) return "0.00";
  const um = Math.round(valueMm * 1000);
  const roundedMm = um / 1000;
  return um % 10 === 0 ? roundedMm.toFixed(2) : roundedMm.toFixed(3);
}

function formatZRange(startMm: number, endMm: number): string {
  return `${formatMm(startMm)}–${formatMm(endMm)} mm`;
}

function basenameFromDir(dirName: string): string {
  const normalized = dirName.replace(/\\/g, "/");
  return normalized.split("/").filter(Boolean).pop() ?? dirName;
}

function isBottomToTopOrder(layerOrder: string | null | undefined): boolean {
  const normalized = (layerOrder ?? "").trim().toLowerCase();
  return normalized === "bottom2top" || normalized === "bottom-to-top";
}

function matchDynamicRecipe(
  recipes: DynamicMaterialRecipe[],
  candidates: Array<string | null>,
): DynamicMaterialRecipe | null {
  const hexSet = new Set(
    candidates.map((c) => normalizeHex6(c)).filter((c): c is string => c !== null),
  );
  if (hexSet.size === 0 || recipes.length === 0) return null;
  for (const recipe of recipes) {
    const targetHex = rgbTupleToHex6(recipe.target_srgb);
    if (targetHex && hexSet.has(targetHex)) {
      return recipe;
    }
  }
  for (const recipe of recipes) {
    const matchedHex = rgbTupleToHex6(recipe.matched_srgb);
    if (matchedHex && hexSet.has(matchedHex)) {
      return recipe;
    }
  }
  return null;
}

function extractOverrideRecipe(override: RecipeOverrideItem): {
  recipe: number[];
  layerOrder: string;
} {
  if (override.recipe.length > 0) {
    return {
      recipe: override.recipe,
      layerOrder: override.layer_order || "Top2Bottom",
    };
  }
  if (
    override.actual_recipe_top_to_bottom &&
    override.actual_recipe_top_to_bottom.length > 0
  ) {
    return {
      recipe: override.actual_recipe_top_to_bottom,
      layerOrder: "Top2Bottom",
    };
  }
  if (
    override.print_recipe_top_to_bottom &&
    override.print_recipe_top_to_bottom.length > 0
  ) {
    return {
      recipe: override.print_recipe_top_to_bottom,
      layerOrder: "Top2Bottom",
    };
  }
  return { recipe: [], layerOrder: override.layer_order || "Top2Bottom" };
}

/**
 * Right-inspector "堆叠" tab: inspects and manages the complete material layer
 * sequence for the active region/color selection, or displays the object's
 * global layer plan summary when no selection is active.
 */
export default function ObjectStackTab() {
  const { t, lang } = useI18n();
  const tt = useCallback(
    (key: string, zhFallback: string, enFallback?: string): string => {
      const translated = t(key);
      if (translated !== key) return translated;
      return lang === "en" ? (enFallback ?? zhFallback) : zhFallback;
    },
    [lang, t],
  );

  const workspace = getProjectWorkspace();
  const plateStackingDirection = useStore(
    workspace.project,
    (state) => state.document.plate.stackingDirection,
  );

  const sessionId = useConverterStore((s) => s.sessionId);
  const selectedColor = useConverterStore((s) => s.selectedColor);
  const selectedColors = useConverterStore((s) => s.selectedColors);
  const regionData = useConverterStore((s) => s.regionData);
  const selectedRegions = useConverterStore((s) => s.selectedRegions);
  const selectionDocument = useConverterStore((s) => s.selectionDocument);
  const palette = useConverterStore((s) => s.palette);
  const recipeOverrides = useConverterStore((s) => s.recipe_overrides);
  const materialDynamicRecipes = useConverterStore((s) => s.materialDynamicRecipes);
  const selectedLutInfo = useConverterStore((s) => s.selectedLutInfo);
  const sourceVersion = useConverterStore((s) => s.source_version);
  const colorLayers = useConverterStore((s) => s.color_layers);
  const layerHeightMm = useConverterStore((s) => s.layer_height_mm);
  const spacerThick = useConverterStore((s) => s.spacer_thick);
  const modelingMode = useConverterStore((s) => s.modeling_mode);
  const materialLayerCount = useConverterStore((s) => s.materialLayerCount);
  const materialLayerHeightMm = useConverterStore((s) => s.materialLayerHeightMm);
  const materialDynamicLayerCountEnabled = useConverterStore(
    (s) => s.materialDynamicLayerCountEnabled,
  );
  const materialMinLayerCount = useConverterStore((s) => s.materialMinLayerCount);
  const materialMaxLayerCount = useConverterStore((s) => s.materialMaxLayerCount);
  const materialBackingMaterialDirName = useConverterStore(
    (s) => s.materialBackingMaterialDirName,
  );
  const selectedMaterialDirNames = useConverterStore(
    (s) => s.selectedMaterialDirNames,
  );
  const replacePreviewLoading = useConverterStore((s) => s.replacePreviewLoading);
  const previewImageUrl = useConverterStore((s) => s.previewImageUrl);
  const regionReplacementCount = useConverterStore((s) => s.regionReplacementCount);
  const clearRecipeOverrides = useConverterStore((s) => s.clearRecipeOverrides);

  const [recipeDialogOpen, setRecipeDialogOpen] = useState(false);
  const [fetchedEntry, setFetchedEntry] = useState<RegionRecipeEntry | null>(null);
  const [fetchedForKey, setFetchedForKey] = useState<string | null>(null);
  const [fetchLoading, setFetchLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [materialLibrary, setMaterialLibrary] = useState<SavedMaterialLibraryItem[]>([]);
  const fetchSeqRef = useRef(0);

  const selectedColorList = useMemo(
    () => Array.from(selectedColors),
    [selectedColors],
  );

  const hasSelection =
    selectedColor !== null ||
    regionData !== null ||
    selectedRegions.length > 0 ||
    selectedColorList.length > 0 ||
    Boolean(selectionDocument && selectionDocument.selected_component_count > 0);

  const activeRegionIds = useMemo(() => {
    if (
      selectionDocument &&
      selectionDocument.selected_component_count > 0 &&
      selectionDocument.region_ids.length > 0
    ) {
      return selectionDocument.region_ids.filter(Boolean);
    }
    if (selectedRegions.length > 0) {
      return selectedRegions.map((r) => r.regionId).filter(Boolean);
    }
    if (regionData?.regionId) {
      return [regionData.regionId];
    }
    if (selectedColorList.length > 0) {
      return selectedColorList
        .map((hex) => normalizeHex6(hex))
        .filter((hex): hex is string => hex !== null)
        .map((hex) => `__select_all_color__:${hex}`);
    }
    if (selectedColor) {
      const hex = normalizeHex6(selectedColor);
      return hex ? [`__select_all_color__:${hex}`] : [];
    }
    return [];
  }, [
    regionData?.regionId,
    selectedColor,
    selectedColorList,
    selectedRegions,
    selectionDocument,
  ]);

  const candidateOverrideIds = useMemo(() => {
    const ids = new Set<string>(activeRegionIds);
    if (selectedColor) {
      const hex = normalizeHex6(selectedColor);
      if (hex) ids.add(`__select_all_color__:${hex}`);
    }
    return Array.from(ids);
  }, [activeRegionIds, selectedColor]);

  const matchedOverrides = useMemo(
    () =>
      recipeOverrides.filter((item) =>
        candidateOverrideIds.includes(item.region_id),
      ),
    [candidateOverrideIds, recipeOverrides],
  );
  const primaryOverride = matchedOverrides[0] ?? null;

  const activeColorHex = useMemo(() => {
    if (selectedRegions.length > 0) {
      return normalizeHexWithHash(
        selectedRegions[selectedRegions.length - 1]?.colorHex,
      );
    }
    if (regionData?.colorHex) {
      return normalizeHexWithHash(regionData.colorHex);
    }
    if (selectionDocument && selectionDocument.selected_color_hexes.length > 0) {
      return normalizeHexWithHash(selectionDocument.selected_color_hexes[0]);
    }
    if (selectedColor) {
      return normalizeHexWithHash(selectedColor);
    }
    if (selectedColorList.length > 0) {
      return normalizeHexWithHash(selectedColorList[0]);
    }
    return null;
  }, [
    regionData?.colorHex,
    selectedColor,
    selectedColorList,
    selectedRegions,
    selectionDocument,
  ]);

  const paletteEntry = useMemo(() => {
    const active6 = normalizeHex6(activeColorHex);
    if (!active6) return null;
    return (
      palette.find(
        (entry) =>
          normalizeHex6(entry.matched_hex) === active6 ||
          normalizeHex6(entry.quantized_hex) === active6,
      ) ?? null
    );
  }, [activeColorHex, palette]);

  // Load material archive catalog metadata (friendly names & estimated RGB)
  // when operating in material-archive mode without an explicit LUT palette.
  useEffect(() => {
    if (
      sourceVersion !== "material" ||
      selectedMaterialDirNames.length === 0 ||
      (selectedLutInfo?.palette && selectedLutInfo.palette.length > 0)
    ) {
      return;
    }
    let cancelled = false;
    Promise.resolve(listGradientCardMaterials())
      .then((res) => {
        if (!cancelled && Array.isArray(res?.materials)) {
          setMaterialLibrary(res.materials);
        }
      })
      .catch(() => {
        // Silent fallback: basename of selectedMaterialDirNames remains available.
      });
    return () => {
      cancelled = true;
    };
  }, [selectedLutInfo?.palette, selectedMaterialDirNames, sourceVersion]);

  const materialLibraryByDir = useMemo(
    () => new Map(materialLibrary.map((item) => [item.directory_name, item])),
    [materialLibrary],
  );

  const requestedLayerOrder = selectedLutInfo?.layer_order ?? "Top2Bottom";
  const contentFingerprint = `${selectionDocument?.editor_content_revision ?? ""}|${selectionDocument?.content_revision ?? ""}|${regionReplacementCount}|${previewImageUrl ?? ""}`;
  const fetchKey =
    hasSelection && !primaryOverride && sessionId && activeRegionIds.length > 0
      ? `${sessionId}|${activeRegionIds.join(",")}|${requestedLayerOrder}|${contentFingerprint}|${retryToken}`
      : null;

  useEffect(() => {
    if (!fetchKey || !sessionId || activeRegionIds.length === 0) {
      setFetchLoading(false);
      setFetchError(null);
      return;
    }
    let cancelled = false;
    const seq = ++fetchSeqRef.current;
    setFetchLoading(true);
    setFetchError(null);
    Promise.resolve(
      fetchRegionRecipe({
        session_id: sessionId,
        region_ids: activeRegionIds,
        layer_order: requestedLayerOrder,
      }),
    )
      .then((response) => {
        if (cancelled || fetchSeqRef.current !== seq) return;
        const first = response?.recipes?.[0] ?? null;
        setFetchedEntry(first);
        setFetchedForKey(fetchKey);
        setFetchLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled || fetchSeqRef.current !== seq) return;
        setFetchedEntry(null);
        setFetchedForKey(fetchKey);
        setFetchLoading(false);
        const msg = err instanceof Error && err.message ? err.message : null;
        setFetchError(msg);
      });
    return () => {
      cancelled = true;
    };
  }, [activeRegionIds, fetchKey, requestedLayerOrder, sessionId]);

  const effectiveFetchedEntry =
    fetchKey && fetchedForKey === fetchKey ? fetchedEntry : null;

  const matchedDynamicRecipe = useMemo(
    () =>
      matchDynamicRecipe(materialDynamicRecipes, [
        paletteEntry?.quantized_hex ?? null,
        paletteEntry?.matched_hex ?? null,
        activeColorHex,
      ]),
    [
      activeColorHex,
      materialDynamicRecipes,
      paletteEntry?.matched_hex,
      paletteEntry?.quantized_hex,
    ],
  );

  const globalLayerHeightMm = useMemo(() => {
    if (sourceVersion === "material") {
      return materialLayerHeightMm > 0 ? materialLayerHeightMm : 0.08;
    }
    return layerHeightMm ?? selectedLutInfo?.layer_height_mm ?? 0.08;
  }, [layerHeightMm, materialLayerHeightMm, selectedLutInfo?.layer_height_mm, sourceVersion]);

  const globalColorLayers = useMemo(() => {
    if (sourceVersion === "material") {
      return materialDynamicLayerCountEnabled
        ? materialMaxLayerCount
        : materialLayerCount;
    }
    return colorLayers ?? selectedLutInfo?.max_color_layers ?? 5;
  }, [
    colorLayers,
    materialDynamicLayerCountEnabled,
    materialLayerCount,
    materialMaxLayerCount,
    selectedLutInfo?.max_color_layers,
    sourceVersion,
  ]);

  const globalLayerCountLabel = useMemo(() => {
    if (sourceVersion === "material" && materialDynamicLayerCountEnabled) {
      return `${materialMinLayerCount}–${materialMaxLayerCount} ${tt("stack_unit_layers", "层", "layers")}`;
    }
    return `${globalColorLayers} ${tt("stack_unit_layers", "层", "layers")}`;
  }, [
    globalColorLayers,
    materialDynamicLayerCountEnabled,
    materialMaxLayerCount,
    materialMinLayerCount,
    sourceVersion,
    tt,
  ]);

  const resolveChannelVisual = useCallback(
    (
      channelIdx: number,
      overrideVirtuals?: RecipeOverrideItem["virtual_materials"],
    ): ResolvedChannelVisual => {
      const lutPalette = selectedLutInfo?.palette ?? [];
      const basePaletteLength =
        lutPalette.length > 0
          ? lutPalette.length
          : sourceVersion === "material"
            ? selectedMaterialDirNames.length
            : 0;

      if (
        overrideVirtuals &&
        overrideVirtuals.length > 0 &&
        channelIdx >= basePaletteLength
      ) {
        const virtual = overrideVirtuals[channelIdx - basePaletteLength];
        if (virtual) {
          return {
            name: virtual.name,
            hex: normalizeHexWithHash(virtual.hex),
          };
        }
      }

      const lutEntry = lutPalette[channelIdx];
      if (lutEntry) {
        const name =
          lutEntry.color_name ||
          lutEntry.color ||
          lutEntry.material ||
          `${tt("stack_channel_prefix", "通道", "Ch")} #${channelIdx}`;
        return {
          name,
          hex: normalizeHexWithHash(lutEntry.hex_color),
        };
      }

      if (sourceVersion === "material") {
        const dirName = selectedMaterialDirNames[channelIdx];
        if (dirName) {
          const libItem = materialLibraryByDir.get(dirName);
          const hex6 = libItem ? rgbTupleToHex6(libItem.estimated_rgb) : null;
          return {
            name: libItem?.material_name ?? basenameFromDir(dirName),
            hex: hex6 ? `#${hex6.toUpperCase()}` : null,
          };
        }
      }

      return {
        name: `${tt("stack_channel_prefix", "通道", "Ch")} #${channelIdx}`,
        hex: null,
      };
    },
    [
      materialLibraryByDir,
      selectedLutInfo?.palette,
      selectedMaterialDirNames,
      sourceVersion,
      tt,
    ],
  );

  const backingMaterial = useMemo<ResolvedChannelVisual>(() => {
    if (sourceVersion === "material" && selectedMaterialDirNames.length > 0) {
      const resolvedDir =
        materialBackingMaterialDirName &&
        selectedMaterialDirNames.includes(materialBackingMaterialDirName)
          ? materialBackingMaterialDirName
          : inferDefaultMaterialBackingDirName(selectedMaterialDirNames);
      if (resolvedDir) {
        const idx = selectedMaterialDirNames.indexOf(resolvedDir);
        if (idx >= 0) {
          return resolveChannelVisual(idx);
        }
      }
    }
    const baseIdx = selectedLutInfo?.base_channel_idx ?? 0;
    const resolved = resolveChannelVisual(baseIdx);
    if (
      resolved.hex === null &&
      resolved.name.startsWith(tt("stack_channel_prefix", "通道", "Ch"))
    ) {
      return {
        name: tt("stack_default_backing_material", "默认底板耗材", "Default backing"),
        hex: null,
      };
    }
    return resolved;
  }, [
    materialBackingMaterialDirName,
    resolveChannelVisual,
    selectedLutInfo?.base_channel_idx,
    selectedMaterialDirNames,
    sourceVersion,
    tt,
  ]);

  const resolvedStack = useMemo(() => {
    let sourceKind: StackSourceKind = "unavailable";
    let rawRecipe: number[] = [];
    let rawLayerOrder = requestedLayerOrder;
    let effectiveLayerHeightMm = globalLayerHeightMm;
    let overrideVirtuals: RecipeOverrideItem["virtual_materials"];
    let paddingLayerCount = 0;

    if (primaryOverride) {
      const extracted = extractOverrideRecipe(primaryOverride);
      if (extracted.recipe.length > 0) {
        sourceKind = "override";
        rawRecipe = extracted.recipe;
        rawLayerOrder = extracted.layerOrder;
        overrideVirtuals = primaryOverride.virtual_materials;
        paddingLayerCount = primaryOverride.padding_layer_count ?? 0;
      }
    }

    if (
      rawRecipe.length === 0 &&
      effectiveFetchedEntry &&
      effectiveFetchedEntry.recipe.length > 0
    ) {
      sourceKind = sourceVersion === "material" ? "material" : "lut";
      rawRecipe = effectiveFetchedEntry.recipe;
      rawLayerOrder = effectiveFetchedEntry.layer_order || requestedLayerOrder;
      if (
        typeof effectiveFetchedEntry.layer_height_mm === "number" &&
        effectiveFetchedEntry.layer_height_mm > 0
      ) {
        effectiveLayerHeightMm = effectiveFetchedEntry.layer_height_mm;
      }
      if (matchedDynamicRecipe) {
        paddingLayerCount = matchedDynamicRecipe.padding_layer_count;
      }
    }

    if (rawRecipe.length === 0 && matchedDynamicRecipe) {
      const candidate =
        matchedDynamicRecipe.actual_recipe_top_to_bottom.length > 0
          ? matchedDynamicRecipe.actual_recipe_top_to_bottom
          : matchedDynamicRecipe.print_recipe_top_to_bottom;
      if (candidate.length > 0) {
        sourceKind = "material";
        rawRecipe = candidate;
        rawLayerOrder = "Top2Bottom";
        paddingLayerCount = matchedDynamicRecipe.padding_layer_count;
      }
    }

    // Pure single-channel LUT entry fallback (only when exact channel color matches)
    if (
      rawRecipe.length === 0 &&
      activeColorHex &&
      selectedLutInfo?.palette &&
      selectedLutInfo.palette.length > 0 &&
      globalColorLayers > 0
    ) {
      const target6 = normalizeHex6(activeColorHex);
      const exactChannelIdx = selectedLutInfo.palette.findIndex(
        (entry) => normalizeHex6(entry.hex_color) === target6,
      );
      if (exactChannelIdx >= 0) {
        sourceKind = "lut";
        rawRecipe = Array.from({ length: globalColorLayers }, () => exactChannelIdx);
        rawLayerOrder = requestedLayerOrder;
      }
    }

    const bottomToTopRecipe = isBottomToTopOrder(rawLayerOrder)
      ? [...rawRecipe]
      : [...rawRecipe].reverse();

    const layerHeightUm = Math.max(1, Math.round(effectiveLayerHeightMm * 1000));
    const spacerUm = Math.max(0, Math.round(spacerThick * 1000));
    const total = bottomToTopRecipe.length;

    const layers: StackLayerRow[] = bottomToTopRecipe.map((channelIdx, index) => {
      const visual = resolveChannelVisual(channelIdx, overrideVirtuals);
      return {
        layerNumber: index + 1,
        channelIdx,
        materialName: visual.name,
        swatchHex: visual.hex,
        zStartMm: (spacerUm + index * layerHeightUm) / 1000,
        zEndMm: (spacerUm + (index + 1) * layerHeightUm) / 1000,
        isBottomBoundary: index === 0,
        isViewingSurface: index === total - 1,
      };
    });

    return {
      sourceKind,
      rawLayerOrder,
      effectiveLayerHeightMm,
      paddingLayerCount,
      layers,
    };
  }, [
    activeColorHex,
    effectiveFetchedEntry,
    globalColorLayers,
    globalLayerHeightMm,
    matchedDynamicRecipe,
    primaryOverride,
    requestedLayerOrder,
    resolveChannelVisual,
    selectedLutInfo?.palette,
    sourceVersion,
    spacerThick,
  ]);

  const sourceVersionLabel = useMemo(() => {
    if (sourceVersion === "native") {
      return tt("basic_source_version_native", "反推 LUT", "Inferred LUT");
    }
    if (sourceVersion === "material") {
      return tt("basic_source_version_material", "耗材档案", "Material Archive");
    }
    return tt("basic_source_version_legacy", "经典 LUT", "Classic LUT");
  }, [sourceVersion, tt]);

  const modelingModeLabel = useMemo(() => {
    const key = `modeling_mode.${modelingMode}`;
    const fallbackMap: Record<string, string> = {
      "high-fidelity": "高保真",
      pixel: "像素",
      vector: "矢量",
      "color-card": "色卡",
    };
    return tt(key, fallbackMap[modelingMode] ?? modelingMode, modelingMode);
  }, [modelingMode, tt]);

  const recipeSourceLabel = useMemo(() => {
    switch (resolvedStack.sourceKind) {
      case "override":
        return tt("stack_source_override", "手动配方覆盖", "Manual Recipe Override");
      case "material":
        return tt("stack_source_material", "材料档案求解", "Material Archive Solver");
      case "lut":
        return tt("stack_source_lut", "LUT", "LUT");
      default:
        return tt("stack_source_unavailable", "待采样", "Pending Sample");
    }
  }, [resolvedStack.sourceKind, tt]);

  const dialogPalette = useMemo(() => {
    if (selectedLutInfo?.palette && selectedLutInfo.palette.length > 0) {
      return selectedLutInfo.palette.map((entry) => ({
        color: entry.color_name ?? entry.color,
        material: entry.material,
        hex: entry.hex_color ?? null,
      }));
    }
    if (sourceVersion === "material" && selectedMaterialDirNames.length > 0) {
      return selectedMaterialDirNames.map((dirName) => {
        const libItem = materialLibraryByDir.get(dirName);
        const hex6 = libItem ? rgbTupleToHex6(libItem.estimated_rgb) : null;
        return {
          color: libItem?.material_name ?? basenameFromDir(dirName),
          material: dirName,
          hex: hex6,
        };
      });
    }
    return [];
  }, [
    materialLibraryByDir,
    selectedLutInfo?.palette,
    selectedMaterialDirNames,
    sourceVersion,
  ]);

  const canEditRecipe = Boolean(sessionId) && activeRegionIds.length > 0;
  const editDisabledTitle = !sessionId
    ? tt("stack_edit_needs_preview", "请先生成预览后编辑区域配方", "Preview first to edit region recipe")
    : activeRegionIds.length === 0
      ? tt("recipe_custom_disabled_region", "请先选择区域", "Select a region first")
      : undefined;

  const handleClearOverride = () => {
    if (matchedOverrides.length === 0) return;
    const idsToClear = Array.from(
      new Set(matchedOverrides.map((item) => item.region_id)),
    );
    clearRecipeOverrides(idsToClear);
  };

  const renderSummaryItem = (label: string, value: string, swatchHex?: string | null) => (
    <div key={label} className="flex items-center justify-between gap-2 py-0.5 text-xs">
      <dt className="truncate text-[var(--studio-muted)]">{label}</dt>
      <dd className="inline-flex min-w-0 items-center gap-1.5 font-medium text-[var(--studio-text)] tabular-nums">
        {swatchHex !== undefined && (
          <span
            className="inline-block h-3 w-3 shrink-0 rounded-[3px] border border-[var(--studio-line)]"
            style={{ backgroundColor: swatchHex ?? DEFAULT_FALLBACK_SWATCH }}
            aria-hidden="true"
          />
        )}
        <span className="truncate">{value}</span>
      </dd>
    </div>
  );

  if (!hasSelection) {
    return (
      <section
        className="flex flex-col gap-3"
        data-testid="studio-stack-tab"
        aria-label={tt("stack_tab_title", "层堆叠", "Layer Stack")}
      >
        <div
          role="status"
          data-testid="stack-empty-selection"
          className="rounded-lg border border-dashed border-[var(--studio-line)] bg-[var(--studio-surface)] px-3 py-2.5 text-xs leading-5 text-[var(--studio-muted)]"
        >
          {tt(
            "stack_select_prompt",
            "请在画布或调色板中选择颜色/区域以检查具体层堆叠",
            "Select a color or region on the canvas or palette to inspect its layer stack.",
          )}
        </div>

        <div
          data-testid="stack-object-summary"
          className="rounded-lg border border-[var(--studio-line)] bg-[var(--studio-canvas)] p-3"
        >
          <h3 className="mb-2 text-xs font-semibold text-[var(--studio-text)]">
            {tt("stack_object_plan_summary", "对象层计划摘要", "Object Layer Plan Summary")}
          </h3>
          <dl className="divide-y divide-[var(--studio-line)]/60">
            {renderSummaryItem(
              tt("basic_color_layers_label", "叠色层数", "Color Layers"),
              globalLayerCountLabel,
            )}
            {renderSummaryItem(
              tt("basic_layer_height_label", "单层层高", "Layer Height"),
              `${formatMm(globalLayerHeightMm)} mm`,
            )}
            {renderSummaryItem(
              tt("basic_thickness", "底板厚度", "Base plate thickness"),
              `${formatMm(spacerThick)} mm`,
            )}
            {renderSummaryItem(
              tt("stack_backing_material", "底板材料", "Backing Material"),
              backingMaterial.name,
              backingMaterial.hex,
            )}
            {renderSummaryItem(
              tt("basic_modeling_mode", "建模模式", "Modeling Mode"),
              modelingModeLabel,
            )}
            {renderSummaryItem(
              tt("basic_source_version_label", "材料源类型", "Color Data Source"),
              sourceVersionLabel,
            )}
            {renderSummaryItem(
              tt("stack_direction_label", "堆叠方向", "Stacking Direction"),
              plateStackingDirection === "top-to-bottom"
                ? tt("stack_direction_t2b", "从顶到底", "Top to Bottom")
                : tt("stack_direction_b2t", "从底到顶", "Bottom to Top"),
            )}
          </dl>
        </div>

        <PlateZPlanSection />
      </section>
    );
  }

  return (
    <section
      className="flex min-h-0 flex-col gap-3"
      data-testid="studio-stack-tab"
      aria-label={tt("stack_tab_title", "层堆叠", "Layer Stack")}
    >
      {/* Active selection & recipe source header */}
      <div className="rounded-lg border border-[var(--studio-line)] bg-[var(--studio-canvas)] p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              data-testid="stack-selection-swatch"
              className="h-5 w-5 shrink-0 rounded border border-[var(--studio-line)]"
              style={{ backgroundColor: activeColorHex ?? DEFAULT_FALLBACK_SWATCH }}
              title={activeColorHex ?? undefined}
            />
            <div className="min-w-0">
              <div className="truncate font-mono text-xs font-semibold text-[var(--studio-text)]">
                {activeColorHex ?? tt("stack_active_region", "已选区域", "Selected Region")}
              </div>
              <div className="truncate text-[11px] text-[var(--studio-muted)]">
                {selectedRegions.length > 1
                  ? tt("stack_region_count", "连通域", "Regions") + ` · ${selectedRegions.length}`
                  : regionData?.regionId
                    ? `${tt("stack_region_id", "区域", "Region")} ${regionData.regionId}`
                    : selectedColorList.length > 1
                      ? `${selectedColorList.length} ${tt("stack_colors_unit", "色", "colors")}`
                      : tt("stack_single_sample", "当前选区", "Active Selection")}
              </div>
            </div>
          </div>

          <span
            data-testid="stack-recipe-source"
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
              resolvedStack.sourceKind === "override"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : "border-[var(--studio-line)] bg-[var(--studio-surface)] text-[var(--studio-text)]"
            }`}
          >
            {recipeSourceLabel}
          </span>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <Button
            label={tt("stack_edit_region_recipe", "编辑此区域配方", "Edit Region Recipe")}
            variant="secondary"
            size="sm"
            disabled={!canEditRecipe || replacePreviewLoading}
            title={editDisabledTitle}
            onClick={() => setRecipeDialogOpen(true)}
            data-testid="stack-edit-recipe-btn"
          />
          {primaryOverride && (
            <Button
              label={tt(
                "stack_clear_override",
                "清除手动配方覆盖",
                "Clear Manual Override",
              )}
              variant="secondary"
              size="sm"
              disabled={replacePreviewLoading}
              onClick={handleClearOverride}
              data-testid="stack-clear-override-btn"
            />
          )}
        </div>
      </div>

      {/* Stack plan metadata */}
      <div
        data-testid="stack-plan-meta"
        className="rounded-lg border border-[var(--studio-line)] bg-[var(--studio-canvas)] px-3 py-2"
      >
        <dl className="divide-y divide-[var(--studio-line)]/60">
          {renderSummaryItem(
            tt("basic_color_layers_label", "总颜色层数", "Total Color Layers"),
            resolvedStack.layers.length > 0
              ? `${resolvedStack.layers.length} ${tt("stack_unit_layers", "层", "layers")}${
                  resolvedStack.paddingLayerCount > 0
                    ? ` (+${resolvedStack.paddingLayerCount})`
                    : ""
                }`
              : globalLayerCountLabel,
          )}
          {renderSummaryItem(
            tt("stack_per_layer_height", "每层层高", "Layer Height"),
            `${formatMm(resolvedStack.effectiveLayerHeightMm)} mm`,
          )}
          {renderSummaryItem(
            tt("basic_thickness", "底板厚度", "Base plate thickness"),
            `${formatMm(spacerThick)} mm`,
          )}
          {renderSummaryItem(
            tt("stack_backing_material", "底板材料", "Backing Material"),
            backingMaterial.name,
            backingMaterial.hex,
          )}
        </dl>
      </div>

      {/* Layer list (always renders full stack with internal scroll for 32+ layers) */}
      <div className="flex min-h-0 flex-col rounded-lg border border-[var(--studio-line)] bg-[var(--studio-canvas)]">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--studio-line)] px-3 py-2">
          <span className="text-xs font-semibold text-[var(--studio-text)]">
            {tt("stack_layer_sequence_title", "完整层堆叠", "Layer Sequence")}
          </span>
          <span className="text-[11px] text-[var(--studio-muted)]">
            {tt("stack_direction_b2t_detail", "从底到顶", "Bottom → Top")}
            {resolvedStack.rawLayerOrder ? ` · ${resolvedStack.rawLayerOrder}` : ""}
          </span>
        </div>

        {fetchLoading && resolvedStack.layers.length === 0 ? (
          <div
            role="status"
            data-testid="stack-loading"
            className="px-3 py-4 text-xs text-[var(--studio-muted)]"
          >
            {tt("stack_loading_recipe", "正在读取区域层堆叠…", "Loading region stack…")}
          </div>
        ) : resolvedStack.layers.length === 0 ? (
          <div className="flex flex-col gap-2 px-3 py-3 text-xs text-[var(--studio-muted)]">
            <p data-testid="stack-unavailable-notice">
              {fetchError
                ? `${tt("stack_fetch_failed", "区域配方采样失败", "Failed to sample region recipe")}: ${fetchError}`
                : tt(
                    "stack_recipe_unavailable",
                    "当前选区暂无层堆叠数据，请先生成预览以采样完整配方。",
                    "No stack data available for this selection yet. Generate a preview to sample the full recipe.",
                  )}
            </p>
            {fetchError && sessionId && (
              <div>
                <Button
                  label={tt("stack_retry_fetch", "重试采样", "Retry")}
                  variant="secondary"
                  size="sm"
                  onClick={() => setRetryToken((prev) => prev + 1)}
                />
              </div>
            )}
          </div>
        ) : (
          <div
            data-testid="stack-layer-scroll"
            className="max-h-80 overflow-y-auto overscroll-contain p-2"
            style={{ overflowY: "auto" }}
          >
            {spacerThick > 0 && (
              <div
                data-testid="stack-backing-row"
                className="mb-1.5 flex items-center justify-between gap-2 rounded-md border border-dashed border-[var(--studio-line)] bg-[var(--studio-surface)] px-2 py-1.5 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 rounded bg-[var(--studio-panel)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--studio-muted)]">
                    {tt("stack_backing_badge", "底板", "Base")}
                  </span>
                  <span
                    className="h-3.5 w-3.5 shrink-0 rounded-[3px] border border-[var(--studio-line)]"
                    style={{ backgroundColor: backingMaterial.hex ?? DEFAULT_FALLBACK_SWATCH }}
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium text-[var(--studio-text)]">
                    {backingMaterial.name}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--studio-muted)]">
                  {formatZRange(0, spacerThick)}
                </span>
              </div>
            )}

            <ol
              data-testid="stack-layer-list"
              className="flex flex-col gap-1"
            >
              {resolvedStack.layers.map((layer) => (
                <li
                  key={layer.layerNumber}
                  data-testid={`stack-layer-row-${layer.layerNumber}`}
                  className="flex items-center justify-between gap-2 rounded-md border border-[var(--studio-line)]/70 bg-[var(--studio-surface)] px-2 py-1.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="w-9 shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[var(--studio-muted)]">
                      #{layer.layerNumber}
                    </span>
                    <span
                      data-testid={`stack-layer-swatch-${layer.layerNumber}`}
                      className="h-4 w-4 shrink-0 rounded-[4px] border border-[var(--studio-line)]"
                      style={{ backgroundColor: layer.swatchHex ?? DEFAULT_FALLBACK_SWATCH }}
                      title={layer.swatchHex ?? layer.materialName}
                    />
                    <span className="truncate font-medium text-[var(--studio-text)]">
                      {layer.materialName}
                    </span>
                    {layer.isViewingSurface && (
                      <span className="shrink-0 rounded bg-[var(--studio-selected)] px-1 py-0.5 text-[10px] text-[var(--studio-text)]">
                        {tt("stack_viewing_face", "观赏面", "Top")}
                      </span>
                    )}
                    {layer.isBottomBoundary && !layer.isViewingSurface && (
                      <span className="shrink-0 rounded bg-[var(--studio-panel)] px-1 py-0.5 text-[10px] text-[var(--studio-muted)]">
                        {tt("stack_bottom_layer", "底层", "Bottom")}
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--studio-muted)]">
                    {formatZRange(layer.zStartMm, layer.zEndMm)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>

      <CustomRecipeDialog
        open={recipeDialogOpen}
        sessionId={sessionId ?? ""}
        palette={dialogPalette}
        regionIds={activeRegionIds}
        currentRegionColorHex={activeColorHex}
        colorLayers={
          resolvedStack.layers.length > 0
            ? resolvedStack.layers.length
            : globalColorLayers
        }
        layerHeightMm={resolvedStack.effectiveLayerHeightMm}
        layerOrder={selectedLutInfo?.layer_order ?? "Top2Bottom"}
        baseChannelIdx={selectedLutInfo?.base_channel_idx ?? 0}
        onClose={() => setRecipeDialogOpen(false)}
      />

      <PlateZPlanSection />
    </section>
  );
}
