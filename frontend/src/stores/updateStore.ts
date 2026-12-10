/**
 * Shared update-check state for GitHub Releases across HeaderMenu, Settings, and AboutDialog.
 * 顶栏菜单、设置页与关于弹窗共享的 GitHub Releases 检查更新状态。
 */
import { create } from "zustand";
import { version as webVersion } from "../../package.json";
import { checkForUpdates } from "../api/system";
import type { UpdateCheckResponse } from "../api/types";
import { electronAPI } from "../integrations/electron";

export const DEFAULT_GITHUB_RELEASES_URL =
  "https://github.com/Samm-Fang/Samina-Studio/releases";

export type UpdateCheckStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "error";

interface UpdateStoreState {
  status: UpdateCheckStatus;
  currentVersion: string;
  result: UpdateCheckResponse | null;
  errorMessage: string | null;
  checkedAt: string | null;
  dialogOpen: boolean;
  requestEpoch: number;

  resolveCurrentVersion: () => Promise<string>;
  checkUpdates: () => Promise<UpdateCheckResponse | null>;
  openDialog: (autoCheck?: boolean) => void;
  closeDialog: () => void;
  reset: () => void;
}

function extractErrorDetail(error: unknown): string {
  if (error && typeof error === "object" && "response" in error) {
    const resp = (error as { response?: { data?: { detail?: unknown } } }).response;
    const detail = resp?.data?.detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail.trim();
    }
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return "Unable to reach GitHub Releases.";
}

export const useUpdateStore = create<UpdateStoreState>((set, get) => ({
  status: "idle",
  currentVersion: webVersion,
  result: null,
  errorMessage: null,
  checkedAt: null,
  dialogOpen: false,
  requestEpoch: 0,

  resolveCurrentVersion: async () => {
    try {
      const desktopVersion = await electronAPI?.getAppVersion?.();
      if (typeof desktopVersion === "string" && desktopVersion.trim()) {
        const cleaned = desktopVersion.trim();
        set({ currentVersion: cleaned });
        return cleaned;
      }
    } catch {
      // Keep web package version when desktop host IPC is unavailable.
    }
    return get().currentVersion || webVersion;
  },

  checkUpdates: async () => {
    const nextEpoch = get().requestEpoch + 1;
    set({
      status: "checking",
      errorMessage: null,
      requestEpoch: nextEpoch,
    });
    const currentVersion = await get().resolveCurrentVersion();
    try {
      const response = await checkForUpdates(currentVersion);
      if (get().requestEpoch !== nextEpoch) {
        return null;
      }
      set({
        status: response.has_update ? "available" : "up-to-date",
        currentVersion: response.current_version || currentVersion,
        result: response,
        errorMessage: null,
        checkedAt: new Date().toISOString(),
      });
      return response;
    } catch (error) {
      if (get().requestEpoch !== nextEpoch) {
        return null;
      }
      set({
        status: "error",
        errorMessage: extractErrorDetail(error),
        checkedAt: new Date().toISOString(),
      });
      return null;
    }
  },

  openDialog: (autoCheck = true) => {
    set({ dialogOpen: true });
    if (autoCheck && get().status !== "checking") {
      void get().checkUpdates();
    }
  },

  closeDialog: () => {
    set({ dialogOpen: false });
  },

  reset: () => {
    set({
      status: "idle",
      currentVersion: webVersion,
      result: null,
      errorMessage: null,
      checkedAt: null,
      dialogOpen: false,
      requestEpoch: 0,
    });
  },
}));
