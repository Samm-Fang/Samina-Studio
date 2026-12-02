import { create } from "zustand";
import type { VectorizeParams, VectorizeResponse } from "../api/types";
import {
  apiErrorToVisibleMessage,
  buildApiResourceUrl,
  downloadResourceBlob,
} from "../api/client";
import { vectorizeImage } from "../api/vectorizer";

export type VectorizerStylePresetId = "flat" | "detail" | "gradient";

export interface VectorizerDraftEntry {
  params: VectorizeParams;
  isProcessing: boolean;
  error: string | null;
  result: VectorizeResponse | null;
  svgText: string | null;
  svgObjectUrl: string | null;
  sourceWorkingAssetId: string | null;
  abortController: AbortController | null;
}

export const DEFAULT_VECTORIZER_PARAMS: VectorizeParams = {
  color_mode: "auto",
  color_delta_e: 8.0,
  num_colors: 16,
  detail_level: 0.6,
  smoothness: 0.5,
  denoise: "light",
  remove_background: false,
  background_tolerance: 12.0,
  min_region_area: null,
  curve_fit_error: null,
  max_working_pixels: 2_000_000,
  anti_seam_stroke: false,
  anti_seam_stroke_width: 0.35,
};

export const VECTORIZER_STYLE_PRESETS: Record<
  VectorizerStylePresetId,
  Partial<VectorizeParams>
> = {
  flat: {
    color_mode: "auto",
    color_delta_e: 10,
    detail_level: 0.55,
    smoothness: 0.65,
    denoise: "medium",
    min_region_area: null,
    curve_fit_error: null,
  },
  detail: {
    color_mode: "auto",
    color_delta_e: 5,
    detail_level: 0.85,
    smoothness: 0.35,
    denoise: "light",
    min_region_area: null,
    curve_fit_error: null,
  },
  gradient: {
    color_mode: "auto",
    color_delta_e: 6,
    detail_level: 0.7,
    smoothness: 0.7,
    denoise: "strong",
    min_region_area: null,
    curve_fit_error: null,
  },
};

export function createEmptyVectorizerDraft(): VectorizerDraftEntry {
  return {
    params: { ...DEFAULT_VECTORIZER_PARAMS },
    isProcessing: false,
    error: null,
    result: null,
    svgText: null,
    svgObjectUrl: null,
    sourceWorkingAssetId: null,
    abortController: null,
  };
}

export function makeVectorizerDraftKey(
  projectId: string,
  objectId: string | null,
): string {
  return `${projectId}:${objectId ?? "standalone"}`;
}

interface ImageEditorVectorizerStoreState {
  drafts: Record<string, VectorizerDraftEntry>;
  setParam: <K extends keyof VectorizeParams>(
    key: string,
    paramKey: K,
    value: VectorizeParams[K],
  ) => void;
  applyStylePreset: (key: string, presetId: VectorizerStylePresetId) => void;
  resetParams: (key: string) => void;
  submit: (
    key: string,
    file: File,
    sourceWorkingAssetId: string | null,
  ) => Promise<void>;
  cancel: (key: string) => void;
  clearResult: (key: string) => void;
  clearDraft: (key: string) => void;
}

function revokeUrl(url: string | null): void {
  if (url && url.startsWith("blob:")) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors in non-browser test environments
    }
  }
}

