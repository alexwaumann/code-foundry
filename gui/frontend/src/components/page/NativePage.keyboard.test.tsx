import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellPaneContext, type ShellPane } from "@/shell/paneContext";
import { askPageKeyboard, resetPageKeyboard } from "@/shell/pageKeyboard";
import { installJumpHold, useJumpHoldStore } from "@/keys/jumpHold";
import { NativePage } from "./NativePage";

const messages: Record<string, unknown>[] = [];
const onEnter = vi.fn();

beforeEach(() => {
  messages.length = 0;
  onEnter.mockClear();
  resetPageKeyboard();
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PANE: ShellPane = { paneId: "p-1", tabId: "t-1", focused: true };
// One function, as a host's: another would mount the document again.
const attach = () => {};

function Page({ blocked = false, backgrounded = false, takesKeyboard = true, pane = PANE, doc = "<p>page</p>" }: { blocked?: boolean; backgrounded?: boolean; takesKeyboard?: boolean; pane?: ShellPane; doc?: string }) {
  return (
    <ShellPaneContext.Provider value={pane}>
      <NativePage srcDoc={doc} attach={attach} scheme="dark" background="black" name="Pull requests" testId="page" blocked={blocked}
        backgrounded={backgrounded} takesKeyboard={takesKeyboard} onEnter={onEnter} onMessage={() => {}} onLoad={() => {}} onFailed={() => {}} />
      <button type="button">elsewhere</button>
    </ShellPaneContext.Provider>
  );
}

const returns = () => messages.filter((m) => m.type === "return").length;
const frames = () => act(() => new Promise<void>((done) => { requestAnimationFrame(() => { requestAnimationFrame(() => { setTimeout(done); }); }); }));
const ask = (tabId = "t-1") => { act(() => { askPageKeyboard(tabId); }); };

describe("a plugin's page the user went to", () => {
  it("takes the keyboard once its tab is shown, drawn: the page's place holds it in the app", async () => {
    render(<Page />);
    ask();
    await waitFor(() => { expect(returns()).toBe(1); });
    expect(document.activeElement).toBe(screen.getByTestId("page"));
    // As a click in it: a find from the palette goes to this page.
    expect(onEnter).toHaveBeenCalledOnce();
    // After the layout that showed it unblocked: the window gives a blocked view no keyboard.
    const order = messages.filter((m) => m.type === "layout" || m.type === "return");
    expect(order.at(-1)?.type).toBe("return");
    expect(order.at(-2)?.blocked).toBe(false);
  });

  it("still loading, takes it once drawn", async () => {
    const view = render(<Page blocked />);
    ask();
    await frames();
    expect(returns()).toBe(0);
    view.rerender(<Page />);
    await waitFor(() => { expect(returns()).toBe(1); });
  });

  it("mounting after the ask (its tab opened, the page's view not there yet), takes it", async () => {
    ask();
    render(<Page />);
    await waitFor(() => { expect(returns()).toBe(1); });
  });

  it("loading, takes it when its document is mounted again meanwhile (a new tab's props settle)", async () => {
    const view = render(<Page blocked />);
    ask();
    await frames();
    view.rerender(<Page blocked doc="<p>page, settled</p>" />);
    view.rerender(<Page doc="<p>page, settled</p>" />);
    await waitFor(() => { expect(returns()).toBe(1); });
  });

  it("takes it once only: shown again behind another tab and back, it asks nothing", async () => {
    const view = render(<Page />);
    ask();
    await waitFor(() => { expect(returns()).toBe(1); });
    view.rerender(<Page backgrounded />);
    view.rerender(<Page />);
    await frames();
    expect(returns()).toBe(1);
  });

  it.each<[string, () => void]>([
    ["the focus went elsewhere in the app", () => { screen.getByText("elsewhere").focus(); }],
    ["the user pressed elsewhere in the app", () => { fireEvent.pointerDown(screen.getByText("elsewhere")); }],
  ])("loading, leaves the keyboard in the app when %s meanwhile", async (_why, away) => {
    const view = render(<Page blocked />);
    ask();
    act(away);
    view.rerender(<Page />);
    await frames();
    expect(returns()).toBe(0);
  });

  it("loading under a dialog, takes it once the dialog gave the focus back to the page's place", async () => {
    const view = render(<Page blocked />);
    ask();
    const page = screen.getByTestId("page");
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    const field = dialog.appendChild(document.createElement("input"));
    act(() => { field.focus(); });
    view.rerender(<Page />);
    await frames();
    expect(returns()).toBe(0);
    act(() => {
      page.focus();
      dialog.remove();
    });
    await waitFor(() => { expect(returns()).toBe(1); });
  });

  it("leaves the keyboard where the user moved it after the ask, before the page mounted", async () => {
    ask();
    const field = document.body.appendChild(document.createElement("input"));
    fireEvent.keyDown(window, { key: "a" });
    field.focus();
    render(<Page />);
    await frames();
    expect(returns()).toBe(0);
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  it.each<[string, () => ReturnType<typeof render>, string]>([
    ["an ask for another tab", () => render(<Page />), "t-2"],
    ["a page that does not take it (an HTML file, an artifact)", () => render(<Page takesKeyboard={false} />), "t-1"],
    ["a page behind another tab", () => render(<Page backgrounded />), "t-1"],
    ["a page in no tab", () => render(<Page pane={{ paneId: "p-1", focused: true }} />), ""],
  ])("does nothing for %s", async (_what, mount, tabId) => {
    mount();
    ask(tabId);
    await frames();
    expect(returns()).toBe(0);
    expect(onEnter).not.toHaveBeenCalled();
  });
});

describe("cmd held alone in a page", () => {
  it("shows the thread numbers on the window's word, and hides them on its next", async () => {
    const uninstall = installJumpHold();
    render(<Page />);
    const id = String(messages.find((m) => m.type === "mount")?.id);
    const hold = (cmd: boolean) => { act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type: "hold", cmd }, present: false } })); }); };
    hold(true);
    await waitFor(() => { expect(useJumpHoldStore.getState().held).toBe(true); });
    hold(false);
    expect(useJumpHoldStore.getState().held).toBe(false);
    uninstall();
  });
});
