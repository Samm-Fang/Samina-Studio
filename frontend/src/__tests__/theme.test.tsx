import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useEffect } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { renderHook, act } from "@testing-library/react";
import { ThemeToggle } from "../components/ThemeToggle";
import { useDocumentThemeClass } from "../hooks/useDocumentThemeClass";
import { useThemeConfig } from "../hooks/useThemeConfig";
import { THEME_CONFIG } from "../components/themeConfig";
import { useSettingsStore, DEFAULT_SETTINGS } from "../stores/settingsStore";

// ========== MatchMedia Mock Helper ==========

function createMatchMediaMock(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  const mediaQueryList = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: vi.fn((type: string, listener: (event: MediaQueryListEvent) => void) => {
      if (type === "change") listeners.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: (event: MediaQueryListEvent) => void) => {
      if (type === "change") listeners.delete(listener);
    }),
    addListener: vi.fn((listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    }),
    removeListener: vi.fn((listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    }),
    dispatchEvent: vi.fn(),
  };

  return {
    mock: vi.fn(() => mediaQueryList as unknown as MediaQueryList),
    emitChange(nextMatches: boolean) {
      matches = nextMatches;
      const event = { matches: nextMatches, media: "(prefers-color-scheme: dark)" } as MediaQueryListEvent;
      for (const listener of Array.from(listeners)) {
        listener(event);
      }
    },
  };
}

// ========== Setup ==========

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  // Reset store to defaults before each test
  useSettingsStore.setState({ ...DEFAULT_SETTINGS });
  // Clean up dark class from documentElement
  document.documentElement.classList.remove("dark");
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

// ========== ThemeToggle Component Tests ==========

