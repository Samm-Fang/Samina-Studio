import { create } from "zustand";
import type { VectorizeParams, VectorizeResponse } from "../api/types";
import {
  apiErrorToVisibleMessage,
  buildApiResourceUrl,
  downloadResourceBlob,
} from "../api/client";
import { vectorizeImage } from "../api/vectorizer";

export type VectorizerStylePresetId = "flat" | "detail" | "lineart";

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
  num_colors: 0,
  smoothness: 0.5,
  detail_level: -1,
  svg_enable_stroke: true,
  svg_stroke_width: 0.5,
  thin_line_max_radius: 2.5,
  enable_coverage_fix: true,
  min_coverage_ratio: 0.998,
  smoothing_spatial: 15,
  smoothing_color: 25,
  max_working_pixels: 3000000,
  slic_region_size: 20,
  edge_sensitivity: 0.8,
  refine_passes: 6,
  enable_antialias_detect: false,
  aa_tolerance: 10,
  curve_fit_error: 0.8,
  contour_simplify: 0.45,
  merge_segment_tolerance: 0.05,
  min_region_area: 50,
  max_merge_color_dist: 200,
  min_contour_area: 10,
  min_hole_area: 4,
};

export const VECTORIZER_STYLE_PRESETS: Record<
  VectorizerStylePresetId,
  Partial<VectorizeParams>
> = {
  flat: {
    num_colors: 8,
    smoothness: 0.65,
    detail_level: 0.35,
    svg_enable_stroke: true,
    svg_stroke_width: 0.5,
    curve_fit_error: 0.9,
    contour_simplify: 0.5,
    min_region_area: 60,
  },
  detail: {
    num_colors: 0,
    smoothness: 0.3,
    detail_level: 0.85,
    svg_enable_stroke: true,
    svg_stroke_width: 0.35,
    curve_fit_error: 0.45,
    contour_simplify: 0.25,
    min_region_area: 20,
  },
  lineart: {
    num_colors: 4,
    smoothness: 0.4,
    detail_level: 0.75,
    svg_enable_stroke: true,
    svg_stroke_width: 0.6,
    thin_line_max_radius: 3.0,
    curve_fit_error: 0.5,
    contour_simplify: 0.3,
    min_region_area: 15,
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
