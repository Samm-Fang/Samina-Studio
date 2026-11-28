import { useSettingsStore, type ThemePreference } from "../stores/settingsStore";
import { useI18n } from "../i18n/context";
import { HeaderMenuItem } from "./ui/HeaderMenuItem";

const THEME_PREFERENCE_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  testId: string;
  labelKey: string;
}> = [
  { value: "light", testId: "theme-pref-light", labelKey: "header_menu_theme_light" },
  { value: "dark", testId: "theme-pref-dark", labelKey: "header_menu_theme_dark" },
  { value: "system", testId: "theme-pref-system", labelKey: "header_menu_theme_system" },
];

/**
 * Header menu row with quick dark-mode toggle and 3-way theme preference selector.
 * 顶栏菜单中的深色模式开关与三态主题（浅色 / 深色 / 跟随系统）选择器。
 */
export function ThemeToggle() {
  const { t } = useI18n();
  const theme = useSettingsStore((s) => s.theme);
  const themePreference = useSettingsStore((s) => s.themePreference);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const setThemePreference = useSettingsStore((s) => s.setThemePreference);
  const isDark = theme === "dark";

  return (
    <div className="flex flex-col gap-1">
      <HeaderMenuItem
        testId="header-menu-theme"
        label={t("header_menu_dark_mode")}
        pressed={isDark}
        onSelect={() => setTheme(isDark ? "light" : "dark")}
        trailing={<SwitchIndicator on={isDark} />}
        icon={
          <svg
            data-testid="theme-icon-moon"
            viewBox="0 0 24 24"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
          </svg>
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
