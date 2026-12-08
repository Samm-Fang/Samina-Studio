import { motion } from "framer-motion";
import { useI18n } from "../../i18n/context";
import { MD3_PANEL_TRANSITION } from "../../utils/motion";

export interface LibraryFilterOption {
  value: string;
  label: string;
  count?: number;
}

export interface LibraryFilterSection {
  id: string;
  title: string;
  options: LibraryFilterOption[];
  selected: string[];
  onToggle: (value: string) => void;
}

export interface LibraryFilterSidebarProps {
  open: boolean;
  sections: LibraryFilterSection[];
  activeCount: number;
  onReset: () => void;
  onClose: () => void;
  testId?: string;
}

export default function LibraryFilterSidebar({
  open,
  sections,
  activeCount,
  onReset,
  onClose,
  testId = "library-filter-sidebar",
}: LibraryFilterSidebarProps) {
  const { t } = useI18n();

  if (!open) {
    return null;
  }

  return (
    <motion.aside
      data-testid={testId}
      aria-label={t("library_filter_panel_title")}
      initial={{ opacity: 0, x: -12 }}
      animate={{ opacity: 1, x: 0 }}
      transition={MD3_PANEL_TRANSITION}
      className="flex max-h-[38vh] shrink-0 flex-col border-b border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] lg:max-h-none lg:w-[clamp(13rem,17vw,17rem)] lg:border-b-0 lg:border-r"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--md-outline-variant)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-xs font-semibold uppercase tracking-[0.08em] text-[var(--md-on-surface)]">
            {t("library_filter_panel_title")}
          </h3>
          {activeCount > 0 && (
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--md-primary-container)] px-1.5 text-[11px] font-semibold tabular-nums text-[var(--md-on-primary-container)]">
              {activeCount}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {activeCount > 0 && (
            <button
              type="button"
              onClick={onReset}
              className="rounded-lg px-2 py-1 text-xs font-medium text-[var(--md-primary)] transition-colors hover:bg-[var(--md-surface-container)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              {t("library_filter_reset")}
            </button>
          )}
          <button
            type="button"
            aria-label={t("library_filter_collapse")}
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--md-on-surface-variant)] transition-colors hover:bg-[var(--md-surface-container)] hover:text-[var(--md-on-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-y-contain p-4">
        {sections.map((section) => (
          <div key={section.id} className="grid gap-2">
            <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--md-on-surface-variant)]">
              {section.title}
            </div>
            {section.options.length === 0 ? (
              <p className="text-xs text-[var(--md-on-surface-variant)]/70">
                {t("library_filter_empty_options")}
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {section.options.map((option) => {
                  const isSelected = section.selected.includes(option.value);
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => section.onToggle(option.value)}
                      className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                        isSelected
                          ? "border-[var(--md-primary)]/40 bg-[var(--md-primary-container)] font-medium text-[var(--md-on-primary-container)]"
                          : "border-[var(--md-outline-variant)] bg-[var(--md-surface)] text-[var(--md-on-surface-variant)] hover:bg-[var(--md-surface-container)] hover:text-[var(--md-on-surface)]"
                      }`}
                    >
                      <span className="truncate">{option.label}</span>
                      {typeof option.count === "number" && (
                        <span className="shrink-0 text-[10px] tabular-nums opacity-75">
                          {option.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>
    </motion.aside>
  );
}
