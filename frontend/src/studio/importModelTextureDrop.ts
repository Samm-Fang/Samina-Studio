import { getProjectWorkspace } from "../project/workspace";
import { useWidgetStore } from "../stores/widgetStore";

export async function openModelTextureFromDrop(model: File, artwork?: File): Promise<void> {
  const workspace = getProjectWorkspace();
  const editor = workspace.modelTexture;
  if (workspace.ui.getState().busy || editor.runtime.getState().busy) return;
  const epoch = workspace.project.getState().projectEpoch;
  useWidgetStore.getState().setActiveTab("model-texture");
  if (await editor.uploadModel(model) && artwork && workspace.project.getState().projectEpoch === epoch) {
    await editor.importArtwork(artwork);
  }
}
