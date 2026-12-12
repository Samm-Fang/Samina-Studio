import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import App from "../App";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";

vi.mock("../integrations/electron", async (original) => {
  const actual = await original<typeof import("../integrations/electron")>();
  return { ...actual, electronAPI: { platform: "win32" } };
});

vi.mock("../api/client", () => ({
  default: {
    get: vi.fn().mockResolvedValue({ data: { status: "ok" } }),
    post: vi.fn(),
  },
  apiErrorToVisibleMessage: vi.fn(
    (_error: unknown, fallback = "Request failed") => fallback,
  ),
}));

vi.mock("../components/Scene3D", () => ({
  default: () => <div data-testid="scene3d-mock" />,
}));

vi.mock("../api/calibration", () => ({
  calibrationGenerate: vi.fn(),
  generateSingleStageKit: vi.fn(),
}));

vi.mock("../api/converter", () => ({
  fetchLutList: vi.fn().mockResolvedValue({ luts: [] }),
  convertPreview: vi.fn(),
  convertGenerate: vi.fn(),
  getFileUrl: vi.fn((id: string) => `/api/files/${id}`),
}));

describe("desktop title bar", () => {
  beforeEach(() => {
    useSettingsStore.setState({ ...DEFAULT_SETTINGS });
  });

  it("keeps the empty space beside the primary tabs draggable", async () => {
    render(<App />);
    const tab = await screen.findByTestId("tab-converter");

    const header = tab.closest("header");
    expect(header).toHaveClass("desktop-titlebar");
    // Only the tab strip opts out of dragging; its row and spacers stay draggable.
    const strip = tab.closest("nav");
    expect(strip).toHaveClass("desktop-titlebar-controls", "relative", "z-20");
    expect(strip?.parentElement?.closest(".desktop-titlebar-controls")).toBeNull();
  });

  it("renders the left-aligned header decal as a contained background without overflowing child images", async () => {
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, headerNavAlignment: "left" });
    render(<App />);
    const tab = await screen.findByTestId("tab-converter");
    const strip = tab.closest("nav");
    const decal = screen.getByTestId("header-brand-decal");

    expect(decal).toHaveClass(
      "header-brand-decal",
      "pointer-events-none",
      "z-0",
      "overflow-hidden",
    );
    // Must not mount an oversized child <img> whose box extends over nav buttons.
    expect(decal.querySelector("img")).toBeNull();
    // Stays draggable inside the titlebar while keeping the primary tab cell clipped horizontally.
    expect(decal.closest(".desktop-titlebar-controls")).toBeNull();
    expect(strip?.parentElement).toHaveClass("overflow-x-clip");
  });
});
