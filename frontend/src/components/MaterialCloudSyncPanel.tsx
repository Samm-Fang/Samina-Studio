import { useCallback, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { MD3_PILL_SPRING } from "../utils/motion";

import { useI18n } from "../i18n/context";
import MaterialCloudHistoryDialog from "./materialCloud/MaterialCloudHistoryDialog";
import {
  CATALOG_FILTERS,
  catalogEntryKey,
  formatBytes,
  resolveCatalogChannel,
  resolveCatalogDisplay,
  resolveCatalogFitError,
  toRgbCss,
} from "./materialCloud/catalogModel";
import { useMaterialCloudCatalog } from "./materialCloud/useMaterialCloudCatalog";
import Button from "./ui/Button";
import CalibrationThumbnail from "./ui/CalibrationThumbnail";
import CloseButton from "./ui/CloseButton";
import CloudLibraryPreview, { type CloudPreviewItem } from "./ui/CloudLibraryPreview";
import { LibraryFields, LibraryIdentity } from "./ui/LibraryDetails";
import LibraryFilterSidebar, { type LibraryFilterSection } from "./ui/LibraryFilterSidebar";
import Pagination from "./ui/Pagination";
import TransientBanner from "./ui/TransientBanner";
import { StatusBanner, wellClass } from "./ui/panelPrimitives";

const SKELETON_CARD_COUNT = 6;
const CATALOG_GRID_CLASS =
  "grid gap-3.5 [grid-template-columns:repeat(auto-fill,minmax(min(100%,15.5rem),1fr))]";

function CatalogSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-live="polite" className={CATALOG_GRID_CLASS}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: SKELETON_CARD_COUNT }, (_, index) => (
        <div key={index} aria-hidden="true" className={`${wellClass} flex animate-pulse flex-col gap-4 rounded-xl p-4`}>
          <div className="flex gap-3">
            <div className="h-14 w-14 rounded-xl bg-[var(--md-surface-container-high)]" />
            <div className="flex-1 space-y-2 pt-1">
              <div className="h-3 w-3/4 rounded bg-[var(--md-surface-container-high)]" />
              <div className="h-3 w-1/2 rounded bg-[var(--md-surface-container-high)]/70" />
            </div>
          </div>
          <div className="h-8 rounded-lg bg-[var(--md-surface-container-high)]/60" />
        </div>
      ))}
    </div>
  );
}

const resolveStateTone = (state: string): CloudPreviewItem["stateTone"] => {
  if (state === "installed" || state === "local_available") return "success";
  if (state === "update_available") return "warning";
  return "neutral";
};

/**
 * Cloud material library page: browse the Registry catalog page by page,
 * install or update materials, and roll back local revisions.
 * 云端耗材库页面：分页浏览 Registry 目录，安装/更新耗材，回滚本地版本。
 */
