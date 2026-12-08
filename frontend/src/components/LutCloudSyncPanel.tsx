import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { MD3_PILL_SPRING } from "../utils/motion";
import TransientBanner from "./ui/TransientBanner";
import { LibraryIdentity, LibraryFields } from "./ui/LibraryDetails";
import CloudLibraryPreview, { type CloudPreviewItem } from "./ui/CloudLibraryPreview";
import LibraryFilterSidebar, { type LibraryFilterSection } from "./ui/LibraryFilterSidebar";

import { apiErrorToVisibleMessage } from "../api/client";
import {
  fetchCloudLutRegistryCatalog,
  fetchCloudLutRegistryStatus,
  installCloudLut,
} from "../api/lut";
import type {
  CloudLutRegistryCatalogItem,
  CloudLutRegistryCatalogResponse,
  CloudLutRegistryStatusResponse,
} from "../api/types";
import { useI18n } from "../i18n/context";
import Button from "./ui/Button";
import { StatusBanner } from "./ui/panelPrimitives";

const CLOUD_LUT_PAGE_SIZE = 100;
const CLOUD_LUT_FILTERS = ["all", "not_installed", "installed"] as const;
type CloudLutFilter = (typeof CLOUD_LUT_FILTERS)[number];

type CloudLutInstallState = "not_installed" | "installed" | "local_available";

const resolveLutStateTone = (state: CloudLutInstallState): CloudPreviewItem["stateTone"] =>
  state === "installed" || state === "local_available" ? "success" : "neutral";

const emptyCloudLutCatalog = (
  status: CloudLutRegistryStatusResponse | null,
): CloudLutRegistryCatalogResponse => ({
  configured: status?.configured ?? false,
  channels: status?.channels ?? [],
  items: [],
  total: 0,
});

const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
};