export const useImageEditorVectorizerStore =
  create<ImageEditorVectorizerStoreState>((set, get) => ({
    drafts: {},

    setParam: (key, paramKey, value) => {
      set((state) => {
        const current = state.drafts[key] ?? createEmptyVectorizerDraft();
        return {
          drafts: {
            ...state.drafts,
            [key]: {
              ...current,
              params: { ...current.params, [paramKey]: value },
            },
          },
        };
      });
    },

    applyStylePreset: (key, presetId) => {
      const patch = VECTORIZER_STYLE_PRESETS[presetId];
      set((state) => {
        const current = state.drafts[key] ?? createEmptyVectorizerDraft();
        return {
          drafts: {
            ...state.drafts,
            [key]: {
              ...current,
              params: { ...DEFAULT_VECTORIZER_PARAMS, ...patch },
            },
          },
        };
      });
    },

    resetParams: (key) => {
      set((state) => {
        const current = state.drafts[key] ?? createEmptyVectorizerDraft();
        return {
          drafts: {
            ...state.drafts,
            [key]: {
              ...current,
              params: { ...DEFAULT_VECTORIZER_PARAMS },
            },
          },
        };
      });
    },

    submit: async (key, file, sourceWorkingAssetId) => {
      const existing = get().drafts[key] ?? createEmptyVectorizerDraft();
      if (existing.abortController) {
        existing.abortController.abort();
      }
      const controller = new AbortController();
      const paramsSnapshot = { ...existing.params };

      set((state) => {
        const cur = state.drafts[key] ?? createEmptyVectorizerDraft();
        return {
          drafts: {
            ...state.drafts,
            [key]: {
              ...cur,
              isProcessing: true,
              error: null,
              abortController: controller,
            },
          },
        };
      });

      try {
        const result = await vectorizeImage(file, paramsSnapshot, controller.signal);
        if (controller.signal.aborted) return;

        const svgBlob = await downloadResourceBlob(buildApiResourceUrl(result.svg_url));
        if (controller.signal.aborted) return;

        const svgText = await svgBlob.text();
        const svgObjectUrl = URL.createObjectURL(
          new Blob([svgText], { type: "image/svg+xml" }),
        );

        set((state) => {
          const cur = state.drafts[key];
          if (!cur || cur.abortController !== controller) {
            revokeUrl(svgObjectUrl);
            return state;
          }
          revokeUrl(cur.svgObjectUrl);
          return {
            drafts: {
              ...state.drafts,
              [key]: {
                ...cur,
                isProcessing: false,
                error: null,
                result,
                svgText,
                svgObjectUrl,
                sourceWorkingAssetId,
                abortController: null,
              },
            },
          };
        });
      } catch (err: unknown) {
        if (
          controller.signal.aborted ||
          (err instanceof Error && (err.name === "CanceledError" || err.name === "AbortError"))
        ) {
          set((state) => {
            const cur = state.drafts[key];
            if (!cur || cur.abortController !== controller) return state;
            return {
              drafts: {
                ...state.drafts,
                [key]: { ...cur, isProcessing: false, abortController: null },
              },
            };
          });
          return;
        }
        const message = apiErrorToVisibleMessage(err);
        set((state) => {
          const cur = state.drafts[key];
          if (!cur || cur.abortController !== controller) return state;
          return {
            drafts: {
              ...state.drafts,
              [key]: {
                ...cur,
                isProcessing: false,
                error: message,
                abortController: null,
              },
            },
          };
        });
      }
    },

    cancel: (key) => {
      const cur = get().drafts[key];
      if (!cur) return;
      if (cur.abortController) {
        cur.abortController.abort();
      }
      set((state) => {
        const latest = state.drafts[key];
        if (!latest) return state;
        return {
          drafts: {
            ...state.drafts,
            [key]: { ...latest, isProcessing: false, abortController: null },
          },
        };
      });
    },

    clearResult: (key) => {
      set((state) => {
        const cur = state.drafts[key];
        if (!cur) return state;
        revokeUrl(cur.svgObjectUrl);
        return {
          drafts: {
            ...state.drafts,
            [key]: {
              ...cur,
              result: null,
              svgText: null,
              svgObjectUrl: null,
              error: null,
              sourceWorkingAssetId: null,
            },
          },
        };
      });
    },

    clearDraft: (key) => {
      const cur = get().drafts[key];
      if (cur) {
        if (cur.abortController) cur.abortController.abort();
        revokeUrl(cur.svgObjectUrl);
      }
      set((state) => {
        const next = { ...state.drafts };
        delete next[key];
        return { drafts: next };
      });
    },
  }));
