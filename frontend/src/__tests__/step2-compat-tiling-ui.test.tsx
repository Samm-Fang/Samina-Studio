import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("../api/system", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/system")>();
  return {
    ...actual,
    clearCache: vi.fn(),
    getPrinters: vi.fn().mockResolvedValue([]),
    getCustom3mfTemplates: vi.fn().mockResolvedValue([]),
    getSlicers: vi.fn().mockResolvedValue([]),
    saveSettings: vi.fn().mockResolvedValue({ status: "success", message: "saved" }),
  };
});

import { I18nProvider } from "../i18n/context";
import * as workspaceModule from "../project/workspace";
import { createProjectWorkspace } from "../project/workspace";
import { DEFAULT_STATE as CONVERTER_DEFAULT_STATE, useConverterStore } from "../stores/converter";
import {
  DEFAULT_SETTINGS,
  LEGACY_LUMINA_SETTINGS_STORAGE_KEY,
  SAMINA_SETTINGS_STORAGE_KEY,
  useSettingsStore,
} from "../stores/settingsStore";
import ProjectToolbar from "../studio/ProjectToolbar";
import LuminaCompatExportDialog from "../studio/LuminaCompatExportDialog";
import LargeFormatTilingDialog from "../studio/LargeFormatTilingDialog";
import SettingsPanel from "../components/SettingsPanel";

function makePngFile(name = "sample.png", payload = "PNGDATA"): File {
  const bytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10,
    ...Array.from(payload).map((c) => c.charCodeAt(0)),
  ]);
  return new File([bytes], name, { type: "image/png" });
}

function makeSvgFile(name = "vector.svg"): File {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="#ff0000"/></svg>';
  return new File([svg], name, { type: "image/svg+xml" });
}

