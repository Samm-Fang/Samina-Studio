import { Moon, Sun } from "lucide-react";
import { useSettingsStore, type ThemePreference } from "../stores/settingsStore";
import { useI18n } from "../i18n/context";
import { HeaderMenuItem } from "./ui/HeaderMenuItem";
import { HeaderTooltip } from "./ui/HeaderTooltip";
import { HEADER_ICON_BUTTON_CLASS } from "./ui/headerControls";

const THEME_PREFERENCE_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  testId: string;
  labelKey: string;
}> = [
  { value: "light", testId: "theme-pref-light", labelKey: "header_menu_theme_light" },
  { value: "dark", testId: "theme-pref-dark", labelKey: "header_menu_theme_dark" },
  { value: "system", testId: "theme-pref-system", labelKey: "header_menu_theme_system" },
];

export interface ThemeToggleProps {
  /**
   * "header": compact circular icon button placed directly in the top header bar.
   * "menu": full switch row + 3-way preference selector (default, used in menus/startup).
   */
  variant?: "header" | "menu";
}

/**
 * Dark-mode toggle control supporting both a compact top-header icon button
 * and the expanded 3-way theme preference selector.
 */
export function ThemeToggle({ variant = "menu" }: ThemeToggleProps = {}) {
  const { t } = useI18n();
  const theme = useSettingsStore((s) => s.theme);
  const themePreference = useSettingsStore((s) => s.themePreference);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const setThemePreference = useSettingsStore((s) => s.setThemePreference);
  const isDark = theme === "dark";

  if (variant === "header") {
    const label = t(isDark ? "header_switch_to_light" : "header_switch_to_dark");
    return (
      <HeaderTooltip label={label}>
        <button
          type="button"
          data-testid="header-theme-toggle"
          aria-label={label}
          aria-pressed={isDark}
          onClick={() => setTheme(isDark ? "light" : "dark")}
          className={`${HEADER_ICON_BUTTON_CLASS} active:scale-95 transition-[background-color,color,border-color,transform] duration-150`}
        >
          {isDark ? (
            <Sun
              data-testid="theme-icon-sun"
              aria-hidden="true"
              className="h-4 w-4"
              strokeWidth={1.8}
            />
          ) : (
            <Moon
              data-testid="theme-icon-moon"
              aria-hidden="true"
              className="h-4 w-4"
              strokeWidth={1.8}
            />
          )}
        </button>
      </HeaderTooltip>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <HeaderMenuItem
        testId="header-menu-theme"
        label={t("header_menu_dark_mode")}
        pressed={isDark}
        onSelect={() => setTheme(isDark ? "light" : "dark")}
        trailing={<SwitchIndicator on={isDark} />}
        icon={
          <Moon
            data-testid="theme-icon-moon"
            aria-hidden="true"
            className="h-4 w-4"
            strokeWidth={1.8}
          />
        }
      />
      <div
        role="group"
        aria-label={t("header_menu_theme_mode")}
        className="mx-1 grid grid-cols-3 gap-1 rounded-xl border border-[var(--md-outline-variant)] bg-[var(--md-surface-container)] p-1"
      >
        {THEME_PREFERENCE_OPTIONS.map((option) => {
          const active = themePreference === option.value;
          return (
            <button
              key={option.value}
              type="button"
              data-testid={option.testId}
              aria-pressed={active}
              onClick={() => setThemePreference(option.value)}
              className={`rounded-lg px-1.5 py-1 text-center text-xs font-medium whitespace-nowrap truncate transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                active
                  ? "border border-[var(--md-pink-accent)]/50 bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]"
                  : "border border-transparent text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]"
              }`}
            >
              {t(option.labelKey)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SwitchIndicator({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-200 ${
        on ? "bg-[var(--md-primary)]" : "bg-slate-300 dark:bg-slate-600"
      }`}
    >
      <span
        className={`h-3 w-3 rounded-full bg-[var(--md-on-primary)] transition-transform duration-200 ${
          on ? "translate-x-3.5" : "translate-x-0.5"
        }`}
      />
    </span>
  );
}
