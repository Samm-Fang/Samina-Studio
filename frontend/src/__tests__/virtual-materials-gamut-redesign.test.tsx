import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/context";
import { MaterialEntryViews } from "../components/MaterialToolsViews";
import MaterialPickerDialog from "../components/ui/MaterialPickerDialog";
import MaterialTdFitCompareCard from "../components/MaterialTdFitCompareCard";
import MaterialGamutPanel from "../components/MaterialGamutPanel";
import type { SavedMaterialLibraryItem } from "../api/types";

const mockListMaterials = vi.fn();
const mockSaveVirtual = vi.fn();
const mockCompareSaved = vi.fn();
const mockQueryGamut = vi.fn();
const mockMatchGamut = vi.fn();

vi.mock("../api/extractor", () => ({
  listGradientCardMaterials: (...args: unknown[]) => mockListMaterials(...args),
  saveVirtualMaterials: (...args: unknown[]) => mockSaveVirtual(...args),
  compareSavedMaterialTdFit: (...args: unknown[]) => mockCompareSaved(...args),
  compareRawMaterialTdFit: vi.fn(),
  queryMaterialGamut: (...args: unknown[]) => mockQueryGamut(...args),
  matchMaterialGamut: (...args: unknown[]) => mockMatchGamut(...args),
  deleteGradientCardMaterial: vi.fn(),
  updateGradientCardMaterial: vi.fn(),
  exportGradientCardMaterials: vi.fn(),
  importGradientCardMaterials: vi.fn(),
  extractGradientCardStageA: vi.fn(),
  saveGradientCardMaterial: vi.fn(),
  rotateExtractorImage: vi.fn(),
}));

const VIRTUAL_MAT: SavedMaterialLibraryItem = {
  material_name: "Virtual Crimson",
  directory_name: "Bambu Lab/Virtual Crimson",
  brand: "Bambu Lab",
  material_type: "PLA BASIC",
  estimated_rgb: [220, 48, 42],
  layer_height_mm: 0.08,
  material_file_url: null,
  verification_count: 0,
  virtual_material: {
    hex_color: "#DC302A",
    td_mm: 4.0,
    model: "saunderson_km_td_v3",
    scattering_s: 5.04,
  },
};

const REAL_MAT: SavedMaterialLibraryItem = {
  material_name: "Basic 红色",
  directory_name: "拓竹/Bambu PLA Basic 红色",
  brand: "拓竹",
  material_type: "PLA BASIC",
  estimated_rgb: [254, 61, 54],
  layer_height_mm: 0.08,
  mean_delta_e: 1.42,
  material_file_url: null,
  verification_count: 1,
  virtual_material: null,
};

function wrap(node: React.ReactNode) {
  return <I18nProvider>{node}</I18nProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockListMaterials.mockResolvedValue({
    status: "ok",
    message: "ok",
    materials: [REAL_MAT, VIRTUAL_MAT],
  });
});

