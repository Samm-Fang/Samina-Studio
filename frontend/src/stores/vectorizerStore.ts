import { create } from "zustand";
import type { VectorizeParams, VectorizeResponse } from "../api/types";
import { apiErrorToVisibleMessage } from "../api/client";
import { vectorizeImage } from "../api/vectorizer";

export interface VectorizerState {
  imageFile: File | null;
  imagePreviewUrl: string | null;
  params: VectorizeParams;
  isProcessing: boolean;
  error: string | null;
  result: VectorizeResponse | null;
  abortController: AbortController | null;
}

export interface VectorizerActions {
  setImageFile: (file: File | null) => void;
  setParam: <K extends keyof VectorizeParams>(key: K, value: VectorizeParams[K]) => void;
  submit: () => Promise<void>;
  cancel: () => void;
  reset: () => void;
}

const DEFAULT_PARAMS: VectorizeParams = {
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

const DEFAULT_STATE: Omit<VectorizerState, "params"> = {
  imageFile: null,
  imagePreviewUrl: null,
  isProcessing: false,
  error: null,
  result: null,
  abortController: null,
};

export const useVectorizerStore = create<VectorizerState & VectorizerActions>(
  (set, get) => ({
    ...DEFAULT_STATE,
    params: { ...DEFAULT_PARAMS },

    setImageFile: (file: File | null) => {
      const prev = get().imagePreviewUrl;
      if (prev) URL.revokeObjectURL(prev);

      if (file) {
        const url = URL.createObjectURL(file);
        set({ imageFile: file, imagePreviewUrl: url, result: null, error: null });
      } else {
        set({ imageFile: null, imagePreviewUrl: null, result: null, error: null });
      }
    },

    setParam: (key, value) => {
      set((state) => ({
        params: { ...state.params, [key]: value },
      }));
    },

    submit: async () => {
      const { imageFile, params } = get();
      if (!imageFile) return;

      const controller = new AbortController();
      set({ isProcessing: true, error: null, result: null, abortController: controller });

      try {
        const result = await vectorizeImage(imageFile, params, controller.signal);
        set({ result, isProcessing: false, abortController: null });
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "CanceledError") {
          set({ isProcessing: false, abortController: null });
          return;
        }
        const message = apiErrorToVisibleMessage(err);
        set({ error: message, isProcessing: false, abortController: null });
      }
    },

    cancel: () => {
      const { abortController } = get();
      if (abortController) {
        abortController.abort();
        set({ isProcessing: false, abortController: null });
      }
    },

    reset: () => {
      const { imagePreviewUrl, abortController } = get();
      if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
      if (abortController) abortController.abort();
      set({ ...DEFAULT_STATE, params: { ...DEFAULT_PARAMS } });
    },
  }),
);
