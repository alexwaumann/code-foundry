import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FilePreview } from "@/api/files";
import type { PageAccessView } from "@/api/page";
import type { ThreadView } from "@/api/threads";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PanelKeyContext } from "@/shell/panelKeyContext";
import { dispatchEvent } from "@/stores/events";
import { usePageAnswers } from "@/stores/pageAnswers";
import { useThreadsStore } from "@/stores/threads";
import { HTML_PREVIEW_SANDBOX, THREAD_PAGE_SANDBOX } from "./HtmlFrame";
import { HtmlPreview } from "./HtmlPreview";

/*
 * A File tab follows what the daemon says of its page now, not what it said when the tab
 * opened (docs/notes/page-access-live.md): the page source (a decision made in another window
 * or the CLI, an owner removed), a Refresh and an edit read the grant again, and the frame and
 * footer follow it. The host's side (a refused call, onStale): stores/bridgeHost.test.ts.
 */

const previewFile = vi.fn();
vi.mock("@/api/files", async (orig) => ({
  ...(await orig<typeof import("@/api/files")>()),
  previewFile: (...args: unknown[]) => previewFile(...args) as unknown,
}));
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  listCommands: () => Promise.resolve([]),
}));
vi.mock("@/api/page", async (orig) => ({
  ...(await orig<typeof import("@/api/page")>()),
  getPageFileStorage: () => Promise.resolve({}),
}));

const REAL = "/Users/me/real/board.html";
const URL_ = "http://127.0.0.1:1/preview/g/board.html";
const access = (over: Partial<PageAccessView> = {}): PageAccessView => ({ path: REAL, trusted: false, trustRevision: "rev", ownerThread: "", ownerSource: "", owners: [], unavailableReason: "", ...over });
const grant = (page: PageAccessView | null): FilePreview => ({ url: URL_, scope: "/Users/me/real", singleFile: false, page });
const TRUSTED = access({ trusted: true, artifactId: "a1", documentId: "d1" });
const UNTRUSTED = access();
const OWNED = access({ ...TRUSTED, ownerThread: "s-9", ownerSource: "written" });

function inTab(key: string) {
  return ({ children }: { children: ReactNode }) => <TooltipProvider><PanelKeyContext.Provider value={key}>{children}</PanelKeyContext.Provider></TooltipProvider>;
}

/** Says hello as the frame's page: its document wants the bridge. Returns what the frame posts it. */
function hello(): unknown[] {
  const frame = screen.getByTestId<HTMLIFrameElement>("file-html-frame");
  const win = frame.contentWindow;
  if (!win) throw new Error("no contentWindow");
  const posts: unknown[] = [];
  vi.spyOn(win, "postMessage").mockImplementation((m: unknown) => {
    posts.push(m);
  });
  const nonce = /[?&]cf-nonce=([0-9a-f]+)$/.exec(frame.getAttribute("src") ?? "")?.[1] ?? "";
  const origin = frame.getAttribute("sandbox")?.includes("allow-same-origin") ? "http://127.0.0.1:1" : "null";
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { cf: 1, type: "cf:hello", nonce }, source: win, origin }));
  });
  return posts;
}

const state = () => screen.getByTestId("file-html-footer-state").textContent;
const USES = "Trusted · Can use Code Foundry";
const SANDBOXED = "Untrusted · Sandboxed";
const pageEvent = (event: { paths?: string[]; removedThread?: string; all?: boolean }) => {
  act(() => {
    dispatchEvent({ source: "page", event: { paths: [], removedThread: "", all: false, storagePaths: [], ...event } });
  });
};

beforeEach(() => {
  useThreadsStore.setState({ byId: { "s-2": { id: "s-2", name: "Fix login" } as ThreadView, "s-9": { id: "s-9", name: "Board" } as ThreadView }, order: ["s-2", "s-9"] });
});

afterEach(() => {
  cleanup();
  previewFile.mockReset();
  usePageAnswers.setState({ byPath: {}, byThread: {}, all: 0 });
  vi.restoreAllMocks();
});