describe("ThemeToggle", () => {
  it("shows dark mode as an unpressed menu item in light mode", () => {
    useSettingsStore.setState({ theme: "light", themePreference: "light" });
    render(<ThemeToggle />);

    const item = screen.getByRole("button", { name: "深色模式" });
    expect(item).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("theme-icon-moon")).toBeInTheDocument();
    // DESIGN.md forbids native ``title`` tooltips on header controls.
    // DESIGN.md 禁止顶栏控件使用原生 ``title`` 提示。
    expect(item).not.toHaveAttribute("title");
    expect(screen.getByTestId("theme-pref-light")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("theme-pref-light")).not.toHaveAttribute("title");
    expect(screen.getByTestId("theme-pref-dark")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("theme-pref-dark")).not.toHaveAttribute("title");
    expect(screen.getByTestId("theme-pref-system")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("theme-pref-system")).not.toHaveAttribute("title");
  });

  it("shows dark mode as pressed in dark mode", () => {
    useSettingsStore.setState({ theme: "dark", themePreference: "dark" });
    render(<ThemeToggle />);

    expect(screen.getByRole("button", { name: "深色模式" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("theme-pref-dark")).toHaveAttribute("aria-pressed", "true");
  });

  it("toggles theme from light to dark on click", () => {
    useSettingsStore.setState({ theme: "light", themePreference: "light" });
    render(<ThemeToggle />);

    fireEvent.click(screen.getByRole("button", { name: "深色模式" }));

    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(useSettingsStore.getState().themePreference).toBe("dark");
  });

  it("switches between light, dark, and system via segmented selector", () => {
    const mm = createMatchMediaMock(true);
    window.matchMedia = mm.mock;

    useSettingsStore.setState({ theme: "light", themePreference: "light" });
    render(<ThemeToggle />);

    fireEvent.click(screen.getByTestId("theme-pref-dark"));
    expect(useSettingsStore.getState().themePreference).toBe("dark");
    expect(useSettingsStore.getState().theme).toBe("dark");

    fireEvent.click(screen.getByTestId("theme-pref-light"));
    expect(useSettingsStore.getState().themePreference).toBe("light");
    expect(useSettingsStore.getState().theme).toBe("light");

    fireEvent.click(screen.getByTestId("theme-pref-system"));
    expect(useSettingsStore.getState().themePreference).toBe("system");
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(screen.getByTestId("theme-pref-system")).toHaveAttribute("aria-pressed", "true");
  });

  it("renders a compact top-header toggle button in header variant without native title", () => {
    useSettingsStore.setState({ theme: "light", themePreference: "light" });
    render(<ThemeToggle variant="header" />);

    const btn = screen.getByTestId("header-theme-toggle");
    expect(btn).toHaveAttribute("aria-pressed", "false");
    expect(btn).not.toHaveAttribute("title");
    expect(screen.getByTestId("theme-icon-moon")).toBeInTheDocument();

    fireEvent.click(btn);
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(btn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("theme-icon-sun")).toBeInTheDocument();
  });
});

// ========== useDocumentThemeClass Hook Tests ==========

describe("useDocumentThemeClass", () => {
  it("mirrors the stored theme onto the root element", () => {
    useSettingsStore.setState({ theme: "dark", themePreference: "dark" });
    renderHook(() => useDocumentThemeClass());
    expect(document.documentElement).toHaveClass("dark");

    act(() => {
      useSettingsStore.getState().setTheme("light");
    });

    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("sets the class before children's effects read it on mount", () => {
    useSettingsStore.setState({ theme: "dark", themePreference: "dark" });
    const seenByChild: boolean[] = [];
    function ReadsThemeOnMount() {
      useEffect(() => {
        seenByChild.push(document.documentElement.classList.contains("dark"));
      }, []);
      return null;
    }
    function Root() {
      useDocumentThemeClass();
      return <ReadsThemeOnMount />;
    }

    render(<Root />);

    expect(seenByChild).toEqual([true]);
  });

  it("reacts to OS prefers-color-scheme changes when themePreference is 'system'", () => {
    const mm = createMatchMediaMock(false);
    window.matchMedia = mm.mock;

    useSettingsStore.setState({ theme: "light", themePreference: "system" });
    renderHook(() => useDocumentThemeClass());
    expect(document.documentElement).not.toHaveClass("dark");

    act(() => {
      mm.emitChange(true);
    });
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(document.documentElement).toHaveClass("dark");

    act(() => {
      mm.emitChange(false);
    });
    expect(useSettingsStore.getState().theme).toBe("light");
    expect(document.documentElement).not.toHaveClass("dark");

    // Switching back to explicit dark stops listening to OS changes
    act(() => {
      useSettingsStore.getState().setThemePreference("dark");
    });
    expect(document.documentElement).toHaveClass("dark");

    act(() => {
      mm.emitChange(false);
    });
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(document.documentElement).toHaveClass("dark");
  });
});

// ========== useThemeConfig Hook Tests ==========

describe("useThemeConfig", () => {
  it("returns THEME_CONFIG.light when theme is 'light'", () => {
    useSettingsStore.setState({ theme: "light" });
    const { result } = renderHook(() => useThemeConfig());
    expect(result.current).toEqual(THEME_CONFIG.light);
  });

  it("returns THEME_CONFIG.dark when theme is 'dark'", () => {
    useSettingsStore.setState({ theme: "dark" });
    const { result } = renderHook(() => useThemeConfig());
    expect(result.current).toEqual(THEME_CONFIG.dark);
  });

  it("updates when store theme changes", () => {
    useSettingsStore.setState({ theme: "light" });
    const { result } = renderHook(() => useThemeConfig());

    expect(result.current).toEqual(THEME_CONFIG.light);

    act(() => {
      useSettingsStore.getState().setTheme("dark");
    });

    expect(result.current).toEqual(THEME_CONFIG.dark);
  });
});

// ========== Default Theme Tests ==========

describe("Default theme", () => {
  it("DEFAULT_SETTINGS.theme is 'light'", () => {
    expect(DEFAULT_SETTINGS.theme).toBe("light");
    expect(DEFAULT_SETTINGS.themePreference).toBe("light");
  });
});
