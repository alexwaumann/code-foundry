import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FilePreview } from "@/api/files";
import type { PageAccessView } from "@/api/page";
import type { ThreadView } from "@/api/threads";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PanelKeyContext } from "@/shell/panelKeyContext";
import { usePageAnswers } from "@/stores/pageAnswers";
import { useThreadsStore } from "@/stores/threads";
import { HTML_PREVIEW_SANDBOX, THREAD_PAGE_SANDBOX } from "./HtmlFrame";
import { HtmlPreview } from "./HtmlPreview";

/*
 * What a File tab's page may do, and whom it acts for: an untrusted page nothing, whichever
 * thread owns it, a trusted one the whole bridge, and the footer that says so. The bridge
 * host's own rules: stores/bridgeHost.test.ts.
 */

const watch = vi.hoisted(() => vi.fn<(path: string, notify: () => void) => () => void>(() => () => {}));
vi.mock("@/stores/fileStamps", () => ({ fileWatcher: { watch, check: () => {} } }));
const previewFile = vi.fn();
vi.mock("@/api/files", async (orig) => ({
  ...(await orig<typeof import("@/api/files")>()),
  previewFile: (...args: unknown[]) => previewFile(...args) as unknown,
}));
const runCommandForResult = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({
  ...(await orig<typeof import("@/stores/commands")>()),
  runCommandForResult,
}));
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  listCommands: () => Promise.resolve([]),
}));
vi.mock("@/api/page", async (orig) => ({
  ...(await orig<typeof import("@/api/page")>()),
  getPageFileStorage: () => Promise.resolve({ visits: "1" }),
}));

/** The page's resolved path (PageAccess.path), not the tab's spelling. */
const REAL = "/Users/me/real/board.html";
const TAB = "/Users/me/link/board.html";
const URL_ = "http://127.0.0.1:1/preview/g/board.html";

const access = (over: Partial<PageAccessView> = {}): PageAccessView => ({ path: REAL, trusted: false, trustRevision: "rev", ownerThread: "", ownerSource: "", owners: [], unavailableReason: "", ...over });
const TRUSTED = access({ trusted: true, artifactId: "a1", documentId: "d1" });
const OWNED = access({ ...TRUSTED, ownerThread: "s-2", ownerSource: "written", owners: [{ thread: "s-2", source: "written" }] });
const grant = (page: PageAccessView | null): FilePreview => ({ url: URL_, scope: "/Users/me/real", singleFile: false, page });

/** The frame's window with its posts recorded, and a way to send a message as its page. */
function framePage() {
  const frame = screen.getByTestId<HTMLIFrameElement>("file-html-frame");
  const win = frame.contentWindow;
  if (!win) throw new Error("no contentWindow");
  const posts: Record<string, unknown>[] = [];
  vi.spyOn(win, "postMessage").mockImplementation((m: unknown) => {
    posts.push(m as Record<string, unknown>);
  });
  const nonce = /[?&]cf-nonce=([0-9a-f]+)$/.exec(frame.getAttribute("src") ?? "")?.[1] ?? "";
  const say = (type: string, more: object = {}) => {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { cf: 1, type, nonce, ...more }, source: win, origin: frame.getAttribute("sandbox")?.includes("allow-same-origin") ? "http://127.0.0.1:1" : "null" }));
    });
  };
  return { frame, posts, say, of: (type: string) => posts.filter((p) => p.type === type) };
}

/**
 * Renders the preview and returns its frame once the frame's effects have run. The grant
 * resolves outside act, so React may commit the frame and run that commit's effects (the
 * frame's message listener, its bridge host) in a later scheduler task: findByTestId can
 * return in between, when the machine is loaded, and a hello said then reaches nobody
 * (docs/notes/pages-tab-polish.md). React runs a commit's pending effects before it starts
 * the next update, so one rerender settles them.
 */
async function showPage(ui: ReactElement, wrapper?: ComponentType<{ children: ReactNode }>): Promise<HTMLIFrameElement> {
  const { rerender } = render(ui, wrapper ? { wrapper } : undefined);
  const frame = await screen.findByTestId<HTMLIFrameElement>("file-html-frame");
  rerender(ui);
  return frame;
}

function inTab(key: string) {
  return ({ children }: { children: ReactNode }) => <TooltipProvider><PanelKeyContext.Provider value={key}>{children}</PanelKeyContext.Provider></TooltipProvider>;
}

const footer = () => screen.getByTestId("file-html-footer");
const REST = " · scripts and network on · loads files under ~/real";
const footerText = () => footer().querySelector("span.truncate")?.textContent;

beforeEach(() => {
  useThreadsStore.setState({ byId: { "s-2": { id: "s-2", name: "Fix login" } as ThreadView }, order: ["s-2"] });
});

afterEach(() => {
  cleanup();
  previewFile.mockReset();
  watch.mockClear();
  runCommandForResult.mockReset();
  usePageAnswers.setState({ byPath: {}, byThread: {}, all: 0 });
  vi.restoreAllMocks();
});

