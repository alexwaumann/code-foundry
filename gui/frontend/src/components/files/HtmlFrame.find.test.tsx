import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Fragment, useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CommandView } from "@/api/command";
import type { PageCheckTap } from "@/lib/pageCheck";
import { ShellPaneContext } from "@/shell/paneContext";
import { useCommandsStore } from "@/stores/commands";
import { resetLayout } from "@/stores/layout";
import { canSearchPage, usePageFindStore } from "@/stores/pageFind";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

/*
 * The app's find bar over an HTML page (docs/notes/page-find.md): which document it speaks to, and
 * whose keys it takes. What the bar and the page say to each other is usePageFind.test.tsx's, and
 * what the page finds pageFind.test.ts's.
 */

vi.mock("@/stores/bridgeHost", () => ({ createBridgeHost: () => ({ loaded: () => {}, receive: () => {}, dispose: () => {} }) }));
const user = vi.hoisted(() => ({ present: true }));
vi.mock("@/lib/frameAttention", () => ({ watchFrameAttention: () => ({ present: () => user.present, stop: () => {} }) }));
vi.mock("@/stores/fileStamps", () => ({ fileWatcher: { watch: () => () => {}, check: () => {} } }));
vi.mock("@/shell/commands", async (orig) => ({ ...(await orig<typeof import("@/shell/commands")>()), focusPaneNow: () => Promise.resolve(true) }));
const { HtmlFrame } = await import("./HtmlFrame");

const PAGES = "http://127.0.0.1:4100";
const command = (name: string, ...keybindings: string[]): CommandView => ({ name, title: name, description: "", category: "View", args: [], keybindings, available: true });
const chord = (key: string) => ({ type: "cf:chord", key, code: "Key" + key.toUpperCase(), meta: true, ctrl: false, alt: false, shift: false });
const noop = () => {};
const quietCheck: PageCheckTap = { loaded: noop, fail: noop, note: noop, resize: noop, problem: noop, busy: noop, call: noop, stored: noop, attach: () => noop };

/** Its frame's `load` comes as soon as the frame is in the DOM, before the passive effects of the same commit. */
function LoadsAtOnce({ children }: { children: ReactNode }) {
  useLayoutEffect(() => { screen.getByTestId("frame").dispatchEvent(new Event("load")); }, []);
  return children;
}

function mount({ check, tabId = "t-1", trusted = true, atOnce = false }: { check?: PageCheckTap; tabId?: string | null; trusted?: boolean; atOnce?: boolean } = {}) {
  const Loads = atOnce ? LoadsAtOnce : Fragment;
  render(
    <section data-pane-id="p-1">
      <ShellPaneContext.Provider value={{ paneId: "p-1", focused: true }}>
        <Loads><HtmlFrame url={`${PAGES}/preview/g1/page.html`} name="page.html" testId="frame" tabId={tabId ?? undefined} check={check}
          bridge={trusted ? { kind: "trusted", path: "/p/page.html", thread: "t-1" } : undefined} /></Loads>
      </ShellPaneContext.Provider>
    </section>,
  );
  const frame = screen.getByTestId<HTMLIFrameElement>("frame");
  const win = frame.contentWindow;
  if (!win) throw new Error("no window");
  const posted = vi.spyOn(win, "postMessage").mockImplementation(() => {});
  const said = (type: string) => posted.mock.calls.map(([data]) => data as { type: string; seq?: number; query?: string; id?: number }).filter((m) => m.type === type);
  const send = (data: unknown) => {
    act(() => { window.dispatchEvent(new MessageEvent("message", { data, origin: trusted ? PAGES : "null", source: win })); });
  };
  const loads = () => { act(() => { fireEvent.load(frame); }); };
  const answers = () => { send({ type: "cf:here", seq: said("cf:ping").at(-1)?.seq, files: [], theme: false }); };
  return { said, send, loads, answers };
}
const bar = () => screen.queryByTestId("page-find");
const open = () => Object.keys(usePageFindStore.getState().byPage);

beforeEach(async () => {
  user.present = true;
  useCommandsStore.setState({ commands: [command("page.find", "cmd+f"), command("page.find.next", "cmd+g"), command("thread.find", "cmd+f")] });
  await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "file")])]), "p-1", { id: "sp-1" })]));
});
afterEach(() => {
  cleanup();
  usePageFindStore.setState({ byPage: {} });
  resetLayout();
});

it.each([true, false])("searches a page in a tab once its document answered (trusted: %s)", (trusted) => {
  const page = mount({ trusted });
  page.loads();
  page.send(chord("f"));
  expect(bar()).toBeNull();
  page.answers();
  expect(page.said("cf:view:findKeys")).toHaveLength(1);
  page.send(chord("f"));
  expect(bar()).not.toBeNull();
  fireEvent.change(screen.getByTestId("page-find-input"), { target: { value: "fox" } });
  const asked = page.said("cf:view:find").at(-1);
  expect(asked).toMatchObject({ query: "fox" });
  page.send({ type: "cf:view:found", id: asked?.id, index: 0, total: 2, capped: false });
  expect(screen.getByTestId("page-find-count").textContent).toBe("1 of 2");
});

it("searches a page whose document loaded before the frame's effects ran", () => {
  const page = mount({ atOnce: true });
  page.send({ type: "cf:here", seq: 1, files: [], theme: false });
  expect(canSearchPage()).toBe(true);
});

it("goes on in the next document, once that one answered", () => {
  const page = mount();
  page.loads();
  page.answers();
  page.send(chord("f"));
  fireEvent.change(screen.getByTestId("page-find-input"), { target: { value: "fox" } });
  const before = page.said("cf:view:find").length;
  page.loads();
  expect(canSearchPage()).toBe(false);
  expect(page.said("cf:view:find")).toHaveLength(before);
  page.answers();
  expect(canSearchPage()).toBe(true);
  expect(page.said("cf:view:findKeys")).toHaveLength(2);
  expect(page.said("cf:view:find").at(-1)).toMatchObject({ query: "fox" });
});

it("takes no key that the page posts without the user in it", () => {
  const page = mount();
  page.loads();
  page.answers();
  user.present = false;
  page.send(chord("f"));
  expect(open()).toEqual([]);
});

it("in no tab of its own it is searched under an id of its own, and the search ends with it", () => {
  const page = mount({ tabId: null });
  page.loads();
  page.answers();
  page.send(chord("f"));
  expect(open()).toHaveLength(1);
  expect(open()).not.toContain("t-1");
  cleanup();
  expect(open()).toEqual([]);
});

it("is not there for a page check", () => {
  const page = mount({ check: quietCheck });
  page.loads();
  page.answers();
  page.send(chord("f"));
  expect(canSearchPage()).toBe(false);
  expect(page.said("cf:view:findKeys")).toEqual([]);
  expect(open()).toEqual([]);
});
