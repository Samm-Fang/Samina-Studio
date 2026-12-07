/**
 * Separated Device / Filament / Process presets & saved Combinations store (P10 / A12).
 *
 * Persisted under Samina's own localStorage namespace (`samina-presets`) so it
 * never overwrites legacy `lumina-*` storage keys.
 * Built-in presets are immutable (`readonly: true`); editing a built-in preset
 * records explicit user overrides until the user saves a new custom preset or
 * updates an existing user preset.
 */

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { invalidateGeneratedArtifacts } from "./generatedArtifactInvalidation";
import {
  BUILTIN_PROCESS_PRESETS,
  BUILTIN_PROCESS_PRESET_STANDARD_ID,
  type ProcessPresetDefinition,
} from "../project/effectiveExportParams";

export interface DevicePreset {
  id: string;
  version: number;
  name: string;
  readonly: boolean;
  printerModel: string;
  slicerSoftware: string;
  nozzleSize: "0.2" | "0.25" | "0.4";
  deviceProfileId: string;
  buildPlateId: string;
  custom3mfTemplateId: string | null;
}

export interface FilamentPreset {
  id: string;
  version: number;
  name: string;
  readonly: boolean;
  sourceVersion: "material" | "legacy" | "native";
  selectedMaterialDirNames: string[];
  materialBackingMaterialDirName: string | null;
  lutNames: string[];
  selectedNativeBrandKey: string;
  selectedNativeDbNames: string[];
  materialDeltaE00Tolerance: number;
}

export interface ExportPresetCombo {
  id: string;
  version: number;
  name: string;
  devicePresetId: string | null;
  filamentPresetId: string | null;
  processPresetId: string;
  processOverrides: Record<string, string>;
}

export interface PresetStoreState {
  activeDevicePresetId: string | null;
  activeFilamentPresetId: string | null;
  activeProcessPresetId: string;
  /** Explicit user overrides on top of the active process preset. */
  activeProcessOverrides: Record<string, string>;
  devicePresets: DevicePreset[];
  filamentPresets: FilamentPreset[];
  userProcessPresets: ProcessPresetDefinition[];
  combos: ExportPresetCombo[];
}

export interface PresetStoreActions {
  getAllProcessPresets: () => ProcessPresetDefinition[];
  getActiveProcessPreset: () => ProcessPresetDefinition;
  hasUnsavedProcessChanges: () => boolean;

  selectProcessPreset: (presetId: string) => void;
  setProcessOverride: (key: string, value: string | null) => void;
  clearProcessOverrides: () => void;
  saveProcessPresetAs: (name: string) => { id: string } | { error: string };
  overwriteUserProcessPreset: (presetId: string) => { ok: true } | { error: string };
  deleteUserProcessPreset: (presetId: string) => { ok: true } | { error: string };

  saveDevicePreset: (preset: Omit<DevicePreset, "id" | "version" | "readonly">) => { id: string } | { error: string };
  selectDevicePreset: (presetId: string | null) => void;
  deleteDevicePreset: (presetId: string) => void;

  saveFilamentPreset: (preset: Omit<FilamentPreset, "id" | "version" | "readonly">) => { id: string } | { error: string };
  selectFilamentPreset: (presetId: string | null) => void;
  deleteFilamentPreset: (presetId: string) => void;

  saveCombo: (name: string) => { id: string } | { error: string };
  applyCombo: (comboId: string) => ExportPresetCombo | null;
  deleteCombo: (comboId: string) => void;
}

export const SAMINA_PRESETS_STORAGE_KEY = "samina-presets";

function createPresetId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function withDefaultProcessSettings(settings: Record<string, string>): Record<string, string> {
  return {
    sparse_infill_density: "100%",
    top_shell_layers: "1",
    top_solid_infill_flow_ratio: "0.955",
    ...settings,
    ...(settings.sparse_infill_density?.trim() ? {} : { sparse_infill_density: "100%" }),
    ...(settings.top_shell_layers?.trim() ? {} : { top_shell_layers: "1" }),
    ...(settings.top_solid_infill_flow_ratio?.trim() ? {} : { top_solid_infill_flow_ratio: "0.955" }),
  };
}

