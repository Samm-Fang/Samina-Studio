import { create } from "zustand";
import { useWidgetStore } from "../stores/widgetStore";

export type ImageEditorViewMode = "pixel" | "color2d" | "vectorizer";

interface ImageEditorViewState {
  activeView: ImageEditorViewMode;
  setActiveView: (view: ImageEditorViewMode) => void;
}

export const useImageEditorViewStore = create<ImageEditorViewState>((set) => ({
  activeView: "pixel",
  setActiveView: (view) => set({ activeView: view }),
}));

/** Navigate to the Image Editor workspace and activate a specific sub-view. */
export function openImageEditorView(view: ImageEditorViewMode): void {
  useImageEditorViewStore.getState().setActiveView(view);
  useWidgetStore.getState().setActiveTab("image-editor");
}
