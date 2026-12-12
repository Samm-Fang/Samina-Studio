import CloseButton from "./CloseButton";
import CalibrationThumbnail from "./CalibrationThumbnail";
import DisclosureChevron from "./DisclosureChevron";
import {
  Bookmark as BookmarkSquareIcon,
  Check as CheckIcon,
  ChevronDown as ChevronDownIcon,
  Palette as SwatchIcon,
  Search as MagnifyingGlassIcon,
  Star,
  Trash2 as TrashIcon,
  X as XMarkIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Ref } from "react";
import { createPortal } from "react-dom";

import type { SavedMaterialLibraryItem } from "../../api/types";
import { useI18n } from "../../i18n/context";
import { useConverterStore } from "../../stores/converter";
import {
  DEFAULT_GAMUT_INSPECTION_LAYER_HEIGHT_MM,
  DEFAULT_GAMUT_INSPECTION_LAYERS,
  DEFAULT_GAMUT_INSPECTION_SUBSTRATE,
  useMaterialGamutIntentStore,
} from "../../stores/materialGamutIntentStore";
import { usePresetStore, type FilamentPreset } from "../../stores/presetStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useWidgetStore } from "../../stores/widgetStore";
import {
  favoriteKeyForMaterial,
  loadMaterialProfileFavorites,
  saveMaterialProfileFavorites,
} from "../../utils/materialPickerPreferences";
import Button from "./Button";
import {
  buildBrandOptions,
  buildMaterialProductGroups,
  filterMaterialGroups,
  resolvedMaterialType,
  summarizeSelectedMaterialTypes,
  type MaterialPickerSort,
  type MaterialProductGroup,
  type MaterialTypeFilter,
} from "./materialPickerModel";
import {
  cx,
  StatusBanner,
  workstationInputClass,
} from "./panelPrimitives";

interface MaterialPickerDialogProps {
  open: boolean;
  materials: SavedMaterialLibraryItem[];
  loading: boolean;
  loadError?: boolean;
  initialSelected: string[];
  onConfirm: (selected: string[]) => void;
  onCancel: () => void;
  onRetry?: () => void;
  /** Lets a caller (the beginner tour) press Done on the user's behalf. 允许调用方（新手引导）代为点击「完成」。 */
  ref?: Ref<MaterialPickerDialogHandle>;
}

export interface MaterialPickerDialogHandle {
  /** Same as clicking Done, including the mixed-type confirmation. 等同点击「完成」，含混合类型确认。 */
  done: (onConfirmed?: () => void) => void;
}

type PickerViewMode = "materials" | "presets";

const PRESETS_SELECT_VALUE = "__presets__";
const MAX_PRESET_THUMBNAILS = 5;

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "[href]",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const materialPickerCardClass =
  "rounded-[22px] border px-3.5 py-3 transition-all duration-150";

const materialPickerIdleCardClass =
  "border-slate-200/80 bg-white/60 hover:border-[var(--md-outline)] " +
  "dark:border-slate-700/80 dark:bg-slate-900/55";

const materialPickerSelectedCardClass =
  "border-[var(--md-pink-accent)] bg-[var(--md-primary-container)] " +
  "drop-shadow-[0_1px_2px_var(--focus-ring)]";

function formatMessage(
  template: string,
  params: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const value = params[key];
    return value === undefined ? `{${key}}` : String(value);
  });
}

function clampRgb(value: number | undefined): number {
  return Math.max(0, Math.min(255, Math.round(value ?? 0)));
}

function materialSwatchColor(item: SavedMaterialLibraryItem): string {
  const [red, green, blue] = item.estimated_rgb;
  return `rgb(${clampRgb(red)} ${clampRgb(green)} ${clampRgb(blue)})`;
}

function profilesForDisplay(
  group: MaterialProductGroup,
): SavedMaterialLibraryItem[] {
  return group.displayProfiles ?? group.profiles;
}

function validLayerHeightMm(
  value: number | null | undefined,
): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function formatLayerHeightMm(
  value: number | null | undefined,
): string | null {
  const valid = validLayerHeightMm(value);
  return valid === null ? null : `${valid.toFixed(2)} mm`;
}

function formatLayerHeightSummary(
  profiles: SavedMaterialLibraryItem[],
): string | null {
  const heights = Array.from(
    new Set(
      profiles
        .map((profile) => validLayerHeightMm(profile.layer_height_mm))
        .filter((value): value is number => value !== null),
    ),
  ).sort((left, right) => left - right);
  if (heights.length === 0) return null;
  return `${heights.map((height) => height.toFixed(2)).join(" / ")} mm`;
}

function sameMaterialSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length === 0 || left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((item) => rightSet.has(item));
}

/**
 * Material profile picker with Presets sidebar, 3D calibration previews,
 * brand/type/favorites filters, and one-click preset saving.
 * 支持预设栏、3D 耗材色卡预览、品牌/类型/收藏筛选与一键保存预设的耗材选择弹窗。
 */