function normalizeOverrides(overrides: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(overrides)) {
    const trimmed = String(value ?? "").trim();
    if (trimmed) {
      out[key] = trimmed;
    }
  }
  return out;
}

const DEFAULT_PRESET_STATE: PresetStoreState = {
  activeDevicePresetId: null,
  activeFilamentPresetId: null,
  activeProcessPresetId: BUILTIN_PROCESS_PRESET_STANDARD_ID,
  activeProcessOverrides: {},
  devicePresets: [],
  filamentPresets: [],
  userProcessPresets: [],
  combos: [],
};

export const usePresetStore = create<PresetStoreState & PresetStoreActions>()(
  persist(
    (set, get) => ({
      ...DEFAULT_PRESET_STATE,

      getAllProcessPresets: () => [
        ...BUILTIN_PROCESS_PRESETS,
        ...get().userProcessPresets,
      ],

      getActiveProcessPreset: () => {
        const all = get().getAllProcessPresets();
        return (
          all.find((p) => p.id === get().activeProcessPresetId) ??
          BUILTIN_PROCESS_PRESETS[0]
        );
      },

      hasUnsavedProcessChanges: () => Object.keys(get().activeProcessOverrides).length > 0,

      selectProcessPreset: (presetId) => {
        const exists = get()
          .getAllProcessPresets()
          .some((preset) => preset.id === presetId);
        if (!exists) return;
        set({
          activeProcessPresetId: presetId,
          activeProcessOverrides: {},
        });
        invalidateGeneratedArtifacts({ preservePreviews: true });
      },

      setProcessOverride: (key, value) => {
        const activePreset = get().getActiveProcessPreset();
        set((state) => {
          const next = { ...state.activeProcessOverrides };
          const cleaned = value === null ? "" : value.trim();
          if (!cleaned || activePreset.settings[key] === cleaned) {
            delete next[key];
          } else {
            next[key] = cleaned;
          }
          return { activeProcessOverrides: next };
        });
        invalidateGeneratedArtifacts({ preservePreviews: true });
      },

      clearProcessOverrides: () => {
        set({ activeProcessOverrides: {} });
        invalidateGeneratedArtifacts({ preservePreviews: true });
      },

      saveProcessPresetAs: (rawName) => {
        const name = rawName.trim();
        if (!name || name.length > 48) {
          return { error: "invalid_name" };
        }
        const all = get().getAllProcessPresets();
        if (all.some((p) => p.name === name)) {
          return { error: "duplicate_name" };
        }
        const active = get().getActiveProcessPreset();
        const mergedSettings = withDefaultProcessSettings({
          ...active.settings,
          ...normalizeOverrides(get().activeProcessOverrides),
        });
        const created: ProcessPresetDefinition = {
          id: createPresetId("user-process"),
          version: 1,
          name,
          readonly: false,
          settings: mergedSettings,
        };
        set((state) => ({
          userProcessPresets: [...state.userProcessPresets, created],
          activeProcessPresetId: created.id,
          activeProcessOverrides: {},
        }));
        return { id: created.id };
      },

      overwriteUserProcessPreset: (presetId) => {
        const target = get().userProcessPresets.find((p) => p.id === presetId);
        if (!target || target.readonly) {
          return { error: "readonly_or_missing" };
        }
        const mergedSettings = withDefaultProcessSettings({
          ...target.settings,
          ...normalizeOverrides(get().activeProcessOverrides),
        });
        set((state) => ({
          userProcessPresets: state.userProcessPresets.map((p) =>
            p.id === presetId
              ? { ...p, version: p.version + 1, settings: mergedSettings }
              : p,
          ),
          activeProcessOverrides: {},
        }));
        return { ok: true };
      },

      deleteUserProcessPreset: (presetId) => {
        const target = get().userProcessPresets.find((p) => p.id === presetId);
        if (!target || target.readonly) {
          return { error: "readonly_or_missing" };
        }
        const wasActive = get().activeProcessPresetId === presetId;
        set((state) => ({
          userProcessPresets: state.userProcessPresets.filter((p) => p.id !== presetId),
          activeProcessPresetId:
            state.activeProcessPresetId === presetId
              ? BUILTIN_PROCESS_PRESET_STANDARD_ID
              : state.activeProcessPresetId,
          activeProcessOverrides:
            state.activeProcessPresetId === presetId ? {} : state.activeProcessOverrides,
        }));
        if (wasActive) {
          invalidateGeneratedArtifacts({ preservePreviews: true });
        }
        return { ok: true };
      },

      saveDevicePreset: (payload) => {
        const name = payload.name.trim();
        if (!name || name.length > 48) return { error: "invalid_name" };
        if (get().devicePresets.some((p) => p.name === name)) return { error: "duplicate_name" };
        const created: DevicePreset = {
          ...payload,
          id: createPresetId("user-device"),
          version: 1,
          name,
          readonly: false,
        };
        set((state) => ({
          devicePresets: [...state.devicePresets, created],
          activeDevicePresetId: created.id,
        }));
        return { id: created.id };
      },

      selectDevicePreset: (presetId) => set({ activeDevicePresetId: presetId }),

      deleteDevicePreset: (presetId) =>
        set((state) => ({
          devicePresets: state.devicePresets.filter((p) => p.id !== presetId),
          activeDevicePresetId:
            state.activeDevicePresetId === presetId ? null : state.activeDevicePresetId,
        })),

      saveFilamentPreset: (payload) => {
        const name = payload.name.trim();
        if (!name || name.length > 48) return { error: "invalid_name" };
        if (get().filamentPresets.some((p) => p.name === name)) return { error: "duplicate_name" };
        const created: FilamentPreset = {
          ...payload,
          id: createPresetId("user-filament"),
          version: 1,
          name,
          readonly: false,
        };
        set((state) => ({
          filamentPresets: [...state.filamentPresets, created],
          activeFilamentPresetId: created.id,
        }));
        return { id: created.id };
      },

      selectFilamentPreset: (presetId) => set({ activeFilamentPresetId: presetId }),

      deleteFilamentPreset: (presetId) =>
        set((state) => ({
          filamentPresets: state.filamentPresets.filter((p) => p.id !== presetId),
          activeFilamentPresetId:
            state.activeFilamentPresetId === presetId ? null : state.activeFilamentPresetId,
        })),

      saveCombo: (rawName) => {
        const name = rawName.trim();
        if (!name || name.length > 48) return { error: "invalid_name" };
        if (get().combos.some((c) => c.name === name)) return { error: "duplicate_name" };
        const state = get();
        const combo: ExportPresetCombo = {
          id: createPresetId("combo"),
          version: 1,
          name,
          devicePresetId: state.activeDevicePresetId,
          filamentPresetId: state.activeFilamentPresetId,
          processPresetId: state.activeProcessPresetId,
          processOverrides: { ...state.activeProcessOverrides },
        };
        set((prev) => ({ combos: [...prev.combos, combo] }));
        return { id: combo.id };
      },

      applyCombo: (comboId) => {
        const combo = get().combos.find((c) => c.id === comboId) ?? null;
        if (!combo) return null;
        const allProcess = get().getAllProcessPresets();
        const validProcessId = allProcess.some((p) => p.id === combo.processPresetId)
          ? combo.processPresetId
          : BUILTIN_PROCESS_PRESET_STANDARD_ID;
        set({
          activeDevicePresetId: combo.devicePresetId,
          activeFilamentPresetId: combo.filamentPresetId,
          activeProcessPresetId: validProcessId,
          activeProcessOverrides: { ...combo.processOverrides },
        });
        invalidateGeneratedArtifacts({ preservePreviews: true });
        return combo;
      },

      deleteCombo: (comboId) =>
        set((state) => ({
          combos: state.combos.filter((c) => c.id !== comboId),
        })),
    }),
    {
      name: SAMINA_PRESETS_STORAGE_KEY,
      version: 1,
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<PresetStoreState>;
        const normalizedUserPresets = Array.isArray(persisted.userProcessPresets)
          ? persisted.userProcessPresets.map((preset) => ({
              ...preset,
              settings: withDefaultProcessSettings(preset.settings ?? {}),
            }))
          : currentState.userProcessPresets;
        return {
          ...currentState,
          ...persisted,
          userProcessPresets: normalizedUserPresets,
        };
      },
    },
  ),
);