describe("Round 4 Step 2 & Step 3B UI", () => {
  let workspace: ReturnType<typeof createProjectWorkspace>;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    let urlCounter = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:step2-ui-${++urlCounter}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.stubGlobal(
      "Image",
      class MockImage {
        private _src = "";
        naturalWidth = 100;
        naturalHeight = 80;
        width = 100;
        height = 80;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(value: string) {
          this._src = value;
          if (value) queueMicrotask(() => this.onload?.());
        }
        get src() {
          return this._src;
        }
      },
    );
    useConverterStore.setState({ ...CONVERTER_DEFAULT_STATE });
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, language: "zh" });
    workspace = createProjectWorkspace();
    vi.spyOn(workspaceModule, "getProjectWorkspace").mockReturnValue(workspace);
  });

  afterEach(() => {
    cleanup();
    workspace.disposeRuntime();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("LuminaCompatExportDialog (R13 / A14)", () => {
    it("displays 4 diff categories, updates on target switch, and closes with zero side effects on Cancel", async () => {
      await workspace.importFiles([
        makePngFile("hero.png", "HERO_DATA"),
        makePngFile("badge.png", "BADGE_DATA"),
      ]);
      const docBefore = JSON.stringify(workspace.project.getState().document);
      const pastLenBefore = workspace.project.getState().past.length;
      const exportSpy = vi.spyOn(workspace, "exportLuminaCompat");
      const onClose = vi.fn();

      render(
        <I18nProvider>
          <LuminaCompatExportDialog open={true} onClose={onClose} />
        </I18nProvider>,
      );

      const dialog = screen.getByTestId("lumina-compat-export-dialog");
      expect(dialog).toHaveAttribute("role", "dialog");
      expect(dialog).toHaveAttribute("aria-modal", "true");

      // All 4 categories are rendered
      expect(screen.getByTestId("compat-diff-lossless")).toBeInTheDocument();
      expect(screen.getByTestId("compat-diff-convertible")).toBeInTheDocument();
      const mustDrop = screen.getByTestId("compat-diff-must-drop");
      expect(mustDrop).toBeInTheDocument();
      expect(screen.getByTestId("compat-diff-unexportable")).toBeInTheDocument();
      expect(within(mustDrop).getByText(/excluded|excluded/i)).toBeInTheDocument();

      // Switch to per-object ZIP target -> manifest updates live
      const zipRadio = within(screen.getByTestId("compat-target-zip")).getByRole("radio");
      fireEvent.click(zipRadio);
      expect(screen.getByTestId("compat-diff-convertible")).toHaveTextContent(/ZIP/i);
      expect(within(screen.getByTestId("compat-diff-must-drop")).queryByText(/excluded/i)).not.toBeInTheDocument();

      // Cancel closes with zero side effects
      fireEvent.click(screen.getByTestId("compat-export-cancel-btn"));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(exportSpy).not.toHaveBeenCalled();
      expect(JSON.stringify(workspace.project.getState().document)).toBe(docBefore);
      expect(workspace.project.getState().past).toHaveLength(pastLenBefore);
    });

    it("disables Confirm when unexportable items exist (0 objects) and invokes exportLuminaCompat on Confirm when valid", async () => {
      const onClose = vi.fn();
      const { rerender } = render(
        <I18nProvider>
          <LuminaCompatExportDialog open={true} onClose={onClose} />
        </I18nProvider>,
      );

      expect(screen.getByTestId("compat-export-confirm-btn")).toBeDisabled();
      expect(
        within(screen.getByTestId("compat-diff-unexportable")).getByText(/No objects to export/i),
      ).toBeInTheDocument();

      await act(async () => {
        await workspace.importFiles([makePngFile("solo.png", "SOLO")]);
      });

      rerender(
        <I18nProvider>
          <LuminaCompatExportDialog open={true} onClose={onClose} />
        </I18nProvider>,
      );

      const confirmBtn = screen.getByTestId("compat-export-confirm-btn");
      expect(confirmBtn).toBeEnabled();

      const exportSpy = vi.spyOn(workspace, "exportLuminaCompat").mockResolvedValue(true);
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(exportSpy).toHaveBeenCalledWith("lumina-json-v5-current", {
          exportReport: true,
        });
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe("LargeFormatTilingDialog (R18 / §7.3 / A10)", () => {
    it("shows Native Vector Domain badge for SVG, updates tile grid preview, and calls splitObjectIntoLargeFormatTiles", async () => {
      await workspace.importFiles([makeSvgFile("poster.svg")]);
      const obj = workspace.project.getState().document.objects[0];
      const splitSpy = vi
        .spyOn(workspace, "splitObjectIntoLargeFormatTiles")
        .mockResolvedValue({
          command: { type: "import", sources: [], objects: [] },
          tileObjectIds: ["t1", "t2", "t3", "t4"],
          gridCols: 2,
          gridRows: 2,
          domain: "native-svg",
        });
      const onClose = vi.fn();

      render(
        <I18nProvider>
          <LargeFormatTilingDialog open={true} onClose={onClose} />
        </I18nProvider>,
      );

      expect(screen.getByTestId("large-format-tiling-dialog")).toBeInTheDocument();
      expect(screen.getByTestId("tiling-domain-badge")).toHaveTextContent("原生矢量坐标域");

      fireEvent.change(screen.getByTestId("tiling-tile-width-input"), {
        target: { value: "150" },
      });
      fireEvent.change(screen.getByTestId("tiling-tile-height-input"), {
        target: { value: "100" },
      });
      fireEvent.change(screen.getByTestId("tiling-total-width-input"), {
        target: { value: "300" },
      });
      fireEvent.change(screen.getByTestId("tiling-total-height-input"), {
        target: { value: "200" },
      });

      expect(screen.getByTestId("tiling-grid-preview")).toHaveTextContent("2 × 2 网格（共 4 块）");

      fireEvent.click(screen.getByTestId("tiling-confirm-btn"));
      await waitFor(() => {
        expect(splitSpy).toHaveBeenCalledWith(obj.id, {
          tileWidthMm: 150,
          tileHeightMm: 100,
          totalWidthMm: 300,
          totalHeightMm: 200,
        });
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("shows Raster Pixel Domain badge for raster images and disables confirm on invalid tile width", async () => {
      await workspace.importFiles([makePngFile("photo.png", "PHOTO")]);
      render(
        <I18nProvider>
          <LargeFormatTilingDialog open={true} onClose={() => {}} />
        </I18nProvider>,
      );

      expect(screen.getByTestId("tiling-domain-badge")).toHaveTextContent("位图像素域");

      fireEvent.change(screen.getByTestId("tiling-tile-width-input"), {
        target: { value: "5" },
      });
      expect(screen.getByTestId("tiling-confirm-btn")).toBeDisabled();
    });
  });

  describe("ProjectToolbar (Import Report, Save Conflict, History Truncation, Dialog Triggers)", () => {
    it("shows history truncation badge, dismissible Lumina import report, and Save Conflict modal actions", async () => {
      render(
        <I18nProvider>
          <ProjectToolbar onImport={() => {}} />
        </I18nProvider>,
      );

      // Open Project file picker accepts .sami, .samina, and .json
      const openFileInput = document.querySelector('input[type="file"][accept=".sami,.samina,.json"]');
      expect(openFileInput).not.toBeNull();

      // Tiling disabled when 0 objects
      expect(screen.getByTestId("toolbar-large-format-tiling-btn")).toBeDisabled();
      expect(screen.queryByTestId("history-truncated-badge")).not.toBeInTheDocument();
      expect(screen.queryByTestId("lumina-import-report-banner")).not.toBeInTheDocument();
      expect(screen.queryByTestId("save-conflict-dialog")).not.toBeInTheDocument();

      // Trigger history truncation (> 100 steps)
      act(() => {
        for (let i = 1; i <= 103; i += 1) {
          workspace.project.getState().execute({ type: "rename", name: `Proj-${i}` });
        }
      });
      expect(screen.getByTestId("history-truncated-badge")).toHaveTextContent("3");

      // Show Lumina import report banner & dismiss it
      act(() => {
        workspace.ui.setState({
          lastImportReport: {
            sourceFilename: "sample.lumina.json",
            sourceFormat: "lumina-json",
            sourceSchemaVersion: 5,
            losslessFields: ["source_asset_bytes", "target_dimensions_mm"],
            convertedFields: ["single_recipe_to_samina_object_document"],
            unrecoverableFields: ["legacy_recipe_overrides_without_v5_spatial_masks"],
            warnings: [],
          },
        });
      });
      const reportBanner = screen.getByTestId("lumina-import-report-banner");
      expect(reportBanner).toHaveTextContent("sample.lumina.json");
      expect(reportBanner).toHaveTextContent("无损保留 (2)");
      expect(reportBanner).toHaveTextContent("已转换 (1)");
      expect(reportBanner).toHaveTextContent("无法恢复 (1)");

      fireEvent.click(screen.getByTestId("dismiss-import-report-btn"));
      expect(screen.queryByTestId("lumina-import-report-banner")).not.toBeInTheDocument();

      // Show Save Conflict dialog & invoke resolveSaveConflict
      const resolveSpy = vi
        .spyOn(workspace, "resolveSaveConflict")
        .mockResolvedValue(true);
      act(() => {
        workspace.ui.setState({
          saveConflict: {
            filePath: "D:/Projects/demo.samina.json",
            diskMtimeMs: 123456,
            diskSha256: "abc",
            pendingFilename: "demo.samina.json",
            pendingBlob: new Blob(["{}"], { type: "application/json" }),
            pendingDocument: workspace.project.getState().document,
          },
        });
      });
      const conflictDialog = screen.getByTestId("save-conflict-dialog");
      expect(conflictDialog).toHaveTextContent("D:/Projects/demo.samina.json");

      fireEvent.click(screen.getByTestId("save-conflict-save-as-btn"));
      expect(resolveSpy).toHaveBeenCalledWith("save-as");

      fireEvent.click(screen.getByTestId("save-conflict-overwrite-btn"));
      expect(resolveSpy).toHaveBeenCalledWith("overwrite");

      fireEvent.click(screen.getByTestId("save-conflict-cancel-btn"));
      expect(resolveSpy).toHaveBeenCalledWith("cancel");
    });
  });

  describe("SettingsPanel legacy Lumina migration banner", () => {
    it("displays migration banner when legacy lumina-settings exist and shows report after one-time import", () => {
      const legacyPayload = JSON.stringify({
        state: {
          language: "zh",
          theme: "dark",
          printerModel: "bambu-x1c",
          legacyUnknownOption: "keep-out",
        },
        version: 1,
      });
      localStorage.setItem(LEGACY_LUMINA_SETTINGS_STORAGE_KEY, legacyPayload);
      useSettingsStore.setState({ migratedFromLuminaAt: null, theme: "light" });

      render(
        <I18nProvider>
          <SettingsPanel />
        </I18nProvider>,
      );

      const banner = screen.getByTestId("legacy-settings-migration-banner");
      expect(banner).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("import-legacy-settings-btn"));

      const report = screen.getByTestId("legacy-settings-migration-report");
      expect(report).toHaveTextContent("已迁移字段：4");
      expect(report).toHaveTextContent("已忽略未知字段：1");
      expect(report).toHaveTextContent("旧版 lumina-settings 已完整保留");
      expect(useSettingsStore.getState().theme).toBe("dark");
      expect(localStorage.getItem(LEGACY_LUMINA_SETTINGS_STORAGE_KEY)).toBe(legacyPayload);
      expect(localStorage.getItem(SAMINA_SETTINGS_STORAGE_KEY)).toContain('"theme":"dark"');

      fireEvent.click(screen.getByTestId("dismiss-legacy-migration-btn"));
      expect(screen.queryByTestId("legacy-settings-migration-banner")).not.toBeInTheDocument();
    });
  });
});
