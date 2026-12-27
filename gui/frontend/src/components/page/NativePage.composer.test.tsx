// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadComposer } from "@/components/thread/ThreadComposer";
import { ShellPaneContext, type ShellPane } from "@/shell/paneContext";
import { resetPageKeyboard } from "@/shell/pageKeyboard";
import { updateDraft } from "@/stores/compose";
import { useSettingsStore } from "@/stores/settings";
import { threadDraftKey } from "@/stores/threadActions";
import { useUiStore } from "@/stores/ui";
import { seedComposer, settle } from "@/test/composerWorld";
import { addThreads, CF, thread } from "@/test/projectsWorld";
import { NativePage, type PageHandle } from "./NativePage";
import { resetStaleFocus } from "./staleFocus";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/project", async (orig) => ({ ...(await orig<typeof import("@/api/project")>()), ...(await import("@/test/composerFakes")).projectFakes }));
vi.mock("@/api/filesystem", async (orig) => ({ ...(await orig<typeof import("@/api/filesystem")>()), ...(await import("@/test/composerFakes")).filesystemFakes }));
vi.mock("@/api/thread", async (orig) => ({ ...(await orig<typeof import("@/api/thread")>()), ...(await import("@/test/composerFakes")).promptFakes }));
vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));

/**
 * The thread's composer beside a page: the user typed in it, clicked into the page and pressed a
 * chord there that runs in the app (cmd+B). The shell's focus, still on the composer, is cleared
 * for the chord (staleFocus.ts); the composer is to notice nothing of that.
 */

const ID = "s-r1";
const PANE: ShellPane = { paneId: "p-2", tabId: "t-2", focused: true };
const messages: Record<string, unknown>[] = [];
const card = () => screen.queryByTestId("prompt-history");

beforeEach(() => {
  messages.length = 0;
  resetPageKeyboard();
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
  seedComposer();
  useSettingsStore.setState((s) => ({ snapshot: s.snapshot ? { ...s.snapshot, values: { ...s.snapshot.values, "dictation.enabled": "false" } } : s.snapshot }));
  addThreads(thread(ID, { name: "Fix stale PR badge", state: "connected", worktreePath: CF, checkoutPaths: [{ projectId: "repo-cf", path: CF }] }));
});

afterEach(() => {
  cleanup();
  resetStaleFocus();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The composer, and a page whose every message its host answers by running cmd+B in the app, as PluginPageBody does a chord the page sent. */
async function mount(): Promise<{ press: () => void; editor: Editor; show: (thread: string) => void }> {
  act(() => {
    useUiStore.getState().select({ kind: "thread", id: ID });
  });
  let port: PageHandle | null = null;
  const take = (handle: PageHandle | null) => { if (handle) port = handle; };
  const chord = () => { port?.runKey({ key: "b", code: "KeyB", metaKey: true }, { paneId: null, vouched: true }); };
  // Keyed by its thread, as ThreadPane has it.
  const tree = (threadId: string) => (
    <>
      <ThreadComposer key={threadId} threadId={threadId} pending={[]} busy={false} />
      <ShellPaneContext.Provider value={PANE}>
        <NativePage srcDoc="<p>page</p>" attach={take} scheme="dark" background="black" name="Board" testId="page" blocked={false}
          onEnter={() => {}} onMessage={chord} onLoad={() => {}} onFailed={() => {}} />
      </ShellPaneContext.Provider>
      <button type="button">elsewhere</button>
    </>
  );
  const view = render(tree(ID));
  await settle();
  await waitFor(() => { expect(port).not.toBeNull(); });
  const { editor } = screen.getByTestId("composer-input") as HTMLElement & { editor: Editor };
  const id = String(messages.find((m) => m.type === "mount")?.id);
  const press = () => {
    act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type: "message", origin: "null", json: "{}" }, present: true } })); });
  };
  return { press, editor, show: (thread) => { view.rerender(tree(thread)); } };
}

/** The user clicks into the page: its web view takes the window's keyboard, and WebKit tells the composer blur. */
function clickIntoPage(editor: Editor): void {
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  editor.view.dom.dispatchEvent(new FocusEvent("blur"));
  const id = String(messages.find((m) => m.type === "mount")?.id);
  act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type: "enter" }, present: true } })); });
}

/** What the composer's blur handlers would hear: React's onBlur is a focusout. */
function hearLeaving(): string[] {
  const heard: string[] = [];
  document.addEventListener("focusout", (e) => { if (e.target === screen.getByTestId("composer-input")) heard.push("focusout"); });
  return heard;
}

describe("a chord pressed in a page, with the composer the user left", () => {
  it("keeps the composer's text and caret, and the composer has them back when the app has the keyboard again", async () => {
    const { press, editor } = await mount();
    act(() => { updateDraft(threadDraftKey(ID), { text: "Please update the page" }); });
    await settle();
    act(() => {
      editor.view.focus();
      editor.commands.setTextSelection(7);
    });
    expect(document.activeElement).toBe(editor.view.dom);
    clickIntoPage(editor);
    const heard = hearLeaving();

    press();
    expect(document.activeElement).toBe(document.body);
    expect(heard).toEqual([]);
    expect(editor.getText()).toBe("Please update the page");
    expect(editor.state.selection.from).toBe(7);

    // The page hands the app the keyboard (it closes, say): the composer has it, with its caret.
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    act(() => { window.dispatchEvent(new FocusEvent("focus")); });
    expect(document.activeElement).toBe(editor.view.dom);
    act(() => { editor.commands.insertContent(","); });
    expect(editor.getText()).toBe("Please, update the page");
    expect(heard).toEqual([]);
  });

  it("leaves its open picker open, which closes when the user goes elsewhere in the app, as before", async () => {
    const { press, editor } = await mount();
    act(() => { editor.view.focus(); });
    act(() => { fireEvent.keyDown(editor.view.dom, { key: "ArrowUp" }); });
    await settle(30);
    expect(card()).not.toBeNull();
    expect(document.activeElement).toBe(editor.view.dom);
    clickIntoPage(editor);
    const heard = hearLeaving();

    press();
    await settle(30);
    expect(card()).not.toBeNull();
    expect(heard).toEqual([]);

    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    act(() => { screen.getByText("elsewhere").focus(); });
    await settle(30);
    expect(heard).toEqual(["focusout"]);
    expect(card()).toBeNull();
  });

  it("does not give the focus back to the composer of a thread the pane no longer shows, nor tell it anything", async () => {
    addThreads(thread("s-r2", { name: "Other", state: "connected", worktreePath: CF, checkoutPaths: [{ projectId: "repo-cf", path: CF }] }));
    const { press, editor, show } = await mount();
    act(() => { editor.view.focus(); });
    clickIntoPage(editor);
    const left = editor.view.dom;
    const heard: string[] = [];
    left.addEventListener("focusout", () => { heard.push("focusout"); });
    left.addEventListener("focus", () => { heard.push("focus"); });

    press();
    // What the key ran showed another thread there (a thread jump, say).
    act(() => { show("s-r2"); });
    await settle();
    expect(left.isConnected).toBe(false);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    act(() => { window.dispatchEvent(new FocusEvent("focus")); });
    act(() => { screen.getByText("elsewhere").focus(); });
    expect(heard).toEqual([]);
  });
});