export default function MaterialPickerDialog({
  open,
  materials,
  loading,
  loadError = false,
  initialSelected,
  onConfirm,
  onCancel,
  onRetry,
  ref,
}: MaterialPickerDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const confirmTitleId = useId();
  const confirmDescriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmDialogRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const presetNameInputRef = useRef<HTMLInputElement>(null);
  const confirmBackRef = useRef<HTMLButtonElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const afterConfirmRef = useRef<(() => void) | undefined>(undefined);

  // Preset store (shared persisted storage under samina-presets)
  const filamentPresets = usePresetStore((s) => s.filamentPresets);
  const saveFilamentPreset = usePresetStore((s) => s.saveFilamentPreset);
  const selectFilamentPreset = usePresetStore((s) => s.selectFilamentPreset);
  const deleteFilamentPreset = usePresetStore((s) => s.deleteFilamentPreset);

  // Current backing material & ΔE tolerance for preset metadata snapshot
  const backingMaterialDirName = useConverterStore(
    (s) => s.materialBackingMaterialDirName,
  );
  const materialDeltaE00Tolerance = useSettingsStore(
    (s) => s.materialDeltaE00Tolerance,
  );

  const [staged, setStaged] = useState<string[]>(initialSelected);
  const materialByDirectory = useMemo(
    () => new Map(materials.map((item) => [item.directory_name, item])),
    [materials],
  );
  const [viewMode, setViewMode] = useState<PickerViewMode>("materials");
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<MaterialTypeFilter>("all");
  const [brandKey, setBrandKey] = useState("all");
  const [sort, setSort] = useState<MaterialPickerSort>("name");
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const [favoriteKeys, setFavoriteKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const [showMixedConfirmation, setShowMixedConfirmation] = useState(false);
  const [selectionEffectDirectory, setSelectionEffectDirectory] =
    useState<string | null>(null);

  // Save Preset inline state
  const [savePresetOpen, setSavePresetOpen] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetSaveError, setPresetSaveError] = useState<string | null>(null);
  const [savedPresetBanner, setSavedPresetBanner] = useState<string | null>(null);

  const materialPresets = useMemo(
    () =>
      filamentPresets.filter(
        (preset) =>
          preset.sourceVersion === "material" &&
          preset.selectedMaterialDirNames.length > 0,
      ),
    [filamentPresets],
  );

  const filteredPresets = useMemo(() => {
    const normalized = query.normalize("NFKC").trim().toLocaleLowerCase();
    if (!normalized) return materialPresets;
    return materialPresets.filter((preset) => {
      if (preset.name.normalize("NFKC").toLocaleLowerCase().includes(normalized)) {
        return true;
      }
      return preset.selectedMaterialDirNames.some((dirName) => {
        const item = materialByDirectory.get(dirName);
        const hay = [item?.material_name, item?.brand, dirName]
          .filter(Boolean)
          .join(" ")
          .normalize("NFKC")
          .toLocaleLowerCase();
        return hay.includes(normalized);
      });
    });
  }, [materialByDirectory, materialPresets, query]);

  useEffect(() => {
    if (!open) return undefined;

    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setStaged(initialSelected);
    setViewMode("materials");
    setQuery("");
    setTypeFilter("all");
    setBrandKey("all");
    setSort("name");
    setExpandedGroupKeys(new Set());
    setFavoriteKeys(loadMaterialProfileFavorites());
    afterConfirmRef.current = undefined;
    setShowMixedConfirmation(false);
    setSelectionEffectDirectory(null);
    setSavePresetOpen(false);
    setPresetNameInput("");
    setPresetSaveError(null);
    setSavedPresetBanner(null);

    const focusTimer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 0);

    return () => {
      window.clearTimeout(focusTimer);
      previouslyFocusedRef.current?.focus();
    };
  }, [initialSelected, open]);

  useEffect(() => {
    if (!savePresetOpen) return undefined;
    const focusTimer = window.setTimeout(() => {
      presetNameInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(focusTimer);
  }, [savePresetOpen]);

  useEffect(() => {
    if (!showMixedConfirmation) return undefined;
    const trigger = document.activeElement;
    const picker = dialogRef.current;
    const focusTimer = window.setTimeout(() => {
      confirmBackRef.current?.focus();
    }, 0);
    return () => {
      window.clearTimeout(focusTimer);
      if (trigger instanceof HTMLElement && picker?.isConnected && picker.contains(trigger)) trigger.focus();
    };
  }, [showMixedConfirmation]);

  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (showMixedConfirmation) {
          afterConfirmRef.current = undefined;
          setShowMixedConfirmation(false);
        } else if (savePresetOpen) {
          setSavePresetOpen(false);
          setPresetSaveError(null);
        } else {
          onCancel();
        }
        return;
      }
      if (event.key !== "Tab") return;

      const activeContainer = showMixedConfirmation
        ? confirmDialogRef.current
        : dialogRef.current;
      if (!activeContainer) return;
      const focusable = Array.from(
        activeContainer.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        activeContainer.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeElement = document.activeElement;
      if (event.shiftKey && activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!activeContainer.contains(activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onCancel, open, savePresetOpen, showMixedConfirmation]);

  const stagedSet = useMemo(() => new Set(staged), [staged]);
  const groups = useMemo(
    () => buildMaterialProductGroups(materials),
    [materials],
  );
  const brandOptions = useMemo(
    () =>
      buildBrandOptions(materials, {
        all: t("basic_material_picker_all_brands"),
        unassigned: t("basic_material_picker_brand_unassigned"),
      }),
    [materials, t],
  );
  const visibleGroups = useMemo(
    () =>
      filterMaterialGroups(groups, {
        query,
        type: typeFilter,
        brandKey,
        favoriteKeys,
        sort,
      }),
    [brandKey, favoriteKeys, groups, query, sort, typeFilter],
  );
  const selectedTypeSummary = useMemo(
    () => summarizeSelectedMaterialTypes(materials, staged),
    [materials, staged],
  );
  const hasVirtualSelection = staged.some((name) => materialByDirectory.get(name)?.virtual_material);
  const typeSummaryText = useMemo(
    () =>
      selectedTypeSummary.counts
        .map(({ label, count }) =>
          formatMessage(t("basic_material_picker_type_count"), {
            type:
              label === "UNKNOWN"
                ? t("basic_material_picker_unknown_type")
                : label,
            count,
          }),
        )
        .join("、"),
    [selectedTypeSummary.counts, t],
  );

  const selectProfile = (
    profile: SavedMaterialLibraryItem,
    group?: MaterialProductGroup,
  ) => {
    const isAlreadySelected = staged.includes(profile.directory_name);
    setSelectionEffectDirectory(
      isAlreadySelected ? null : profile.directory_name,
    );
    setSavedPresetBanner(null);
    setStaged((previous) => {
      if (group?.productId) {
        const groupDirectoryNames = new Set(
          group.profiles.map((item) => item.directory_name),
        );
        let replaced = false;
        const next = previous.flatMap((name) => {
          if (!groupDirectoryNames.has(name)) return [name];
          if (replaced) return [];
          replaced = true;
          return [profile.directory_name];
        });
        return replaced ? next : [...next, profile.directory_name];
      }
      return previous.includes(profile.directory_name)
        ? previous.filter((name) => name !== profile.directory_name)
        : [...previous, profile.directory_name];
    });
  };

  const handleSavePresetSubmit = () => {
    if (staged.length === 0) return;
    const trimmedName = presetNameInput.trim();
    const res = saveFilamentPreset({
      name: trimmedName,
      sourceVersion: "material",
      selectedMaterialDirNames: [...staged],
      materialBackingMaterialDirName:
        backingMaterialDirName && staged.includes(backingMaterialDirName)
          ? backingMaterialDirName
          : null,
      lutNames: [],
      selectedNativeBrandKey: "",
      selectedNativeDbNames: [],
      materialDeltaE00Tolerance,
    });
    if ("error" in res) {
      setPresetSaveError(
        res.error === "duplicate_name"
          ? t("preset_error_duplicate_name")
          : t("preset_error_invalid_name"),
      );
      return;
    }
    setPresetNameInput("");
    setPresetSaveError(null);
    setSavePresetOpen(false);
    setSavedPresetBanner(trimmedName);
  };

  const applyMaterialPreset = (preset: FilamentPreset) => {
    const availableDirs = preset.selectedMaterialDirNames.filter((dir) =>
      materialByDirectory.has(dir),
    );
    if (availableDirs.length === 0) return;
    setStaged(availableDirs);
    selectFilamentPreset(preset.id);
    setSavedPresetBanner(null);
  };

  const inspectPresetGamut = (
    preset: FilamentPreset,
    resolvedItems: SavedMaterialLibraryItem[],
  ) => {
    const availableDirs = resolvedItems.map((item) => item.directory_name);
    if (availableDirs.length === 0) return;

    const supportedHeights = new Set([0.04, 0.08, 0.1]);
    const uniqueHeights = Array.from(
      new Set(
        resolvedItems
          .map((item) => validLayerHeightMm(item.layer_height_mm))
          .filter((value): value is number => value !== null && supportedHeights.has(value)),
      ),
    );
    const layerHeightMm =
      uniqueHeights.length === 1
        ? uniqueHeights[0]
        : DEFAULT_GAMUT_INSPECTION_LAYER_HEIGHT_MM;

    useMaterialGamutIntentStore.getState().requestGamutInspection({
      presetId: preset.id,
      presetName: preset.name,
      directoryNames: availableDirs,
      layerCount: DEFAULT_GAMUT_INSPECTION_LAYERS,
      substrate: DEFAULT_GAMUT_INSPECTION_SUBSTRATE,
      layerHeightMm,
      autoQuery: true,
    });
    onCancel();
    useWidgetStore.getState().setActiveTab("material-recipe");
  };

  const toggleFavorite = (profile: SavedMaterialLibraryItem) => {
    const favoriteKey = favoriteKeyForMaterial(profile);
    setFavoriteKeys((previous) => {
      const next = new Set(previous);
      if (next.has(favoriteKey)) {
        next.delete(favoriteKey);
      } else {
        next.add(favoriteKey);
      }
      saveMaterialProfileFavorites(next);
      return next;
    });
  };

  const toggleExpanded = (groupKey: string) => {
    setExpandedGroupKeys((previous) => {
      const next = new Set(previous);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  };

  const confirmSelection = () => {
    const afterConfirm = afterConfirmRef.current;
    afterConfirmRef.current = undefined;
    onConfirm(staged);
    afterConfirm?.();
  };
  const cancelMixedConfirmation = () => {
    afterConfirmRef.current = undefined;
    setShowMixedConfirmation(false);
  };
  const handleDone = (onConfirmed?: () => void) => {
    afterConfirmRef.current = onConfirmed;
    if (selectedTypeSummary.requiresConfirmation) {
      setShowMixedConfirmation(true);
      return;
    }
    confirmSelection();
  };
  const handleDoneRef = useRef(handleDone);
  handleDoneRef.current = handleDone;
  useImperativeHandle(ref, () => ({ done: (onConfirmed) => handleDoneRef.current(onConfirmed) }), []);

  const renderFavoriteButton = (
    profile: SavedMaterialLibraryItem,
    materialName: string,
  ) => {
    const key = favoriteKeyForMaterial(profile);
    const isFavorite = favoriteKeys.has(key);
    const author =
      profile.contributor_name?.trim() ||
      t("basic_material_picker_unknown_author");
    const label = formatMessage(
      t(
        isFavorite
          ? "basic_material_picker_unfavorite_profile"
          : "basic_material_picker_favorite_profile",
      ),
      { material: materialName, author },
    );
    return (
      <button
        type="button"
        aria-label={label}
        aria-pressed={isFavorite}
        onClick={() => toggleFavorite(profile)}
        className={cx(
          "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors",
          "focus:outline-none focus:ring-4 focus:ring-[var(--focus-ring)]",
          isFavorite
            ? "bg-amber-100 text-amber-600 hover:bg-amber-200 dark:bg-amber-400/15 dark:text-amber-300 dark:hover:bg-amber-400/25"
            : "text-slate-400 hover:bg-slate-100 hover:text-amber-500 dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-amber-300",
        )}
      >
        <Star
          className="h-5 w-5"
          strokeWidth={1.8}
          fill={isFavorite ? "currentColor" : "none"}
          aria-hidden="true"
        />
      </button>
    );
  };

  const renderSingleProfileCard = (
    group: MaterialProductGroup,
    profile: SavedMaterialLibraryItem,
  ) => {
    const selected = stagedSet.has(profile.directory_name);
    const materialName = profile.material_name;
    const materialType =
      resolvedMaterialType(profile) ||
      t("basic_material_picker_unknown_type");
    const selectLabel = formatMessage(
      t(
        selected
          ? "basic_material_picker_deselect_material"
          : "basic_material_picker_select_material",
      ),
      { material: materialName },
    );

    return (
      <article
        key={group.key}
        data-testid="material-picker-product-card"
        data-calibration-hover=""
        className={cx(
          materialPickerCardClass,
          "flex min-w-0 flex-col gap-3 p-3.5",
          selected
            ? materialPickerSelectedCardClass
            : materialPickerIdleCardClass,
          selected &&
            selectionEffectDirectory === profile.directory_name &&
            "material-picker-card-select-effect",
        )}
      >
        <div className="flex min-w-0 items-start gap-3">
          <button
            type="button"
            aria-label={selectLabel}
            aria-pressed={selected}
            onClick={() =>
              selectProfile(
                profile,
                group.profiles.length > 1 ? group : undefined,
              )
            }
            className="flex min-w-0 flex-1 flex-col items-stretch gap-3 rounded-xl text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <span className="flex min-w-0 items-start gap-3">
              <CalibrationThumbnail
                kind="materials"
                rgb={profile.estimated_rgb}
                name={materialName}
                size="md"
                resourceKey={profile.directory_name}
              />
              <span className="min-w-0 flex-1 pt-0.5">
                <span className="block truncate text-sm font-semibold text-slate-900 dark:text-slate-50">
                  {materialName}
                </span>
                <span className="mt-1 block truncate text-xs text-slate-500 dark:text-slate-400">
                  {[
                    profile.brand?.trim(),
                    materialType,
                    profile.virtual_material ? t("material_virtual_label") : null,
                    formatLayerHeightMm(profile.layer_height_mm),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
              {profile.mean_delta_e != null && (
                <span>
                  {formatMessage(t("basic_material_picker_delta_e"), {
                    value: profile.mean_delta_e.toFixed(1),
                  })}
                </span>
              )}
              {profile.verification_count != null && (
                <span>
                  {formatMessage(
                    t("basic_material_picker_verification_count"),
                    { count: profile.verification_count },
                  )}
                </span>
              )}
              {profile.contributor_name?.trim() && (
                <span className="truncate">
                  {profile.contributor_name.trim()}
                </span>
              )}
            </span>
          </button>
          {renderFavoriteButton(profile, materialName)}
        </div>
      </article>
    );
  };

  const renderMultiProfileCard = (group: MaterialProductGroup) => {
    const displayProfiles = profilesForDisplay(group);
    const summaryProfile = displayProfiles[0];
    const materialName = summaryProfile.material_name;
    const materialType =
      resolvedMaterialType(summaryProfile) ||
      t("basic_material_picker_unknown_type");
    const selectedProfile = group.profiles.find((profile) =>
      stagedSet.has(profile.directory_name),
    );
    const forceExpanded =
      query.trim().length > 0 || typeFilter === "favorites";
    const expanded = forceExpanded || expandedGroupKeys.has(group.key);
    const expandLabel = formatMessage(
      t(
        expanded
          ? "basic_material_picker_collapse_profiles"
          : "basic_material_picker_expand_profiles",
      ),
      { material: materialName },
    );

    return (
      <article
        key={group.key}
        data-testid="material-picker-product-card"
        data-calibration-hover=""
        className={cx(
          materialPickerCardClass,
          "flex min-w-0 flex-col gap-3 p-3.5",
          selectedProfile
            ? materialPickerSelectedCardClass
            : materialPickerIdleCardClass,
          selectedProfile?.directory_name === selectionEffectDirectory &&
            "material-picker-card-select-effect",
        )}
      >
        <div className="flex min-w-0 items-start gap-3">
          <CalibrationThumbnail
            kind="materials"
            rgb={summaryProfile.estimated_rgb}
            name={materialName}
            size="md"
            resourceKey={summaryProfile.directory_name}
          />
          <div className="min-w-0 flex-1 pt-0.5">
            <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-50">
              {materialName}
            </p>
            <p className="mt-1 truncate text-xs text-slate-500 dark:text-slate-400">
              {[
                summaryProfile.brand?.trim(),
                materialType,
                formatLayerHeightSummary(displayProfiles),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <button
            type="button"
            aria-label={expandLabel}
            aria-expanded={expanded}
            onClick={() => toggleExpanded(group.key)}
            className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {formatMessage(t("basic_material_picker_profile_count"), {
              count: displayProfiles.length,
            })}
            <DisclosureChevron expanded={expanded} />
          </button>
        </div>

        {expanded && (
          <div className="grid gap-2 border-t border-slate-200/80 pt-3 dark:border-slate-700/80">
            {displayProfiles.map((profile) => {
              const selected = stagedSet.has(profile.directory_name);
              const author =
                profile.contributor_name?.trim() ||
                t("basic_material_picker_unknown_author");
              const radioLabel = formatMessage(
                t("basic_material_picker_select_profile"),
                { material: materialName, author },
              );
              const detailParts = [
                profile.mean_delta_e != null
                  ? formatMessage(t("basic_material_picker_delta_e"), {
                      value: profile.mean_delta_e.toFixed(1),
                    })
                  : null,
                formatMessage(
                  t("basic_material_picker_verification_count"),
                  { count: profile.verification_count ?? 0 },
                ),
                formatLayerHeightMm(profile.layer_height_mm),
              ].filter((value): value is string => Boolean(value));
              return (
                <div
                  key={profile.directory_name}
                  className={cx(
                    "flex min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2",
                    selected
                      ? "border-[var(--md-pink-accent)] bg-[var(--md-primary-container)]"
                      : "border-slate-200/80 dark:border-slate-700/80",
                  )}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={radioLabel}
                    onClick={() => selectProfile(profile, group)}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <span
                      aria-hidden="true"
                      className={cx(
                        "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                        selected
                          ? "border-[var(--md-primary)]"
                          : "border-slate-300 dark:border-slate-600",
                      )}
                    >
                      {selected && (
                        <span className="h-2 w-2 rounded-full bg-[var(--md-primary)]" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-slate-800 dark:text-slate-100">
                        {author}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">
                        {detailParts.join(" · ")}
                      </span>
                    </span>
                  </button>
                  {renderFavoriteButton(profile, materialName)}
                </div>
              );
            })}
          </div>
        )}
      </article>
    );
  };

  const renderPresetCard = (preset: FilamentPreset) => {
    const resolvedItems: SavedMaterialLibraryItem[] = [];
    const missingDirs: string[] = [];
    for (const dirName of preset.selectedMaterialDirNames) {
      const found = materialByDirectory.get(dirName);
      if (found) {
        resolvedItems.push(found);
      } else {
        missingDirs.push(dirName);
      }
    }
    const availableDirs = resolvedItems.map((item) => item.directory_name);
    const isCurrentSelection =
      availableDirs.length > 0 && sameMaterialSet(staged, availableDirs);
    const typeSummary = summarizeSelectedMaterialTypes(materials, availableDirs);
    const typeLabels = typeSummary.counts
      .map(({ label }) =>
        label === "UNKNOWN" ? t("basic_material_picker_unknown_type") : label,
      )
      .join(" / ");
    const layerSummary = formatLayerHeightSummary(resolvedItems);
    const backingItem = preset.materialBackingMaterialDirName
      ? materialByDirectory.get(preset.materialBackingMaterialDirName) ?? null
      : null;
    const previewItems = resolvedItems.slice(0, MAX_PRESET_THUMBNAILS);
    const overflowCount = Math.max(0, resolvedItems.length - MAX_PRESET_THUMBNAILS);
    const canSelectPreset = availableDirs.length > 0;
    const selectPresetLabel = formatMessage(
      t("basic_material_picker_preset_select_aria"),
      { name: preset.name },
    );

    return (
      <article
        key={preset.id}
        data-testid="material-picker-preset-card"
        data-preset-id={preset.id}
        data-calibration-hover=""
        onClick={(event) => {
          if (!canSelectPreset) return;
          if ((event.target as HTMLElement).closest("[data-preset-card-action]")) {
            return;
          }
          applyMaterialPreset(preset);
        }}
        className={cx(
          materialPickerCardClass,
          "md3-reveal flex min-w-0 flex-col gap-3 p-4",
          canSelectPreset && "cursor-pointer",
          isCurrentSelection
            ? materialPickerSelectedCardClass
            : materialPickerIdleCardClass,
        )}
      >
        {/* Header: Selectable Card Body Trigger + Delete */}
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            data-testid={`material-preset-select-${preset.id}`}
            aria-label={selectPresetLabel}
            aria-pressed={isCurrentSelection}
            disabled={!canSelectPreset}
            onClick={(event) => {
              event.stopPropagation();
              applyMaterialPreset(preset);
            }}
            className="flex min-w-0 flex-1 flex-col items-stretch gap-3 rounded-xl text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-[var(--md-on-surface)]">
                  {preset.name}
                </h3>
                {isCurrentSelection && (
                  <span
                    data-testid="material-preset-active-badge"
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--md-pink-accent)]/60 bg-[var(--md-pink)] px-2 py-0.5 text-[10px] font-semibold text-[var(--md-on-pink)]"
                  >
                    <CheckIcon className="h-3 w-3" aria-hidden="true" />
                    <span>{t("basic_material_picker_preset_active_badge")}</span>
                  </span>
                )}
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--md-on-surface-variant)]">
                <span className="tabular-nums">
                  {formatMessage(
                    t("basic_material_picker_preset_material_count"),
                    { count: preset.selectedMaterialDirNames.length },
                  )}
                </span>
                {typeLabels && <span>· {typeLabels}</span>}
                {layerSummary && <span className="tabular-nums">· {layerSummary}</span>}
                {backingItem && (
                  <span className="truncate">
                    ·{" "}
                    {formatMessage(
                      t("basic_material_picker_preset_backing_label"),
                      { name: backingItem.material_name },
                    )}
                  </span>
                )}
              </p>
            </div>

            {/* Palette Harmony Bar (Artwork Color Immunity preserved) */}
            {resolvedItems.length > 0 && (
              <div
                aria-hidden="true"
                className="flex h-2.5 w-full overflow-hidden rounded-full border border-black/10 dark:border-white/15"
              >
                {resolvedItems.map((item) => (
                  <span
                    key={item.directory_name}
                    className="h-full flex-1"
                    style={{ backgroundColor: materialSwatchColor(item) }}
                  />
                ))}
              </div>
            )}

            {/* 3D Calibration Thumbnail Strip */}
            {previewItems.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {previewItems.map((item) => (
                  <div
                    key={item.directory_name}
                    className="flex flex-col items-center gap-1"
                    title={item.material_name}
                  >
                    <CalibrationThumbnail
                      kind="materials"
                      rgb={item.estimated_rgb}
                      name={item.material_name}
                      size="sm"
                      resourceKey={`${preset.id}:${item.directory_name}`}
                    />
                  </div>
                ))}
                {overflowCount > 0 && (
                  <span className="inline-flex h-10 min-w-10 items-center justify-center rounded-xl bg-[var(--md-surface-container)] px-2 text-xs font-semibold tabular-nums text-[var(--md-on-surface-variant)]">
                    {formatMessage(
                      t("basic_material_picker_preset_more_materials"),
                      { count: overflowCount },
                    )}
                  </span>
                )}
              </div>
            )}

            {/* Included Material Chips */}
            <ul className="flex flex-wrap gap-1.5">
              {resolvedItems.slice(0, 6).map((item) => (
                <li
                  key={item.directory_name}
                  className="inline-flex max-w-[10.5rem] items-center gap-1.5 rounded-full bg-[var(--md-surface-container)] px-2 py-0.5 text-[11px] text-[var(--md-on-surface)]"
                >
                  <span
                    aria-hidden="true"
                    className="inline-block size-2 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
                    style={{ backgroundColor: materialSwatchColor(item) }}
                  />
                  <span className="truncate">{item.material_name}</span>
                </li>
              ))}
              {resolvedItems.length > 6 && (
                <li className="inline-flex items-center rounded-full bg-[var(--md-surface-container)] px-2 py-0.5 text-[11px] tabular-nums text-[var(--md-on-surface-variant)]">
                  +{resolvedItems.length - 6}
                </li>
              )}
            </ul>
          </button>

          <button
            type="button"
            data-preset-card-action="delete"
            data-testid={`material-preset-delete-${preset.id}`}
            aria-label={formatMessage(
              t("basic_material_picker_preset_delete_aria"),
              { name: preset.name },
            )}
            onClick={(event) => {
              event.stopPropagation();
              deleteFilamentPreset(preset.id);
            }}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[var(--md-on-surface-variant)] transition-colors hover:bg-[var(--error-soft)] hover:text-[var(--error-text)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <TrashIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Missing Local Archive Warning + Details Action */}
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-[var(--md-outline-variant)]/80 pt-2.5">
          {missingDirs.length > 0 ? (
            <span
              data-testid={`material-preset-missing-${preset.id}`}
              className="text-[11px] font-medium text-[var(--warning-text)]"
            >
              {formatMessage(
                t("basic_material_picker_preset_missing_count"),
                { count: missingDirs.length },
              )}
            </span>
          ) : (
            <span className="font-mono text-[10.5px] tabular-nums text-[var(--md-on-surface-variant)]">
              {`ΔE ≤ ${preset.materialDeltaE00Tolerance.toFixed(1)}`}
            </span>
          )}
          <span
            data-preset-card-action="details"
            onClick={(event) => event.stopPropagation()}
          >
            <Button
              data-testid={`material-preset-details-${preset.id}`}
              label={t("basic_material_picker_preset_details")}
              title={formatMessage(
                t("basic_material_picker_preset_details_aria"),
                { name: preset.name },
              )}
              variant="secondary"
              size="sm"
              disabled={!canSelectPreset}
              onClick={() => inspectPresetGamut(preset, resolvedItems)}
            />
          </span>
        </div>
      </article>
    );
  };

  if (!open) return null;

  const showEmpty = !loading && !loadError && materials.length === 0;
  const showEmptyFavorites =
    !loading &&
    !loadError &&
    materials.length > 0 &&
    typeFilter === "favorites" &&
    visibleGroups.length === 0 &&
    query.trim().length === 0;
  const showNoMatch =
    !loading &&
    !loadError &&
    materials.length > 0 &&
    !showEmptyFavorites &&
    visibleGroups.length === 0;
  const tabs: Array<{ key: MaterialTypeFilter; label: string }> = [
    {
      key: "favorites",
      label: t("basic_material_picker_tab_favorites"),
    },
    { key: "all", label: t("basic_material_picker_tab_all") },
    { key: "pla", label: t("basic_material_picker_tab_pla") },
    { key: "petg", label: t("basic_material_picker_tab_petg") },
    { key: "other", label: t("basic_material_picker_tab_other") },
  ];

  return createPortal(
    <>
      <div
        role="presentation"
        className="fixed inset-0 z-[9999] flex items-center justify-center p-4 backdrop-blur-sm sm:p-6"
        style={{ background: "var(--surface-scrim)" }}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onCancel();
        }}
        data-testid="material-picker-dialog-overlay"
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          aria-hidden={showMixedConfirmation || undefined}
          tabIndex={-1}
          className="grid h-[min(51.25rem,calc(100vh-3rem))] w-[min(68rem,calc(100vw-3rem))] max-w-none overflow-hidden rounded-[28px] border shadow-2xl"
          style={{
            borderColor: "var(--surface-outline)",
            background: "var(--surface-panel-strong)",
            gridTemplateRows: "auto auto auto minmax(0,1fr) auto",
          }}
          onMouseDown={(event) => event.stopPropagation()}
          data-testid="material-picker-dialog"
        >
          <header className="flex items-start justify-between border-b border-slate-200/80 px-5 py-4 dark:border-slate-700/80 sm:px-6">
            <div className="min-w-0 pr-4">
              <h2
                id={titleId}
                className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50"
              >
                {t("basic_material_picker_dialog_title")}
              </h2>
              <p
                id={descriptionId}
                className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400"
              >
                {t("basic_material_picker_dialog_subtitle")}
              </p>
            </div>
            <CloseButton label={t("basic_material_picker_close")} onClick={onCancel} />
          </header>

          <div className="border-b border-slate-200/80 px-4 py-3 dark:border-slate-700/80 sm:px-6">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div
                role="tablist"
                data-tutorial="material-picker-tabs"
                aria-label={t("basic_material_picker_dialog_title")}
                className="flex min-w-0 gap-1 overflow-x-auto rounded-2xl bg-slate-100/80 p-1 dark:bg-slate-800/70"
              >
                {tabs.map((tab) => {
                  const selected = viewMode === "materials" && typeFilter === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => {
                        setViewMode("materials");
                        setTypeFilter(tab.key);
                      }}
                      className={cx(
                        "min-h-9 shrink-0 rounded-xl px-3 text-xs font-medium transition-colors focus:outline-none focus:ring-4 focus:ring-[var(--focus-ring)]",
                        selected
                          ? "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                          : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-50",
                      )}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row lg:max-w-[35rem] lg:justify-end">
                <label className="relative min-w-0 flex-1" data-tutorial="material-picker-search">
                  <span className="sr-only">
                    {t("basic_material_picker_search_placeholder")}
                  </span>
                  <MagnifyingGlassIcon
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t(
                      "basic_material_picker_search_placeholder",
                    )}
                    aria-label={t(
                      "basic_material_picker_search_placeholder",
                    )}
                    className={`${workstationInputClass} pl-10 pr-9`}
                    data-testid="material-picker-search-input"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      aria-label={t("basic_material_picker_search_clear")}
                      className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                      data-testid="material-picker-search-clear"
                    >
                      <XMarkIcon className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </label>
                {viewMode === "materials" && (
                  <label className="relative shrink-0">
                    <span className="sr-only">
                      {t("basic_material_picker_sort_label")}
                    </span>
                    <select
                      value={sort}
                      onChange={(event) =>
                        setSort(event.target.value as MaterialPickerSort)
                      }
                      aria-label={t("basic_material_picker_sort_label")}
                      className={`${workstationInputClass} min-w-32 appearance-none pr-9`}
                    >
                      <option value="name">
                        {t("basic_material_picker_sort_name")}
                      </option>
                      <option value="recent">
                        {t("basic_material_picker_sort_recent")}
                      </option>
                    </select>
                    <ChevronDownIcon
                      className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                      aria-hidden="true"
                    />
                  </label>
                )}
              </div>
            </div>
          </div>

          {/* Selected materials pinned above the list, in selection order */}
          <div
            className={staged.length > 0 ? "border-b border-slate-200/80 px-4 py-2.5 dark:border-slate-700/80 sm:px-6" : undefined}
            data-testid="material-picker-selected-strip"
          >
            {staged.length > 0 && (
              <div className="flex items-start gap-3">
                <p className="shrink-0 pt-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t("basic_material_picker_selected_label")}
                </p>
                <ul className="dock-scrollbar flex max-h-[4.5rem] min-w-0 flex-1 flex-wrap gap-1.5 overflow-y-auto">
                  {staged.map((directoryName) => {
                    const item = materialByDirectory.get(directoryName);
                    const name = item?.material_name ?? directoryName;
                    return (
                      <li
                        key={directoryName}
                        className="flex min-w-0 items-center gap-1.5 rounded-full border border-slate-200/80 bg-slate-50 py-0.5 pl-2 pr-0.5 dark:bg-slate-800/60 text-xs font-medium text-slate-700 dark:border-slate-700/80 dark:text-slate-200"
                      >
                        <span
                          aria-hidden="true"
                          className="inline-block size-2.5 shrink-0 rounded-full bg-slate-200 ring-1 ring-black/15 dark:bg-slate-700 dark:ring-white/25"
                          style={item ? { backgroundColor: materialSwatchColor(item) } : undefined}
                        />
                        <span className="max-w-[12rem] truncate" title={name}>
                          {name}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setStaged((previous) =>
                              previous.filter((value) => value !== directoryName),
                            )
                          }
                          aria-label={formatMessage(
                            t("basic_material_picker_remove_selected"),
                            { material: name },
                          )}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        >
                          <XMarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>

          <div className="grid min-h-0 md:grid-cols-[13rem_minmax(0,1fr)]">
            <aside
              className="hidden min-h-0 flex-col border-r border-slate-200/80 dark:border-slate-700/80 md:flex"
              data-testid="material-picker-brand-sidebar"
              data-tutorial="material-picker-brands"
            >
              {/* Presets Section (above Brands) */}
              <div
                data-testid="material-picker-presets-section"
                className="border-b border-slate-200/80 px-2 pb-3 pt-4 dark:border-slate-700/80"
              >
                <p className="px-2 pb-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 dark:text-slate-400">
                  {t("basic_material_picker_presets_section_label")}
                </p>
                <button
                  type="button"
                  data-testid="material-picker-presets-nav-btn"
                  aria-pressed={viewMode === "presets"}
                  onClick={() => setViewMode("presets")}
                  className={cx(
                    "flex min-h-10 w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]",
                    viewMode === "presets"
                      ? "bg-[var(--md-primary-container)] font-semibold text-[var(--md-on-primary-container)]"
                      : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <SwatchIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {t("basic_material_picker_presets_nav_label")}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums text-slate-400 dark:text-slate-500">
                    {materialPresets.length}
                  </span>
                </button>
              </div>

              {/* Brands Section */}
              <p className="px-4 pb-2 pt-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500 dark:text-slate-400">
                {t("basic_material_picker_brand_filter_label")}
              </p>
              <div className="dock-scrollbar min-h-0 space-y-1 overflow-y-auto overscroll-y-contain px-2 pb-4">
                {brandOptions.map((option) => {
                  const selected =
                    viewMode === "materials" && brandKey === option.key;
                  return (
                    <button
                      key={option.key}
                      type="button"
                      data-testid="material-picker-brand-option"
                      aria-pressed={selected}
                      onClick={() => {
                        setViewMode("materials");
                        setBrandKey(option.key);
                      }}
                      className={cx(
                        "flex min-h-10 w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]",
                        selected
                          ? "bg-[var(--md-primary-container)] font-semibold text-[var(--md-on-primary-container)]"
                          : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800",
                      )}
                    >
                      <span
                        className="min-w-0 truncate"
                        data-testid={`material-picker-brand-option-${option.key}`}
                      >
                        {option.label}
                      </span>
                      <span className="shrink-0 tabular-nums text-slate-400 dark:text-slate-500">
                        {option.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </aside>

            <main className="flex min-h-0 min-w-0 flex-col">
              <div className="border-b border-slate-200/80 px-4 py-3 dark:border-slate-700/80 md:hidden">
                <label className="block">
                  <span className="sr-only">
                    {t("basic_material_picker_brand_filter_label")}
                  </span>
                  <select
                    value={viewMode === "presets" ? PRESETS_SELECT_VALUE : brandKey}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (next === PRESETS_SELECT_VALUE) {
                        setViewMode("presets");
                      } else {
                        setViewMode("materials");
                        setBrandKey(next);
                      }
                    }}
                    aria-label={t(
                      "basic_material_picker_brand_filter_label",
                    )}
                    className={workstationInputClass}
                  >
                    <option value={PRESETS_SELECT_VALUE}>
                      {t("basic_material_picker_presets_nav_label")} ({materialPresets.length})
                    </option>
                    {brandOptions.map((option) => (
                      <option key={option.key} value={option.key}>
                        {option.label} ({option.count})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div
                className="dock-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5"
                data-tutorial="material-picker-cards"
              >
                {viewMode === "presets" ? (
                  materialPresets.length === 0 ? (
                    <div
                      data-testid="material-picker-presets-empty"
                      className="flex min-h-56 flex-col items-center justify-center gap-3 px-6 text-center"
                    >
                      <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)]">
                        <BookmarkSquareIcon className="h-6 w-6" aria-hidden="true" />
                      </span>
                      <p className="text-sm font-semibold text-[var(--md-on-surface)]">
                        {t("basic_material_picker_presets_empty_title")}
                      </p>
                      <p className="max-w-sm text-xs leading-5 text-[var(--md-on-surface-variant)]">
                        {t("basic_material_picker_presets_empty_desc")}
                      </p>
                      <Button
                        label={t("basic_material_picker_presets_go_pick")}
                        variant="tonal"
                        size="sm"
                        onClick={() => setViewMode("materials")}
                      />
                    </div>
                  ) : filteredPresets.length === 0 ? (
                    <div
                      data-testid="material-picker-presets-no-match"
                      className="flex min-h-48 items-center justify-center text-center text-sm text-slate-500 dark:text-slate-400"
                    >
                      {t("basic_material_picker_presets_no_match")}
                    </div>
                  ) : (
                    <div
                      className="grid gap-3 md:grid-cols-2"
                      data-testid="material-picker-preset-grid"
                    >
                      {filteredPresets.map(renderPresetCard)}
                    </div>
                  )
                ) : loading ? (
                  <div className="flex min-h-48 items-center justify-center text-sm text-slate-500 dark:text-slate-400">
                    {t("basic_material_loading")}
                  </div>
                ) : loadError ? (
                  <div
                    data-testid="material-picker-load-error"
                    className="flex min-h-48 flex-col items-center justify-center gap-4 text-center"
                  >
                    <p className="max-w-sm text-sm text-slate-600 dark:text-slate-300">
                      {t("basic_material_picker_load_error")}
                    </p>
                    {onRetry && (
                      <Button
                        label={t("basic_material_picker_retry")}
                        onClick={onRetry}
                        variant="secondary"
                        size="sm"
                      />
                    )}
                  </div>
                ) : showEmpty ? (
                  <div className="flex min-h-48 items-center justify-center text-center text-sm text-slate-500 dark:text-slate-400">
                    {t("basic_material_empty")}
                  </div>
                ) : showEmptyFavorites ? (
                  <div className="flex min-h-48 items-center justify-center text-center text-sm text-slate-500 dark:text-slate-400">
                    {t("basic_material_picker_empty_favorites")}
                  </div>
                ) : showNoMatch ? (
                  <div
                    data-testid="material-picker-no-match"
                    className="flex min-h-48 items-center justify-center text-center text-sm text-slate-500 dark:text-slate-400"
                  >
                    {t("basic_material_picker_no_match")}
                  </div>
                ) : (
                  <div
                    className="grid gap-3 md:grid-cols-2"
                    data-testid="material-picker-card-grid"
                  >
                    {visibleGroups.map((group) => {
                      const displayProfiles = profilesForDisplay(group);
                      return displayProfiles.length === 1
                        ? renderSingleProfileCard(group, displayProfiles[0])
                        : renderMultiProfileCard(group);
                    })}
                  </div>
                )}
              </div>
            </main>
          </div>

          <footer
            className="border-t border-slate-200/80 px-4 py-3 dark:border-slate-700/80 sm:px-6"
            data-tutorial="material-picker-footer"
          >
            {savePresetOpen && (
              <div
                data-testid="material-picker-save-preset-bar"
                className="md3-reveal mb-3 flex flex-col gap-2 rounded-2xl bg-[var(--md-surface-container)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--md-on-surface)]">
                    {t("basic_material_picker_save_preset_title")}
                  </span>
                  <span className="text-[11px] tabular-nums text-[var(--md-on-surface-variant)]">
                    {formatMessage(
                      t("basic_material_picker_preset_material_count"),
                      { count: staged.length },
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={presetNameInputRef}
                    type="text"
                    data-testid="material-picker-preset-name-input"
                    value={presetNameInput}
                    placeholder={t("basic_material_picker_save_preset_placeholder")}
                    onChange={(event) => {
                      setPresetNameInput(event.target.value);
                      setPresetSaveError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        handleSavePresetSubmit();
                      }
                    }}
                    className={`${workstationInputClass} min-w-0 flex-1`}
                  />
                  <Button
                    data-testid="material-picker-preset-save-confirm-btn"
                    label={t("basic_material_picker_save_preset_confirm")}
                    onClick={handleSavePresetSubmit}
                    variant="primary"
                    size="sm"
                  />
                  <Button
                    data-testid="material-picker-preset-save-cancel-btn"
                    label={t("basic_material_picker_save_preset_cancel")}
                    onClick={() => {
                      setSavePresetOpen(false);
                      setPresetSaveError(null);
                    }}
                    variant="secondary"
                    size="sm"
                  />
                </div>
                {presetSaveError && (
                  <p role="alert" className="text-xs text-[var(--error-text)]">
                    {presetSaveError}
                  </p>
                )}
              </div>
            )}

            {savedPresetBanner && !savePresetOpen && (
              <div
                data-testid="material-picker-save-preset-toast"
                role="status"
                className="md3-reveal mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--md-primary-container)] px-3 py-2 text-xs text-[var(--md-on-primary-container)]"
              >
                <span className="font-medium">
                  {formatMessage(
                    t("basic_material_picker_save_preset_success"),
                    { name: savedPresetBanner },
                  )}
                </span>
                <button
                  type="button"
                  data-testid="material-picker-view-presets-link"
                  onClick={() => {
                    setViewMode("presets");
                    setSavedPresetBanner(null);
                  }}
                  className="font-semibold underline underline-offset-2 hover:opacity-80"
                >
                  {t("basic_material_picker_view_presets_link")}
                </button>
              </div>
            )}

            {selectedTypeSummary.requiresConfirmation && (
              <StatusBanner
                role="status"
                tone="warning"
                className="mb-3 py-2"
              >
                {formatMessage(t("basic_material_picker_mixed_status"), {
                  types: typeSummaryText,
                })}
              </StatusBanner>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {t("basic_material_selected_count")}：{staged.length}
                </p>
                {hasVirtualSelection && (
                  <span
                    data-testid="material-picker-virtual-hint"
                    className="inline-flex items-center rounded-full bg-[var(--md-surface-container-high)] px-2 py-0.5 text-[11px] text-[var(--md-on-surface-variant)]"
                  >
                    {t("material_virtual_subtle_hint")}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  data-testid="material-picker-save-preset-btn"
                  label={t("basic_material_picker_save_preset_btn")}
                  onClick={() => {
                    setSavePresetOpen((prev) => !prev);
                    setPresetSaveError(null);
                    setSavedPresetBanner(null);
                  }}
                  disabled={staged.length === 0}
                  variant="secondary"
                  size="sm"
                />
                <Button
                  label={t("basic_material_picker_deselect_all")}
                  onClick={() => {
                    setStaged([]);
                    setSavePresetOpen(false);
                    setPresetSaveError(null);
                  }}
                  disabled={staged.length === 0}
                  variant="secondary"
                  size="sm"
                />
                <Button
                  label={t("basic_material_picker_done")}
                  onClick={() => handleDone()}
                  size="sm"
                  variant="primary"
                />
              </div>
            </div>
          </footer>
        </div>
      </div>

      {showMixedConfirmation && (
        <div
          role="presentation"
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4"
          style={{ background: "var(--surface-scrim)" }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              cancelMixedConfirmation();
            }
          }}
        >
          <div
            ref={confirmDialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={confirmTitleId}
            aria-describedby={confirmDescriptionId}
            tabIndex={-1}
            className="w-full max-w-md rounded-[24px] border p-5 shadow-2xl sm:p-6"
            style={{
              borderColor: "var(--warning-border)",
              background: "var(--surface-panel-strong)",
            }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <h3
                id={confirmTitleId}
                className="text-lg font-semibold text-slate-900 dark:text-slate-50"
              >
                {t("basic_material_picker_mixed_confirm_title")}
              </h3>
              <CloseButton label={t("common_close")} onClick={cancelMixedConfirmation} />
            </div>
            <div
              id={confirmDescriptionId}
              className="mt-3 space-y-2 text-sm leading-6 text-slate-600 dark:text-slate-300"
            >
              <p>{formatMessage(t("basic_material_picker_mixed_confirm_body"), { types: typeSummaryText })}</p>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                ref={confirmBackRef}
                type="button"
                onClick={cancelMixedConfirmation}
                className="min-h-10 rounded-xl border border-slate-200/80 px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 focus:outline-none focus:ring-4 focus:ring-[var(--focus-ring)] dark:border-slate-700/80 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {t("basic_material_picker_mixed_back")}
              </button>
              <button
                type="button"
                onClick={confirmSelection}
                className="action-control action-control-primary min-h-9 rounded-lg px-4 text-sm font-semibold"
              >
                {t("basic_material_picker_mixed_continue")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>,
    document.body,
  );
}
