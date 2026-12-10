/**
 * Frontend unit tests for GitHub Releases update checker UI and store.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { checkForUpdatesMock, openExternalReleaseUrlMock } = vi.hoisted(() => ({
  checkForUpdatesMock: vi.fn(),
  openExternalReleaseUrlMock: vi.fn(),
}));

vi.mock("../api/system", async () => {
  const actual = await vi.importActual<typeof import("../api/system")>("../api/system");
  return {
    ...actual,
    checkForUpdates: checkForUpdatesMock,
  };
});

vi.mock("../integrations/electron", async () => {
  const actual = await vi.importActual<typeof import("../integrations/electron")>(
    "../integrations/electron",
  );
  return {
    ...actual,
    openExternalReleaseUrl: openExternalReleaseUrlMock,
  };
});

import { UpdateCheckDialog, UpdateCheckSection } from "../components/UpdateCheckPanel";
import { useUpdateStore } from "../stores/updateStore";

describe("UpdateCheckPanel & useUpdateStore", () => {
  beforeEach(() => {
    useUpdateStore.getState().reset();
    checkForUpdatesMock.mockReset();
    openExternalReleaseUrlMock.mockReset();
    openExternalReleaseUrlMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    useUpdateStore.getState().reset();
  });

  it("displays available GitHub Release info, notes, assets, and opens release URL", async () => {
    checkForUpdatesMock.mockResolvedValue({
      status: "success",
      repo: "Samm-Fang/Samina-Studio",
      current_version: "2.0.1",
      latest_version: "2.0.1-samina.2",
      release_name: "Samina Studio v2.0.1-samina.2 (Windows x64)",
      release_url: "https://github.com/Samm-Fang/Samina-Studio/releases/tag/v2.0.1-samina.2",
      releases_page_url: "https://github.com/Samm-Fang/Samina-Studio/releases",
      published_at: "2026-12-07T16:08:13Z",
      release_notes: "Added preset gamut inspection and release updater.",
      prerelease: false,
      has_update: true,
      assets: [
        {
          name: "Samina-Setup.exe",
          size: 52_428_800,
          download_url:
            "https://github.com/Samm-Fang/Samina-Studio/releases/download/v2.0.1-samina.2/Samina-Setup.exe",
          content_type: "application/octet-stream",
        },
      ],
    });

    render(<UpdateCheckSection testIdPrefix="settings-update" />);
    fireEvent.click(screen.getByTestId("settings-update-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("settings-update-available")).toBeInTheDocument();
    });
    expect(screen.getByTestId("settings-update-available")).toHaveTextContent("v2.0.1-samina.2");
    expect(screen.getByTestId("settings-update-available")).toHaveTextContent(
      "Added preset gamut inspection and release updater.",
    );

    fireEvent.click(screen.getByTestId("settings-update-download-btn"));
    expect(openExternalReleaseUrlMock).toHaveBeenCalledWith(
      "https://github.com/Samm-Fang/Samina-Studio/releases/tag/v2.0.1-samina.2",
    );

    fireEvent.click(screen.getByTestId("settings-update-asset-Samina-Setup.exe"));
    expect(openExternalReleaseUrlMock).toHaveBeenCalledWith(
      "https://github.com/Samm-Fang/Samina-Studio/releases/download/v2.0.1-samina.2/Samina-Setup.exe",
    );
  });

  it("displays up-to-date state when current version matches latest release", async () => {
    checkForUpdatesMock.mockResolvedValue({
      status: "success",
      repo: "Samm-Fang/Samina-Studio",
      current_version: "2.0.1-samina.2",
      latest_version: "2.0.1-samina.2",
      release_name: "Samina Studio v2.0.1-samina.2",
      release_url: "https://github.com/Samm-Fang/Samina-Studio/releases/tag/v2.0.1-samina.2",
      releases_page_url: "https://github.com/Samm-Fang/Samina-Studio/releases",
      published_at: "2026-12-07T16:08:13Z",
      release_notes: "",
      prerelease: false,
      has_update: false,
      assets: [],
    });

    render(<UpdateCheckSection testIdPrefix="about-update" compact />);
    fireEvent.click(screen.getByTestId("about-update-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("about-update-up-to-date")).toBeInTheDocument();
    });
  });

  it("opens UpdateCheckDialog, auto-checks, handles errors, and closes on Escape", async () => {
    checkForUpdatesMock.mockRejectedValue(new Error("GitHub API unavailable"));

    render(<UpdateCheckDialog />);
    expect(screen.queryByTestId("update-check-dialog")).not.toBeInTheDocument();

    useUpdateStore.getState().openDialog(true);

    await waitFor(() => {
      expect(screen.getByTestId("update-check-dialog")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByTestId("update-dialog-error")).toHaveTextContent(
        "GitHub API unavailable",
      );
    });

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("update-check-dialog")).not.toBeInTheDocument();
    });
  });
});