describe("HtmlPreview follows the daemon's word about its page", () => {
  it("trust withdrawn in another window: the page source reads the grant again, the live page loads again in the sandbox and the footer says so", async () => {
    previewFile.mockResolvedValue(grant(TRUSTED));
    const ui = <HtmlPreview path={REAL} text="x" name="board.html" />;
    const { rerender } = render(ui);
    await screen.findByTestId("file-html-frame");
    // The frame's effects (its message listener) may still be pending: a rerender runs them first (pages-tab-polish.md).
    rerender(ui);
    const posts = hello();
    await waitFor(() => {
      expect(posts).toContainEqual(expect.objectContaining({ type: "cf:ready", thread: null }));
    });
    expect(state()).toBe(USES);

    previewFile.mockResolvedValue(grant(UNTRUSTED));
    pageEvent({ paths: [REAL] });
    await waitFor(() => {
      expect(state()).toBe(SANDBOXED);
    });
    expect(previewFile).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("file-html-frame").getAttribute("sandbox")).toBe(HTML_PREVIEW_SANDBOX);
    expect(screen.getByTestId("page-trust")).toBeTruthy();
    // The document that had the bridge is gone; the one loaded again is refused.
    const after = hello();
    await waitFor(() => {
      expect(after).toContainEqual(expect.objectContaining({ type: "cf:ready", refusal: "this page is not trusted to use Code Foundry" }));
    });
  });

  it("an event for another page, or another thread's removal, reads nothing", async () => {
    previewFile.mockResolvedValue(grant(OWNED));
    render(<HtmlPreview path={REAL} text="x" name="board.html" />, { wrapper: inTab("thread:s-2") });
    await screen.findByTestId("file-html-frame");
    pageEvent({ paths: ["/Users/me/real/other.html"] });
    pageEvent({ removedThread: "s-2" });
    await act(() => Promise.resolve());
    expect(previewFile).toHaveBeenCalledTimes(1);
  });

  it("its owner removed: the tab reads the grant again and is what the daemon says now, not a dead thread's", async () => {
    previewFile.mockResolvedValue(grant(OWNED));
    render(<HtmlPreview path={REAL} text="x" name="board.html" />, { wrapper: inTab("thread:s-2") });
    await screen.findByTestId("file-html-frame");
    expect(screen.getByTestId("file-html-footer-owner").textContent).toBe("Board");
    expect(screen.getByTestId("file-html-frame").getAttribute("sandbox")).toBe(THREAD_PAGE_SANDBOX);

    previewFile.mockResolvedValue(grant(access()));
    useThreadsStore.setState({ byId: { "s-2": { id: "s-2", name: "Fix login" } as ThreadView }, order: ["s-2"] });
    pageEvent({ removedThread: "s-9" });
    await waitFor(() => {
      expect(screen.getByTestId("file-html-frame").getAttribute("sandbox")).toBe(HTML_PREVIEW_SANDBOX);
    });
    expect(screen.queryByTestId("file-html-footer-owner")).toBeNull();
    expect(state()).toBe(SANDBOXED);
  });

  it("Refresh reads the grant again: a tab opened while a thread owned the page comes back under what the daemon says now", async () => {
    previewFile.mockResolvedValue(grant(OWNED));
    const { rerender } = render(<HtmlPreview path={REAL} text="x" name="board.html" reloads={0} />, { wrapper: inTab("thread:s-2") });
    await screen.findByTestId("file-html-frame");
    previewFile.mockResolvedValue(grant(TRUSTED));
    rerender(<HtmlPreview path={REAL} text="x" name="board.html" reloads={1} />);
    await waitFor(() => {
      expect(state()).toBe(USES);
    });
    expect(screen.queryByTestId("file-html-footer-owner")).toBeNull();
  });

  it("every page again when the event stream connects", async () => {
    previewFile.mockResolvedValue(grant(TRUSTED));
    render(<HtmlPreview path={REAL} text="x" name="board.html" />);
    await screen.findByTestId("file-html-frame");
    previewFile.mockResolvedValue(grant(UNTRUSTED));
    pageEvent({ all: true });
    await waitFor(() => {
      expect(state()).toBe(SANDBOXED);
    });
  });
});