const readDisplayString = (
  display: Record<string, unknown> | null | undefined,
  keys: string[],
): string | null => {
  if (!display) {
    return null;
  }
  for (const key of keys) {
    const value = display[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
};

const readCompatibilityString = (
  compatibility: Record<string, unknown> | null | undefined,
  keys: string[],
): string | null => {
  if (!compatibility) {
    return null;
  }
  for (const key of keys) {
    const value = compatibility[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
};

const normalizeRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

const catalogItemKey = (entry: CloudLutRegistryCatalogItem): string =>
  `${entry.lut_id}:${entry.revision_id}`;

const resolveCatalogInstallState = (
  entry: CloudLutRegistryCatalogItem,
): CloudLutInstallState => {
  if (entry.local_state === "installed") {
    return "installed";
  }
  if (entry.local_state === "local_available" || entry.local_exists === true) {
    return "local_available";
  }
  return "not_installed";
};

const resolveLocalPath = (entry: CloudLutRegistryCatalogItem): string | null =>
  resolveCatalogInstallState(entry) === "not_installed"
    ? null
    : entry.installed_path || entry.local_match_path || null;

const mergeCatalogPage = (
  current: CloudLutRegistryCatalogResponse | null,
  nextPage: CloudLutRegistryCatalogResponse,
): CloudLutRegistryCatalogResponse => {
  if (!current) {
    return nextPage;
  }
  const existing = new Set(current.items.map(catalogItemKey));
  const appended = nextPage.items.filter((entry) => !existing.has(catalogItemKey(entry)));
  return {
    ...nextPage,
    channels: nextPage.channels.length > 0 ? nextPage.channels : current.channels,
    items: [...current.items, ...appended],
    total: nextPage.total ?? current.total,
  };
};

export default function LutCloudSyncPanel() {
  const { t } = useI18n();
  const [status, setStatus] = useState<CloudLutRegistryStatusResponse | null>(null);
  const [catalog, setCatalog] = useState<CloudLutRegistryCatalogResponse | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<CloudLutFilter>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterBrands, setFilterBrands] = useState<string[]>([]);
  const [filterModes, setFilterModes] = useState<string[]>([]);
  const [filterChannels, setFilterChannels] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [pendingInstall, setPendingInstall] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadCatalogAndStatus = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    setNotice(null);
    try {
      const statusResponse = await fetchCloudLutRegistryStatus();
      setStatus(statusResponse);
      if (!statusResponse.configured) {
        setCatalog(emptyCloudLutCatalog(statusResponse));
        setNotice(t("lut_sync_catalog_not_configured"));
        return;
      }
      const catalogResponse = await fetchCloudLutRegistryCatalog({
        channels: statusResponse.channels,
        limit: CLOUD_LUT_PAGE_SIZE,
        offset: 0,
      });
      setCatalog(catalogResponse);
    } catch (err) {
      setCatalog(null);
      setError(apiErrorToVisibleMessage(err, t("lut_sync_status_failed")));
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadCatalogAndStatus();
  }, [loadCatalogAndStatus]);

  const refreshCatalog = useCallback(async () => {
    setIsRefreshing(true);
    setSuccess(null);
    try {
      await loadCatalogAndStatus();
      setSuccess(t("lut_sync_catalog_refresh_success"));
    } finally {
      setIsRefreshing(false);
    }
  }, [loadCatalogAndStatus, t]);

  const loadMoreCatalog = useCallback(async () => {
    if (!status?.configured || !catalog || isLoadingMore) {
      return;
    }
    const loadedCount = catalog.items.length;
    if (loadedCount >= catalog.total) {
      return;
    }
    setIsLoadingMore(true);
    setError(null);
    try {
      const nextPage = await fetchCloudLutRegistryCatalog({
        channels: status.channels,
        limit: CLOUD_LUT_PAGE_SIZE,
        offset: loadedCount,
      });
      setCatalog((current) => mergeCatalogPage(current, nextPage));
    } catch (err) {
      setError(apiErrorToVisibleMessage(err, t("lut_sync_status_failed")));
    } finally {
      setIsLoadingMore(false);
    }
  }, [catalog, isLoadingMore, status, t]);

  const handleInstall = useCallback(async (entry: CloudLutRegistryCatalogItem) => {
    const installKey = catalogItemKey(entry);
    setPendingInstall(installKey);
    setError(null);
    setSuccess(null);
    try {
      await installCloudLut(entry);
      await loadCatalogAndStatus();
      setSuccess(t("lut_sync_install_success"));
    } catch (err) {
      setError(apiErrorToVisibleMessage(err, t("lut_sync_install_failed")));
    } finally {
      setPendingInstall(null);
    }
  }, [loadCatalogAndStatus, t]);

  const searchMatchedItems = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    return (catalog?.items ?? []).filter((entry) => {
      if (!normalizedQuery) {
        return true;
      }
      const display = normalizeRecord(entry.display);
      const compatibility = normalizeRecord(entry.compatibility);
      const haystack = [
        entry.lut_id,
        entry.revision_id,
        entry.content_hash,
        entry.local_path,
        entry.channel,
        entry.visibility,
        readDisplayString(display, ["name", "display_name", "lut_name", "title"]),
        readDisplayString(display, ["manufacturer", "brand", "vendor"]),
        readCompatibilityString(compatibility, ["color_mode", "mode", "profile"]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [catalog, searchQuery]);

  const filterCounts = useMemo<Record<CloudLutFilter, number>>(() => {
    let installed = 0;
    let notInstalled = 0;
    for (const entry of searchMatchedItems) {
      const st = resolveCatalogInstallState(entry);
      if (st === "not_installed") notInstalled += 1;
      else installed += 1;
    }
    return {
      all: searchMatchedItems.length,
      installed,
      not_installed: notInstalled,
    };
  }, [searchMatchedItems]);

  const toggleFilterValue = useCallback((setter: React.Dispatch<React.SetStateAction<string[]>>, value: string) => {
    setter((prev) => (prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]));
  }, []);

  const resetSidebarFilters = useCallback(() => {
    setFilterBrands([]);
    setFilterModes([]);
    setFilterChannels([]);
  }, []);

  const activeSidebarFilterCount = filterBrands.length + filterModes.length + filterChannels.length;

  // Auto-load remaining pages when the user opens filters, searches, or filters by status
  // so sidebar facets and results always cover the full cloud LUT table.
  useEffect(() => {
    const needsFullCatalog = filterOpen
      || activeSidebarFilterCount > 0
      || activeFilter !== "all"
      || searchQuery.trim().length > 0;
    if (
      !needsFullCatalog
      || isLoading
      || isLoadingMore
      || !status?.configured
      || !catalog
      || catalog.items.length >= catalog.total
    ) {
      return;
    }
    void loadMoreCatalog();
  }, [
    activeFilter,
    activeSidebarFilterCount,
    catalog,
    filterOpen,
    isLoading,
    isLoadingMore,
    loadMoreCatalog,
    searchQuery,
    status,
  ]);

  const sidebarSections = useMemo<LibraryFilterSection[]>(() => {
    const unknownLabel = t("lut_sync_unknown");
    const brandCounts = new Map<string, number>();
    const modeCounts = new Map<string, number>();
    const channelCounts = new Map<string, { label: string; count: number }>();

    for (const entry of searchMatchedItems) {
      const display = normalizeRecord(entry.display);
      const maker = readDisplayString(display, ["manufacturer", "brand", "vendor"]) ?? unknownLabel;
      brandCounts.set(maker, (brandCounts.get(maker) ?? 0) + 1);
      const mode = readCompatibilityString(normalizeRecord(entry.compatibility), ["color_mode", "mode", "profile"]) ?? unknownLabel;
      modeCounts.set(mode, (modeCounts.get(mode) ?? 0) + 1);
      if (entry.channel) {
        const channelLabel = ["official", "community", "team"].includes(entry.channel)
          ? t(`mat_sync_channel_${entry.channel}`)
          : entry.channel;
        const prev = channelCounts.get(entry.channel);
        channelCounts.set(entry.channel, { label: channelLabel, count: (prev?.count ?? 0) + 1 });
      }
    }

    const toOptions = (map: Map<string, number>) =>
      Array.from(map.entries())
        .map(([value, count]) => ({ value, label: value, count }))
        .sort((a, b) => a.label.localeCompare(b.label));

    const channelOptions = Array.from(channelCounts.entries())
      .map(([value, info]) => ({ value, label: info.label, count: info.count }))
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
      ...(channelOptions.length > 0
        ? [{
            id: "channel",
            title: t("mat_sync_channel_label"),
            options: channelOptions,
            selected: filterChannels,
            onToggle: (value: string) => toggleFilterValue(setFilterChannels, value),
          }]
        : []),
    ];
  }, [searchMatchedItems, filterBrands, filterModes, filterChannels, t, toggleFilterValue]);

  const filteredItems = useMemo(() => {
    const unknownLabel = t("lut_sync_unknown");
    return searchMatchedItems.filter((entry) => {
      if (activeFilter !== "all") {
        const st = resolveCatalogInstallState(entry);
        if (activeFilter === "not_installed" ? st !== "not_installed" : st === "not_installed") {
          return false;
        }
      }
      if (filterBrands.length > 0) {
        const display = normalizeRecord(entry.display);
        const maker = readDisplayString(display, ["manufacturer", "brand", "vendor"]) ?? unknownLabel;
        if (!filterBrands.includes(maker)) return false;
      }
      if (filterModes.length > 0) {
        const mode = readCompatibilityString(normalizeRecord(entry.compatibility), ["color_mode", "mode", "profile"]) ?? unknownLabel;
        if (!filterModes.includes(mode)) return false;
      }
      if (filterChannels.length > 0 && (!entry.channel || !filterChannels.includes(entry.channel))) {
        return false;
      }
      return true;
    });
  }, [searchMatchedItems, activeFilter, filterBrands, filterModes, filterChannels, t]);

  const catalogLoadedCount = catalog?.items.length ?? 0;
  const catalogTotalCount = catalog?.total ?? catalogLoadedCount;
  const hasMoreCatalogEntries = status?.configured === true && catalogLoadedCount < catalogTotalCount;

  // Complete the lightweight catalog before presenting search as complete.
  useEffect(() => {
    if ( hasMoreCatalogEntries && !isLoading && !isLoadingMore && !error) void loadMoreCatalog();
  }, [hasMoreCatalogEntries, isLoading, isLoadingMore, error, loadMoreCatalog]);

  return (
    <CloudLibraryPreview
      resetKey={`${searchQuery}:${activeFilter}:${filterBrands.join(",")}:${filterModes.join(",")}:${filterChannels.join(",")}`}
      busy={isLoading}
      leftSidebar={(
        <LibraryFilterSidebar
          open={filterOpen}
          sections={sidebarSections}
          activeCount={activeSidebarFilterCount}
          onReset={resetSidebarFilters}
          onClose={() => setFilterOpen(false)}
          testId="lut-cloud-filter-sidebar"
        />
      )}
      toolbar={(
        <>
          <button
            type="button"
            data-testid="lut-cloud-filter-toggle"
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen((prev) => !prev)}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
              filterOpen || activeSidebarFilterCount > 0
                ? "border-[var(--md-primary)]/40 bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                : "border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] text-[var(--md-on-surface)] hover:bg-[var(--md-surface-container)]"
            }`}
          >
            <svg aria-hidden="true" className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 5h18l-7 8v5l-4 2v-7L3 5z" />
            </svg>
            <span>{t("library_filter_toggle")}</span>
            {activeSidebarFilterCount > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--md-primary)] px-1 text-[10px] font-semibold tabular-nums text-[var(--md-on-primary)]">
                {activeSidebarFilterCount}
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
              aria-label={t("lut_sync_search_placeholder")}
              placeholder={t("lut_sync_search_placeholder")}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              className="w-full rounded-xl border border-transparent bg-[var(--md-surface-container-low)] py-2 pl-9 pr-8 text-sm text-[var(--md-on-surface)] placeholder:text-[var(--md-on-surface-variant)] transition-colors focus:border-[var(--md-primary)] focus:bg-[var(--md-surface-container-lowest)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={t("mat_library_clear_search")}
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-xs text-[var(--md-on-surface-variant)] transition-colors hover:bg-[var(--md-surface-container-high)] hover:text-[var(--md-on-surface)]"
              >
                ×
              </button>
            )}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <Button
              label={t("lut_sync_refresh_btn")}
              variant="ghost"
              size="sm"
              loading={isRefreshing}
              onClick={() => void refreshCatalog()}
            />
          </div>
        </>
      )}
      filterBar={(
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("mat_sync_filter_group_label")}>
            {CLOUD_LUT_FILTERS.map((filter) => {
              const active = activeFilter === filter;
              return (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setActiveFilter(filter)}
                  className={`relative inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                    active
                      ? "font-medium text-[var(--md-on-primary-container)]"
                      : "bg-[var(--md-surface-container-low)] text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] hover:text-[var(--md-on-surface)]"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="lut-cloud-filter-pill"
                      transition={MD3_PILL_SPRING}
                      className="absolute inset-0 rounded-full border border-[var(--md-pink-accent)]/40 bg-[var(--md-primary-container)]"
                    />
                  )}
                  <span className="relative z-10">{t(`lut_sync_filter_${filter}`)}</span>
                  <span className={`relative z-10 rounded-full px-1.5 py-0.2 text-[11px] tabular-nums ${
                    active ? "bg-[var(--md-surface)]/60" : "bg-[var(--md-surface-container-high)]/70"
                  }`}>
                    {filterCounts[filter]}
                  </span>
                </button>
              );
            })}
          </div>
          <span className="text-xs tabular-nums text-[var(--md-on-surface-variant)]">
            {t("cloud_library_results")} · {filteredItems.length}
          </span>
        </div>
      )}
      notices={(
        <>
          {notice && <StatusBanner tone="warning">{notice}</StatusBanner>}
          {error && <StatusBanner tone="error">{error}</StatusBanner>}
          <TransientBanner message={success} onDismiss={() => setSuccess(null)} />
          <TransientBanner
            tone="info"
            autoDismiss={false}
            message={hasMoreCatalogEntries ? t("cloud_library_loading_index") : null}
            action={(
              <Button
                label={t("lut_sync_load_more_btn")}
                variant="secondary"
                size="sm"
                loading={isLoadingMore}
                onClick={() => void loadMoreCatalog()}
              />
            )}
          />
        </>
      )}
      items={filteredItems.map((entry) => {
        const display = normalizeRecord(entry.display);
        const name = readDisplayString(display, ["name", "display_name", "lut_name", "title"]) ?? entry.local_path ?? entry.lut_id;
        const maker = readDisplayString(display, ["manufacturer", "brand", "vendor"]) ?? t("lut_sync_unknown");
        const mode = readCompatibilityString(normalizeRecord(entry.compatibility), ["color_mode", "mode", "profile"]) ?? t("lut_sync_unknown");
        const state = resolveCatalogInstallState(entry);
        const key = catalogItemKey(entry);
        const cardAction = state === "not_installed" ? (
          <Button
            label={t("lut_sync_install_btn")}
            variant="secondary"
            size="sm"
            loading={pendingInstall === key}
            disabled={pendingInstall !== null}
            onClick={() => void handleInstall(entry)}
          />
        ) : undefined;
        return {
          key,
          name,
          subtitle: maker,
          metric: mode,
          state: t(`lut_sync_catalog_state_${state}`),
          stateTone: resolveLutStateTone(state),
          action: cardAction,
          detail: (
            <div className="grid gap-5">
              <LibraryIdentity
                name={name}
                subtitle={[maker, readDisplayString(display, ["material_type", "material"])].filter(Boolean).join(" · ")}
              >
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    state === "not_installed"
                      ? "bg-[var(--md-surface-container-high)] text-[var(--md-on-surface-variant)]"
                      : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  }`}>
                    {t(`lut_sync_catalog_state_${state}`)}
                  </span>
                </div>
              </LibraryIdentity>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
                  <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("lut_library_color_mode_label")}</div>
                  <div className="mt-1 text-sm font-semibold text-[var(--md-on-surface)]">{mode}</div>
                </div>
                <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
                  <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("lut_sync_package_size_label")}</div>
                  <div className="mt-1 text-sm font-semibold tabular-nums text-[var(--md-on-surface)]">{formatBytes(Number(entry.package_bytes))}</div>
                </div>
              </div>
              {state === "not_installed" && (
                <Button
                  label={t("lut_sync_install_btn")}
                  variant="primary"
                  loading={pendingInstall === key}
                  disabled={pendingInstall !== null}
                  onClick={() => void handleInstall(entry)}
                  className="w-full"
                />
              )}
              <div className="border-t border-[var(--md-outline-variant)] pt-4">
                <LibraryFields
                  rows={[
                    { label: t("lut_sync_catalog_state_label"), value: t(`lut_sync_catalog_state_${state}`) },
                    ...(entry.channel ? [{ label: t("mat_sync_channel_label"), value: ["official", "community", "team"].includes(entry.channel) ? t(`mat_sync_channel_${entry.channel}`) : entry.channel }] : []),
                    ...(resolveLocalPath(entry) ? [{ label: t("lut_sync_local_path_label"), value: resolveLocalPath(entry), multiline: true }] : []),
                  ]}
                />
              </div>
            </div>
          ),
        };
      })}
    />
  );

}
