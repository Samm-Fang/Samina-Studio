/**
 * Ephemeral navigation/inspection intent store for jumping from a material preset
 * directly into Material Management -> Recipe Query -> Reachable Gamut.
 * 从耗材预设跳转至「耗材管理 -> 配方查询 -> 可达色域」的轻量级临时意图状态。
 */
import { create } from "zustand";

export const DEFAULT_GAMUT_INSPECTION_LAYERS = 5;
export const DEFAULT_GAMUT_INSPECTION_SUBSTRATE = "white" as const;
export const DEFAULT_GAMUT_INSPECTION_LAYER_HEIGHT_MM = 0.08;

export interface MaterialGamutInspectionRequest {
  requestId: number;
  presetId?: string;
  presetName?: string;
  directoryNames: string[];
  layerCount: number;
  substrate: "white" | "black";
  layerHeightMm: number;
  autoQuery: boolean;
}

interface MaterialGamutIntentState {
  pendingRequest: MaterialGamutInspectionRequest | null;
  nextRequestId: number;
  requestGamutInspection: (
    payload: Omit<MaterialGamutInspectionRequest, "requestId">,
  ) => number;
  consumeGamutInspection: (requestId: number) => void;
  clear: () => void;
}

export const useMaterialGamutIntentStore = create<MaterialGamutIntentState>(
  (set, get) => ({
    pendingRequest: null,
    nextRequestId: 1,

    requestGamutInspection: (payload) => {
      const requestId = get().nextRequestId;
      set({
        nextRequestId: requestId + 1,
        pendingRequest: {
          requestId,
          ...payload,
          directoryNames: [...payload.directoryNames],
        },
      });
      return requestId;
    },

    consumeGamutInspection: (requestId) => {
      const current = get().pendingRequest;
      if (current && current.requestId === requestId) {
        set({ pendingRequest: null });
      }
    },

    clear: () => {
      set({ pendingRequest: null });
    },
  }),
);
