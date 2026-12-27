import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellPaneContext, type ShellPane } from "@/shell/paneContext";
import { askPageKeyboard, resetPageKeyboard } from "@/shell/pageKeyboard";
import { installJumpHold, useJumpHoldStore } from "@/keys/jumpHold";
import { NativePage, type PageHandle } from "./NativePage";
import { resetStaleFocus } from "./staleFocus";
import { resetKeyboardAt } from "@/shell/keyboardAt";
import { takePaletteRestore, useUiStore } from "@/stores/ui";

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

  it("hides them when the page closes while cmd is held in it, which leaves the window's word on the end no page to tell", async () => {
    const uninstall = installJumpHold();
    const view = render(<Page />);
    const id = String(messages.find((m) => m.type === "mount")?.id);
    act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type: "hold", cmd: true }, present: false } })); });
    await waitFor(() => { expect(useJumpHoldStore.getState().held).toBe(true); });
    view.unmount();
    expect(useJumpHoldStore.getState().held).toBe(false);
    uninstall();
  });
});

describe("a chord pressed in the page, run in the app", () => {
  /**
   * A page whose user left `elsewhere` for it. `press` delivers a message of the page, which its
   * host answers by running cmd+B in the app, as PluginPageBody does a chord the page sent.
   */
  async function entered(): Promise<{ press: (present: boolean) => void; elsewhere: HTMLElement; heard: string[] }> {
    let port: PageHandle | null = null;
    const take = (handle: PageHandle | null) => { if (handle) port = handle; };
    const chord = () => { port?.runKey({ key: "b", code: "KeyB", metaKey: true }, { paneId: null, vouched: true }); };
    render(
      <ShellPaneContext.Provider value={PANE}>
        <NativePage srcDoc="<p>page</p>" attach={take} scheme="dark" background="black" name="Board" testId="page" blocked={false} onEnter={onEnter}
          onMessage={chord} onLoad={() => {}} onFailed={() => {}} />
        <button type="button">elsewhere</button>
      </ShellPaneContext.Provider>,
    );
    await waitFor(() => { expect(port).not.toBeNull(); });
    const elsewhere = screen.getByText("elsewhere");
    act(() => { elsewhere.focus(); });
    const id = String(messages.find((m) => m.type === "mount")?.id);
    const deliver = (packet: Record<string, unknown>, present: boolean) => {
      act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet, present } })); });
    };
    deliver({ type: "enter" }, false);
    const heard: string[] = [];
    for (const t of ["blur", "focusout"]) elsewhere.addEventListener(t, () => { heard.push(t); });
    messages.length = 0;
    return { press: (present) => { deliver({ type: "message", origin: "null", json: "{}" }, present); }, elsewhere, heard };
  }

  afterEach(() => {
    resetStaleFocus();
    resetKeyboardAt();
    vi.restoreAllMocks();
  });

  it("leaves the keyboard in the page, lets the shell's old focus go unheard, and goes to the app as a key in the page's place", async () => {
    const { press, heard } = await entered();
    // The page's web view has the keyboard: the shell's document has not.
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const keys: [string, EventTarget | null][] = [];
    const hear = (e: KeyboardEvent) => { keys.push([e.key, e.target]); };
    window.addEventListener("keydown", hear, true);
    press(true);
    window.removeEventListener("keydown", hear, true);
    expect(keys).toEqual([["b", screen.getByTestId("page")]]);
    expect(messages.filter((m) => m.type === "shell")).toEqual([]);
    // A focus that what the key runs makes is a move now, also onto the element that had it.
    expect(document.activeElement).toBe(document.body);
    expect(heard).toEqual([]);
  });

  it("cmd+K: the palette it opens hands the keyboard back to the page when it closes", async () => {
    const { press } = await entered();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    press(true);
    // What the key runs: the palette opens, and its field takes the window's keyboard.
    act(() => { useUiStore.getState().openPalette(); });
    const palette = document.body.appendChild(document.createElement("div"));
    palette.setAttribute("role", "dialog");
    palette.dataset.region = "palette";
    const field = palette.appendChild(document.createElement("input"));
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    act(() => { field.focus(); });
    // Escape: as CommandPalette does once it is closed.
    act(() => { useUiStore.getState().closePalette(true); });
    palette.remove();
    const back = takePaletteRestore();
    expect(back).toBe(screen.getByTestId("page"));
    act(() => { back?.focus(); });
    await waitFor(() => { expect(messages.filter((m) => m.type === "return")).toHaveLength(1); });
  });

  it("with the keyboard in the app (a chord a page made up), leaves the app's focus alone", async () => {
    const { press, elsewhere, heard } = await entered();
    press(false);
    expect(document.activeElement).toBe(elsewhere);
    expect(heard).toEqual([]);
  });
});