export default function MaterialCloudSyncPanel() {
  const { t } = useI18n();
  const [showHistory, setShowHistory] = useState(false);
  const [historyMaterial, setHistoryMaterial] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterBrands, setFilterBrands] = useState<string[]>([]);
  const [filterTypes, setFilterTypes] = useState<string[]>([]);
  const [filterChannels, setFilterChannels] = useState<string[]>([]);
  const activeSidebarFilterCount = filterBrands.length + filterTypes.length + filterChannels.length;
  const sidebarFilters = useMemo(
    () => ({ brands: filterBrands, types: filterTypes, channels: filterChannels }),
    [filterBrands, filterTypes, filterChannels],
  );
  const catalog = useMaterialCloudCatalog({
    requireFullCatalog: filterOpen || activeSidebarFilterCount > 0,
    sidebarFilters,
  });
  const { dismissSuccess, success, view } = catalog;
  const handlePageChange = useCallback((nextPage: number) => {
    void catalog.goToPage(nextPage);
  }, [catalog]);

  const toggleFilterValue = useCallback((setter: React.Dispatch<React.SetStateAction<string[]>>, value: string) => {
    setter((prev) => (prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]));
    void catalog.goToPage(1);
  }, [catalog]);

  const resetSidebarFilters = useCallback(() => {
    setFilterBrands([]);
    setFilterTypes([]);
    setFilterChannels([]);
    void catalog.goToPage(1);
  }, [catalog]);

  const isListBusy = catalog.isLoading || catalog.isPageLoading || catalog.isSearchPending;
  const paginationDisabled = isListBusy || catalog.pendingInstall !== null;

  const renderCatalogBody = () => {
    if (view.kind === "loading") {
      return <CatalogSkeleton label={t("mat_gradient_library_loading")} />;
    }
    if (view.kind === "full_catalog_failed") {
      return (
        <StatusBanner
          data-testid="material-cloud-full-catalog-failed"
          tone="warning"
          action={(
            <Button
              label={t("mat_sync_full_catalog_retry_btn")}
              variant="secondary"
              size="sm"
              onClick={catalog.retryFullCatalog}
            />
          )}
        >
          {t("mat_sync_full_catalog_failed")}
        </StatusBanner>
      );
    }
    return null;
  };

  const entries = useMemo(() => (view.kind === "entries" ? view.entries : []), [view]);

  const sidebarSections = useMemo<LibraryFilterSection[]>(() => {
    const brandCounts = new Map<string, number>();
    const typeCounts = new Map<string, number>();
    const channelCounts = new Map<string, { label: string; count: number }>();

    for (const entry of catalog.facetEntries) {
      const display = resolveCatalogDisplay(entry);
      const brandKey = display.brand?.trim() || "__unassigned__";
      brandCounts.set(brandKey, (brandCounts.get(brandKey) ?? 0) + 1);
      const typeKey = display.materialType?.trim() || "__missing__";
      typeCounts.set(typeKey, (typeCounts.get(typeKey) ?? 0) + 1);
      const channelKind = resolveCatalogChannel(entry);
      const channelKey = channelKind === "other" ? entry.channel : channelKind;
      const channelLabel = channelKind === "other" ? entry.channel : t(`mat_sync_channel_${channelKind}`);
      const prev = channelCounts.get(channelKey);
      channelCounts.set(channelKey, { label: channelLabel, count: (prev?.count ?? 0) + 1 });
    }

    const brandOptions = Array.from(brandCounts.entries())
      .map(([value, count]) => ({
        value,
        label: value === "__unassigned__" ? t("mat_gradient_library_brand_unassigned") : value,
        count,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));

    const typeOptions = Array.from(typeCounts.entries())
      .map(([value, count]) => ({
        value,
        label: value === "__missing__" ? t("mat_gradient_library_type_missing") : value,
        count,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));

    const channelOptions = Array.from(channelCounts.entries())
      .map(([value, info]) => ({ value, label: info.label, count: info.count }))
      .sort((a, b) => a.label.localeCompare(b.label));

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
      {
        id: "channel",
        title: t("mat_sync_channel_label"),
        options: channelOptions,
        selected: filterChannels,
        onToggle: (value) => toggleFilterValue(setFilterChannels, value),
      },
    ];
  }, [catalog.facetEntries, filterBrands, filterTypes, filterChannels, t, toggleFilterValue]);

  return (
    <>
      <CloudLibraryPreview
        emptyMessage={t("mat_sync_catalog_empty")}
        busy={isListBusy || view.kind !== "entries"}
        resetKey={`${catalog.searchQuery}:${catalog.activeFilter}:${view.kind === "entries" ? view.page : 0}:${filterBrands.join(",")}:${filterTypes.join(",")}:${filterChannels.join(",")}`}
        leftSidebar={(
          <LibraryFilterSidebar
            open={filterOpen}
            sections={sidebarSections}
            activeCount={activeSidebarFilterCount}
            onReset={resetSidebarFilters}
            onClose={() => setFilterOpen(false)}
            testId="material-cloud-filter-sidebar"
          />
        )}
        toolbar={(
          <>
            <button
              type="button"
              data-testid="material-cloud-filter-toggle"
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
                aria-label={t("mat_sync_search_placeholder")}
                placeholder={t("mat_sync_search_placeholder")}
                value={catalog.searchQuery}
                onChange={(event) => catalog.handleSearchQueryChange(event.target.value)}
                className="w-full rounded-xl border border-transparent bg-[var(--md-surface-container-low)] py-2 pl-9 pr-8 text-sm text-[var(--md-on-surface)] placeholder:text-[var(--md-on-surface-variant)] transition-colors focus:border-[var(--md-primary)] focus:bg-[var(--md-surface-container-lowest)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              />
              {catalog.searchQuery && (
                <button
                  type="button"
                  aria-label={t("mat_library_clear_search")}
                  onClick={() => catalog.handleSearchQueryChange("")}
                  className="absolute right-2.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-xs text-[var(--md-on-surface-variant)] transition-colors hover:bg-[var(--md-surface-container-high)] hover:text-[var(--md-on-surface)]"
                >
                  ×
                </button>
              )}
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button
                label={t("mat_sync_local_section_title")}
                variant="secondary"
                size="sm"
                onClick={() => {
                  setHistoryMaterial(null);
                  setShowHistory(true);
                }}
              />
              <Button
                label={t("mat_sync_refresh_btn")}
                variant="ghost"
                size="sm"
                loading={catalog.isRefreshing}
                disabled={catalog.isLoading}
                onClick={() => void catalog.refreshCatalog()}
              />
            </div>
          </>
        )}
        filterBar={(
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("mat_sync_filter_group_label")}>
              {CATALOG_FILTERS.map((filter) => {
                const active = catalog.activeFilter === filter;
                return (
                  <button
                    key={filter}
                    type="button"
                    aria-pressed={active}
                    onClick={() => catalog.selectFilter(filter)}
                    className={`relative inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                      active
                        ? "font-medium text-[var(--md-on-primary-container)]"
                        : "bg-[var(--md-surface-container-low)] text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] hover:text-[var(--md-on-surface)]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="material-cloud-filter-pill"
                        transition={MD3_PILL_SPRING}
                        className="absolute inset-0 rounded-full border border-[var(--md-pink-accent)]/40 bg-[var(--md-primary-container)]"
                      />
                    )}
                    <span className="relative z-10">{t(`mat_sync_filter_${filter}`)}</span>
                    <span className={`relative z-10 rounded-full px-1.5 py-0.2 text-[11px] tabular-nums ${
                      active ? "bg-[var(--md-surface)]/60" : "bg-[var(--md-surface-container-high)]/70"
                    }`}>
                      {catalog.filterCounts[filter] ?? "…"}
                    </span>
                  </button>
                );
              })}
            </div>
            {view.kind === "entries" && (
              <span className="text-xs tabular-nums text-[var(--md-on-surface-variant)]">
                {t("cloud_library_results")} · {view.total}
              </span>
            )}
          </div>
        )}
        notices={(
          <>
            {catalog.error && (
              <StatusBanner
                data-testid="material-cloud-sync-error"
                tone="error"
                action={<CloseButton label={t("mat_sync_dismiss_btn")} onClick={catalog.dismissError} />}
              >
                {catalog.error}
              </StatusBanner>
            )}
            <TransientBanner data-testid="material-cloud-sync-notice" tone="info" autoDismiss={false} message={catalog.notice} />
            <TransientBanner data-testid="material-cloud-sync-success" message={success} onDismiss={dismissSuccess} />
            {view.kind !== "entries" && renderCatalogBody()}
          </>
        )}
        footer={view.kind === "entries" && view.pageCount > 1 ? (
          <>
            <span className="text-xs tabular-nums text-[var(--md-on-surface-variant)]">
              {t("cloud_library_results")} · {view.total}
            </span>
            <Pagination
              page={view.page}
              pageCount={view.pageCount}
              onPageChange={handlePageChange}
              disabled={paginationDisabled}
              showJump={view.pageCount > 7}
            />
          </>
        ) : undefined}
        items={entries.map((entry) => {
          const display = resolveCatalogDisplay(entry);
          const fit = resolveCatalogFitError(entry);
          const state = catalog.resolveEntryInstallState(entry);
          const key = catalogEntryKey(entry);
          const rgbTuple: [number, number, number] | null =
            display.rgb && display.rgb.length === 3
              ? [display.rgb[0], display.rgb[1], display.rgb[2]]
              : null;
          const subtitle = [display.brand, display.materialType].filter(Boolean).join(" · ");
          const canDownload = state !== "installed" && state !== "local_available";

          return {
            key,
            name: display.name,
            subtitle,
            color: display.rgb ? toRgbCss(display.rgb) : undefined,
            thumbnail: (
              <CalibrationThumbnail
                kind="materials"
                rgb={rgbTuple}
                name={display.name}
                size="md"
                resourceKey={key}
              />
            ),
            metric: fit.meanDeltaE === null
              ? t("mat_sync_fit_error_missing")
              : `${t("mat_sync_fit_error_label")} ${fit.meanDeltaE.toFixed(2)}`,
            state: t(`mat_sync_catalog_state_${state}`),
            stateTone: resolveStateTone(state),
            action: canDownload ? (
              <Button
                label={t(state === "update_available" ? "cloud_library_update" : "mat_sync_install_btn")}
                variant="secondary"
                size="sm"
                loading={catalog.pendingInstall === key}
                disabled={catalog.pendingInstall !== null}
                onClick={() => void catalog.installEntry(entry)}
              />
            ) : undefined,
            detail: (
              <div className="grid gap-5">
                <div className="flex items-start gap-4 pr-9" data-calibration-hover="">
                  <CalibrationThumbnail
                    kind="materials"
                    rgb={rgbTuple}
                    name={display.name}
                    size="lg"
                    resourceKey={key}
                  />
                  <div className="min-w-0 flex-1">
                    <LibraryIdentity name={display.name} subtitle={subtitle}>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          state === "installed" || state === "local_available"
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : state === "update_available"
                              ? "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                              : "bg-[var(--md-surface-container-high)] text-[var(--md-on-surface-variant)]"
                        }`}>
                          {t(`mat_sync_catalog_state_${state}`)}
                        </span>
                      </div>
                    </LibraryIdentity>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
                    <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("mat_sync_fit_error_label")}</div>
                    <div className="mt-1 text-sm font-semibold tabular-nums text-[var(--md-on-surface)]">
                      {fit.meanDeltaE?.toFixed(2) ?? "—"}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
                    <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("mat_gradient_library_layer_height_label")}</div>
                    <div className="mt-1 text-sm font-semibold tabular-nums text-[var(--md-on-surface)]">
                      {fit.layerHeightMm !== null ? `${fit.layerHeightMm} mm` : "—"}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--md-surface-container)] px-3 py-2.5">
                    <div className="text-[11px] text-[var(--md-on-surface-variant)]">{t("mat_gradient_library_verification_count_label")}</div>
                    <div className="mt-1 text-sm font-semibold tabular-nums text-[var(--md-on-surface)]">
                      {fit.verificationCount ?? "—"}
                    </div>
                  </div>
                </div>

                {(canDownload || catalog.rollbackCandidates.some((item) => item.material_id === entry.material_id)) && (
                  <div className="grid gap-2">
                    {canDownload && (
                      <Button
                        label={t(state === "update_available" ? "cloud_library_update" : "mat_sync_install_btn")}
                        variant="primary"
                        loading={catalog.pendingInstall === key}
                        disabled={catalog.pendingInstall !== null}
                        onClick={() => void catalog.installEntry(entry)}
                        className="w-full"
                      />
                    )}
                    {catalog.rollbackCandidates.some((item) => item.material_id === entry.material_id) && (
                      <Button
                        variant="secondary"
                        label={t("mat_sync_local_section_title")}
                        onClick={() => {
                          setHistoryMaterial(entry.material_id);
                          setShowHistory(true);
                        }}
                        className="w-full"
                      />
                    )}
                  </div>
                )}

                <div className="border-t border-[var(--md-outline-variant)] pt-4">
                  <LibraryFields
                    rows={[
                      { label: t("mat_sync_catalog_state_label"), value: t(`mat_sync_catalog_state_${state}`) },
                      {
                        label: t("mat_sync_channel_label"),
                        value: resolveCatalogChannel(entry) === "other"
                          ? entry.channel
                          : t(`mat_sync_channel_${resolveCatalogChannel(entry)}`),
                      },
                      { label: t("mat_sync_package_size_label"), value: formatBytes(entry.package_bytes) },
                      ...(catalog.resolveLocalDirectory(entry)
                        ? [{ label: t("mat_gradient_library_directory_label"), value: catalog.resolveLocalDirectory(entry), multiline: true }]
                        : []),
                    ]}
                  />
                </div>
              </div>
            ),
          };
        })}
      />
      {showHistory && (
        <MaterialCloudHistoryDialog
          entries={catalog.rollbackCandidates.filter((item) => historyMaterial === null || item.material_id === historyMaterial)}
          pendingRollback={catalog.pendingRollback}
          error={catalog.error}
          success={success}
          onDismissSuccess={dismissSuccess}
          onClose={() => setShowHistory(false)}
          onRollback={(entry, revision) => void catalog.rollbackEntry(entry, revision)}
        />
      )}
    </>
  );
}
