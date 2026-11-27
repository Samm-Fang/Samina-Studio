import { useEffect, useLayoutEffect } from "react";
import { useSettingsStore } from "../stores/settingsStore";
import { electronAPI } from "../integrations/electron";
import { useModalOpen } from "./useModalOpen";

/**
 * Mirror the persisted theme onto the root element's ``dark`` class and follow
 * the OS color-scheme media query when ``themePreference === "system"``.
 * 将持久化的主题同步到根元素的 dark 类；当主题偏好设为“跟随系统”时实时响应系统明暗切换。
 */
export function useDocumentThemeClass(): void {
  const theme = useSettingsStore((s) => s.theme);
  const themePreference = useSettingsStore((s) => s.themePreference);
  const modalOpen = useModalOpen(electronAPI?.platform === "win32");

  useEffect(() => {
    if (themePreference !== "system") return;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = (matches: boolean) => {
      const nextTheme: "light" | "dark" = matches ? "dark" : "light";
      if (useSettingsStore.getState().theme !== nextTheme) {
        useSettingsStore.setState({ theme: nextTheme });
      }
    };
    apply(media.matches);
    const onChange = (event: MediaQueryListEvent) => apply(event.matches);
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }
    media.addListener?.(onChange);
    return () => media.removeListener?.(onChange);
  }, [themePreference]);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  useLayoutEffect(() => {
    if (electronAPI?.platform === "win32") electronAPI.setTitlebarTheme?.(theme, modalOpen);
  }, [theme, modalOpen]);
}
