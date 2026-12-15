import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { FilePreview } from "@/api/files";
import type { PageAccessView } from "@/api/page";
import { PanelKeyContext } from "@/shell/panelKeyContext";
import { useThreadStore } from "@/stores/thread";
import { usePageThread } from "./usePageThread";

const PAGE = "/Users/me/p/welcome.html";

function inPanel(key: string) {
  return ({ children }: { children: ReactNode }) => <PanelKeyContext.Provider value={key}>{children}</PanelKeyContext.Provider>;
}

const grant = (page: PageAccessView | null = null): FilePreview => ({ url: "http://127.0.0.1:1/preview/g/welcome.html", scope: "/Users/me/p", singleFile: false, page });

const access = (over: Partial<PageAccessView>): PageAccessView => ({ path: PAGE, trusted: true, ownerThread: "", ownerSource: "", owners: [], unavailableReason: "", ...over });

afterEach(() => {
  useThreadStore.setState({ logs: {} });
});

const REFUSED = { kind: "refused", error: { code: "unavailable", message: "this page is not trusted to use Code Foundry" } };
const trusted = (thread: string) => ({ kind: "trusted", path: PAGE, thread });

describe("usePageThread: the daemon's word", () => {
  const owners = [
    { thread: "s-1", source: "written" as const },
    { thread: "s-2", source: "shown" as const },
  ];
  const owned = { ownerThread: "s-1", ownerSource: "written" as const, owners };
  it.each([
    ["the tab's thread is the first owner: nobody named", "thread:s-1", access(owned), { thread: "s-1", actsFor: "", bridge: trusted("s-1") }],
    ["the tab's thread is a later owner: it acts for it, as a card does", "thread:s-2", access(owned), { thread: "s-2", actsFor: "", bridge: trusted("s-2") }],
    ["another thread's tab: the first owner, named", "thread:s-3", access(owned), { thread: "s-1", actsFor: "s-1", bridge: trusted("s-1") }],
    ["an unlinked tab: the first owner, named", "", access(owned), { thread: "s-1", actsFor: "s-1", bridge: trusted("s-1") }],
    ["no owner: the bridge without a thread", "thread:s-1", access({}), { thread: null, bridge: trusted("") }],
    ["untrusted: refused", "", access({ trusted: false }), { thread: null, actsFor: "", bridge: REFUSED }],
    ["untrusted, the tab's thread an owner: refused all the same", "thread:s-1", access({ ...owned, trusted: false }), { thread: null, actsFor: "", bridge: REFUSED }],
    ["no word of the page: refused", "thread:s-1", null, { thread: null, actsFor: "", bridge: REFUSED }],
    [
      "unavailable: refused with the daemon's reason",
      "",
      access({ path: "", trusted: false, unavailableReason: "/x/a.html is not under your home folder" }),
      { thread: null, bridge: { kind: "refused", error: { code: "unavailable", message: "Code Foundry gives this page no bridge: /x/a.html is not under your home folder" } } },
    ],
  ])("%s", (_name, key, page, want) => {
    const { result } = renderHook(() => usePageThread(PAGE, undefined, grant(page)), { wrapper: inPanel(key) });
    expect(result.current).toMatchObject({ ...want, access: page });
  });

  it("a title the tab was given does not make the page its thread's: the daemon decides", () => {
    const { result } = renderHook(() => usePageThread(PAGE, { title: "Welcome" }, grant(access({}))), { wrapper: inPanel("thread:s-1") });
    expect(result.current).toMatchObject({ thread: null, title: "Welcome" });
  });

  it("the title comes from the owner's log, not the tab's thread's", () => {
    useThreadStore.setState({ logs: { "s-2": { byId: { h: { kind: "html", id: "h", path: PAGE, baseDir: "", title: "Board" } } } } } as never);
    const { result } = renderHook(() => usePageThread(PAGE, undefined, grant(access({ ownerThread: "s-2" }))), { wrapper: inPanel("thread:s-1") });
    expect(result.current).toMatchObject({ thread: "s-2", title: "Board", actsFor: "s-2" });
  });
});
