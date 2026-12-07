import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { useI18n } from "../../i18n/context";
import CloseButton from "./CloseButton";

const MD3_EMPHASIZED = [0.2, 0, 0, 1] as const;

export interface CloudPreviewItem {
  key: string;
  name: string;
  subtitle: string;
  metric?: string;
  color?: string;
  thumbnail?: ReactNode;
  state: string;
  stateTone?: "neutral" | "success" | "warning" | "info";
  action?: ReactNode;
  detail: ReactNode;
}

const stateBadgeClass = (tone: CloudPreviewItem["stateTone"]) => {
  switch (tone) {
    case "success":
      return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
    case "warning":
      return "bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]";
    case "info":
      return "bg-sky-500/15 text-sky-700 dark:text-sky-300";
    default:
      return "bg-[var(--md-surface-container-high)] text-[var(--md-on-surface-variant)]";
  }
};

export default function CloudLibraryPreview({
  items,
  toolbar,
  filterBar,
  leftSidebar,
  notices,
  footer,
  emptyDetail,
  busy,
  resetKey,
  emptyMessage,
}: {
  items: CloudPreviewItem[];
  toolbar: ReactNode;
  filterBar?: ReactNode;
  leftSidebar?: ReactNode;
  notices?: ReactNode;
  footer?: ReactNode;
  emptyDetail?: ReactNode;
  busy?: boolean;
  resetKey: string;
  emptyMessage?: string;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const detail = items.find((item) => item.key === selected);
  const close = () => {
    setSelected(null);
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setScrolled(false);
    setSelected(null);
  }, [resetKey]);

  useEffect(() => {
    if (selected) closeRef.current?.focus({ preventScroll: window.innerWidth >= 1024 });
  }, [selected]);

  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: MD3_EMPHASIZED }}
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--md-surface)] text-[var(--md-on-surface)]"
    >
      <div
        className={`z-10 flex shrink-0 flex-wrap items-center gap-3 border-b bg-[var(--md-surface)] px-4 py-3 transition-colors duration-200 sm:px-5 ${
          scrolled ? "border-[var(--surface-divider)]" : "border-[var(--md-outline-variant)]"
        }`}
      >
        {toolbar}
      </div>

      {filterBar && (
        <div className="shrink-0 border-b border-[var(--md-outline-variant)] bg-[var(--md-surface)] px-4 py-2.5 sm:px-5">
          {filterBar}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        {leftSidebar}
        <div
          ref={scrollRef}
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 1)}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-y-contain px-4 py-4 sm:px-5"
        >
          {notices && <div className="mb-4 grid gap-3" role="status">{notices}</div>}

          <div className="min-w-0 flex-1" aria-busy={busy}>
            <div className="grid auto-rows-fr items-stretch gap-3.5 [grid-template-columns:repeat(auto-fill,min(100%,15.5rem))]">
              {items.map((item) => {
                const isSelected = selected === item.key;
                return (
                  <article
                    key={item.key}
                    className={`relative flex min-w-0 flex-col overflow-hidden rounded-xl border p-4 transition-colors duration-150 ${
                      isSelected
                        ? "border-[var(--md-primary)]/40 bg-[var(--md-primary-container)]"
                        : "border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] hover:bg-[var(--md-surface-container)]"
                    }`}
                  >
                    {isSelected && (
                      <motion.span
                        aria-hidden="true"
                        initial={{ scaleY: 0.3, opacity: 0 }}
                        animate={{ scaleY: 1, opacity: 1 }}
                        transition={{ duration: 0.16, ease: MD3_EMPHASIZED }}
                        className="absolute bottom-2.5 left-0 top-2.5 w-[3px] rounded-r-full bg-[var(--md-primary)]"
                      />
                    )}
                    <button
                      type="button"
                      aria-expanded={isSelected}
                      onClick={(event) => {
                        triggerRef.current = event.currentTarget;
                        setSelected(item.key);
                      }}
                      className="flex flex-1 items-start gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      {item.thumbnail ? (
                        item.thumbnail
                      ) : item.color ? (
                        <span
                          aria-hidden="true"
                          className="h-14 w-14 shrink-0 rounded-xl ring-1 ring-inset ring-black/10 dark:ring-white/15"
                          style={{ backgroundColor: item.color }}
                        />
                      ) : null}
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-semibold text-[var(--md-on-surface)]">{item.name}</span>
                        <span className="mt-1.5 block text-xs text-[var(--md-on-surface-variant)]">{item.subtitle}</span>
                        {item.metric && (
                          <span className="mt-1 block text-xs tabular-nums text-[var(--md-on-surface-variant)]">{item.metric}</span>
                        )}
                      </span>
                    </button>
                    <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-[var(--md-outline-variant)]/60 pt-3">
                      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${stateBadgeClass(item.stateTone)}`}>
                        {item.state}
                      </span>
                      {item.action && <div className="shrink-0">{item.action}</div>}
                    </div>
                  </article>
                );
              })}
            </div>
            {!items.length && (
              <p className="py-12 text-center text-sm text-[var(--md-on-surface-variant)]">
                {busy ? t("lut_sync_loading") : emptyMessage ?? t("lut_sync_catalog_empty")}
              </p>
            )}
          </div>

          {footer && (
            <div className="mt-5 flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--md-outline-variant)] pt-4">
              {footer}
            </div>
          )}
        </div>

        <aside
          data-testid="cloud-library-right-pane"
          className={`${
            detail ? "flex max-h-[46vh] border-t" : "hidden"
          } min-h-0 shrink-0 flex-col overflow-y-auto overscroll-y-contain border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] lg:flex lg:max-h-none lg:w-[clamp(20rem,30vw,34rem)] lg:border-l lg:border-t-0`}
        >
          {detail ? (
            <div
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  close();
                }
              }}
              className="relative min-w-0 p-5"
            >
              <div className="absolute right-4 top-4 z-10">
                <CloseButton ref={closeRef} label={t("announcement_close")} onClick={close} />
              </div>
              <motion.div
                key={detail.key}
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.2, ease: MD3_EMPHASIZED }}
              >
                {detail.detail}
              </motion.div>
            </div>
          ) : (
            <motion.div
              key="cloud-empty-inspector"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.18, ease: MD3_EMPHASIZED }}
              data-testid="cloud-library-empty-inspector"
              className="flex h-full flex-col items-center justify-center px-6 py-12 text-center"
            >
              {emptyDetail ?? (
                <>
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--md-surface-container)] text-[var(--md-on-surface-variant)]">
                    <svg aria-hidden="true" className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
                    </svg>
                  </div>
                  <h3 className="mt-4 text-sm font-semibold text-[var(--md-on-surface)]">
                    {t("cloud_library_empty_inspector_title")}
                  </h3>
                  <p className="mt-1.5 max-w-[18rem] text-xs leading-relaxed text-[var(--md-on-surface-variant)]">
                    {t("cloud_library_empty_inspector_desc")}
                  </p>
                </>
              )}
            </motion.div>
          )}
        </aside>
      </div>
    </motion.section>
  );
}
