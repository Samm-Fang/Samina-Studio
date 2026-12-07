import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { motion } from "framer-motion";
import { createPortal } from "react-dom";
import { DndContext, DragOverlay, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";

import { apiErrorToVisibleMessage } from "../api/client";
import { fetchLutDetailsCatalog, uploadLocalLut } from "../api/lut";
import type { LutDetailsCatalogGroup, LutDetailsCatalogItem } from "../api/types";
import { useI18n } from "../i18n/context";
import { tRuntime } from "../i18n/runtime";
import { useLutDetailsStore } from "../stores/lutDetailsStore";
import { useWidgetStore } from "../stores/widgetStore";
import Button from "./ui/Button";
import CloseButton from "./ui/CloseButton";
import { LibraryBrandHeader, SortableLibraryBrand } from "./ui/LibraryBrandGroup";
import { LibraryFields, LibraryIdentity } from "./ui/LibraryDetails";
import LibraryFilterSidebar, { type LibraryFilterSection } from "./ui/LibraryFilterSidebar";
import { StatusBanner, cardPadClass } from "./ui/panelPrimitives";

const MD3_EMPHASIZED = [0.2, 0, 0, 1] as const;

function readPreference(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

const flattenCatalog = (groups: LutDetailsCatalogGroup[]): LutDetailsCatalogItem[] =>
  groups.flatMap((group) => group.items ?? []);

const normalizedText = (value: string): string =>
  value.toLowerCase().replace(/[\s\-_&/\\]+/g, "");

const itemMatchesQuery = (item: LutDetailsCatalogItem, query: string): boolean => {
  const terms = query.trim().split(/\s+/).map(normalizedText).filter(Boolean);
  if (terms.length === 0) {
    return true;
  }
  const tokens = [
    item.name,
    item.manufacturer,
    item.material_type,
    item.color_mode,
    item.source_kind,
    item.path,
    ...item.search_tokens,
  ].map(normalizedText);
  return terms.every((term) => tokens.some((token) => token.includes(term)));
};

const groupItems = (
  items: LutDetailsCatalogItem[],
  unknownLabel: string,
): LutDetailsCatalogGroup[] => {
  const groups = new Map<string, LutDetailsCatalogItem[]>();
  for (const item of items) {
    const key = item.manufacturer || unknownLabel;
    const existing = groups.get(key);
    if (existing) {
      existing.push(item);
    } else {
      groups.set(key, [item]);
    }
  }
  return Array.from(groups, ([manufacturer, groupItemsValue]) => ({
    manufacturer,
    items: groupItemsValue,
  })).sort((left, right) => left.manufacturer.localeCompare(right.manufacturer));
};

export default function LutLibraryPanel() {
  const { t } = useI18n();
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const setActiveTab = useWidgetStore((state) => state.setActiveTab);
  const [catalog, setCatalog] = useState<LutDetailsCatalogGroup[]>([]);
  const [query, setQuery] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterBrands, setFilterBrands] = useState<string[]>([]);
  const [filterModes, setFilterModes] = useState<string[]>([]);
  const [filterTypes, setFilterTypes] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const refreshCatalog = useCallback(async () => {
    setError(null);
    try {
      const response = await fetchLutDetailsCatalog();
      setCatalog(response.groups ?? []);
      return response.groups ?? [];
    } catch (err) {
      setCatalog([]);
      setError(apiErrorToVisibleMessage(err, t("lut_library_load_failed")));
      return [];
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refreshCatalog();
  }, [refreshCatalog]);

  const allItems = useMemo(() => flattenCatalog(catalog), [catalog]);
  const activeFilterCount = filterBrands.length + filterModes.length + filterTypes.length;
  const hasActiveFilterOrSearch = Boolean(query.trim()) || activeFilterCount > 0;

  const [expanded, setExpanded] = useState<string[]>(() => readPreference("lut-library-pins"));
  const [pinned, setPinned] = useState<string[]>(() => readPreference("lut-library-pins"));
  const [order, setOrder] = useState<string[]>(() => readPreference("lut-library-order"));
  const [searchCollapsed, setSearchCollapsed] = useState<string[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const toggleFilterValue = useCallback((setter: React.Dispatch<React.SetStateAction<string[]>>, value: string) => {
    setter((prev) => (prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]));
    setSearchCollapsed([]);
  }, []);

  const resetAllFilters = useCallback(() => {
    setFilterBrands([]);
    setFilterModes([]);
    setFilterTypes([]);
    setSearchCollapsed([]);
  }, []);

  const filterSections = useMemo<LibraryFilterSection[]>(() => {
    const unknownLabel = t("lut_library_unknown");
    const brandCounts = new Map<string, number>();
    const modeCounts = new Map<string, number>();
    const typeCounts = new Map<string, number>();

    for (const item of allItems) {
      const brandKey = item.manufacturer || unknownLabel;
      brandCounts.set(brandKey, (brandCounts.get(brandKey) ?? 0) + 1);
      const modeKey = item.color_mode?.trim() || unknownLabel;
      modeCounts.set(modeKey, (modeCounts.get(modeKey) ?? 0) + 1);
      const typeKey = item.material_type?.trim() || unknownLabel;
      typeCounts.set(typeKey, (typeCounts.get(typeKey) ?? 0) + 1);
    }

    const toOptions = (map: Map<string, number>) =>
      Array.from(map.entries())
        .map(([value, count]) => ({ value, label: value, count }))
        .sort((a, b) => a.label.localeCompare(b.label));

    return [
      {
        id: "brand",
        title: t("library_filter_brand"),
        options: toOptions(brandCounts),
        selected: filterBrands,
        onToggle: (value) => toggleFilterValue(setFilterBrands, value),
      },
      {
        id: "color_mode",
        title: t("library_filter_color_mode"),
        options: toOptions(modeCounts),
        selected: filterModes,
        onToggle: (value) => toggleFilterValue(setFilterModes, value),
      },
      {
        id: "material_type",
        title: t("library_filter_material_type"),
        options: toOptions(typeCounts),
        selected: filterTypes,
        onToggle: (value) => toggleFilterValue(setFilterTypes, value),
      },
    ];
  }, [allItems, filterBrands, filterModes, filterTypes, t, toggleFilterValue]);

  const filteredItems = useMemo(() => {
    const unknownLabel = t("lut_library_unknown");
    return allItems.filter((item) => {
      if (!itemMatchesQuery(item, query)) return false;
      if (filterBrands.length > 0 && !filterBrands.includes(item.manufacturer || unknownLabel)) {
        return false;
      }
      if (filterModes.length > 0 && !filterModes.includes(item.color_mode?.trim() || unknownLabel)) {
        return false;
      }
      if (filterTypes.length > 0 && !filterTypes.includes(item.material_type?.trim() || unknownLabel)) {
        return false;
      }
      return true;
    });
  }, [allItems, query, filterBrands, filterModes, filterTypes, t]);

  const groupedItems = useMemo(
    () => groupItems(filteredItems, t("lut_library_unknown")),
    [filteredItems, t],
  );

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    setSuccess(null);
    try {
      await refreshCatalog();
    } finally {
      setIsRefreshing(false);
    }
  }, [refreshCatalog]);

  const handleUpload = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) {
      return;
    }
    setIsUploading(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await uploadLocalLut(file);
      await refreshCatalog();
      setSuccess(response.message || t("lut_library_upload_success"));
    } catch (err) {
      setError(apiErrorToVisibleMessage(err, t("lut_library_upload_failed")));
    } finally {
      setIsUploading(false);
    }
  }, [refreshCatalog, t]);

  const openDetails = useCallback(async (item: LutDetailsCatalogItem) => {
    const store = useLutDetailsStore.getState();
    await store.fetchCatalog();
    useLutDetailsStore.getState().setQuery("");
    useLutDetailsStore.getState().selectManufacturer(item.manufacturer);
    useLutDetailsStore.getState().selectLut(item.name);
    setActiveTab("lut-details");
    void useLutDetailsStore.getState().loadSelectedLut();
  }, [setActiveTab]);

  useEffect(() => {
    try {
      localStorage.setItem("lut-library-pins", JSON.stringify(pinned));
      localStorage.setItem("lut-library-order", JSON.stringify(order));
    } catch { /* Preferences remain usable in this session. */ }
  }, [pinned, order]);

  useEffect(() => {
    if (selectedPath) closeRef.current?.focus({ preventScroll: window.innerWidth >= 1024 });
  }, [selectedPath]);

  const selected = allItems.find((item) => item.path === selectedPath);
  const sortedGroups = useMemo(() => [...groupedItems].sort((a, b) => {
    const rank = (key: string) => {
      const index = order.indexOf(key);
      return index < 0 ? order.length : index;
    };
    return rank(a.manufacturer) - rank(b.manufacturer);
  }), [groupedItems, order]);

  const isExpanded = (key: string) => hasActiveFilterOrSearch ? !searchCollapsed.includes(key) : expanded.includes(key);
  const hasExpanded = sortedGroups.some((group) => isExpanded(group.manufacturer));

  const toggle = (key: string) => {
    const setter = hasActiveFilterOrSearch ? setSearchCollapsed : setExpanded;
    setter((previous) => previous.includes(key) ? previous.filter((value) => value !== key) : [...previous, key]);
  };

  const move = (from: string, to: string) => {
    const keys = [...new Set([...order, ...groupItems(allItems, t("lut_library_unknown")).map((group) => group.manufacturer)])];
    const start = keys.indexOf(from);
    const end = keys.indexOf(to);
    if (start < 0 || end < 0 || start === end) return;
    keys.splice(start, 1);
    keys.splice(end, 0, from);
    setOrder(keys);
  };

  const closeDetails = () => {
    setSelectedPath(null);
    triggerRef.current?.focus();
  };

  return (
    <motion.aside
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: MD3_EMPHASIZED }}
      data-testid="lut-library-panel"
      className="lut-library-workspace flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      <div
        data-testid="lut-library-toolbar"
        style={{ borderBottomColor: scrolled ? "var(--surface-divider)" : "var(--md-outline-variant)" }}
        className="z-10 flex shrink-0 flex-col gap-3 border-b bg-[var(--md-surface)] px-4 py-3 transition-colors duration-200 sm:px-5 xl:flex-row xl:items-center xl:justify-between"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <button
            type="button"
            data-testid="lut-library-filter-toggle"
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
            <svg aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--md-on-surface-variant)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
            <input
              type="search"
              data-testid="lut-library-search-input"
              aria-label={t("lut_library_search_placeholder")}
              placeholder={t("lut_library_search_placeholder")}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchCollapsed([]);
                setScrolled(false);
                if (scrollRef.current) scrollRef.current.scrollTop = 0;
              }}
              className="w-full rounded-xl border border-transparent bg-[var(--md-surface-container-low)] py-2 pl-9 pr-8 text-sm text-[var(--md-on-surface)] placeholder:text-[var(--md-on-surface-variant)] transition-colors focus:border-[var(--md-primary)] focus:bg-[var(--md-surface-container-lowest)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
            {query && (
              <button
                type="button"
                aria-label={t("mat_library_clear_search")}
                onClick={() => {
                  setQuery("");
                  setSearchCollapsed([]);
                }}
                className="absolute right-2.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-xs text-[var(--md-on-surface-variant)] transition-colors hover:bg-[var(--md-surface-container-high)] hover:text-[var(--md-on-surface)]"
              >
                ×
              </button>
            )}
          </div>
          <p aria-live="polite" className="shrink-0 rounded-full bg-[var(--md-surface-container-low)] px-3 py-1 text-xs text-[var(--md-on-surface-variant)]">
            {tRuntime("lut_library_inventory_summary", { count: filteredItems.length, brands: sortedGroups.length })}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            label={t(hasExpanded ? "mat_gradient_library_collapse_all" : "mat_gradient_library_expand_all")}
            variant="ghost"
            size="sm"
            disabled={sortedGroups.length === 0}
            onClick={() => {
              const keys = sortedGroups.map((group) => group.manufacturer);
              if (hasActiveFilterOrSearch) setSearchCollapsed(hasExpanded ? keys : []);
              else setExpanded(hasExpanded ? [] : keys);
            }}
          />
          <Button
            label={t("lut_library_upload_btn")}
            variant="secondary"
            size="sm"
            onClick={() => uploadInputRef.current?.click()}
            loading={isUploading}
            disabled={isRefreshing}
          />
          <Button
            label={t("lut_library_refresh_btn")}
            variant="ghost"
            size="sm"
            onClick={() => void handleRefresh()}
            loading={isRefreshing}
            disabled={isUploading}
          />
          <input ref={uploadInputRef} type="file" accept=".npy,.json,.npz,.msgpack" className="hidden" onChange={(event) => void handleUpload(event)} />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <LibraryFilterSidebar
          open={filterOpen}
          sections={filterSections}
          activeCount={activeFilterCount}
          onReset={resetAllFilters}
          onClose={() => setFilterOpen(false)}
          testId="lut-library-filter-sidebar"
        />

        <div
          ref={scrollRef}
          data-testid="lut-library-scroll-content"
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 1)}
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-y-contain px-4 py-4 sm:px-5"
        >
          {success && <StatusBanner data-testid="lut-library-success" tone="success">{success}</StatusBanner>}
          {error && <StatusBanner data-testid="lut-library-error" tone="error">{error}</StatusBanner>}

          {isLoading ? (
            <p className="py-12 text-center text-sm text-[var(--md-on-surface-variant)]">{t("lut_library_loading")}</p>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis]}
              onDragStart={({ active }) => setDragged(String(active.id))}
              onDragCancel={() => setDragged(null)}
              onDragEnd={({ active, over }) => {
                if (over) move(String(active.id), String(over.id));
                setDragged(null);
              }}
            >
              <SortableContext items={sortedGroups.map((group) => group.manufacturer)} strategy={verticalListSortingStrategy}>
                <div className="grid min-w-0 gap-5">
                  {sortedGroups.length === 0 && (
                    <p data-testid="lut-library-empty" className="py-12 text-center text-sm text-[var(--md-on-surface-variant)]">
                      {t("lut_library_empty")}
                    </p>
                  )}
                  {sortedGroups.map((group, index) => (
                    <SortableLibraryBrand
                      key={group.manufacturer}
                      testIdPrefix="lut-library"
                      groupKey={group.manufacturer}
                      brand={group.manufacturer}
                      label={group.manufacturer}
                      count={group.items.length}
                      countLabel={tRuntime("lut_library_group_count", { count: group.items.length })}
                      collapsed={!isExpanded(group.manufacturer)}
                      pinned={pinned.includes(group.manufacturer)}
                      onToggle={() => toggle(group.manufacturer)}
                      onPin={() => {
                        setPinned((previous) => previous.includes(group.manufacturer) ? previous.filter((key) => key !== group.manufacturer) : [...previous, group.manufacturer]);
                        if (!pinned.includes(group.manufacturer)) setExpanded((previous) => [...new Set([...previous, group.manufacturer])]);
                      }}
                      onMove={(direction) => {
                        const target = sortedGroups[index + direction];
                        if (target) move(group.manufacturer, target.manufacturer);
                      }}
                    >
                      {isExpanded(group.manufacturer) && (
                        <motion.div
                          initial={{ opacity: 0, y: -6 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.2, ease: MD3_EMPHASIZED }}
                          className="grid auto-rows-fr items-stretch gap-3.5 [grid-template-columns:repeat(auto-fill,min(100%,15rem))]"
                        >
                          {group.items.map((item) => {
                            const inspected = selectedPath === item.path;
                            return (
                              <button
                                key={item.path}
                                type="button"
                                data-testid="lut-library-card"
                                aria-expanded={inspected}
                                onClick={(event) => {
                                  triggerRef.current = event.currentTarget;
                                  setSelectedPath(item.path);
                                }}
                                className={`${cardPadClass} material-library-card relative flex min-w-0 flex-col overflow-hidden text-left transition-colors duration-150`}
                              >
                                {inspected && (
                                  <motion.span
                                    aria-hidden="true"
                                    initial={{ scaleY: 0.3, opacity: 0 }}
                                    animate={{ scaleY: 1, opacity: 1 }}
                                    transition={{ duration: 0.16, ease: MD3_EMPHASIZED }}
                                    className="absolute bottom-2.5 left-0 top-2.5 w-[3px] rounded-r-full bg-[var(--md-primary)]"
                                  />
                                )}
                                <span className="material-library-card-name block break-words text-sm font-semibold">{item.name}</span>
                                <span className="material-library-card-meta mt-2 block text-xs">{item.material_type || t("lut_library_unknown")}</span>
                                <span className="material-library-card-meta mt-1 block text-xs">{item.color_mode || t("lut_library_unknown")}</span>
                              </button>
                            );
                          })}
                        </motion.div>
                      )}
                    </SortableLibraryBrand>
                  ))}
                </div>
              </SortableContext>
              {createPortal(
                <DragOverlay dropAnimation={null}>
                  {dragged && (() => {
                    const group = sortedGroups.find((entry) => entry.manufacturer === dragged);
                    return group ? (
                      <div aria-hidden="true" className="rounded-xl bg-[var(--md-surface-container)] shadow-lg ring-1 ring-[var(--md-outline-variant)]">
                        <LibraryBrandHeader
                          label={dragged}
                          count={group.items.length}
                          countLabel={tRuntime("lut_library_group_count", { count: group.items.length })}
                          collapsed={!isExpanded(dragged)}
                          pinned={pinned.includes(dragged)}
                        />
                      </div>
                    ) : null;
                  })()}
                </DragOverlay>,
                document.body,
              )}
            </DndContext>
          )}
        </div>

        <aside
          data-testid="lut-library-right-pane"
          className={`${
            selected ? "flex max-h-[46vh] border-t" : "hidden"
          } min-h-0 shrink-0 flex-col overflow-y-auto overscroll-y-contain border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] lg:flex lg:max-h-none lg:w-[clamp(20rem,30vw,34rem)] lg:border-l lg:border-t-0`}
        >
          {selected ? (
            <section
              data-testid="lut-library-details"
              aria-label={t("lut_library_details_btn")}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  closeDetails();
                }
              }}
              className="relative min-w-0 p-5"
            >
              <div className="absolute right-4 top-4 z-10">
                <CloseButton ref={closeRef} label={t("mat_gradient_library_history_close_btn")} onClick={closeDetails} />
              </div>
              <motion.div
                key={selected.path}
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.2, ease: MD3_EMPHASIZED }}
                className="grid gap-5"
              >
                <LibraryIdentity
                  name={selected.name}
                  subtitle={[selected.manufacturer, selected.material_type].filter(Boolean).join(" · ")}
                />
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
                    <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("lut_library_color_mode_label")}</div>
                    <div className="mt-1 text-sm font-semibold text-[var(--md-on-surface)]">
                      {selected.color_mode || t("lut_library_unknown")}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
                    <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("library_filter_material_type")}</div>
                    <div className="mt-1 text-sm font-semibold text-[var(--md-on-surface)]">
                      {selected.material_type || t("lut_library_unknown")}
                    </div>
                  </div>
                </div>
                <Button
                  label={t("lut_library_analyze_btn")}
                  variant="primary"
                  onClick={() => void openDetails(selected)}
                  className="w-full"
                />
                <div className="border-t border-[var(--md-outline-variant)] pt-4">
                  <LibraryFields rows={[{ label: t("lut_library_path_label"), value: selected.path, multiline: true }]} />
                </div>
              </motion.div>
            </section>
          ) : (
            <motion.div
              key="lut-empty-inspector"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.18, ease: MD3_EMPHASIZED }}
              data-testid="lut-library-empty-inspector"
              className="flex h-full flex-col items-center justify-center px-6 py-12 text-center"
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)]">
                <svg aria-hidden="true" className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" rx="1.5" />
                  <rect x="14" y="3" width="7" height="7" rx="1.5" />
                  <rect x="3" y="14" width="7" height="7" rx="1.5" />
                  <rect x="14" y="14" width="7" height="7" rx="1.5" />
                </svg>
              </div>
              <h3 className="mt-4 text-sm font-semibold text-[var(--md-on-surface)]">
                {t("lut_library_empty_inspector_title")}
              </h3>
              <p className="mt-1.5 max-w-[18rem] text-xs leading-relaxed text-[var(--md-on-surface-variant)]">
                {t("lut_library_empty_inspector_desc")}
              </p>
            </motion.div>
          )}
        </aside>
      </div>
    </motion.aside>
  );
}
