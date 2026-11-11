import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportMaterialSelection } from "../api/types";
import { ColorMode } from "../api/types";
import { assertResourceDownloadAvailable } from "../api/client";
import { useApplicationMenuCommand } from "../integrations/applicationMenu";
import { createModelTextureConversion } from "../modelTexture/configuration";
import { splitConverterSettings } from "../project/converterSettings";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { DEFAULT_STATE } from "../stores/converter";
import { DEFAULT_SETTINGS } from "../stores/settingsStore";
import ModelTextureConversionPanel from "../studio/ModelTextureConversionPanel";
import ModelTextureExportSelection from "../studio/ModelTextureExportSelection";
import ModelTextureOutput from "../studio/ModelTextureOutput";

vi.mock("../i18n/context", () => ({
  useI18n: () => ({ t: (key: string) => key, lang: "en" }),
}));
vi.mock("../api/extractor", () => ({ listGradientCardMaterials: vi.fn() }));
vi.mock("../integrations/applicationMenu", () => ({ useApplicationMenuCommand: vi.fn() }));
vi.mock("../api/client", async original => ({
  ...await original<typeof import("../api/client")>(),
  assertResourceDownloadAvailable: vi.fn(),
}));

function configuration() {
  const shared = splitConverterSettings(exportConverterRecipe(DEFAULT_STATE, DEFAULT_SETTINGS)).plate;
  const recipe = createModelTextureConversion(shared);
  recipe.source!.source_version = "legacy";
  recipe.source!.selected_legacy_lut_names = ["old-kit"];
  recipe.base.lut = { name: "old-kit", color_mode: ColorMode.FOUR_COLOR_RYBW };
  recipe.device.native_filament_profiles = { old: "Old native filament" };
  return recipe;
}

const catalog = {
  luts: [{ name: "new-kit", color_mode: ColorMode.BW, path: "/new-kit.npy" }], nativeBrands: [],
};
const outputProps = () => ({
  active: true, busy: false, canSave: true, previewBlocked: null, hasPreview: true,
  downloadUrl: "/api/files/model-specific", canGenerate: true,
  onSave: vi.fn(), onPreview: vi.fn(), onGenerate: vi.fn(),
  onCheckExport: vi.fn(),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertResourceDownloadAvailable).mockResolvedValue(undefined);
});

describe("independent model configuration and output controls", () => {
  it("initializes conversion only after the explicit copy action", () => {
    const onConfigure = vi.fn();
    const onChange = vi.fn();
    render(<ModelTextureConversionPanel active busy={false} recipe={null} canConfigure artworkIsSvg
      catalog={null} catalogLoading={false} catalogFailed={false} onRetryCatalog={vi.fn()}
      onConfigure={onConfigure} onChange={onChange} />);
    expect(onConfigure).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "model_texture_use_project_configuration" }));
    expect(onConfigure).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("changes the selected LUT in an independent recipe and clears former native mappings", () => {
    const recipe = configuration();
    const original = structuredClone(recipe);
    const onChange = vi.fn();
    render(<ModelTextureConversionPanel active busy={false} recipe={recipe} canConfigure artworkIsSvg
      catalog={catalog} catalogLoading={false} catalogFailed={false} onRetryCatalog={vi.fn()}
      onConfigure={vi.fn()} onChange={onChange} />);
    fireEvent.change(screen.getByRole("combobox", { name: "model_texture_select_lut" }), { target: { value: "new-kit" } });
    const next = onChange.mock.calls[0][0];
    expect(next.base.lut).toEqual({ name: "new-kit", color_mode: ColorMode.BW, path_hint: "/new-kit.npy" });
    expect(next.source.selected_legacy_lut_names).toEqual(["new-kit"]);
    expect(next.device.native_filament_profiles).toEqual({});
    expect(recipe).toEqual(original);
  });

  it("keeps generation disabled until a preview and reports a blocked preview reason", () => {
    const props = { ...outputProps(), hasPreview: false, canGenerate: false, downloadUrl: null,
      previewBlocked: "model_texture_preview_needs_configuration" };
    render(<ModelTextureOutput {...props} />);
    expect(screen.getByRole("button", { name: "model_texture_generate" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "model_texture_preview" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "slicer_download_3mf" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("model_texture_preview_needs_configuration");
    fireEvent.click(screen.getByRole("button", { name: "project_save" }));
    expect(props.onSave).toHaveBeenCalledOnce();
  });

  it("downloads the model-owned URL and disables menu export while its page is hidden", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const props = outputProps();
    const view = render(<ModelTextureOutput {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "model_texture_export_selection" }));
    expect(props.onCheckExport).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "slicer_download_3mf" }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(assertResourceDownloadAvailable).toHaveBeenCalledWith("/api/files/model-specific");
    expect(screen.getByRole("status")).toHaveTextContent("file_save_download_started");
    view.rerender(<ModelTextureOutput {...props} active={false} />);
    expect(vi.mocked(useApplicationMenuCommand).mock.calls.at(-1)?.[2]).toBe(false);
    click.mockRestore();
  });

  it("shows download failures without issuing the download click", async () => {
    vi.mocked(assertResourceDownloadAvailable).mockRejectedValue(new Error("Artifact expired"));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<ModelTextureOutput {...outputProps()} />);
    fireEvent.click(screen.getByRole("button", { name: "slicer_download_3mf" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Artifact expired");
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it("submits only compatible explicit profiles from the model preflight", () => {
    const selection: ExportMaterialSelection = {
      ready: false, slicer_id: "BambuStudio", machine_uid: "machine", nozzle_uid: "0.4",
      device_profile_id: "model-device", machine_profile_id: "machine", build_plate_uid: "plate-a-uid",
      build_plates: [
        { id: "plate-a", build_plate_uid: "plate-a-uid", name: "Plate A", compatible: true },
        { id: "plate-b", build_plate_uid: "plate-b-uid", name: "Plate B", compatible: true },
      ],
      materials: [{
        name: "Cyan", material_type: "PLA", selected_profile_name: null,
        profiles: [
          { name: "Cyan A", material_type: "PLA", vendor: "test", available: true, supported_build_plate_uids: ["plate-a-uid"] },
          { name: "Cyan B", material_type: "PLA", vendor: "test", available: true, supported_build_plate_uids: ["plate-a-uid"] },
        ],
      }],
      issues: [{ code: "native_material_ambiguous", material_index: 0, material_name: "Cyan",
        material_type: "PLA", build_plate_uid: "plate-a-uid", message: "" }],
    };
    const onApply = vi.fn();
    const onCancel = vi.fn();
    render(<ModelTextureExportSelection selection={selection} savedProfiles={{}}
      busy={false} onApply={onApply} onCancel={onCancel} />);
    const apply = screen.getByRole("button", { name: "model_texture_apply_export_selection" });
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "native_material_edit_cancel" }));
    expect(onCancel).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByRole("combobox", { name: /Cyan/ }), { target: { value: "Cyan B" } });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith({ Cyan: "Cyan B" }, "plate-a");
    fireEvent.change(screen.getByRole("combobox", { name: "native_material_build_plate" }), { target: { value: "plate-b" } });
    expect(apply).toBeDisabled();
  });
});
