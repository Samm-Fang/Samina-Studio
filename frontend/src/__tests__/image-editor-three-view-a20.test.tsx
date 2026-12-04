import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { I18nProvider } from "../i18n/context";
import TabNavBar, { resolvePrimaryTab } from "../components/widget/TabNavBar";
import ImageEditorWorkspacePage from "../studio/ImageEditorWorkspacePage";
import { useImageEditorViewStore } from "../studio/imageEditorViewStore";
import { useImageEditorVectorizerStore } from "../studio/imageEditorVectorizerStore";
import { imageEditorDraftStore } from "../studio/imageEditorProcessor";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  useConverterStore.setState({ ...DEFAULT_STATE });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS });
  useImageEditorViewStore.setState({ activeView: "pixel" });
  useImageEditorVectorizerStore.setState({ drafts: {} });
  imageEditorDraftStore.setState({ drafts: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("P14 / A20 Three-View Image Editor & Top Nav Convergence", () => {
  it("removes standalone vectorizer tab from top bar and maps legacy vectorizer route to image-editor", () => {
    const onTabChange = vi.fn();
    render(
      <I18nProvider>
        <TabNavBar activeTab="converter" onTabChange={onTabChange} />
      </I18nProvider>,
    );

    expect(screen.queryByTestId("tab-vectorizer")).not.toBeInTheDocument();
    expect(screen.getByTestId("tab-image-editor")).toBeInTheDocument();
    expect(resolvePrimaryTab("vectorizer")).toBe("image-editor");
  });

  it("renders three-view switcher + import button, shows manual Match Colors button when View 2 has no preview, and supports View 3", () => {
    const png = new File([new Uint8Array([137, 80, 78, 71])], "sample.png", {
      type: "image/png",
    });
    useConverterStore.setState({ imageFile: png, sessionId: null, previewImageUrl: null });

    const submitPreviewSpy = vi.fn().mockResolvedValue(undefined);
    useConverterStore.setState({ submitPreview: submitPreviewSpy });

    render(
      <I18nProvider>
        <ImageEditorWorkspacePage onBack={vi.fn()} />
      </I18nProvider>,
    );

    expect(screen.getByTestId("image-editor-import-btn")).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-object-sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("editor-tool-tab-geometry")).toBeInTheDocument();
    expect(screen.getByTestId("editor-tool-tab-adjust")).toBeInTheDocument();
    expect(screen.getByTestId("editor-tool-tab-curves")).toBeInTheDocument();
    expect(screen.getByTestId("editor-tool-tab-brush")).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-universal-selection")).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-view-tab-pixel")).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-view-tab-color2d")).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-view-tab-vectorizer")).toBeInTheDocument();

    // Switch to Crop & Geometry tab in right sidebar -> full crop controls appear
    fireEvent.click(screen.getByTestId("editor-tool-tab-geometry"));
    expect(screen.getByTestId("crop-ratio-1:1")).toBeInTheDocument();
    expect(screen.getByTestId("crop-lock-aspect-btn")).toBeInTheDocument();
    expect(screen.getByTestId("crop-unit-px")).toBeInTheDocument();
    expect(screen.getByTestId("crop-preview-result-toggle")).toBeInTheDocument();

    // Switch to View 2 (2D Color & Wand) -> left object sidebar stays mounted, manual Match button shown
    fireEvent.click(screen.getByTestId("image-editor-view-tab-color2d"));
    expect(screen.getByTestId("image-editor-object-sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-color2d-view")).toBeInTheDocument();
    expect(submitPreviewSpy).not.toHaveBeenCalled();
    const matchBtn = screen.getByTestId("image-editor-color2d-match-btn");
    expect(matchBtn).toBeInTheDocument();
    fireEvent.click(matchBtn);
    expect(submitPreviewSpy).toHaveBeenCalledTimes(1);

    // Switch to View 3 (Image to Vector) -> left object sidebar + material switcher stay mounted, single-column params + full-height stage
    fireEvent.click(screen.getByTestId("image-editor-view-tab-vectorizer"));
    expect(screen.getByTestId("image-editor-object-sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-material-section")).toBeInTheDocument();
    expect(screen.getByTestId("image-editor-vectorizer-view")).toBeInTheDocument();
    expect(screen.getByTestId("vectorizer-preview-stage")).toBeInTheDocument();
    expect(screen.getByTestId("vectorizer-preset-flat")).toBeInTheDocument();
    expect(screen.getByTestId("vectorizer-advanced-details")).toBeInTheDocument();
    expect(screen.getByTestId("vectorizer-convert-btn")).toBeInTheDocument();
    expect(screen.getByTestId("vectorizer-replace-svg-btn")).toBeDisabled();
  });
});
