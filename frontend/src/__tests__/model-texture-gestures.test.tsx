import { webcrypto } from "node:crypto";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { ModelSurfaceSelectResponse, ModelSurfaceUploadResponse } from "../api/types";
import type ModelTextureCanvas from "../components/modelSurface/ModelTextureCanvas";
import { createModelTextureDocument } from "../modelTexture/document";
import { createModelTextureWorkspace } from "../modelTexture/workspace";
import { createProject } from "../project/document";
import { ProjectAssets } from "../project/importFiles";
import { createProjectStore } from "../project/store";
import type { PlatePlan } from "../project/types";
import ModelTextureWorkspacePage from "../studio/ModelTextureWorkspacePage";

let context: Awaited<ReturnType<typeof setup>>;
let selector: ComponentProps<typeof ModelTextureCanvas>["selector"];
vi.mock("../project/workspace", () => ({ getProjectWorkspace: () => context }));
vi.mock("../i18n/context", () => ({ useI18n: () => ({ t: (key: string) => key, lang: "en" }) }));
vi.mock("../hooks/useSessionLease", () => ({ useSessionLease: vi.fn() }));
vi.mock("../integrations/applicationMenu", () => ({ useApplicationMenuCommand: vi.fn() }));
vi.mock("../studio/ModelTextureConversionPanel", () => ({ default: () => null }));
vi.mock("../components/modelSurface/ModelTextureCanvas", () => ({
  default: (props: ComponentProps<typeof ModelTextureCanvas>) => {
    selector = props.selector;
    return <div data-testid="gesture-canvas" data-placement={JSON.stringify(selector.placement)}
      data-rotation={JSON.stringify(selector.modelRotation)} data-artwork-kind={selector.artworkAsset?.kind} />;
  },
}));

const plate: PlatePlan = { widthMm: 200, heightMm: 200, materialSlots: [], recipeLibraryVersion: null,
  zBoundariesUm: [], stackingDirection: "bottom-to-top", presets: { device: null, material: null, process: null } };
async function setup() {
  const assets = new ProjectAssets();
  const modelFile = new File(["solid model"], "model.stl");
  const artworkFile = new File(["<svg/>"], "art.svg", { type: "image/svg+xml" });
  const model = createModelTextureDocument();
  model.model = { assetId: await assets.add(modelFile), filename: modelFile.name, byteLength: modelFile.size };
  model.artwork = { assetId: await assets.add(artworkFile), filename: artworkFile.name,
    byteLength: artworkFile.size, width: 20, height: 10 };
  model.selection = { faceIndex: 2, faceIndices: [2, 3] };
  const project = createProjectStore({ ...createProject("gestures", "Gesture project", plate), modelTexture: model });
  const upload: ModelSurfaceUploadResponse = { status: "ok", model_file_id: "model-1", warnings: [], surface_candidates: [],
    summary: { vertex_count: 8, face_count: 12, bounds_min_mm: [0, 0, 0], bounds_max_mm: [20, 10, 2],
      extents_mm: [20, 10, 2], is_watertight: true, is_winding_consistent: true, body_count: 1, unit_warning: null } };
  const surface: ModelSurfaceSelectResponse = { status: "ok", selection_id: "surface-1", warnings: [],
    selection: { face_indices: [2, 3], normal: [0, 0, 1], plane_origin: [0, 0, 2], face_count: 2, area_mm2: 200 },
    footprint: { bounds_width_mm: 20, bounds_height_mm: 10 } };
  const modelTexture = createModelTextureWorkspace(project, assets,
    { upload: vi.fn().mockResolvedValue(upload), select: vi.fn().mockResolvedValue(surface) });
  modelTexture.runtime.setState({ upload, surface });
  return { assets, project, modelTexture,
    ui: createStore(() => ({ busy: false, error: null, saved: false, recovery: null })),
    save: vi.fn(), undo: async () => project.getState().undo(), redo: async () => project.getState().redo(), open: vi.fn() };
}

beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:artwork");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  context = await setup();
});
afterEach(() => { context.modelTexture.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("model texture local transform transactions", () => {
  it("previews many placement updates locally, commits once, and restores with undo/redo", () => {
    render(<ModelTextureWorkspacePage active />);
    const original = context.project.getState().document;
    act(() => { expect(selector.onTransformGestureStart!("placement")).toBe(true); });
    act(() => {
      selector.onUpdatePlacement!({ offset_x_mm: 2 });
      selector.onUpdatePlacement!({ offset_x_mm: 6, scale: 1.8 });
      selector.onUpdatePlacement!({ rotation_deg: 25 });
    });
    expect(selector.placement).toMatchObject({ offset_x_mm: 6, scale: 1.8, rotation_deg: 25 });
    expect(context.project.getState().document).toBe(original);
    expect(context.project.getState().past).toHaveLength(0);
    expect(screen.getByRole("button", { name: "project_save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "model_texture_generate" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "project_save" }));
    expect(context.save).not.toHaveBeenCalled();
    act(() => selector.onTransformGestureEnd!("placement", false));
    const changed = context.project.getState().document;
    expect(changed.modelTexture!.placement).toMatchObject({ offset_x_mm: 6, scale: 1.8, rotation_deg: 25 });
    expect(context.project.getState().past).toHaveLength(1);
    act(() => context.project.getState().undo());
    expect(context.project.getState().document).toBe(original);
    expect(selector.placement).toEqual(original.modelTexture!.placement);
    act(() => context.project.getState().redo());
    expect(context.project.getState().document).toBe(changed);
    expect(selector.placement).toEqual(changed.modelTexture!.placement);
  });

  it("rolls rotation back on cancel and keeps the baked preview until a committed change", () => {
    context.modelTexture.runtime.setState({ preview: { session_id: "preview-1", status: "ok", message: "",
      preview_url: "/preview.png", preview_glb_url: null, palette: [], dimensions: { width: 20, height: 10 }, warnings: [] } });
    render(<ModelTextureWorkspacePage active />);
    const original = context.project.getState().document;
    expect(selector.artworkAsset?.kind).toBe("surface-uv");
    act(() => { selector.onTransformGestureStart!("rotation"); });
    act(() => selector.onUpdateModelRotation!({ x_deg: 30, y_deg: 40, z_deg: 50 }));
    expect(selector.modelRotation).toEqual({ x_deg: 30, y_deg: 40, z_deg: 50 });
    expect(selector.artworkAsset?.kind).toBe("source-image");
    expect(context.project.getState().document).toBe(original);
    act(() => selector.onTransformGestureEnd!("rotation", true));
    expect(context.project.getState().past).toHaveLength(0);
    expect(selector.modelRotation).toEqual(original.modelTexture!.rotation);
    expect(selector.artworkAsset?.kind).toBe("surface-uv");
    expect(context.modelTexture.runtime.getState().preview?.session_id).toBe("preview-1");
    act(() => { selector.onTransformGestureStart!("rotation"); });
    act(() => selector.onUpdateModelRotation!({ x_deg: 5, y_deg: 10, z_deg: 15 }));
    act(() => selector.onTransformGestureEnd!("rotation", false));
    expect(context.project.getState().past).toHaveLength(1);
    expect(context.project.getState().document.modelTexture!.rotation).toEqual({ x_deg: 5, y_deg: 10, z_deg: 15 });
    expect(context.modelTexture.runtime.getState().preview).toBeNull();
  });

  it.each(["selection", "replace", "undo-redo"] as const)("revokes a gesture after external %s and ignores late updates", kind => {
    render(<ModelTextureWorkspacePage active />);
    act(() => context.modelTexture.setPlacement({ offset_x_mm: 1 }));
    act(() => { selector.onTransformGestureStart!("placement"); });
    act(() => selector.onUpdatePlacement!({ offset_x_mm: 9 }));
    act(() => {
      const state = context.project.getState();
      if (kind === "selection") state.execute({ type: "set-model-texture", document: {
        ...state.document.modelTexture!, selection: { faceIndex: 8, faceIndices: [8, 9] } } });
      else if (kind === "replace") state.replace({ ...state.document, id: "other-project" });
      else { state.undo(); context.project.getState().redo(); }
    });
    const external = context.project.getState();
    act(() => selector.onUpdatePlacement!({ offset_x_mm: 27 }));
    act(() => selector.onTransformGestureEnd!("placement", false));
    expect(context.project.getState().document).toBe(external.document);
    expect(context.project.getState().past).toHaveLength(external.past.length);
    expect(context.project.getState().document.modelTexture!.placement.offset_x_mm).toBe(1);
  });

  it("keeps ordinary numeric edits as single history steps and cancels drafts when hidden", () => {
    const view = render(<ModelTextureWorkspacePage active />);
    const input = screen.getByRole("spinbutton", { name: "model_surface_offset_x" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.blur(input);
    expect(context.project.getState().past).toHaveLength(1);
    expect(context.project.getState().document.modelTexture!.placement.offset_x_mm).toBe(3);
    act(() => { selector.onTransformGestureStart!("placement"); });
    act(() => selector.onUpdatePlacement!({ offset_x_mm: 10 }));
    view.rerender(<ModelTextureWorkspacePage active={false} />);
    expect(context.project.getState().past).toHaveLength(1);
    expect(context.project.getState().document.modelTexture!.placement.offset_x_mm).toBe(3);
  });
});
