import { motion } from "framer-motion";
import { cx, workstationInputClass } from "../ui/panelPrimitives";
import {
  NAV_TAB_INDICATOR_CLASS,
  NAV_TAB_INDICATOR_TRANSITION,
  primaryNavTabClass,
} from "../widget/navTabStyles";
import {
  Database as CircleStackIcon,
  Printer as PrinterIcon,
  Search as MagnifyingGlassIcon,
  Settings as Cog6ToothIcon,
  SlidersHorizontal as AdjustmentsHorizontalIcon,
  X as XMarkIcon,
} from "lucide-react";

const categoryIcons = {
  device: PrinterIcon,
  general: Cog6ToothIcon,
  conversion: AdjustmentsHorizontalIcon,
  maintenance: CircleStackIcon,
};

export type SettingsCategoryId =
  | "device"
  | "general"
  | "conversion"
  | "maintenance";

export interface SettingsCategory {
  id: SettingsCategoryId;
  label: string;
  description: string;
}

export interface SettingsSearchMatch {
  id: string;
  category: SettingsCategoryId;
  categoryLabel: string;
  title: string;
  groupTitle: string;
}

interface SettingsCategoryNavProps {
  ariaLabel: string;
  categories: SettingsCategory[];
  activeCategory: SettingsCategoryId;
  onChange: (category: SettingsCategoryId) => void;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  searchPlaceholder?: string;
  searchClearLabel?: string;
  searchMatches?: SettingsSearchMatch[];
  searchEmptyLabel?: string;
  onSelectSearchMatch?: (match: SettingsSearchMatch) => void;
}

/**
 * Responsive navigation & quick search for the settings information architecture.
 * 设置页信息架构的响应式分类导航与快捷检索。
 */
export default function SettingsCategoryNav({
  ariaLabel,
  categories,
  activeCategory,
  onChange,
  searchQuery = "",
  onSearchChange,
  searchPlaceholder,
  searchClearLabel,
  searchMatches = [],
  searchEmptyLabel,
  onSelectSearchMatch,
}: SettingsCategoryNavProps) {
  const hasSearch = searchQuery.trim().length > 0;

  return (
    <div className="settings-sidebar flex min-h-0 min-w-0 flex-col border-b panel-divider sm:border-b-0 sm:border-r">
      {onSearchChange && (
        <div className="hidden px-3 pt-5 sm:block">
          <label className="relative block">
            <span className="sr-only">{searchPlaceholder}</span>
            <MagnifyingGlassIcon
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--md-on-surface-variant)]"
            />
            <input
              type="search"
              data-testid="settings-search-input"
              value={searchQuery}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className={`${workstationInputClass} py-1.5 pl-9 pr-8 text-xs`}
            />
            {hasSearch && (
              <button
                type="button"
                data-testid="settings-search-clear-btn"
                aria-label={searchClearLabel}
                onClick={() => onSearchChange("")}
                className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-[var(--md-on-surface-variant)] transition-colors hover:bg-[var(--md-surface-container)] hover:text-[var(--md-on-surface)]"
              >
                <XMarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </label>
        </div>
      )}

      {hasSearch && onSelectSearchMatch ? (
        <div
          data-testid="settings-search-results"
          className="dock-scrollbar hidden min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-y-contain p-3 sm:flex"
        >
          {searchMatches.length === 0 ? (
            <p className="px-2 py-4 text-xs leading-5 text-[var(--md-on-surface-variant)]">
              {searchEmptyLabel}
            </p>
          ) : (
            searchMatches.map((match) => (
              <button
                key={match.id}
                type="button"
                data-testid={`settings-search-result-${match.id}`}
                onClick={() => onSelectSearchMatch(match)}
                className="flex w-full flex-col gap-0.5 rounded-xl px-3 py-2 text-left transition-colors hover:bg-[var(--md-surface-container)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <span className="truncate text-xs font-medium text-[var(--md-on-surface)]">
                  {match.title}
                </span>
                <span className="truncate text-[10.5px] text-[var(--md-on-surface-variant)]">
                  {`${match.categoryLabel} · ${match.groupTitle}`}
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}

      <nav
        aria-label={ariaLabel}
        data-testid="settings-category-nav"
        className={cx(
          "dock-scrollbar flex min-h-0 min-w-0 gap-1 overflow-x-auto p-3 sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto sm:overscroll-y-contain sm:py-4",
          hasSearch && "sm:hidden",
        )}
      >
        {categories.map((category) => {
          const active = category.id === activeCategory;
          const Icon = categoryIcons[category.id];
          return (
            <button
              key={category.id}
              id={`settings-category-${category.id}`}
              type="button"
              data-testid={`settings-category-${category.id}`}
              aria-current={active ? "page" : undefined}
              aria-controls={`settings-category-panel-${category.id}`}
              onClick={() => onChange(category.id)}
              className={cx(
                primaryNavTabClass(active, false),
                "flex min-h-11 items-center gap-3 text-left sm:w-full",
              )}
            >
              {active && (
                <motion.span
                  layoutId="settings-category-pill"
                  aria-hidden="true"
                  className={NAV_TAB_INDICATOR_CLASS}
                  transition={NAV_TAB_INDICATOR_TRANSITION}
                />
              )}
              <Icon aria-hidden="true" className="relative z-10 h-5 w-5 shrink-0" />
              <span className="relative z-10 block whitespace-nowrap text-sm font-medium">
                {category.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
