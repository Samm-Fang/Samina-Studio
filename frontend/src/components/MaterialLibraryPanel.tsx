import { LibraryIdentity, LibraryFields } from "./ui/LibraryDetails";
import CalibrationThumbnail from "./ui/CalibrationThumbnail";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { motion } from "framer-motion";
import { createPortal } from "react-dom";
import { DndContext, DragOverlay, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CheckIcon } from "@heroicons/react/24/outline";

import { apiErrorToVisibleMessage } from "../api/client";
import { tRuntime } from "../i18n/runtime";
import {
  activateMaterialVersion,
  createMaterialSecondaryCalibration,
  listMaterialVersions,
  updateMaterialArchiveMetadata,
} from "../api/calibration";
import {
  deleteGradientCardMaterial,
  exportGradientCardMaterials,
  importGradientCardMaterials,
  listGradientCardMaterials,
  previewMaterialSecondaryCalibration,
  updateGradientCardMaterial,
} from "../api/extractor";
import type {
  MaterialProfileVersion,
  MaterialSecondaryCalibrationPreviewResponse,
  MaterialSecondaryCalibrationRequest,
  SavedMaterialLibraryItem,
} from "../api/types";
import { useWorkspaceMode } from "../hooks/useWorkspaceMode";
import { useI18n } from "../i18n/context";
import { useSingleStageStore } from "../stores/singleStageStore";
import { useWidgetStore } from "../stores/widgetStore";

import { normalizeResourceUrl } from "../utils/resourceUrl";
import Button from "./ui/Button";
import CloseButton from "./ui/CloseButton";
import LibraryFilterSidebar, { type LibraryFilterSection } from "./ui/LibraryFilterSidebar";
import MaterialTdFitCompareCard from "./MaterialTdFitCompareCard";
import { LibraryBrandHeader as MaterialBrandHeader, SortableLibraryBrand as SortableMaterialBrand } from "./ui/LibraryBrandGroup";
import {
  StatusBanner,
  cardPadClass,
  mutedSectionCardClass,
  resolveSectionCardClass,
} from "./ui/panelPrimitives";

const isRgbTriplet = (value: number[] | null | undefined): value is [number, number, number] =>
  Array.isArray(value) && value.length === 3;

