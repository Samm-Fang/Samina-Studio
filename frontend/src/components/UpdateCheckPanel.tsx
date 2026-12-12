import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import {
  CheckCircle2 as CheckCircleIcon,
  Download as ArrowDownTrayIcon,
  ExternalLink as ArrowTopRightOnSquareIcon,
  RefreshCw as ArrowPathIcon,
  Sparkles as SparklesIcon,
} from "lucide-react";
import { useI18n } from "../i18n/context";
import { openExternalReleaseUrl } from "../integrations/electron";
import {
  DEFAULT_GITHUB_RELEASES_URL,
  useUpdateStore,
} from "../stores/updateStore";
import Button from "./ui/Button";
import CloseButton from "./ui/CloseButton";
import { StatusBanner } from "./ui/panelPrimitives";

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

function formatPublishedDate(isoDate: string | null | undefined, lang: string): string | null {
  if (!isoDate) return null;
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return null;
  try {
    return parsed.toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return isoDate.slice(0, 10);
  }
}

interface UpdateCheckSectionProps {
  /** Compact variant used inside AboutDialog. */
  compact?: boolean;
  /** Test ID prefix for deterministic assertions. */
  testIdPrefix?: string;
}

/**
 * Reusable GitHub Releases update checker section for Settings and AboutDialog.
 * 可复用的 GitHub Releases 检查更新模块，用于设置页与关于弹窗。
 */