describe("an untrusted page", () => {
  it.each([
    ["no thread owns", access()],
    ["its own thread owns", access({ ownerThread: "s-2", ownerSource: "shown", owners: [{ thread: "s-2", source: "shown" }] })],
  ])("%s: the sandbox, every call refused, and nobody asked", async (_name, page) => {
    previewFile.mockResolvedValue(grant(page));
    const frame = await showPage(<HtmlPreview path={TAB} text="x" name="board.html" />, inTab("thread:s-2"));
    expect(frame.getAttribute("sandbox")).toBe(HTML_PREVIEW_SANDBOX);
    const { say, of } = framePage();
    say("cf:hello");
    await waitFor(() => { expect(of("cf:ready")).toHaveLength(1); });
    expect(of("cf:ready")[0]).toMatchObject({ thread: null, storage: {}, readOnly: [], actions: [], refusal: "this page is not trusted to use Code Foundry" });
    expect(footerText()).toBe("Untrusted · Sandboxed" + REST);
    expect(screen.getByTestId("page-trust")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(runCommandForResult).not.toHaveBeenCalled();
  });

  it("trusted from the footer gets the whole bridge, its document loaded again", async () => {
    previewFile.mockResolvedValue(grant(access()));
    await showPage(<HtmlPreview path={TAB} text="x" name="board.html" />);
    runCommandForResult.mockResolvedValue({ message: "", resultJson: "" });
    previewFile.mockResolvedValue(grant(TRUSTED));
    fireEvent.click(screen.getByTestId("page-trust"));
    fireEvent.click(screen.getByText("Trust page"));
    expect(runCommandForResult).toHaveBeenCalledExactlyOnceWith("page.trust.set", { path: REAL, revision: "rev", action: "trust" }, { inView: true });
    await waitFor(() => { expect(footerText()).toBe("Trusted · Can use Code Foundry" + REST); });
    await waitFor(() => { expect(screen.getByTestId("file-html-frame").getAttribute("sandbox")).toBe(THREAD_PAGE_SANDBOX); });
  });

  it("a file that is no page: refused with the daemon's reason, and no trust to give", async () => {
    previewFile.mockResolvedValue(grant(access({ path: "", trustRevision: "", unavailableReason: "a.htm is outside your home folder" })));
    await showPage(<HtmlPreview path={TAB} text="x" name="board.html" />);
    const page = framePage();
    page.say("cf:hello");
    await waitFor(() => { expect(page.of("cf:ready")).toHaveLength(1); });
    expect(page.of("cf:ready")[0]).toMatchObject({ refusal: "Code Foundry gives this page no bridge: a.htm is outside your home folder" });
    expect(screen.queryByTestId("page-trust")).toBeNull();
    expect(footerText()).toBe("Sandboxed from Code Foundry" + REST);
  });
});

describe("a trusted page", () => {
  it.each([
    ["no thread owns", TRUSTED, "", null, "Trusted · Can use Code Foundry"],
    ["another thread owns, which the footer names", OWNED, "thread:s-1", "s-2", "Trusted · Can use Code Foundry for Fix login"],
    ["in an unlinked tab", OWNED, "", "s-2", "Trusted · Can use Code Foundry for Fix login"],
    ["the tab's own thread owns", OWNED, "thread:s-2", "s-2", "Trusted · Can use Code Foundry for this thread"],
  ])("%s: the whole bridge at once", async (_name, page, key, thread, text) => {
    previewFile.mockResolvedValue(grant(page));
    const frame = await showPage(<HtmlPreview path={TAB} text="x" name="board.html" />, inTab(key));
    expect(footerText()).toBe(text + REST);
    expect(frame.getAttribute("sandbox")).toBe(THREAD_PAGE_SANDBOX);
    const { say, of } = framePage();
    say("cf:hello");
    await waitFor(() => { expect(of("cf:ready")).toHaveLength(1); });
    const ready = of("cf:ready")[0];
    expect(ready).toMatchObject({ refusal: "", storage: { visits: "1" } });
    expect((ready?.thread as { id: string } | null)?.id ?? null).toBe(thread);
    expect(runCommandForResult).not.toHaveBeenCalled();
  });
});

describe("a page written for an earlier bridge", () => {
  const old = async (page: PageAccessView) => {
    previewFile.mockResolvedValue(grant(page));
    await showPage(<HtmlPreview path={TAB} text="x" name="board.html" />, inTab("thread:s-2"));
    const { say } = framePage();
    say("cf:hello");
    return () => { say("cf:gone", { member: "cf.on" }); };
  };

  it("has the notice between the tab's strip and the page once it asks for something, until the user says it works", async () => {
    const ask = await old(OWNED);
    expect(screen.queryByTestId("page-update")).toBeNull();
    ask();
    const notice = screen.getByTestId("page-update");
    expect(notice.compareDocumentPosition(screen.getByTestId("file-html-frame")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const frame = screen.getByTestId("file-html-frame");
    previewFile.mockResolvedValue(grant({ ...OWNED, updateDismissed: true }));
    runCommandForResult.mockResolvedValue({ message: "", resultJson: "" });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss and turn its actions on" }));
    expect(runCommandForResult).toHaveBeenCalledExactlyOnceWith("page.update.dismiss", { path: REAL }, { inView: true });
    await waitFor(() => { expect(screen.queryByTestId("page-update")).toBeNull(); });
    // The document goes on as it is.
    expect(screen.getByTestId("file-html-frame")).toBe(frame);
  });

  it.each([["one the user dismissed", { ...OWNED, updateDismissed: true }], ["one that is not trusted", access()]])("has none over %s", async (_name, page) => {
    const ask = await old(page);
    ask();
    expect(screen.queryByTestId("page-update")).toBeNull();
  });
});