const PINNED_BRANDS_STORAGE_KEY = "lumina-material-library-pinned-brands";
const BRAND_ORDER_STORAGE_KEY = "lumina-material-library-brand-order";
function readBrandPreference(storageKey: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

const toRgbCss = (rgb: [number, number, number]) => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;

const clampChannel = (channel: number): number =>
  Math.max(0, Math.min(255, Math.round(Number.isFinite(channel) ? channel : 0)));

const toHex = (rgb: [number, number, number]) =>
  `#${rgb
    .map((channel) => clampChannel(channel).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;

const HEX_COLOR_PATTERN = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const parseHexColor = (hex: string): [number, number, number] | null => {
  const match = HEX_COLOR_PATTERN.exec(hex.trim());
  if (!match) {
    return null;
  }
  const digits = match[1];
  const expanded = digits.length === 3
    ? digits.split("").map((char) => char + char).join("")
    : digits;
  const r = Number.parseInt(expanded.slice(0, 2), 16);
  const g = Number.parseInt(expanded.slice(2, 4), 16);
  const b = Number.parseInt(expanded.slice(4, 6), 16);
  return [r, g, b];
};

const DEFAULT_EDIT_COLOR: [number, number, number] = [128, 128, 128];
const MD3_EMPHASIZED = [0.2, 0, 0, 1] as const;

const formatNumericValue = (value: number | null | undefined, digits = 3) =>
  typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : "-";

const formatNumericVector = (values: number[] | null | undefined, digits = 3) =>
  Array.isArray(values) && values.length > 0
    ? values.map((value) => formatNumericValue(value, digits)).join(", ")
    : "-";

const triggerDownload = (url: string, filename?: string) => {
  const link = document.createElement("a");
  link.href = url;
  if (filename) {
    link.download = filename;
  }
  document.body.appendChild(link);
  link.click();
  link.remove();
};

const textInputClass =
  "min-h-10 w-full rounded-2xl border border-slate-200/80 bg-white/90 px-3 py-2 text-sm text-slate-800 outline-none shadow-[var(--shadow-control)] focus:border-[var(--md-primary)] focus:ring-4 focus:ring-[var(--focus-ring)] dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-100";

const colorPickerInputClass =
  "h-10 w-14 shrink-0 cursor-pointer rounded-2xl border border-slate-200/80 bg-white/90 p-1 shadow-[var(--shadow-control)] dark:border-slate-700/80 dark:bg-slate-900";

const normalizeLibraryItem = (item: SavedMaterialLibraryItem): SavedMaterialLibraryItem => ({
  ...item,
  material_file_url: normalizeResourceUrl(item.material_file_url) ?? item.material_file_url,
  stage_a_params_url: normalizeResourceUrl(item.stage_a_params_url) ?? item.stage_a_params_url,
});

const getMaterialBrand = (item: SavedMaterialLibraryItem): string | null => {
  const brand = item.brand?.trim();
  return brand ? brand : null;
};

const UNASSIGNED_BRAND_GROUP_KEY = "__unassigned__";

const getMaterialBrandGroupKey = (brand: string | null): string =>
  brand ?? UNASSIGNED_BRAND_GROUP_KEY;

const normalizeMaterialIdentityText = (value: string | null | undefined): string =>
  (value ?? "").trim().toLocaleLowerCase();

const getMaterialIdentityKey = (item: SavedMaterialLibraryItem): string =>
  `${normalizeMaterialIdentityText(getMaterialBrand(item))}\u0000${normalizeMaterialIdentityText(item.material_name)}`;

const getMaterialSortTimestamp = (item: SavedMaterialLibraryItem): number => {
  const value = item.updated_at || item.created_at;
  if (!value) {
    return 0;
  }
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
};

const compareMaterialLibraryItems = (
  left: SavedMaterialLibraryItem,
  right: SavedMaterialLibraryItem,
): number => {
  const leftName = normalizeMaterialIdentityText(left.material_name);
  const rightName = normalizeMaterialIdentityText(right.material_name);
  const byName = leftName.localeCompare(rightName);
  if (byName !== 0) {
    return byName;
  }
  const byTimestamp = getMaterialSortTimestamp(right) - getMaterialSortTimestamp(left);
  if (byTimestamp !== 0) {
    return byTimestamp;
  }
  return left.directory_name.localeCompare(right.directory_name);
};

type MaterialLibraryBrandGroup = {
  brand: string | null;
  items: SavedMaterialLibraryItem[];
};

const formatMaterialLibraryError = (
  error: unknown,
  fallbackKey: string,
  t: (key: string) => string,
): string => apiErrorToVisibleMessage(error, t(fallbackKey));

export default function MaterialLibraryPanel() {
  const { t, lang } = useI18n();
  const workspace = useWorkspaceMode();
  const setActiveTab = useWidgetStore((state) => state.setActiveTab);
  const startMaterialVerification = useSingleStageStore((state) => state.startMaterialVerification);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const [listScrolled, setListScrolled] = useState(false);
  const [materials, setMaterials] = useState<SavedMaterialLibraryItem[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCollapsedBrands, setSearchCollapsedBrands] = useState<string[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterBrands, setFilterBrands] = useState<string[]>([]);
  const [filterTypes, setFilterTypes] = useState<string[]>([]);
  const [filterAttrs, setFilterAttrs] = useState<string[]>([]);
  const searchTerm = searchQuery.trim().toLocaleLowerCase();
  const activeFilterCount = filterBrands.length + filterTypes.length + filterAttrs.length;
  const hasActiveFilterOrSearch = Boolean(searchTerm) || activeFilterCount > 0;
  const [selectionMode, setSelectionMode] = useState(false);
  const [detailDirectory, setDetailDirectory] = useState<string | null>(null);
  const detailCloseRef = useRef<HTMLButtonElement | null>(null);
  const detailTriggerRef = useRef<HTMLButtonElement | null>(null);
  const detailMaterial = materials.find((item) => item.directory_name === detailDirectory);
  useEffect(() => {
    if (detailDirectory) detailCloseRef.current?.focus({ preventScroll: window.innerWidth >= 1024 });
  }, [detailDirectory]);
  const closeDetails = () => {
    setDetailDirectory(null);
    detailTriggerRef.current?.focus();
  };
  const [isLoading, setIsLoading] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pendingDeleteDirectoryName, setPendingDeleteDirectoryName] = useState<string | null>(null);
  const [pendingUpdateDirectoryName, setPendingUpdateDirectoryName] = useState<string | null>(null);
  const [historyMaterial, setHistoryMaterial] = useState<SavedMaterialLibraryItem | null>(null);
  const [selectedDirectoryNames, setSelectedDirectoryNames] = useState<string[]>([]);
  const [editingMaterial, setEditingMaterial] = useState<SavedMaterialLibraryItem | null>(null);
  const [secondaryCalMaterial, setSecondaryCalMaterial] = useState<SavedMaterialLibraryItem | null>(null);
  const [pendingSecondaryCalDirectory, setPendingSecondaryCalDirectory] = useState<string | null>(null);
  const [versionsByDirectory, setVersionsByDirectory] = useState<Record<string, MaterialProfileVersion[]>>({});
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsUnavailable, setVersionsUnavailable] = useState(false);
  const [pendingActivateVersionId, setPendingActivateVersionId] = useState<string | null>(null);
  const [pinnedBrandGroupKeys, setPinnedBrandGroupKeys] = useState<string[]>(() => readBrandPreference(PINNED_BRANDS_STORAGE_KEY));
  const [brandOrder, setBrandOrder] = useState<string[]>(() => readBrandPreference(BRAND_ORDER_STORAGE_KEY));
  const [draggedBrand, setDraggedBrand] = useState<string | null>(null);
  const brandSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  useEffect(() => {
    try {
      localStorage.setItem(BRAND_ORDER_STORAGE_KEY, JSON.stringify(brandOrder));
    } catch {
      // Sorting still works for this session when storage is unavailable.
    }
  }, [brandOrder]);
  const [expandedBrandGroupKeys, setExpandedBrandGroupKeys] = useState<string[]>(() => [...pinnedBrandGroupKeys]);
  useEffect(() => {
    try {
      localStorage.setItem(PINNED_BRANDS_STORAGE_KEY, JSON.stringify(pinnedBrandGroupKeys));
    } catch {
      // Keep the current session usable when browser storage is unavailable.
    }
  }, [pinnedBrandGroupKeys]);

  const refreshMaterials = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await listGradientCardMaterials();
      const nextMaterials = (response.materials ?? []).map(normalizeLibraryItem);
      setMaterials(nextMaterials);
      setHistoryMaterial((previous) =>
        previous
          ? nextMaterials.find((item) => item.directory_name === previous.directory_name) ?? null
          : null,
      );
      setSelectedDirectoryNames((previous) =>
        previous.filter((directoryName) =>
          nextMaterials.some((item) => item.directory_name === directoryName),
        ),
      );
      return nextMaterials;
    } catch (err) {
      setError(formatMaterialLibraryError(err, "mat_gradient_library_load_failed", t));
      setMaterials([]);
      setSelectedDirectoryNames([]);
      return [];
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refreshMaterials();
  }, [refreshMaterials]);

  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }),
    [lang],
  );

  const formatCreatedAt = useCallback((value: string | null | undefined) => {
    if (!value) {
      return "-";
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return value;
    }
    return dateFormatter.format(parsed);
  }, [dateFormatter]);

  const selectedCount = selectedDirectoryNames.length;
  const materialDuplicateCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of materials) {
      const key = getMaterialIdentityKey(item);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [materials]);
  const groupedMaterials = useMemo<MaterialLibraryBrandGroup[]>(() => {
    const groups = new Map<string, SavedMaterialLibraryItem[]>();
    const unassigned: SavedMaterialLibraryItem[] = [];
    for (const item of materials) {
      const brand = getMaterialBrand(item);
      if (!brand) {
        unassigned.push(item);
        continue;
      }
      const existing = groups.get(brand);
      if (existing) {
        existing.push(item);
      } else {
        groups.set(brand, [item]);
      }
    }
    const result: MaterialLibraryBrandGroup[] = Array.from(groups, ([brand, items]) => ({
      brand,
      items: [...items].sort(compareMaterialLibraryItems),
    }));
    if (unassigned.length > 0) {
      result.push({ brand: null, items: [...unassigned].sort(compareMaterialLibraryItems) });
    }
    const positions = new Map(brandOrder.map((key, index) => [key, index]));
    return result.sort((a, b) =>
      (positions.get(getMaterialBrandGroupKey(a.brand)) ?? brandOrder.length)
      - (positions.get(getMaterialBrandGroupKey(b.brand)) ?? brandOrder.length));
  }, [materials, brandOrder]);

  const toggleFilterValue = useCallback((setter: React.Dispatch<React.SetStateAction<string[]>>, value: string) => {
    setter((prev) => (prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]));
    setSearchCollapsedBrands([]);
  }, []);

  const resetAllFilters = useCallback(() => {
    setFilterBrands([]);
    setFilterTypes([]);
    setFilterAttrs([]);
    setSearchCollapsedBrands([]);
  }, []);

  const filterSections = useMemo<LibraryFilterSection[]>(() => {
    const brandOptions = groupedMaterials.map(({ brand, items }) => ({
      value: getMaterialBrandGroupKey(brand),
      label: brand ?? t("mat_gradient_library_brand_unassigned"),
      count: items.length,
    }));

    const typeCounts = new Map<string, number>();
    let officialCount = 0;
    let virtualCount = 0;
    let secondaryCalCount = 0;
    for (const item of materials) {
      const typeVal = item.material_type?.trim() || "__missing__";
      typeCounts.set(typeVal, (typeCounts.get(typeVal) ?? 0) + 1);
      if (item.sync_official) officialCount += 1;
      if (item.virtual_material) virtualCount += 1;
      if (item.has_secondary_calibration) secondaryCalCount += 1;
    }

    const typeOptions = Array.from(typeCounts.entries())
      .map(([value, count]) => ({
        value,
        label: value === "__missing__" ? t("mat_gradient_library_type_missing") : value,
        count,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));

    const attrOptions = [
      ...(officialCount > 0 ? [{ value: "official", label: t("library_filter_attr_official"), count: officialCount }] : []),
      ...(virtualCount > 0 ? [{ value: "virtual", label: t("library_filter_attr_virtual"), count: virtualCount }] : []),
      ...(secondaryCalCount > 0 ? [{ value: "secondary_cal", label: t("library_filter_attr_secondary_cal"), count: secondaryCalCount }] : []),
    ];

    return [
      {
        id: "brand",
        title: t("library_filter_brand"),
        options: brandOptions,
        selected: filterBrands,
        onToggle: (value) => toggleFilterValue(setFilterBrands, value),
      },
      {
        id: "type",
        title: t("library_filter_material_type"),
        options: typeOptions,
        selected: filterTypes,
        onToggle: (value) => toggleFilterValue(setFilterTypes, value),
      },
      ...(attrOptions.length > 0
        ? [{
            id: "attributes",
            title: t("library_filter_attributes"),
            options: attrOptions,
            selected: filterAttrs,
            onToggle: (value: string) => toggleFilterValue(setFilterAttrs, value),
          }]
        : []),
    ];
  }, [groupedMaterials, materials, filterBrands, filterTypes, filterAttrs, t, toggleFilterValue]);

  const visibleGroups = useMemo(() => groupedMaterials
    .filter((group) => filterBrands.length === 0 || filterBrands.includes(getMaterialBrandGroupKey(group.brand)))
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (searchTerm && ![item.material_name, group.brand ?? t("mat_gradient_library_brand_unassigned"), item.material_type]
          .some((value) => value?.toLocaleLowerCase().includes(searchTerm))) {
          return false;
        }
        if (filterTypes.length > 0) {
          const typeVal = item.material_type?.trim() || "__missing__";
          if (!filterTypes.includes(typeVal)) return false;
        }
        if (filterAttrs.length > 0) {
          const matchesAttr = filterAttrs.every((attr) => {
            if (attr === "official") return Boolean(item.sync_official);
            if (attr === "virtual") return Boolean(item.virtual_material);
            if (attr === "secondary_cal") return Boolean(item.has_secondary_calibration);
            return true;
          });
          if (!matchesAttr) return false;
        }
        return true;
      }),
    }))
    .filter((group) => group.items.length > 0), [groupedMaterials, searchTerm, filterBrands, filterTypes, filterAttrs, t]);
  const visibleMaterials = visibleGroups.flatMap(({ items }) => items);
  const allSelected = visibleMaterials.length > 0 && visibleMaterials.every((item) => selectedDirectoryNames.includes(item.directory_name));
  const groupIsExpanded = (key: string) => hasActiveFilterOrSearch ? !searchCollapsedBrands.includes(key) : expandedBrandGroupKeys.includes(key);

  const moveBrand = (source: string, target: string) => {
    const keys = groupedMaterials.map(({ brand }) => getMaterialBrandGroupKey(brand));
    const from = keys.indexOf(source);
    const to = keys.indexOf(target);
    if (from < 0 || to < 0 || from === to) return;
    keys.splice(from, 1);
    keys.splice(to, 0, source);
    setBrandOrder(keys);
  };

  const hasExpandedBrand = visibleGroups.some(({ brand }) => groupIsExpanded(getMaterialBrandGroupKey(brand)));

  const handleStartVerification = useCallback((item: SavedMaterialLibraryItem) => {
    startMaterialVerification({
      materialName: item.material_name,
      directoryName: item.directory_name,
      verificationCount: item.verification_count ?? 1,
    });
    setActiveTab("gradient-card-extract");
  }, [setActiveTab, startMaterialVerification]);

  const handleOpenEditDialog = useCallback((item: SavedMaterialLibraryItem) => {
    setEditingMaterial(item);
    setError(null);
    setSuccess(null);
  }, []);

  const handleCloseEditDialog = useCallback(() => {
    setEditingMaterial(null);
  }, []);

  const handleOpenHistoryDialog = useCallback((item: SavedMaterialLibraryItem) => {
    setHistoryMaterial(item);
  }, []);

  const handleCloseHistoryDialog = useCallback(() => {
    setHistoryMaterial(null);
  }, []);

  const handleSaveEditDialog = useCallback(
    async (values: {
      materialName: string;
      brand: string | null;
      materialType?: string | null;
      estimatedRgb: [number, number, number];
      notes?: string;
    }) => {
      if (!editingMaterial) {
        return;
      }
      const directoryName = editingMaterial.directory_name;
      setPendingUpdateDirectoryName(directoryName);
      setError(null);
      setSuccess(null);
      try {
        const prevType = editingMaterial.material_type?.trim() || "";
        const nextType = values.materialType?.trim() || "";
        const updatePayload: {
          materialName: string;
          brand: string | null;
          materialType?: string | null;
          estimatedRgb: [number, number, number];
        } = {
          materialName: values.materialName,
          brand: values.brand,
          estimatedRgb: values.estimatedRgb,
        };
        if (nextType !== prevType) {
          updatePayload.materialType = nextType || null;
        }
        const response = await updateGradientCardMaterial(directoryName, updatePayload);
        let nextItem = normalizeLibraryItem(response.material);
        let message = response.message;
        const nextNotes = values.notes?.trim() ?? "";
        const prevNotes = editingMaterial.notes?.trim() ?? "";
        if (nextNotes !== prevNotes) {
          const metaResp = await updateMaterialArchiveMetadata(directoryName, {
            materialName: values.materialName,
            brand: values.brand,
            displayRgb: values.estimatedRgb,
            notes: nextNotes || null,
          });
          if (metaResp.material) {
            nextItem = normalizeLibraryItem(metaResp.material);
          }
          if (metaResp.message) {
            message = metaResp.message;
          }
        }
        setMaterials((previous) =>
          previous.map((item) =>
            item.directory_name === directoryName ? nextItem : item,
          ),
        );
        setSuccess(message || t("mat_gradient_library_edit_success"));
        setEditingMaterial(null);
      } catch (err) {
        setError(formatMaterialLibraryError(err, "mat_gradient_library_edit_failed", t));
      } finally {
        setPendingUpdateDirectoryName(null);
      }
    },
    [editingMaterial, t],
  );

  useEffect(() => {
    if (!detailDirectory) {
      setVersionsLoading(false);
      setVersionsUnavailable(false);
      return;
    }
    let cancelled = false;
    setVersionsLoading(true);
    setVersionsUnavailable(false);
    void listMaterialVersions(detailDirectory)
      .then((response) => {
        if (cancelled) return;
        setVersionsByDirectory((prev) => ({
          ...prev,
          [detailDirectory]: response.versions ?? [],
        }));
      })
      .catch(() => {
        if (cancelled) return;
        setVersionsUnavailable(true);
      })
      .finally(() => {
        if (!cancelled) {
          setVersionsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [detailDirectory]);

  const handleOpenSecondaryCalibrationDialog = useCallback((item: SavedMaterialLibraryItem) => {
    setSecondaryCalMaterial(item);
    setError(null);
    setSuccess(null);
  }, []);

  const handleCloseSecondaryCalibrationDialog = useCallback(() => {
    setSecondaryCalMaterial(null);
  }, []);

  const handleSaveSecondaryCalibration = useCallback(
    async (payload: MaterialSecondaryCalibrationRequest) => {
      if (!secondaryCalMaterial) {
        return;
      }
      const directoryName = secondaryCalMaterial.directory_name;
      setPendingSecondaryCalDirectory(directoryName);
      setError(null);
      setSuccess(null);
      try {
        const response = await createMaterialSecondaryCalibration(directoryName, payload);
        const nextItem = normalizeLibraryItem(response.material);
        setMaterials((previous) =>
          previous.map((item) =>
            item.directory_name === directoryName ? nextItem : item,
          ),
        );
        setVersionsByDirectory((previous) => ({
          ...previous,
          [directoryName]: response.versions ?? [],
        }));
        setVersionsUnavailable(false);
        setSuccess(response.message || t("mat_secondary_cal_save_success"));
        setSecondaryCalMaterial(null);
      } catch (err) {
        setError(formatMaterialLibraryError(err, "mat_secondary_cal_save_failed", t));
      } finally {
        setPendingSecondaryCalDirectory(null);
      }
    },
    [secondaryCalMaterial, t],
  );

  const handleActivateVersion = useCallback(
    async (directoryName: string, versionId: string) => {
      setPendingActivateVersionId(versionId);
      setError(null);
      setSuccess(null);
      try {
        const response = await activateMaterialVersion(directoryName, versionId);
        const nextItem = normalizeLibraryItem(response.material);
        setMaterials((previous) =>
          previous.map((item) =>
            item.directory_name === directoryName ? nextItem : item,
          ),
        );
        setVersionsByDirectory((previous) => ({
          ...previous,
          [directoryName]: response.versions ?? [],
        }));
        setSuccess(response.message || t("mat_versions_activate_success"));
      } catch (err) {
        setError(formatMaterialLibraryError(err, "mat_versions_activate_failed", t));
      } finally {
        setPendingActivateVersionId(null);
      }
    },
    [t],
  );

  const handleDeleteMaterial = useCallback(async (item: SavedMaterialLibraryItem) => {
    const confirmed = window.confirm(
      tRuntime("mat_gradient_library_delete_confirm", {
        materialName: item.material_name,
        directoryName: item.directory_name,
        updatedAt: formatCreatedAt(item.updated_at || item.created_at),
      }),
    );
    if (!confirmed) {
      return;
    }
    setPendingDeleteDirectoryName(item.directory_name);
    setError(null);
    try {
      await deleteGradientCardMaterial(item.directory_name);
      setMaterials((previous) =>
        previous.filter((entry) => entry.directory_name !== item.directory_name),
      );
      setHistoryMaterial((previous) =>
        previous?.directory_name === item.directory_name ? null : previous,
      );
      setSelectedDirectoryNames((previous) =>
        previous.filter((directoryName) => directoryName !== item.directory_name),
      );
      setSuccess(t("mat_gradient_library_delete_success"));
    } catch (err) {
      setError(formatMaterialLibraryError(err, "mat_gradient_library_delete_failed", t));
    } finally {
      setPendingDeleteDirectoryName(null);
    }
  }, [formatCreatedAt, t]);

  const toggleMaterialSelection = useCallback((directoryName: string) => {
    setSelectedDirectoryNames((previous) =>
      previous.includes(directoryName)
        ? previous.filter((item) => item !== directoryName)
        : [...previous, directoryName],
    );
  }, []);

  const toggleSelectAll = () => {
    const visibleKeys = new Set(visibleMaterials.map((item) => item.directory_name));
    setSelectedDirectoryNames((previous) => allSelected
      ? previous.filter((key) => !visibleKeys.has(key))
      : [...new Set([...previous, ...visibleKeys])]);
  };

  const toggleBrandGroupCollapsed = (groupKey: string) => {
    const setKeys = hasActiveFilterOrSearch ? setSearchCollapsedBrands : setExpandedBrandGroupKeys;
    setKeys((previous) => previous.includes(groupKey) ? previous.filter((key) => key !== groupKey) : [...previous, groupKey]);
  };

  const handleExportDirectories = useCallback(async (directoryNames: string[]) => {
    if (directoryNames.length === 0) {
      setError(t("mat_gradient_library_export_requires_selection"));
      return;
    }
    setIsExporting(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await exportGradientCardMaterials(directoryNames);
      const downloadUrl = normalizeResourceUrl(response.download_url) ?? response.download_url;
      triggerDownload(downloadUrl, response.filename);
      setSuccess(response.message || t("mat_gradient_library_export_success"));
    } catch (err) {
      setError(formatMaterialLibraryError(err, "mat_gradient_library_export_failed", t));
    } finally {
      setIsExporting(false);
    }
  }, [t]);

  const handleExportSelected = useCallback(async () => {
    const targets = selectionMode
      ? selectedDirectoryNames
      : visibleMaterials.map((item) => item.directory_name);
    await handleExportDirectories(targets);
  }, [handleExportDirectories, selectionMode, selectedDirectoryNames, visibleMaterials]);

  const handleImportClick = useCallback(() => {
    setError(null);
    setSuccess(null);
    importInputRef.current?.click();
  }, []);

  const handleImportArchives = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) {
      return;
    }
    setIsImporting(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await importGradientCardMaterials(files);
      const refreshedMaterials = await refreshMaterials();
      const importedDirectoryNames = (response.imported_materials ?? [])
        .map((item) => item.directory_name)
        .filter((directoryName) =>
          refreshedMaterials.some((material) => material.directory_name === directoryName),
        );
      setSelectedDirectoryNames(importedDirectoryNames);
      setSelectionMode(importedDirectoryNames.length > 0);
      setSuccess(response.message || t("mat_gradient_library_import_success"));
    } catch (err) {
      setError(formatMaterialLibraryError(err, "mat_gradient_library_import_failed", t));
    } finally {
      setIsImporting(false);
    }
  }, [refreshMaterials, t]);

  const renderMaterialDetails = (item: SavedMaterialLibraryItem) => {
    const rgb = isRgbTriplet(item.estimated_rgb) ? item.estimated_rgb : null;
    const busy =
      pendingDeleteDirectoryName === item.directory_name
      || pendingUpdateDirectoryName === item.directory_name
      || pendingSecondaryCalDirectory === item.directory_name;
    const itemVersions = versionsByDirectory[item.directory_name] ?? [];
    const sortedVersions = [...itemVersions].sort((a, b) => b.version_number - a.version_number);
    return (
      <motion.div
        key={item.directory_name}
        initial={{ opacity: 0, x: 10 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.2, ease: MD3_EMPHASIZED }}
        className="grid min-w-0 gap-5"
      >
        <div className="flex items-start gap-4 pr-9" data-calibration-hover="">
          <CalibrationThumbnail
            kind="materials"
            rgb={rgb}
            name={item.material_name}
            size="lg"
            resourceKey={item.directory_name}
          />
          <div className="min-w-0 flex-1">
            <LibraryIdentity name={item.material_name} subtitle={`${getMaterialBrand(item) ?? t("mat_gradient_library_brand_unassigned")} · ${item.material_type?.trim() || t("mat_gradient_library_type_missing")}`}>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {item.sync_official && (
                  <span
                    data-testid="material-library-official-badge"
                    className="inline-flex items-center rounded-full bg-[var(--md-primary-container)] px-2 py-0.5 text-[11px] font-medium text-[var(--md-on-primary-container)]"
                  >
                    {t("mat_sync_official_badge")}
                  </span>
                )}
                {item.active_version_id && (
                  <span
                    data-testid="material-library-active-version-badge"
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--md-surface-container-high)] px-2 py-0.5 text-[11px] font-medium text-[var(--md-on-surface)]"
                  >
                    {item.active_version_id}
                    {item.has_secondary_calibration ? ` · ${t("mat_versions_secondary_badge")}` : ""}
                  </span>
                )}
              </div>
            </LibraryIdentity>
          </div>
        </div>

        {item.virtual_material && (
          <div
            data-testid="material-library-virtual-hint"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container)] px-3 py-2 text-xs text-[var(--md-on-surface-variant)]"
          >
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-[var(--md-surface-container-high)] px-2 py-0.5 text-[10px] font-medium text-[var(--md-on-surface)]">
                {t("material_virtual_label")}
              </span>
              <span className="font-mono text-[11px]">
                {t("material_virtual_origin")
                  .replace("{hex}", item.virtual_material.hex_color)
                  .replace("{td}", String(item.virtual_material.td_mm))}
              </span>
            </div>
            <span className="text-[11px] opacity-80">{t("material_virtual_subtle_hint")}</span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("mat_gradient_library_fit_error_label")}</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-[var(--md-on-surface)]">{formatNumericValue(item.mean_delta_e, 2)}</div>
          </div>
          <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("mat_gradient_library_layer_height_label")}</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-[var(--md-on-surface)]">
              {typeof item.layer_height_mm === "number" ? `${item.layer_height_mm.toFixed(2)} mm` : "—"}
            </div>
          </div>
          <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("mat_gradient_library_verification_count_label")}</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-[var(--md-on-surface)]">{Number(item.verification_count ?? 1)}</div>
          </div>
        </div>

        <div className="grid gap-2.5">
          <h4 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--md-on-surface-variant)]">
            {t("mat_library_section_actions")}
          </h4>
          <div className="grid grid-cols-2 gap-2">
            <Button label={t("mat_gradient_library_edit_btn")} variant="primary" onClick={() => handleOpenEditDialog(item)} disabled={busy} />
            <Button
              data-testid="material-library-export-single-btn"
              label={t("mat_gradient_library_export_btn")}
              variant="secondary"
              onClick={() => void handleExportDirectories([item.directory_name])}
              disabled={busy || isExporting || isImporting}
              loading={isExporting}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              data-testid="material-secondary-calibration-btn"
              label={t("mat_secondary_cal_btn")}
              variant="secondary"
              size="sm"
              onClick={() => handleOpenSecondaryCalibrationDialog(item)}
              disabled={busy}
            />
            <Button label={t("mat_gradient_library_reverify_btn")} variant="secondary" size="sm" onClick={() => handleStartVerification(item)} disabled={busy} />
            <Button label={t("mat_gradient_library_show_history_btn")} variant="secondary" size="sm" onClick={() => handleOpenHistoryDialog(item)} disabled={busy} className="col-span-2" />
          </div>
        </div>

        {!item.virtual_material && (
          <MaterialTdFitCompareCard
            directoryName={item.directory_name}
            defaultHex={rgb ? toHex(rgb) : undefined}
            layerHeightMm={item.layer_height_mm}
            compact
          />
        )}

        <section
          data-testid="material-versions-section"
          className="grid gap-2.5 rounded-xl bg-[var(--md-surface-container)] p-3"
        >
          <h4 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--md-on-surface-variant)]">
            {t("mat_versions_section_title")}
          </h4>
          {versionsLoading ? (
            <p className="text-xs text-[var(--md-on-surface-variant)]">{t("mat_versions_loading")}</p>
          ) : versionsUnavailable || sortedVersions.length === 0 ? (
            <p className="text-xs text-[var(--md-on-surface-variant)]">{t("mat_versions_unavailable")}</p>
          ) : (
            <ul className="grid gap-2">
              {sortedVersions.map((ver) => {
                const sec = ver.secondary_calibration;
                const isActivating = pendingActivateVersionId === ver.version_id;
                const sourceLabel = sec?.source_type === "instrument"
                  ? t("mat_secondary_cal_source_instrument")
                  : sec?.source_type === "vendor"
                    ? t("mat_secondary_cal_source_vendor")
                    : sec?.source_type;
                return (
                  <li
                    key={ver.version_id}
                    data-testid={`material-version-row-${ver.version_id}`}
                    className="grid gap-1.5 rounded-lg bg-[var(--md-surface-container-low)] p-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-mono font-semibold text-[var(--md-on-surface)]">
                        {`v${ver.version_number} (${ver.version_id})`}
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="rounded-full bg-[var(--md-surface-container-high)] px-2 py-0.5 text-[10px] font-medium text-[var(--md-on-surface)]">
                          {ver.has_secondary_calibration ? t("mat_versions_secondary_badge") : t("mat_versions_stage_a_badge")}
                        </span>
                        {ver.is_active && (
                          <span
                            data-testid={`material-version-active-${ver.version_id}`}
                            className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                          >
                            {t("mat_versions_active_badge")}
                          </span>
                        )}
                      </div>
                    </div>
                    {sec && (
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--md-on-surface-variant)]">
                        {typeof sec.td_mm === "number" && <span>{`TD: ${sec.td_mm.toFixed(2)} mm`}</span>}
                        {sec.calibrated_hex && <span>{`sRGB: ${sec.calibrated_hex}`}</span>}
                        {sourceLabel && <span>{sourceLabel}</span>}
                        {sec.adapter_id && <span>{`${sec.adapter_id}${sec.adapter_version ? `@${sec.adapter_version}` : ""}`}</span>}
                      </div>
                    )}
                    {!ver.is_active && (
                      <div className="pt-1">
                        <Button
                          data-testid={`material-version-activate-${ver.version_id}`}
                          label={t("mat_versions_activate_btn")}
                          variant="secondary"
                          size="sm"
                          disabled={busy || Boolean(pendingActivateVersionId)}
                          loading={isActivating}
                          onClick={() => void handleActivateVersion(item.directory_name, ver.version_id)}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="grid gap-3 border-t border-[var(--md-outline-variant)] pt-4">
          <h4 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--md-on-surface-variant)]">
            {t("mat_library_section_metadata")}
          </h4>
          <div data-testid="material-library-item-usage" className="grid gap-2">
            <LibraryFields rows={[{ label: t("mat_gradient_library_usage_count_label"), value: Number(item.usage_total ?? 0) }]} />
            {item.usage_by_color_mode && <ul className="grid gap-1 text-xs text-[var(--md-on-surface-variant)]">{Object.entries(item.usage_by_color_mode).sort((left, right) => right[1] - left[1]).map(([mode, count]) => <li key={mode} className="flex justify-between gap-2"><span>{mode}</span><span>{count}</span></li>)}</ul>}
            {item.usage_last_used_at && <p className="text-xs text-[var(--md-on-surface-variant)]">{tRuntime("mat_gradient_library_usage_last_used", { when: formatCreatedAt(item.usage_last_used_at) })}</p>}
          </div>
          <LibraryFields rows={[
            { label: t("mat_gradient_library_created_at_label"), value: formatCreatedAt(item.created_at) },
            { label: t("mat_gradient_library_updated_at_label"), value: formatCreatedAt(item.updated_at) },
            { label: t("mat_gradient_library_directory_label"), value: item.directory_name, multiline: true },
            ...(item.notes ? [{ label: t("mat_gradient_library_notes_label"), value: item.notes, multiline: true }] : []),
          ]} />
        </div>

        <div className="border-t border-[var(--md-outline-variant)] pt-3">
          <Button label={t("mat_gradient_library_delete_btn")} variant="secondary" tone="danger" onClick={() => void handleDeleteMaterial(item)} disabled={busy} loading={pendingDeleteDirectoryName === item.directory_name} className="w-full" />
        </div>
      </motion.div>
    );
  };

  const selectedMaterialsList = useMemo(
    () => materials.filter((item) => selectedDirectoryNames.includes(item.directory_name)),
    [materials, selectedDirectoryNames],
  );

  const renderRightInspector = () => {
    if (detailMaterial) {
      return (
        <section
          key={detailMaterial.directory_name}
          aria-label={t("mat_gradient_library_details")}
          data-testid="material-library-details"
          className="md3-reveal relative min-w-0 p-5"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              closeDetails();
            }
          }}
        >
          <div className="absolute right-4 top-4 z-10">
            <CloseButton ref={detailCloseRef} label={t("mat_gradient_library_history_close_btn")} onClick={closeDetails} />
          </div>
          {renderMaterialDetails(detailMaterial)}
        </section>
      );
    }

    if (selectionMode) {
      return (
        <motion.section
          key="bulk-inspector"
          initial={{ opacity: 0, x: 10 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.2, ease: MD3_EMPHASIZED }}
          data-testid="material-library-bulk-inspector"
          className="flex h-full flex-col gap-4 p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-[var(--md-on-surface)]">
                {t("mat_library_bulk_inspector_title")}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--md-on-surface-variant)]">
                {tRuntime("mat_gradient_library_selection_summary", { selected: selectedCount, total: materials.length })}
              </p>
            </div>
            <Button
              label={t(allSelected ? "mat_gradient_library_clear_selection_btn" : "mat_gradient_library_select_all_btn")}
              variant="secondary"
              size="sm"
              onClick={toggleSelectAll}
              disabled={visibleMaterials.length === 0 || isLoading || isExporting || isImporting}
            />
          </div>

          {selectedMaterialsList.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--md-outline-variant)] px-5 py-10 text-center">
              <p className="text-xs leading-relaxed text-[var(--md-on-surface-variant)]">
                {t("mat_library_bulk_inspector_empty")}
              </p>
            </div>
          ) : (
            <ul className="grid min-h-0 flex-1 content-start gap-2 overflow-y-auto overscroll-y-contain pr-1">
              {selectedMaterialsList.map((item) => {
                const rgb = isRgbTriplet(item.estimated_rgb) ? item.estimated_rgb : null;
                return (
                  <li
                    key={item.directory_name}
                    className="flex items-center justify-between gap-2.5 rounded-xl bg-[var(--md-surface-container)] px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="h-6 w-6 shrink-0 rounded-md ring-1 ring-inset ring-black/10 dark:ring-white/15"
                        style={{ backgroundColor: rgb ? toRgbCss(rgb) : "#888888" }}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[var(--md-on-surface)]">{item.material_name}</div>
                        <div className="truncate text-[11px] text-[var(--md-on-surface-variant)]">
                          {getMaterialBrand(item) ?? t("mat_gradient_library_brand_unassigned")}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={t("mat_library_remove_from_selection")}
                      onClick={() => toggleMaterialSelection(item.directory_name)}
                      className="shrink-0 rounded-md px-1.5 py-1 text-xs text-[var(--md-on-surface-variant)] transition-colors hover:bg-[var(--md-surface-container-high)] hover:text-[var(--md-on-surface)]"
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="mt-auto grid gap-2 border-t border-[var(--md-outline-variant)] pt-4">
            <Button
              label={t("mat_gradient_library_export_btn")}
              variant="primary"
              onClick={() => void handleExportSelected()}
              disabled={selectedCount === 0 || isLoading || isImporting || pendingDeleteDirectoryName !== null}
              loading={isExporting}
              className="w-full"
            />
          </div>
        </motion.section>
      );
    }

    return (
      <motion.div
        key="empty-inspector"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.18, ease: MD3_EMPHASIZED }}
        data-testid="material-library-empty-inspector"
        className="flex h-full flex-col items-center justify-center px-6 py-12 text-center"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)]">
          <svg aria-hidden="true" className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="12" r="3" />
            <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
          </svg>
        </div>
        <h3 className="mt-4 text-sm font-semibold text-[var(--md-on-surface)]">
          {t("mat_library_empty_inspector_title")}
        </h3>
        <p className="mt-1.5 max-w-[18rem] text-xs leading-relaxed text-[var(--md-on-surface-variant)]">
          {t("mat_library_empty_inspector_desc")}
        </p>
      </motion.div>
    );
  };

  return (
    <motion.aside
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: MD3_EMPHASIZED }}
      data-testid="material-library-panel"
      className="material-library-workspace flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      <input
        ref={importInputRef}
        type="file"
        accept=".zip,application/zip"
        multiple
        className="hidden"
        data-testid="material-library-import-input"
        onChange={(event) => void handleImportArchives(event)}
      />

      <div
        data-testid="material-library-toolbar"
        style={{ borderBottomColor: listScrolled ? "var(--surface-divider)" : "var(--md-outline-variant)" }}
        className="z-10 flex shrink-0 flex-col gap-3 border-b bg-[var(--md-surface)] px-4 py-3 transition-colors duration-200 sm:px-5 xl:flex-row xl:items-center xl:justify-between"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <button
            type="button"
            data-testid="material-library-filter-toggle"
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen((prev) => !prev)}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
              filterOpen || activeFilterCount > 0
                ? "border-[var(--md-primary)]/40 bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                : "border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)]"
            }`}
          >
            <svg aria-hidden="true" className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 5h18l-7 8v5l-4 2v-7L3 5z" />
            </svg>
            <span>{t("library_filter_toggle")}</span>
            {activeFilterCount > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--md-primary)] px-1 text-[10px] font-semibold tabular-nums text-[var(--md-on-primary)]">
                {activeFilterCount}
              </span>
            )}
          </button>
          <div className="relative min-w-48 flex-1 xl:max-w-sm">
            <svg aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--md-on-surface-variant)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></svg>
            <input
              type="search"
              aria-label={t("mat_gradient_library_search")}
              placeholder={t("mat_gradient_library_search")}
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setSearchCollapsedBrands([]);
                if (listScrollRef.current) listScrollRef.current.scrollTop = 0;
                setListScrolled(false);
              }}
              className="w-full rounded-xl border border-transparent bg-[var(--md-surface-container-low)] py-2 pl-9 pr-8 text-sm text-[var(--md-on-surface)] placeholder:text-[var(--md-on-surface-variant)] transition-colors focus:border-[var(--md-primary)] focus:bg-[var(--md-surface-container-lowest)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={t("mat_library_clear_search")}
                onClick={() => {
                  setSearchQuery("");
                  setSearchCollapsedBrands([]);
                }}
                className="absolute right-2.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-xs text-[var(--md-on-surface-variant)] transition-colors hover:bg-[var(--md-surface-container-high)] hover:text-[var(--md-on-surface)]"
              >
                ×
              </button>
            )}
          </div>
          <p aria-live="polite" className="shrink-0 rounded-full bg-[var(--md-surface-container-low)] px-3 py-1 text-xs text-[var(--md-on-surface-variant)]">
            {selectionMode ? tRuntime("mat_gradient_library_selection_summary", { selected: selectedCount, total: materials.length }) : tRuntime("mat_gradient_library_inventory_summary", { count: visibleMaterials.length, brands: visibleGroups.length })}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            label={t(hasExpandedBrand ? "mat_gradient_library_collapse_all" : "mat_gradient_library_expand_all")}
            variant="ghost"
            size="sm"
            onClick={() => {
              const keys = visibleGroups.map(({ brand }) => getMaterialBrandGroupKey(brand));
              if (hasActiveFilterOrSearch) setSearchCollapsedBrands(hasExpandedBrand ? keys : []);
              else setExpandedBrandGroupKeys(hasExpandedBrand ? [] : keys);
            }}
            disabled={visibleGroups.length === 0}
          />
          <Button
            label={t(selectionMode ? "mat_gradient_library_selection_done" : "mat_gradient_library_selection_start")}
            variant={selectionMode ? "primary" : "secondary"}
            size="sm"
            onClick={() => { setSelectionMode(!selectionMode); setSelectedDirectoryNames([]); setDetailDirectory(null); }}
          />
          <Button
            label={t("mat_gradient_library_import_btn")}
            title={t("mat_gradient_library_import_hint")}
            variant="secondary"
            size="sm"
            onClick={handleImportClick}
            disabled={isLoading || isExporting || pendingDeleteDirectoryName !== null}
            loading={isImporting}
          />
          {!selectionMode && (
            <Button
              label={t("mat_gradient_library_export_btn")}
              variant="secondary"
              size="sm"
              onClick={() => void handleExportSelected()}
              disabled={visibleMaterials.length === 0 || isLoading || isImporting || pendingDeleteDirectoryName !== null}
              loading={isExporting}
            />
          )}
          <Button
            label={t("mat_gradient_library_refresh_btn")}
            variant="ghost"
            size="sm"
            onClick={() => void refreshMaterials()}
            disabled={isLoading || isImporting || isExporting}
            loading={isLoading}
          />
        </div>
      </div>

      {editingMaterial ? (
        <MaterialLibraryEditDialog
          item={editingMaterial}
          pending={pendingUpdateDirectoryName === editingMaterial.directory_name}
          onCancel={handleCloseEditDialog}
          onSave={handleSaveEditDialog}
        />
      ) : null}

      {secondaryCalMaterial ? (
        <MaterialSecondaryCalibrationDialog
          item={secondaryCalMaterial}
          pending={pendingSecondaryCalDirectory === secondaryCalMaterial.directory_name}
          onCancel={handleCloseSecondaryCalibrationDialog}
          onSave={handleSaveSecondaryCalibration}
        />
      ) : null}

      {historyMaterial ? (
        <div
          data-testid="material-library-history-dialog-overlay"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "var(--surface-scrim)" }}
          onClick={handleCloseHistoryDialog}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label={t("mat_gradient_library_history_title")}
            data-testid="material-library-history-dialog"
            className="relative flex max-h-[85vh] w-full max-w-5xl flex-col gap-4 overflow-hidden rounded-[28px] border p-4 shadow-2xl sm:p-5"
            style={{
              borderColor: "var(--surface-outline)",
              background: "var(--surface-panel-strong)",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
                  {t("mat_gradient_library_history_title")}
                </h3>
                <p className="mt-1 truncate text-sm text-slate-500 dark:text-slate-400">
                  {historyMaterial.material_name}
                </p>
              </div>
              <CloseButton label={t("mat_gradient_library_history_close_btn")} onClick={handleCloseHistoryDialog} />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className={`${mutedSectionCardClass} px-4 py-3`}>
                <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                  {t("mat_gradient_library_directory_label")}
                </dt>
                <dd className="mt-1 break-all text-sm font-semibold text-slate-900 dark:text-slate-50">
                  {historyMaterial.directory_name}
                </dd>
              </div>
              <div className={`${mutedSectionCardClass} px-4 py-3`}>
                <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                  {t("mat_gradient_library_verification_count_label")}
                </dt>
                <dd className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
                  {Math.max(
                    historyMaterial.verification_history?.length ?? 0,
                    Number(historyMaterial.verification_count ?? 0),
                    0,
                  )}
                </dd>
              </div>
            </div>

            <div className="overflow-y-auto overscroll-y-contain pr-1">
              {(historyMaterial.verification_history?.length ?? 0) === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {t("mat_gradient_library_history_empty")}
                </p>
              ) : (
                <div className="grid gap-3">
                  {[...(historyMaterial.verification_history ?? [])]
                    .sort((left, right) => right.verification_index - left.verification_index)
                    .map((historyItem) => {
                      const historyRgb = isRgbTriplet(historyItem.estimated_rgb)
                        ? historyItem.estimated_rgb
                        : null;
                      const historyHex = historyRgb ? toHex(historyRgb) : "-";
                      return (
                        <article
                          key={`${historyMaterial.directory_name}-history-${historyItem.verification_index}`}
                          data-testid="material-library-history-item"
                          className={`${mutedSectionCardClass} p-4`}
                        >
                          <div className="flex items-start gap-4">
                            <div
                              className="h-12 w-12 shrink-0 rounded-2xl border border-slate-200/80 dark:border-slate-700/80"
                              style={historyRgb ? { backgroundColor: toRgbCss(historyRgb) } : undefined}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <h5 className="text-sm font-semibold text-slate-900 dark:text-slate-50">
                                  {tRuntime("mat_gradient_library_history_run_label", {
                                    index: historyItem.verification_index,
                                  })}
                                </h5>
                                <span className="text-xs text-slate-500 dark:text-slate-400">
                                  {formatCreatedAt(historyItem.captured_at)}
                                </span>
                              </div>
                              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                                {historyHex}
                              </p>
                            </div>
                          </div>

                          <dl className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                            <div className={`${mutedSectionCardClass} px-3 py-3`}>
                              <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                                {t("mat_gradient_library_history_time_label")}
                              </dt>
                              <dd className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
                                {formatCreatedAt(historyItem.captured_at)}
                              </dd>
                            </div>
                            <div className={`${mutedSectionCardClass} px-3 py-3`}>
                              <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                                {t("mat_gradient_library_fit_error_label")}
                              </dt>
                              <dd className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
                                {formatNumericValue(historyItem.mean_delta_e, 2)}
                              </dd>
                            </div>
                            <div className={`${mutedSectionCardClass} px-3 py-3`}>
                              <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                                {t("mat_gradient_library_history_rmse_label")}
                              </dt>
                              <dd className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
                                {formatNumericValue(historyItem.rmse_linear, 4)}
                              </dd>
                            </div>
                            <div className={`${mutedSectionCardClass} px-3 py-3`}>
                              <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                                {t("mat_gradient_library_history_color_label")}
                              </dt>
                              <dd className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
                                {historyRgb ? historyRgb.join(", ") : "-"}
                              </dd>
                            </div>
                            <div className={`${mutedSectionCardClass} px-3 py-3 sm:col-span-2 xl:col-span-2`}>
                              <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                                {t("mat_gradient_library_history_orientation_label")}
                              </dt>
                              <dd className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
                                {tRuntime("mat_gradient_library_history_orientation_value", {
                                  white: historyItem.white_detected_orientation || "-",
                                  black: historyItem.black_detected_orientation || "-",
                                })}
                              </dd>
                            </div>
                          </dl>

                          <dl className="mt-3 grid gap-3">
                            <div className={`${mutedSectionCardClass} px-3 py-3`}>
                              <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                                {t("mat_gradient_library_history_e_label")}
                              </dt>
                              <dd className="mt-1 break-all text-sm font-semibold text-slate-900 dark:text-slate-50">
                                {formatNumericVector(historyItem.e_values)}
                              </dd>
                            </div>
                            <div className={`${mutedSectionCardClass} px-3 py-3`}>
                              <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                                {t("mat_gradient_library_history_k_label")}
                              </dt>
                              <dd className="mt-1 break-all text-sm font-semibold text-slate-900 dark:text-slate-50">
                                {formatNumericVector(historyItem.k_values)}
                              </dd>
                            </div>
                            <div className="grid gap-3 sm:grid-cols-2">
                              <div className={`${mutedSectionCardClass} px-3 py-3`}>
                                <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                                  {t("mat_gradient_library_history_white_c0_label")}
                                </dt>
                                <dd className="mt-1 break-all text-sm font-semibold text-slate-900 dark:text-slate-50">
                                  {formatNumericVector(historyItem.white_c0_values)}
                                </dd>
                              </div>
                              <div className={`${mutedSectionCardClass} px-3 py-3`}>
                                <dt className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
                                  {t("mat_gradient_library_history_black_c0_label")}
                                </dt>
                                <dd className="mt-1 break-all text-sm font-semibold text-slate-900 dark:text-slate-50">
                                  {formatNumericVector(historyItem.black_c0_values)}
                                </dd>
                              </div>
                            </div>
                          </dl>
                        </article>
                      );
                    })}
                </div>
              )}
            </div>
          </section>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <LibraryFilterSidebar
          open={filterOpen}
          sections={filterSections}
          activeCount={activeFilterCount}
          onReset={resetAllFilters}
          onClose={() => setFilterOpen(false)}
          testId="material-library-filter-sidebar"
        />
        <div
          ref={listScrollRef}
          data-testid="material-library-scroll-content"
          onScroll={(event) => setListScrolled(event.currentTarget.scrollTop > 1)}
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-y-contain px-4 py-4 sm:px-5"
        >
          {error ? (
            <StatusBanner data-testid="material-library-error" tone="error">
              {error}
            </StatusBanner>
          ) : null}

          {success ? (
            <StatusBanner data-testid="material-library-success" tone="success">
              {success}
            </StatusBanner>
          ) : null}

          {isLoading ? (
            <section className={`${resolveSectionCardClass(workspace.mode)} flex min-h-48 items-center justify-center`}>
              <p className="text-sm text-[var(--md-on-surface-variant)]">{t("mat_gradient_library_loading")}</p>
            </section>
          ) : materials.length === 0 ? (
            <section className={`${resolveSectionCardClass(workspace.mode)} flex min-h-48 items-center justify-center`}>
              <p className="max-w-lg text-center text-sm text-[var(--md-on-surface-variant)]">{t("mat_gradient_library_empty")}</p>
            </section>
          ) : visibleGroups.length === 0 ? (
            <p role="status" className="py-12 text-center text-sm text-[var(--md-on-surface-variant)]">{t("mat_gradient_library_search_empty")}</p>
          ) : (
            <DndContext
              sensors={brandSensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis]}
              onDragStart={({ active }) => setDraggedBrand(String(active.id))}
              onDragCancel={() => setDraggedBrand(null)}
              onDragEnd={({ active, over }) => {
                if (over) moveBrand(String(active.id), String(over.id));
                setDraggedBrand(null);
              }}
            >
              <SortableContext items={visibleGroups.map(({ brand }) => getMaterialBrandGroupKey(brand))} strategy={verticalListSortingStrategy}>
                <div className="grid min-w-0 gap-5">
                  {visibleGroups.map(({ brand, items }) => {
                    const groupKey = getMaterialBrandGroupKey(brand);
                    const groupLabel = brand ?? t("mat_gradient_library_brand_unassigned");
                    const isCollapsed = !groupIsExpanded(groupKey);
                    const isPinned = pinnedBrandGroupKeys.includes(groupKey);
                    return (
                      <SortableMaterialBrand
                        key={groupKey}
                        groupKey={groupKey}
                        brand={brand}
                        label={groupLabel}
                        count={items.length}
                        collapsed={isCollapsed}
                        pinned={isPinned}
                        onToggle={() => toggleBrandGroupCollapsed(groupKey)}
                        onPin={() => {
                          setPinnedBrandGroupKeys((previous) => isPinned ? previous.filter((key) => key !== groupKey) : [...previous, groupKey]);
                          if (!isPinned) setExpandedBrandGroupKeys((previous) => [...new Set([...previous, groupKey])]);
                        }}
                        onMove={(direction) => {
                          const index = groupedMaterials.findIndex(({ brand }) => getMaterialBrandGroupKey(brand) === groupKey);
                          const target = groupedMaterials[index + direction];
                          if (target) moveBrand(groupKey, getMaterialBrandGroupKey(target.brand));
                        }}
                      >
                        {isCollapsed ? null : (
                          <motion.div
                            initial={{ opacity: 0, y: -6 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.2, ease: MD3_EMPHASIZED }}
                            className="grid auto-rows-fr items-stretch gap-3.5 [grid-template-columns:repeat(auto-fill,min(100%,15rem))]"
                          >
                            {items.map((item) => {
                              const rgb = isRgbTriplet(item.estimated_rgb) ? item.estimated_rgb : null;
                              const selected = selectedDirectoryNames.includes(item.directory_name);
                              const inspected = !selectionMode && detailDirectory === item.directory_name;
                              return (
                                <button
                                  type="button"
                                  key={item.directory_name}
                                  data-testid="material-library-item"
                                  aria-pressed={selectionMode ? selected : undefined}
                                  aria-expanded={!selectionMode ? inspected : undefined}
                                  onClick={(event) => {
                                    if (selectionMode) {
                                      toggleMaterialSelection(item.directory_name);
                                    } else {
                                      detailTriggerRef.current = event.currentTarget;
                                      setDetailDirectory(item.directory_name);
                                    }
                                  }}
                                  className={`${cardPadClass} material-library-card relative flex min-w-0 items-center gap-3.5 overflow-hidden text-left transition-colors duration-150`}
                                >
                                  {(inspected || (selectionMode && selected)) && (
                                    <motion.span
                                      aria-hidden="true"
                                      initial={{ scaleY: 0.3, opacity: 0 }}
                                      animate={{ scaleY: 1, opacity: 1 }}
                                      transition={{ duration: 0.16, ease: MD3_EMPHASIZED }}
                                      className="absolute bottom-2.5 left-0 top-2.5 w-[3px] rounded-r-full bg-[var(--md-primary)]"
                                    />
                                  )}
                                  {selectionMode && (
                                    <motion.span
                                      aria-hidden="true"
                                      initial={{ scale: 0.8, opacity: 0 }}
                                      animate={{ scale: 1, opacity: 1 }}
                                      transition={{ duration: 0.14, ease: MD3_EMPHASIZED }}
                                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs transition-colors ${selected ? "border-[var(--md-primary)] bg-[var(--md-primary)] text-[var(--md-on-primary)]" : "border-[var(--md-outline)] bg-transparent"}`}
                                    >
                                      {selected && <CheckIcon className="h-3.5 w-3.5" />}
                                    </motion.span>
                                  )}
                                  <CalibrationThumbnail
                                    kind="materials"
                                    rgb={rgb}
                                    name={item.material_name}
                                    size="md"
                                    resourceKey={item.directory_name}
                                  />
                                  <span className="min-w-0 flex-1">
                                    <span className="material-library-card-name block break-words text-sm font-semibold">{item.material_name}</span>
                                    <span className="material-library-card-meta mt-1.5 block text-xs">
                                      {item.virtual_material ? t("material_virtual_label") : item.material_type?.trim() || t("mat_gradient_library_type_missing")}
                                    </span>
                                    <span data-testid="material-library-card-fit-error" className="material-library-card-meta mt-1 block text-xs tabular-nums">{t("mat_gradient_library_fit_error_label")} {formatNumericValue(item.mean_delta_e, 2)}</span>
                                    {(materialDuplicateCounts.get(getMaterialIdentityKey(item)) ?? 0) > 1 && <span data-testid="material-library-duplicate-badge" className="material-library-card-meta mt-1 block text-[11px] tabular-nums">{formatCreatedAt(item.updated_at || item.created_at)}</span>}
                                  </span>
                                </button>
                              );
                            })}
                          </motion.div>
                        )}
                      </SortableMaterialBrand>
                    );
                  })}
                </div>
              </SortableContext>
              {createPortal(
                <DragOverlay dropAnimation={null}>
                  {draggedBrand !== null && (() => {
                    const group = visibleGroups.find(({ brand }) => getMaterialBrandGroupKey(brand) === draggedBrand);
                    return group ? <div className="rounded-xl bg-[var(--md-surface-container)] shadow-lg ring-1 ring-[var(--md-outline-variant)]" aria-hidden="true">
                      <MaterialBrandHeader label={group.brand ?? t("mat_gradient_library_brand_unassigned")} count={group.items.length} collapsed={!groupIsExpanded(draggedBrand)} pinned={pinnedBrandGroupKeys.includes(draggedBrand)} />
                    </div> : null;
                  })()}
                </DragOverlay>, document.body,
              )}
            </DndContext>
          )}
        </div>

        <aside
          data-testid="material-library-right-pane"
          className={`${detailMaterial || selectionMode ? "flex max-h-[46vh] border-t" : "hidden"} min-h-0 shrink-0 flex-col overflow-y-auto overscroll-y-contain border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] lg:flex lg:max-h-none lg:w-[clamp(20rem,30vw,34rem)] lg:border-l lg:border-t-0`}
        >
          {renderRightInspector()}
        </aside>
      </div>
    </motion.aside>
  );
}

interface MaterialLibraryEditDialogProps {
  item: SavedMaterialLibraryItem;
  pending: boolean;
  onCancel: () => void;
  onSave: (values: {
    materialName: string;
    brand: string | null;
    materialType?: string | null;
    estimatedRgb: [number, number, number];
    notes?: string;
  }) => void;
}

function MaterialLibraryEditDialog({
  item,
  pending,
  onCancel,
  onSave,
}: MaterialLibraryEditDialogProps) {
  const { t } = useI18n();

  const initialColor = useMemo<[number, number, number]>(() => {
    if (!isRgbTriplet(item.estimated_rgb)) {
      return DEFAULT_EDIT_COLOR;
    }
    return [
      clampChannel(item.estimated_rgb[0]),
      clampChannel(item.estimated_rgb[1]),
      clampChannel(item.estimated_rgb[2]),
    ];
  }, [item.estimated_rgb]);

  const [materialName, setMaterialName] = useState(item.material_name);
  const [brand, setBrand] = useState(item.brand?.trim() || "");
  const [materialType, setMaterialType] = useState(item.material_type?.trim() || "");
  const [color, setColor] = useState<[number, number, number]>(initialColor);
  const [colorHex, setColorHex] = useState<string>(toHex(initialColor));
  const [colorHexError, setColorHexError] = useState<string | null>(null);
  const [notes, setNotes] = useState(item.notes?.trim() || "");

  const handleColorPickerChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const parsed = parseHexColor(event.target.value);
    if (!parsed) {
      return;
    }
    setColor(parsed);
    setColorHex(toHex(parsed));
    setColorHexError(null);
  }, []);

  const handleColorHexChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const raw = event.target.value;
      setColorHex(raw);
      const parsed = parseHexColor(raw);
      if (parsed) {
        setColor(parsed);
        setColorHexError(null);
      } else if (raw.trim() === "") {
        setColorHexError(null);
      } else {
        setColorHexError(t("mat_gradient_library_edit_color_invalid_hex"));
      }
    },
    [t],
  );

  const handleSave = useCallback(() => {
    const trimmedName = materialName.trim();
    if (!trimmedName || colorHexError) {
      return;
    }
    const basePayload = {
      materialName: trimmedName,
      brand: brand.trim() || null,
      materialType: materialType.trim() || null,
      estimatedRgb: [clampChannel(color[0]), clampChannel(color[1]), clampChannel(color[2])] as [number, number, number],
    };
    const trimmedNotes = notes.trim();
    const prevNotes = item.notes?.trim() || "";
    onSave(
      trimmedNotes !== prevNotes
        ? { ...basePayload, notes: trimmedNotes }
        : basePayload,
    );
  }, [brand, color, colorHexError, item.notes, materialName, materialType, notes, onSave]);

  return (
    <div
      data-testid="material-library-edit-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--surface-scrim)" }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t("mat_gradient_library_edit_title")}
        className="relative flex max-h-[90vh] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-[28px] border p-4 shadow-2xl sm:p-5"
        style={{
          borderColor: "var(--surface-outline)",
          background: "var(--surface-panel-strong)",
        }}
      >
        <div>
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
              {t("mat_gradient_library_edit_title")}
            </h3>
            <CloseButton label={t("common_close")} onClick={onCancel} disabled={pending} />
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {tRuntime("mat_gradient_library_edit_desc", {
              directoryName: item.directory_name,
            })}
          </p>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            {t("mat_gradient_material_name_label")}
          </span>
          <input
            data-testid="material-library-edit-name-input"
            value={materialName}
            onChange={(event) => setMaterialName(event.target.value)}
            placeholder={t("mat_gradient_material_name_placeholder")}
            className={textInputClass}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            {t("mat_gradient_brand_label")}
          </span>
          <input
            data-testid="material-library-edit-brand-input"
            value={brand}
            onChange={(event) => setBrand(event.target.value)}
            placeholder={t("mat_gradient_brand_placeholder")}
            className={textInputClass}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            {t("material_virtual_type_label")}
          </span>
          <input
            data-testid="material-library-edit-type-input"
            list="material-library-edit-type-options"
            value={materialType}
            onChange={(event) => setMaterialType(event.target.value)}
            placeholder="PLA / PLA Basic / PETG / ABS"
            className={textInputClass}
          />
          <datalist id="material-library-edit-type-options">
            <option value="PLA" />
            <option value="PLA Basic" />
            <option value="PLA Matte" />
            <option value="PETG" />
            <option value="ABS" />
            <option value="TPU" />
          </datalist>
        </label>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            {t("mat_gradient_library_edit_color_label")}
          </span>
          <div className="flex items-center gap-3">
            <input
              type="color"
              data-testid="material-library-edit-color-picker"
              value={toHex(color)}
              onChange={handleColorPickerChange}
              aria-label={t("mat_gradient_library_edit_color_label")}
              className={colorPickerInputClass}
            />
            <input
              type="text"
              data-testid="material-library-edit-color-hex-input"
              value={colorHex}
              onChange={handleColorHexChange}
              placeholder={t("mat_gradient_library_edit_color_hex_placeholder")}
              className={textInputClass}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            <div
              data-testid="material-library-edit-color-swatch"
              aria-hidden="true"
              className="h-10 w-10 shrink-0 rounded-2xl border border-slate-200/80 dark:border-slate-700/80"
              style={{ backgroundColor: toRgbCss(color) }}
            />
          </div>
          {colorHexError ? (
            <p
              data-testid="material-library-edit-color-hex-error"
              className="text-xs font-medium text-rose-600 dark:text-rose-400"
            >
              {colorHexError}
            </p>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t("mat_gradient_library_edit_color_hint")}
            </p>
          )}
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            {t("mat_gradient_library_notes_label")}
          </span>
          <input
            data-testid="material-library-edit-notes-input"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder={t("mat_gradient_library_notes_placeholder")}
            className={textInputClass}
          />
        </label>

        <div className={`${mutedSectionCardClass} px-4 py-3`}>
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
            {t("mat_gradient_library_directory_label")}
          </p>
          <p className="mt-1 break-all text-sm font-semibold text-slate-900 dark:text-slate-50">
            {item.directory_name}
          </p>
        </div>

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button
            label={t("mat_gradient_library_edit_cancel_btn")}
            variant="secondary"
            onClick={onCancel}
            disabled={pending}
            className="w-full sm:w-auto"
          />
          <Button
            label={t("mat_gradient_library_edit_save_btn")}
            onClick={handleSave}
            disabled={!materialName.trim() || Boolean(colorHexError)}
            loading={pending}
            className="w-full sm:w-auto"
            variant="primary"
          />
        </div>
      </section>
    </div>
  );
}

interface MaterialSecondaryCalibrationDialogProps {
  item: SavedMaterialLibraryItem;
  pending: boolean;
  onCancel: () => void;
  onSave: (payload: MaterialSecondaryCalibrationRequest) => void;
}

function MaterialSecondaryCalibrationDialog({
  item,
  pending,
  onCancel,
  onSave,
}: MaterialSecondaryCalibrationDialogProps) {
  const { t } = useI18n();
  const initialColor = useMemo<[number, number, number]>(() => {
    const secColor = item.secondary_calibration_summary?.calibrated_srgb;
    if (isRgbTriplet(secColor)) {
      return [clampChannel(secColor[0]), clampChannel(secColor[1]), clampChannel(secColor[2])];
    }
    if (isRgbTriplet(item.estimated_rgb)) {
      return [
        clampChannel(item.estimated_rgb[0]),
        clampChannel(item.estimated_rgb[1]),
        clampChannel(item.estimated_rgb[2]),
      ];
    }
    return DEFAULT_EDIT_COLOR;
  }, [item.estimated_rgb, item.secondary_calibration_summary?.calibrated_srgb]);

  const [color, setColor] = useState<[number, number, number]>(initialColor);
  const [colorHex, setColorHex] = useState<string>(toHex(initialColor));
  const [colorHexError, setColorHexError] = useState<string | null>(null);
  const [tdInput, setTdInput] = useState<string>(
    typeof item.secondary_calibration_summary?.td_mm === "number"
      && item.secondary_calibration_summary.td_mm > 0
      ? String(item.secondary_calibration_summary.td_mm)
      : "2.0",
  );
  const [sourceType, setSourceType] = useState<"vendor" | "instrument">(
    item.secondary_calibration_summary?.source_type === "instrument" ? "instrument" : "vendor",
  );
  const [vendorName, setVendorName] = useState<string>(
    item.secondary_calibration_summary?.vendor_name ?? item.brand ?? "",
  );
  const [instrument, setInstrument] = useState<string>(
    item.secondary_calibration_summary?.instrument ?? "",
  );
  const [batchCode, setBatchCode] = useState<string>(
    item.secondary_calibration_summary?.batch_code ?? "",
  );
  const [notes, setNotes] = useState<string>(
    item.secondary_calibration_summary?.notes ?? "",
  );
  const [adapterId, setAdapterId] = useState<
    "kubelka_munk_secondary_v2" | "td_srgb_constrained_v1"
  >("kubelka_munk_secondary_v2");
  const [previewResult, setPreviewResult] =
    useState<MaterialSecondaryCalibrationPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewRequestSeqRef = useRef(0);

  const tdNumeric = Number(tdInput);
  const tdValid = tdInput.trim() !== "" && Number.isFinite(tdNumeric) && tdNumeric > 0;
  const tdError = tdValid ? null : t("mat_secondary_cal_td_invalid");

  const invalidatePreview = useCallback(() => {
    previewRequestSeqRef.current += 1;
    setPreviewResult(null);
    setPreviewError(null);
    setPreviewLoading(false);
  }, []);

  const handlePickerChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const parsed = parseHexColor(event.target.value);
      if (!parsed) return;
      setColor(parsed);
      setColorHex(toHex(parsed));
      setColorHexError(null);
      invalidatePreview();
    },
    [invalidatePreview],
  );

  const handleHexChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const raw = event.target.value;
      setColorHex(raw);
      const parsed = parseHexColor(raw);
      if (parsed) {
        setColor(parsed);
        setColorHexError(null);
      } else {
        setColorHexError(t("mat_gradient_library_edit_color_invalid_hex"));
      }
      invalidatePreview();
    },
    [invalidatePreview, t],
  );

  const handlePreview = useCallback(async () => {
    if (!tdValid || Boolean(colorHexError)) {
      return;
    }
    const seq = previewRequestSeqRef.current + 1;
    previewRequestSeqRef.current = seq;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const result = await previewMaterialSecondaryCalibration(item.directory_name, {
        calibrated_srgb: [
          clampChannel(color[0]),
          clampChannel(color[1]),
          clampChannel(color[2]),
        ],
        calibrated_hex: toHex(color),
        td_mm: tdNumeric,
        source_type: sourceType,
        vendor_name: vendorName.trim() || null,
        instrument: instrument.trim() || null,
        batch_code: batchCode.trim() || null,
        notes: notes.trim() || null,
        adapter_id: adapterId,
        max_layers: 10,
      });
      if (previewRequestSeqRef.current !== seq) return;
      setPreviewResult(result);
    } catch (err) {
      if (previewRequestSeqRef.current !== seq) return;
      setPreviewError(formatMaterialLibraryError(err, "mat_secondary_cal_preview_failed", t));
    } finally {
      if (previewRequestSeqRef.current === seq) {
        setPreviewLoading(false);
      }
    }
  }, [
    adapterId,
    batchCode,
    color,
    colorHexError,
    instrument,
    item.directory_name,
    notes,
    sourceType,
    t,
    tdNumeric,
    tdValid,
    vendorName,
  ]);

  const handleSubmit = useCallback(() => {
    if (!tdValid || Boolean(colorHexError)) {
      return;
    }
    const normalizedHex = toHex(color);
    onSave({
      calibrated_srgb: [clampChannel(color[0]), clampChannel(color[1]), clampChannel(color[2])],
      calibrated_hex: normalizedHex,
      td_mm: tdNumeric,
      source_type: sourceType,
      vendor_name: vendorName.trim() || null,
      instrument: instrument.trim() || null,
      batch_code: batchCode.trim() || null,
      notes: notes.trim() || null,
      adapter_id: adapterId,
    });
  }, [
    adapterId,
    batchCode,
    color,
    colorHexError,
    instrument,
    notes,
    onSave,
    sourceType,
    tdNumeric,
    tdValid,
    vendorName,
  ]);

  return (
    <div
      data-testid="material-secondary-calibration-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--surface-scrim)" }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t("mat_secondary_cal_title")}
        className="relative flex max-h-[90vh] w-full max-w-xl flex-col gap-3.5 overflow-y-auto rounded-[28px] border p-4 shadow-2xl sm:p-5"
        style={{
          borderColor: "var(--surface-outline)",
          background: "var(--surface-panel-strong)",
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
              {t("mat_secondary_cal_title")}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {item.material_name} ({item.directory_name})
            </p>
          </div>
          <CloseButton label={t("common_close")} onClick={onCancel} disabled={pending} />
        </div>

        <div
          data-testid="secondary-calibration-disclosure"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
        >
          {t("mat_secondary_cal_disclosure")}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            {t("mat_secondary_cal_color_label")}
          </span>
          <div className="flex items-center gap-3">
            <input
              type="color"
              data-testid="secondary-cal-color-picker"
              value={toHex(color)}
              onChange={handlePickerChange}
              aria-label={t("mat_secondary_cal_color_label")}
              className={colorPickerInputClass}
            />
            <input
              type="text"
              data-testid="secondary-cal-hex-input"
              value={colorHex}
              onChange={handleHexChange}
              placeholder={t("mat_gradient_library_edit_color_hex_placeholder")}
              className={textInputClass}
              spellCheck={false}
            />
            <span
              data-testid="secondary-cal-rgb-readout"
              className="shrink-0 font-mono text-xs text-slate-600 dark:text-slate-300"
            >
              {`rgb(${color[0]}, ${color[1]}, ${color[2]})`}
            </span>
          </div>
          {colorHexError && (
            <p
              data-testid="secondary-cal-hex-error"
              className="text-xs font-medium text-rose-600 dark:text-rose-400"
            >
              {colorHexError}
            </p>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
              {t("mat_secondary_cal_td_label")}
            </span>
            <input
              type="number"
              step="0.1"
              min="0.01"
              data-testid="secondary-cal-td-input"
              value={tdInput}
              onChange={(event) => {
                setTdInput(event.target.value);
                invalidatePreview();
              }}
              placeholder={t("mat_secondary_cal_td_placeholder")}
              className={textInputClass}
            />
            {tdError && (
              <p
                data-testid="secondary-cal-td-error"
                className="text-xs font-medium text-rose-600 dark:text-rose-400"
              >
                {tdError}
              </p>
            )}
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
              {t("mat_secondary_cal_source_label")}
            </span>
            <select
              data-testid="secondary-cal-source-select"
              value={sourceType}
              onChange={(event) => {
                setSourceType(event.target.value === "instrument" ? "instrument" : "vendor");
                invalidatePreview();
              }}
              className={textInputClass}
            >
              <option value="vendor">{t("mat_secondary_cal_source_vendor")}</option>
              <option value="instrument">{t("mat_secondary_cal_source_instrument")}</option>
            </select>
          </label>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-50">
            {t("mat_secondary_cal_adapter_label")}
          </span>
          <select
            data-testid="secondary-calibration-adapter-select"
            value={adapterId}
            onChange={(event) => {
              setAdapterId(
                event.target.value === "td_srgb_constrained_v1"
                  ? "td_srgb_constrained_v1"
                  : "kubelka_munk_secondary_v2",
              );
              invalidatePreview();
            }}
            className={textInputClass}
          >
            <option value="kubelka_munk_secondary_v2">
              {t("mat_secondary_cal_adapter_km_v2")}
            </option>
            <option value="td_srgb_constrained_v1">
              {t("mat_secondary_cal_adapter_constrained_v1")}
            </option>
          </select>
        </label>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {t("mat_secondary_cal_vendor_label")}
            </span>
            <input
              data-testid="secondary-cal-vendor-input"
              value={vendorName}
              onChange={(event) => setVendorName(event.target.value)}
              className={textInputClass}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {t("mat_secondary_cal_instrument_label")}
            </span>
            <input
              data-testid="secondary-cal-instrument-input"
              value={instrument}
              onChange={(event) => setInstrument(event.target.value)}
              className={textInputClass}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {t("mat_secondary_cal_batch_label")}
            </span>
            <input
              data-testid="secondary-cal-batch-input"
              value={batchCode}
              onChange={(event) => setBatchCode(event.target.value)}
              className={textInputClass}
            />
          </label>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            {t("mat_gradient_library_notes_label")}
          </span>
          <input
            data-testid="secondary-cal-notes-input"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder={t("mat_gradient_library_notes_placeholder")}
            className={textInputClass}
          />
        </label>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <Button
              data-testid="secondary-calibration-preview-btn"
              label={
                previewLoading
                  ? t("mat_secondary_cal_preview_loading")
                  : t("mat_secondary_cal_preview_btn")
              }
              variant="secondary"
              size="sm"
              onClick={() => void handlePreview()}
              disabled={!tdValid || Boolean(colorHexError) || previewLoading || pending}
              loading={previewLoading}
            />
            {previewResult && (
              <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                {t("mat_secondary_cal_preview_mean_de")}:{" "}
                <strong>{previewResult.mean_delta_e00.toFixed(2)}</strong>
                {" · "}
                {t("mat_secondary_cal_preview_max_de")}:{" "}
                <strong>{previewResult.max_delta_e00.toFixed(2)}</strong>
              </span>
            )}
          </div>

          {previewError && (
            <StatusBanner tone="error" role="alert" className="py-1.5 text-xs">
              {previewError}
            </StatusBanner>
          )}

          {previewResult && previewResult.layers.length > 0 && (
            <div
              data-testid="secondary-calibration-preview-strip"
              className="space-y-2 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--md-on-surface-variant)]">
                <span className="font-mono">
                  {previewResult.adapter_id} v{previewResult.adapter_version} ·{" "}
                  {previewResult.layer_height_mm}mm × 1–{previewResult.max_layers}
                </span>
                <span>{t("mat_secondary_cal_preview_legend")}</span>
              </div>

              {[
                {
                  key: "white",
                  label: t("mat_secondary_cal_preview_white_strip"),
                  meanDe: previewResult.white_mean_delta_e00,
                },
                {
                  key: "black",
                  label: t("mat_secondary_cal_preview_black_strip"),
                  meanDe: previewResult.black_mean_delta_e00,
                },
              ].map((strip) => (
                <div key={strip.key} className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-[var(--md-on-surface-variant)]">
                    <span className="font-medium">{strip.label}</span>
                    <span className="font-mono">
                      {t("mat_secondary_cal_preview_mean_de")} {strip.meanDe.toFixed(2)}
                    </span>
                  </div>
                  <div className="overflow-hidden rounded-lg border border-[var(--md-outline-variant)]">
                    <div
                      className="grid"
                      style={{
                        gridTemplateColumns: `repeat(${previewResult.layers.length}, minmax(0, 1fr))`,
                      }}
                    >
                      {previewResult.layers.map((layer) => {
                        const origHex =
                          strip.key === "white"
                            ? layer.original_white_hex
                            : layer.original_black_hex;
                        const adaptedHex =
                          strip.key === "white"
                            ? layer.adapted_white_hex
                            : layer.adapted_black_hex;
                        const deltaE =
                          strip.key === "white"
                            ? layer.white_delta_e00
                            : layer.black_delta_e00;
                        return (
                          <div
                            key={`${strip.key}-orig-${layer.layer}`}
                            className="h-3.5"
                            style={{ backgroundColor: origHex }}
                            title={`L${layer.layer} (${layer.thickness_mm}mm) Original ${origHex} → Calibrated ${adaptedHex} (ΔE00=${deltaE.toFixed(2)})`}
                          />
                        );
                      })}
                    </div>
                    <div
                      className="grid border-t border-black/10"
                      style={{
                        gridTemplateColumns: `repeat(${previewResult.layers.length}, minmax(0, 1fr))`,
                      }}
                    >
                      {previewResult.layers.map((layer) => {
                        const origHex =
                          strip.key === "white"
                            ? layer.original_white_hex
                            : layer.original_black_hex;
                        const adaptedHex =
                          strip.key === "white"
                            ? layer.adapted_white_hex
                            : layer.adapted_black_hex;
                        const deltaE =
                          strip.key === "white"
                            ? layer.white_delta_e00
                            : layer.black_delta_e00;
                        return (
                          <div
                            key={`${strip.key}-cal-${layer.layer}`}
                            className="h-3.5"
                            style={{ backgroundColor: adaptedHex }}
                            title={`L${layer.layer} (${layer.thickness_mm}mm) Original ${origHex} → Calibrated ${adaptedHex} (ΔE00=${deltaE.toFixed(2)})`}
                          />
                        );
                      })}
                    </div>
                    <div
                      className="grid bg-[var(--md-surface-container-lowest)] text-center font-mono text-[9px] text-[var(--md-on-surface-variant)]"
                      style={{
                        gridTemplateColumns: `repeat(${previewResult.layers.length}, minmax(0, 1fr))`,
                      }}
                    >
                      {previewResult.layers.map((layer) => {
                        const deltaE =
                          strip.key === "white"
                            ? layer.white_delta_e00
                            : layer.black_delta_e00;
                        return (
                          <div key={`${strip.key}-de-${layer.layer}`} className="py-0.5">
                            {deltaE.toFixed(1)}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button
            label={t("mat_gradient_library_edit_cancel_btn")}
            variant="secondary"
            onClick={onCancel}
            disabled={pending}
            className="w-full sm:w-auto"
          />
          <Button
            data-testid="secondary-cal-save-btn"
            label={t("mat_secondary_cal_save_btn")}
            variant="primary"
            onClick={handleSubmit}
            disabled={!tdValid || Boolean(colorHexError)}
            loading={pending}
            className="w-full sm:w-auto"
          />
        </div>
      </section>
    </div>
  );
}