export function UpdateCheckSection({
  compact = false,
  testIdPrefix = "update-check",
}: UpdateCheckSectionProps) {
  const { t, lang } = useI18n();
  const status = useUpdateStore((s) => s.status);
  const currentVersion = useUpdateStore((s) => s.currentVersion);
  const result = useUpdateStore((s) => s.result);
  const errorMessage = useUpdateStore((s) => s.errorMessage);
  const resolveCurrentVersion = useUpdateStore((s) => s.resolveCurrentVersion);
  const checkUpdates = useUpdateStore((s) => s.checkUpdates);

  useEffect(() => {
    void resolveCurrentVersion();
  }, [resolveCurrentVersion]);

  const checking = status === "checking";
  const releasesUrl = result?.release_url || result?.releases_page_url || DEFAULT_GITHUB_RELEASES_URL;
  const repoLabel = result?.repo || "Samm-Fang/Samina-Studio";
  const publishedDate = formatPublishedDate(result?.published_at, lang);

  const handleOpenExternal = (url: string) => {
    void openExternalReleaseUrl(url).catch(() => {
      window.open(url, "_blank", "noopener,noreferrer");
    });
  };

  return (
    <div
      data-testid={`${testIdPrefix}-section`}
      className={compact ? "flex w-full flex-col gap-3 text-left" : "flex flex-col gap-4"}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-[var(--md-on-surface)]">
              {t("update_current_version").replace("{version}", `v${currentVersion}`)}
            </span>
            <span className="inline-flex items-center rounded-full bg-[var(--md-surface-container)] px-2 py-0.5 font-mono text-[11px] text-[var(--md-on-surface-variant)]">
              {`GitHub Releases · ${repoLabel}`}
            </span>
          </div>
          {!compact && (
            <p className="mt-1 text-xs leading-5 text-[var(--md-on-surface-variant)]">
              {t("update_source_desc")}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            data-testid={`${testIdPrefix}-btn`}
            label={checking ? t("update_checking") : t("update_check_btn")}
            variant="secondary"
            size="sm"
            loading={checking}
            onClick={() => {
              void checkUpdates();
            }}
          />
          <Button
            data-testid={`${testIdPrefix}-releases-link`}
            label={t("update_open_releases")}
            variant="ghost"
            size="sm"
            onClick={() => handleOpenExternal(result?.releases_page_url || DEFAULT_GITHUB_RELEASES_URL)}
          />
        </div>
      </div>

      {status === "up-to-date" && result && (
        <div
          data-testid={`${testIdPrefix}-up-to-date`}
          role="status"
          className="md3-reveal flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--md-surface-container)] px-4 py-3 text-xs text-[var(--md-on-surface)]"
        >
          <span className="flex items-center gap-2 font-medium">
            <CheckCircleIcon
              className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
              aria-hidden="true"
            />
            <span>
              {t("update_up_to_date").replace("{version}", `v${result.latest_version}`)}
            </span>
          </span>
          {publishedDate && (
            <span className="text-[11px] text-[var(--md-on-surface-variant)]">
              {t("update_published_at").replace("{date}", publishedDate)}
            </span>
          )}
        </div>
      )}

      {status === "available" && result && (
        <div
          data-testid={`${testIdPrefix}-available`}
          role="status"
          className="md3-reveal flex flex-col gap-3 rounded-2xl border border-[var(--md-pink-accent)]/60 bg-[var(--md-primary-container)]/55 p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <SparklesIcon
                  className="h-4 w-4 shrink-0 text-[var(--md-primary)]"
                  aria-hidden="true"
                />
                <span className="text-sm font-semibold text-[var(--md-on-surface)]">
                  {t("update_available_title").replace("{version}", `v${result.latest_version}`)}
                </span>
                {result.prerelease && (
                  <span className="rounded-full bg-[var(--md-surface-container-high)] px-2 py-0.5 text-[10px] font-medium text-[var(--md-on-surface-variant)]">
                    {t("update_prerelease_badge")}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-[var(--md-on-surface-variant)]">
                {[
                  result.release_name && result.release_name !== result.latest_version
                    ? result.release_name
                    : null,
                  publishedDate
                    ? t("update_published_at").replace("{date}", publishedDate)
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            <Button
              data-testid={`${testIdPrefix}-download-btn`}
              label={t("update_download_release")}
              variant="primary"
              size="sm"
              onClick={() => handleOpenExternal(releasesUrl)}
            />
          </div>

          {result.release_notes && (
            <div className="dock-scrollbar max-h-44 overflow-y-auto overscroll-y-contain rounded-xl bg-[var(--md-surface-container-lowest)]/85 px-3 py-2.5 text-xs leading-5 whitespace-pre-wrap text-[var(--md-on-surface)]">
              {result.release_notes}
            </div>
          )}

          {result.assets.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-[var(--md-on-surface-variant)]">
                {t("update_release_assets_label")}
              </span>
              <div className="flex flex-wrap gap-2">
                {result.assets.slice(0, 4).map((asset) => {
                  const sizeLabel = formatFileSize(asset.size);
                  return (
                    <button
                      key={asset.name}
                      type="button"
                      data-testid={`${testIdPrefix}-asset-${asset.name}`}
                      onClick={() => handleOpenExternal(asset.download_url)}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-lowest)] px-2.5 py-1.5 text-xs font-medium text-[var(--md-on-surface)] transition-colors hover:bg-[var(--md-surface-container)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      <ArrowDownTrayIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{asset.name}</span>
                      {sizeLabel && (
                        <span className="shrink-0 font-mono text-[10.5px] text-[var(--md-on-surface-variant)]">
                          {sizeLabel}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {status === "error" && (
        <StatusBanner tone="error" role="alert" data-testid={`${testIdPrefix}-error`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{errorMessage || t("update_check_failed")}</span>
            <button
              type="button"
              onClick={() => handleOpenExternal(DEFAULT_GITHUB_RELEASES_URL)}
              className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 hover:opacity-80"
            >
              <span>{t("update_open_releases")}</span>
              <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </StatusBanner>
      )}
    </div>
  );
}

/**
 * Compact modal dialog for checking updates from HeaderMenu.
 * 从顶栏菜单触发的检查更新弹窗。
 */
export function UpdateCheckDialog() {
  const { t } = useI18n();
  const dialogOpen = useUpdateStore((s) => s.dialogOpen);
  const closeDialog = useUpdateStore((s) => s.closeDialog);
  const status = useUpdateStore((s) => s.status);
  const checkUpdates = useUpdateStore((s) => s.checkUpdates);
  const titleId = useId();
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!dialogOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDialog();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [closeDialog, dialogOpen]);

  if (!dialogOpen) return null;

  return createPortal(
    <div
      role="presentation"
      data-testid="update-check-dialog-overlay"
      className="fixed inset-0 z-[9998] flex items-center justify-center p-4 backdrop-blur-sm sm:p-6"
      style={{ background: "var(--surface-scrim)" }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeDialog();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="update-check-dialog"
        className="flex w-full max-w-xl flex-col overflow-hidden rounded-[24px] border"
        style={{
          borderColor: "var(--surface-outline)",
          background: "var(--surface-panel-strong)",
        }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-3 border-b border-[var(--md-outline-variant)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <ArrowPathIcon
              className={`h-5 w-5 text-[var(--md-primary)] ${status === "checking" ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            <h2
              id={titleId}
              className="text-base font-semibold tracking-tight text-[var(--md-on-surface)]"
            >
              {t("update_dialog_title")}
            </h2>
          </div>
          <CloseButton ref={closeBtnRef} label={t("update_dialog_close")} onClick={closeDialog} />
        </header>
        <div className="p-5">
          <UpdateCheckSection testIdPrefix="update-dialog" />
        </div>
        <footer className="flex items-center justify-end gap-2 border-t border-[var(--md-outline-variant)] px-5 py-3">
          <Button
            label={t("update_recheck_btn")}
            variant="secondary"
            size="sm"
            loading={status === "checking"}
            onClick={() => {
              void checkUpdates();
            }}
          />
          <Button
            label={t("update_dialog_close")}
            variant="tonal"
            size="sm"
            onClick={closeDialog}
          />
        </footer>
      </div>
    </div>,
    document.body,
  );
}