describe("Virtual materials, unified entry switch, read-only TD comparison, and gamut studio", () => {
  it("merges virtual entry into GradientCardExtractPanel via inline switch with full brand/type parity", async () => {
    mockSaveVirtual.mockResolvedValue({
      status: "ok",
      message: "Created 1 virtual materials",
      materials: [VIRTUAL_MAT],
    });

    render(wrap(<MaterialEntryViews />));

    // Inline toggle exists directly inside the entry view (no separate two-tab strip).
    const toggle = screen.getByTestId("toggle-virtual-material-entry");
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByTestId("virtual-material-entry-panel")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("virtual-material-entry-panel")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("virtual-default-brand-input"), {
      target: { value: "Bambu Lab" },
    });
    fireEvent.change(screen.getByTestId("virtual-default-type-input"), {
      target: { value: "PLA Basic" },
    });

    fireEvent.click(screen.getByTestId("virtual-material-save-btn"));

    await waitFor(() => {
      expect(mockSaveVirtual).toHaveBeenCalledTimes(1);
    });
    const sent = mockSaveVirtual.mock.calls[0][0];
    expect(sent[0]).toMatchObject({
      brand: "Bambu Lab",
      material_type: "PLA Basic",
      model: "saunderson_km_td_v3",
    });
    expect(await screen.findByTestId("virtual-material-saved-summary")).toBeInTheDocument();
  });

  it("confirms virtual filament selection immediately without a modal popup and shows a subtle hint", () => {
    const onConfirm = vi.fn();
    render(
      wrap(
        <MaterialPickerDialog
          open
          materials={[REAL_MAT, VIRTUAL_MAT]}
          loading={false}
          initialSelected={[VIRTUAL_MAT.directory_name]}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />,
      ),
    );

    expect(screen.getByTestId("material-picker-virtual-hint")).toBeInTheDocument();
    // Click Done directly — must NOT open alertdialog confirmation modal!
    const doneBtn = screen.getByRole("button", { name: /完成|Done/i });
    fireEvent.click(doneBtn);

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onConfirm).toHaveBeenCalledWith([VIRTUAL_MAT.directory_name]);
  });

  it("runs read-only color + TD fit comparison for a real material", async () => {
    mockCompareSaved.mockResolvedValue({
      status: "ok",
      read_only: true,
      directory_name: REAL_MAT.directory_name,
      material_name: REAL_MAT.material_name,
      is_virtual: false,
      model: "saunderson_km_td_v3",
      layer_height_mm: 0.08,
      max_layers: 10,
      real_equilibrium_rgb: [254, 61, 54],
      real_equilibrium_hex: "#FE3D36",
      reference_rgb: [254, 61, 54],
      reference_hex: "#FE3D36",
      equilibrium_delta_e00: 0.0,
      equilibrium_delta_e76: 0.0,
      real_k: [2.316, 19.656, 29.46],
      reference_k: [2.8, 86.6, 108.1],
      real_anisotropy_ratio: 12.72,
      reference_anisotropy_ratio: 38.6,
      input_td_mm: 4.0,
      estimated_td_mm: 4.42,
      td_ratio: 1.105,
      estimated_scattering_s: 4.08,
      reference_scattering_s: 5.04,
      km_intrinsic_delta_e00: 1.13,
      mean_delta_e00: 1.56,
      max_delta_e00: 2.8,
      white_mean_delta_e00: 1.4,
      black_mean_delta_e00: 1.72,
      fit_grade: "excellent",
      white_layers: [
        {
          layer: 1,
          thickness_mm: 0.08,
          real_rgb: [255, 130, 110],
          real_hex: "#FF826E",
          reference_rgb: [255, 134, 114],
          reference_hex: "#FF8672",
          delta_e00: 1.2,
        },
      ],
      black_layers: [
        {
          layer: 1,
          thickness_mm: 0.08,
          real_rgb: [120, 20, 18],
          real_hex: "#781412",
          reference_rgb: [124, 22, 20],
          reference_hex: "#7C1614",
          delta_e00: 1.4,
        },
      ],
    });

    render(
      wrap(
        <MaterialTdFitCompareCard
          directoryName={REAL_MAT.directory_name}
          defaultHex="#FE3D36"
          layerHeightMm={0.08}
        />,
      ),
    );

    fireEvent.change(screen.getByTestId("td-compare-td-input"), { target: { value: "4.0" } });
    fireEvent.click(screen.getByTestId("td-compare-submit-btn"));

    await waitFor(() => {
      expect(mockCompareSaved).toHaveBeenCalledWith(REAL_MAT.directory_name, {
        hex_color: "#FE3D36",
        td_mm: 4.0,
        layer_height_mm: 0.08,
        max_layers: 10,
      });
    });
    expect(await screen.findByTestId("material-td-fit-compare-result")).toBeInTheDocument();
    expect(screen.getByText(/4\.42 mm/)).toBeInTheDocument();
  });

  it("queries gamut metrics and target-color reachability recipes in MaterialGamutPanel", async () => {
    mockQueryGamut.mockResolvedValue({
      recipe_count: 32,
      hue_coverage_pct: 61.1,
      chroma_max: 78.4,
      elapsed_ms: 14.2,
      cached: false,
      coverage_stats: {
        entry_count: 24,
        plotted_point_count: 24,
        l_range: { min: 22.0, max: 94.0 },
        a_range: { min: -20.0, max: 62.0 },
        b_range: { min: -30.0, max: 54.0 },
        r_range: { min: 20, max: 254 },
        g_range: { min: 30, max: 250 },
        b_rgb_range: { min: 25, max: 245 },
      },
      lab_points: [{ x: 40, y: 20, hex_color: "#C96F78", rgb: [201, 111, 120], label: "1" }],
      lab_points_3d: [{ l: 60, a: 40, b: 20, hex_color: "#C96F78", rgb: [201, 111, 120], label: "1" }],
      lab_hull: [
        { x: -10, y: -10 },
        { x: 50, y: 0 },
        { x: 20, y: 40 },
      ],
      rgb_points: [{ x: 0.2, y: 0.3, hex_color: "#C96F78", rgb: [201, 111, 120], label: "1" }],
    });
    mockMatchGamut.mockResolvedValue({
      status: "ok",
      target_hex: "#C96F78",
      target_rgb: [201, 111, 120],
      target_lab: [58.2, 36.1, 10.4],
      reachable: true,
      best_delta_e00: 1.15,
      matches: [
        {
          hex: "#C86E77",
          rgb: [200, 110, 119],
          lab: [57.9, 35.8, 10.1],
          delta_e00: 1.15,
          recipe_indices: [0, 1, 0, 1, 0],
          recipe_directory_names: [
            REAL_MAT.directory_name,
            VIRTUAL_MAT.directory_name,
            REAL_MAT.directory_name,
            VIRTUAL_MAT.directory_name,
            REAL_MAT.directory_name,
          ],
          recipe_material_names: [
            REAL_MAT.material_name,
            VIRTUAL_MAT.material_name,
            REAL_MAT.material_name,
            VIRTUAL_MAT.material_name,
            REAL_MAT.material_name,
          ],
        },
      ],
    });

    render(wrap(<MaterialGamutPanel />));
    await waitFor(() => expect(mockListMaterials).toHaveBeenCalled());

    // Open picker, select Virtual Crimson, confirm without popup
    fireEvent.click(screen.getByTestId("material-gamut-pick-btn"));
    fireEvent.click(screen.getByText("Virtual Crimson"));
    fireEvent.click(screen.getByRole("button", { name: /完成|Done/i }));

    expect(screen.getByTestId("material-gamut-virtual-hint")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("material-gamut-query-btn"));
    expect(await screen.findByTestId("gamut-kpi-unique-colors")).toHaveTextContent("24");
    expect(screen.getByTestId("material-gamut-lab-chart")).toBeInTheDocument();
    expect(screen.getByTestId("material-gamut-hue-chroma-chart")).toBeInTheDocument();
    expect(screen.getByTestId("material-gamut-hue-lightness-chart")).toBeInTheDocument();

    // Probe target color
    fireEvent.click(screen.getByTestId("gamut-probe-submit-btn"));
    expect(await screen.findByTestId("gamut-probe-result")).toBeInTheDocument();
    expect(screen.getByTestId("material-gamut-lab-chart-target-marker")).toBeInTheDocument();
    expect(screen.getByTestId("material-gamut-hue-chroma-chart-target-marker")).toBeInTheDocument();
    expect(screen.getByTestId("material-gamut-hue-lightness-chart-target-marker")).toBeInTheDocument();
  });
});
