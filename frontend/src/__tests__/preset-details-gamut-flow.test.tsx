/**
 * End-to-end frontend flow test: clicking "详细信息" on a material preset card
 * opens MaterialRecipeViews directly on the Reachable Gamut tab and auto-runs
 * the 5-layer white-substrate gamut query.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listMaterialsMock, queryGamutMock } = vi.hoisted(() => ({
  listMaterialsMock: vi.fn(),
  queryGamutMock: vi.fn(),
}));

vi.mock("../api/extractor", async () => {
  const actual = await vi.importActual<typeof import("../api/extractor")>("../api/extractor");
  return {
    ...actual,
    listGradientCardMaterials: listMaterialsMock,
    queryMaterialGamut: queryGamutMock,
  };
});

import { MaterialRecipeViews } from "../components/MaterialToolsViews";
import { useMaterialGamutIntentStore } from "../stores/materialGamutIntentStore";

describe("Preset Details -> Reachable Gamut auto-display", () => {
  beforeEach(() => {
    useMaterialGamutIntentStore.getState().clear();
    listMaterialsMock.mockReset();
    queryGamutMock.mockReset();

    listMaterialsMock.mockResolvedValue({
      status: "success",
      materials: [
        {
          material_name: "Red PLA",
          directory_name: "JAYO/red-pla",
          brand: "JAYO",
          material_type: "PLA",
          material_file_url: "/api/files/red",
          stage_a_params_url: "/api/files/red-a",
          created_at: "2026-04-17T00:00:00Z",
          updated_at: "2026-04-17T00:00:00Z",
          estimated_rgb: [210, 45, 45],
          layer_height_mm: 0.08,
          mean_delta_e: 1.2,
          verification_count: 1,
          verification_history: [],
        },
        {
          material_name: "White PLA",
          directory_name: "JAYO/white-pla",
          brand: "JAYO",
          material_type: "PLA",
          material_file_url: "/api/files/white",
          stage_a_params_url: "/api/files/white-a",
          created_at: "2026-04-17T00:00:00Z",
          updated_at: "2026-04-17T00:00:00Z",
          estimated_rgb: [245, 245, 245],
          layer_height_mm: 0.08,
          mean_delta_e: 0.8,
          verification_count: 2,
          verification_history: [],
        },
      ],
    });

    queryGamutMock.mockResolvedValue({
      status: "success",
      material_names: ["Red PLA", "White PLA"],
      directory_names: ["JAYO/red-pla", "JAYO/white-pla"],
      layer_count: 5,
      layer_height_mm: 0.08,
      substrate: "white",
      recipe_count: 32,
      elapsed_ms: 14,
      cached: false,
      hue_coverage_pct: 42.5,
      chroma_max: 68.2,
      coverage_stats: {
        entry_count: 24,
        plotted_point_count: 24,
        l_range: { min: 25, max: 96 },
        a_range: { min: -5, max: 62 },
        b_range: { min: -4, max: 32 },
      },
      lab_points: [{ x: 30, y: 12, hex_color: "#D22D2D", rgb: [210, 45, 45] }],
      lab_hull: [],
      rgb_points: [{ x: 210, y: 45, hex_color: "#D22D2D", rgb: [210, 45, 45] }],
      lab_points_3d: [{ l: 50, a: 30, b: 12, hex_color: "#D22D2D", rgb: [210, 45, 45] }],
    });
  });

  it("opens directly on Reachable Gamut and auto-queries 5-layer white-base gamut for the preset", async () => {
    useMaterialGamutIntentStore.getState().requestGamutInspection({
      presetId: "preset-1",
      presetName: "红白基础套装",
      directoryNames: ["JAYO/red-pla", "JAYO/white-pla"],
      layerCount: 5,
      substrate: "white",
      layerHeightMm: 0.08,
      autoQuery: true,
    });

    render(<MaterialRecipeViews />);

    // Gamut panel is active immediately without needing to click the sub-tab
    expect(screen.getByTestId("material-gamut-panel")).toBeVisible();
    expect(screen.getByTestId("material-gamut-preset-banner")).toHaveTextContent(
      "红白基础套装",
    );

    await waitFor(() => {
      expect(queryGamutMock).toHaveBeenCalledTimes(1);
    });
    expect(queryGamutMock).toHaveBeenCalledWith(
      {
        directory_names: ["JAYO/red-pla", "JAYO/white-pla"],
        layer_count: 5,
        layer_height_mm: 0.08,
        substrate: "white",
      },
      expect.any(AbortSignal),
    );

    await waitFor(() => {
      expect(screen.getByTestId("gamut-kpi-unique-colors")).toHaveTextContent("24");
    });
    expect(useMaterialGamutIntentStore.getState().pendingRequest).toBeNull();
  });
});
