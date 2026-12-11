import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/context";
import SaminaWelcomePoster from "../components/ui/SaminaWelcomePoster";
import { claimBrowserWelcome, SAMINA_WELCOME_KEY, useSaminaWelcome } from "../hooks/useSaminaWelcome";

const desktop = vi.hoisted(() => ({ claimWelcomePoster: undefined as (() => Promise<boolean>) | undefined }));
vi.mock("../integrations/electron", () => ({ electronAPI: desktop }));

function Host({ enabled }: { enabled: boolean }) {
  const welcome = useSaminaWelcome(enabled);
  return (
    <I18nProvider>
      {welcome.visible && <SaminaWelcomePoster onClose={welcome.close} />}
      <span data-testid="welcome-settled">{String(welcome.settled)}</span>
    </I18nProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  desktop.claimWelcomePoster = undefined;
});
afterEach(cleanup);

describe("Samina welcome poster", () => {
  it("ignores the old version dismissals and shows only once across launches", async () => {
    localStorage.setItem("lumina-announcement-dismissed", JSON.stringify({ version: "2099-01-01" }));
    const first = render(<Host enabled />);
    const dialog = await screen.findByRole("dialog", { name: "Samina Studio" });
    expect(dialog).toHaveTextContent("源自 Lumina Studio 2");
    expect(dialog).toHaveTextContent("位图和 SVG 同盘");
    expect(dialog).toHaveTextContent("原地修图与矢量化");
    expect(dialog).toHaveTextContent("耗材配色与整盘 3MF");
    expect(localStorage.getItem(SAMINA_WELCOME_KEY)).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "进入工作台" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    first.unmount();

    render(<Host enabled />);
    await waitFor(() => expect(screen.getByTestId("welcome-settled")).toHaveTextContent("true"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not consume the installation marker until ready, or again after reopening a gate", async () => {
    const count = vi.fn(async () => true);
    desktop.claimWelcomePoster = count;
    const first = render(<StrictMode><Host enabled={false} /></StrictMode>);
    expect(count).not.toHaveBeenCalled();
    first.rerender(<StrictMode><Host enabled /></StrictMode>);
    await screen.findByRole("dialog");
    expect(count).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "关闭欢迎海报" }));
    first.rerender(<StrictMode><Host enabled={false} /></StrictMode>);
    first.rerender(<StrictMode><Host enabled /></StrictMode>);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(count).toHaveBeenCalledTimes(1);
  });

  it("does not re-open on a browser which cannot persist that it showed", () => {
    expect(claimBrowserWelcome({
      getItem: () => null,
      setItem: () => { throw new Error("Storage unavailable"); },
    })).toBe(false);
  });
});
