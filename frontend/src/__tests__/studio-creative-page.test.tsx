import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { ModelingMode } from "../api/types";
import { getProjectWorkspace } from "../project/workspace";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";
import CreativeCustomPage, {
  buildCreativeDraftKey,
  useCreativeDraftStore,
  type PuzzleDraftSnapshot,
} from "../studio/CreativeCustomPage";

function makeSvgFile(name: string, viewBox = "0 0 120 60"): File {
  return new File(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path fill="#e6442c" d="M0 0H120V60H0Z"/></svg>`,
    ],
    name,
    { type: "image/svg+xml" },
  );
}

describe("CreativeCustomPage", () => {
  beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:creative-test");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    useCreativeDraftStore.getState().clearAll();
    useConverterStore.setState({ ...DEFAULT_STATE });
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, language: "zh" });
  });

  afterEach(async () => {
    const workspace = getProjectWorkspace();
    workspace.bridge.clearBinding();
    const docs = workspace.project.getState().document.objects;
    for (const obj of docs) {
      workspace.project.getState().execute({ type: "delete", objectId: obj.id });
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders dedicated preview and parameter panels for puzzle, relief, and cloisonne tools", () => {
    useConverterStore.setState({
      puzzleEnabled: true,
      puzzleSizingMode: "grid",
      puzzleRows: 4,
      puzzleCols: 5,
      target_width_mm: 100,
      target_height_mm: 80,
      enable_relief: true,
      spacer_thick: 0.8,
      heightmap_max_height: 3.2,
      color_height_map: { FFAA00: 2.4, "334455": 1.2 },
      enable_cloisonne: true,
      wire_width_mm: 0.6,
      wire_height_mm: 0.4,
      modeling_mode: ModelingMode.HIGH_FIDELITY,
    });

    const onBack = vi.fn();
    const { rerender } = render(
      <CreativeCustomPage tool="puzzle" onBack={onBack} />,
    );

    expect(screen.getByTestId("creative-custom-page")).toHaveAttribute(
      "data-creative-tool",
      "puzzle",
    );
    expect(screen.getByTestId("creative-preview-puzzle")).toBeInTheDocument();
    expect(screen.getByText("全盘 Z 层计划共享")).toBeInTheDocument();
    expect(screen.getByText("20 块")).toBeInTheDocument();
    expect(screen.getByText("20.0 × 20.0 mm")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "启用拼图模式" }),
    ).toBeInTheDocument();

    rerender(<CreativeCustomPage tool="relief" onBack={onBack} />);
    expect(screen.getByTestId("creative-custom-page")).toHaveAttribute(
      "data-creative-tool",
      "relief",
    );
    expect(screen.getByTestId("creative-preview-relief")).toBeInTheDocument();
    expect(screen.getByTestId("relief-color-height-bars")).toBeInTheDocument();
    expect(
      screen.getByText("底板 0.80 mm + 浮雕 3.20 mm = 4.00 mm"),
    ).toBeInTheDocument();
    expect(screen.getByText("#FFAA00")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "启用浮雕" }),
    ).toBeInTheDocument();

    rerender(<CreativeCustomPage tool="cloisonne" onBack={onBack} />);
    expect(screen.getByTestId("creative-custom-page")).toHaveAttribute(
      "data-creative-tool",
      "cloisonne",
    );
    expect(screen.getByTestId("creative-preview-cloisonne")).toBeInTheDocument();
    expect(screen.getByTestId("cloisonne-cross-section")).toBeInTheDocument();
    expect(screen.getByText("0.60 mm")).toBeInTheDocument();
    expect(screen.getByText("0.40 mm")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "启用掐丝珐琅" }),
    ).toBeInTheDocument();
  });

  it("preserves unapplied per-object drafts across object switching and navigating back", async () => {
    const workspace = getProjectWorkspace();
    expect(
      await workspace.importFiles([
        makeSvgFile("alpha.svg", "0 0 100 100"),
        makeSvgFile("beta.svg", "0 0 80 80"),
      ]),
    ).toBe(true);
    await workspace.bridge.flush();

    const objects = workspace.project.getState().document.objects;
    expect(objects).toHaveLength(2);
    const [alpha, beta] = objects;
    const projectId = workspace.project.getState().document.id;

    // Import activates alpha (index 0); switch explicitly to alpha to confirm.
    await workspace.activate(alpha.id);
    const onBack = vi.fn();

    const view = render(<CreativeCustomPage tool="puzzle" onBack={onBack} />);

    // Modify puzzle parameter on alpha (unapplied draft).
    fireEvent.click(screen.getByRole("switch", { name: "启用拼图模式" }));
    act(() => {
      useConverterStore.getState().setPuzzleSizingMode("grid");
      useConverterStore.getState().setPuzzleRows(6);
    });

    await waitFor(() => {
      const entry =
        useCreativeDraftStore.getState().entries[
          buildCreativeDraftKey(projectId, alpha.id, "puzzle")
        ];
      expect(entry?.dirty).toBe(true);
      expect((entry?.draft as PuzzleDraftSnapshot).puzzleEnabled).toBe(true);
      expect((entry?.draft as PuzzleDraftSnapshot).puzzleRows).toBe(6);
    });

    // Switch target object to beta via toolbar selector.
    const objectSelect = screen.getByRole("combobox", { name: "目标对象" });
    fireEvent.change(objectSelect, { target: { value: beta.id } });

    await waitFor(() => {
      expect(workspace.project.getState().selectedObjectId).toBe(beta.id);
      expect(objectSelect).toBeEnabled();
      // Beta should start clean with its own settings, not inherit alpha's draft.
      expect(useConverterStore.getState().puzzleEnabled).toBe(false);
    });

    // Switch back to alpha; alpha's unapplied draft must be restored!
    fireEvent.change(objectSelect, { target: { value: alpha.id } });
    await waitFor(() => {
      expect(workspace.project.getState().selectedObjectId).toBe(alpha.id);
      expect(objectSelect).toBeEnabled();
      expect(useConverterStore.getState().puzzleEnabled).toBe(true);
      expect(useConverterStore.getState().puzzleRows).toBe(6);
    });

    // Click "返回工作台" -> calls onBack without losing draft, and re-mounting restores draft.
    fireEvent.click(screen.getByRole("button", { name: "返回工作台" }));
    expect(onBack).toHaveBeenCalledOnce();

    view.unmount();
    act(() => {
      useConverterStore.setState({ puzzleEnabled: false, puzzleRows: 3 });
    });

    render(<CreativeCustomPage tool="puzzle" onBack={onBack} />);
    await waitFor(() => {
      expect(useConverterStore.getState().puzzleEnabled).toBe(true);
      expect(useConverterStore.getState().puzzleRows).toBe(6);
    });

    // Reset draft restores confirmed baseline (false, 3).
    fireEvent.click(screen.getByRole("button", { name: "重置当前草稿" }));
    expect(useConverterStore.getState().puzzleEnabled).toBe(false);

    // Enable again and click "应用到当前对象" -> flushes to workspace.bridge & commits to project.
    fireEvent.click(screen.getByRole("switch", { name: "启用拼图模式" }));
    const flushSpy = vi.spyOn(workspace.bridge, "flush");
    fireEvent.click(screen.getByRole("button", { name: "应用到当前对象" }));

    await waitFor(() => {
      expect(flushSpy).toHaveBeenCalledOnce();
      const updatedAlpha = workspace.project
        .getState()
        .document.objects.find((o) => o.id === alpha.id);
      expect(updatedAlpha?.converterSettings?.features.puzzle.puzzle_enabled).toBe(
        true,
      );
    });
  });

  it("shows explicit vector compatibility notice on cloisonne page and allows switching to high-fidelity bitmap", () => {
    useConverterStore.setState({
      modeling_mode: ModelingMode.VECTOR,
      enable_cloisonne: false,
    });

    render(<CreativeCustomPage tool="cloisonne" onBack={vi.fn()} />);

    const warning = screen.getByTestId("cloisonne-vector-warning");
    expect(warning).toBeInTheDocument();
    expect(warning).toHaveTextContent("矢量模式");

    // In vector mode, cloisonne enable switch is disabled.
    expect(
      screen.getByRole("switch", { name: "启用掐丝珐琅" }),
    ).toBeDisabled();

    // Clicking the one-click switch button transitions to high-fidelity bitmap mode.
    fireEvent.click(screen.getByTestId("cloisonne-switch-bitmap-btn"));

    expect(useConverterStore.getState().modeling_mode).toBe(
      ModelingMode.HIGH_FIDELITY,
    );
    expect(
      screen.queryByTestId("cloisonne-vector-warning"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "启用掐丝珐琅" }),
    ).toBeEnabled();
  });
});
