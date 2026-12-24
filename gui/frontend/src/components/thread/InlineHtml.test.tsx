import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import type { FileReadView } from "@/api/files";
import * as bridgeHost from "@/stores/bridgeHost";

const { openFileInPanel } = vi.hoisted(() => ({ openFileInPanel: vi.fn<(target: string, file: object) => boolean>(() => true) }));
vi.mock("@/stores/filePanel", () => ({ openFileInPanel }));
const { runCommand } = vi.hoisted(() => ({ runCommand: vi.fn<(name: string, args: object, context: object) => Promise<boolean>>(() => Promise.resolve(true)) }));
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommand }));

const CF = "/Users/dev/src/code-foundry";
const HELLO = "<!doctype html>\n<h1 id=hello>Hello</h1>\n<button id=wave>Wave</button>\n";

// The daemon's file reads: hello.html is there (a grant, its source), gone.html is not (a test
// may write it, or delete hello.html).
const disk = vi.hoisted(() => {
  const d = { sandbox: false, artifactId: "", files: new Set(["hello.html"]), there: (path: string) => [...d.files].some((f) => path.endsWith(`/${f}`)) };
  return d;
});
vi.mock("@/api/files", async (orig) => {
  const read = (path: string): FileReadView => {
    const there = disk.there(path);
    return { path: `${CF}/${path}`, size: there ? HELLO.length : 0, truncated: false, binary: false, mime: there ? "text/html" : "", modifiedAtMs: null, notFound: !there, isDir: false, outsideHome: false, text: there ? HELLO : null } as FileReadView;
  };
  return {
    ...(await orig<typeof import("@/api/files")>()),
    readFile: (_base: string, path: string) => Promise.resolve(read(path)),
    statFile: (_base: string, abs: string) => Promise.resolve(disk.there(abs) ? "1:1" : ""),
    previewFile: (_base: string, path: string) =>
      disk.there(path)
        ? Promise.resolve({
            url: `http://127.0.0.1:1/preview/g/${path}`, scope: CF, singleFile: false,
            ...(disk.sandbox && { page: { path: `${CF}/${path}`, trusted: false, trustRevision: "rev", ownerThread: "s-1", owners: [], unavailableReason: "" } }),
            ...(disk.artifactId && { page: { path: `${CF}/${path}`, trusted: true, artifactId: disk.artifactId, documentId: "edition", ownerThread: "s-1", owners: [], unavailableReason: "" } }),
          })
        : Promise.reject(new ConnectError(`${CF}/${path} does not exist`, Code.NotFound)),
  };
});

const { buildRows, buildTurns, decodeTimelineKey, timelineKey } = await import("@/lib/threadTimeline");
const { structOf, useThreadStore } = await import("@/stores/thread");
const { useThreadsStore } = await import("@/stores/threads");
const { thread } = await import("@/test/projectsWorld");
const { getDraft } = await import("@/stores/compose");
const { presentPageFind } = await import("@/stores/pageFind");
const { threadDraftKey } = await import("@/stores/threadActions");
const { ThreadContext } = await import("./context");
const { PaneOverlay } = await import("./InlineHtml");
const { TimelineRowView } = await import("./rows");

/**
 * Inline pages over the mock's s-r1 in its "html" state: a working turn showing
 * docs/hello.html (renders) and docs/gone.html (missing). The frame's document, its scripts
 * and its size are e2e/inline-html.spec.ts's.
 */

const base = { parentToolUseId: "", createdAtMs: 1, updatedAtMs: 1, streaming: false };
const TURN: ThreadItemView[] = [
  { ...base, id: "u", ordinal: 1, kind: "user", text: "Show me a small page that says hello with a button, inline.", attachments: [], composerText: "" },
  { ...base, id: "w", ordinal: 2, kind: "tool", toolUseId: "w", name: "Write", inputJson: JSON.stringify({ file_path: `${CF}/docs/hello.html` }), status: "done", output: "", isError: false, resultJson: "" },
  { ...base, id: "h1", ordinal: 3, kind: "html", path: "docs/hello.html", title: "", baseDir: CF },
  { ...base, id: "t1", ordinal: 4, kind: "text", text: "Here it is: a heading and a Wave button." },
  { ...base, id: "h2", ordinal: 5, kind: "html", path: "docs/gone.html", title: "An older page", baseDir: CF },
  { ...base, id: "t2", ordinal: 6, kind: "text", text: "That second one was deleted since, so it cannot be shown." },
];
/** The thread's rows in the pane's overlay scope, as ThreadBody renders them. */
function Pane({ items, working }: { items: ThreadItemView[]; working: boolean }) {
  const folds = useThreadStore((s) => s.folds["s-r1"]);
  const rows = buildRows(buildTurns(items.map((it) => decodeTimelineKey(timelineKey(structOf(it))))), { fold: (k) => folds?.[k], working });
  return (
    <ThreadContext.Provider value={{ threadId: "s-r1", cwd: CF }}>
      <div data-testid="thread-pane-body">
        <PaneOverlay scope="s-r1" threadId="s-r1">
          <div data-testid="thread-timeline">
            {rows.map((r) => (
              <TimelineRowView key={r.key} row={r} />
            ))}
          </div>
        </PaneOverlay>
      </div>
    </ThreadContext.Provider>
  );
}

function publish(items: ThreadItemView[]): void {
  useThreadStore.setState((s) => ({ logs: { ...s.logs, "s-r1": { seq: items.length, byId: Object.fromEntries(items.map((it) => [it.id, it])), order: items.map((it) => it.id), pending: [], mcp: null, commands: [], agents: [] } } }));
}

function mount(items = TURN, working = true) {
  publish(items);
  return render(<Pane items={items} working={working} />);
}

const page = (name: string) => {
  const el = screen.getAllByTestId("thread-html").find((h) => h.textContent.includes(name));
  if (!el) throw new Error(`no ${name}`);
  return el;
};
function viewer(name: string) {
  if (!screen.queryByTestId("thread-html-lightbox")) fireEvent.click(within(page(name)).getByTestId("thread-html-row"));
  return screen.getByTestId("thread-html-lightbox");
}

beforeEach(() => {
  useThreadsStore.setState({ byId: { "s-r1": thread("s-r1", { state: "connected", status: "busy" }) }, order: ["s-r1"] });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  disk.sandbox = false;
  disk.artifactId = "";
  disk.files = new Set(["hello.html"]);
  openFileInPanel.mockClear();
  runCommand.mockClear();
  useThreadStore.setState({ logs: {}, expanded: {}, folds: {}, pageModals: {} });
});

describe("Page links", () => {
  it("keeps every show clickable without mounting a preview", () => {
    mount();
    expect(screen.getAllByTestId("thread-html-row").map(el => el.textContent)).toEqual(["hello.htmlPageOpen", "An older pagePageOpen"]);
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.queryByTestId("thread-html-lightbox")).toBeNull();
  });
  it("opens a document and images as artifact.open's tab, and says what each is", () => {
    const card = { ...base, kind: "html" as const, baseDir: CF };
    mount([
      { ...card, id: "d", ordinal: 1, path: "docs/plan.md", title: "The plan", artifactId: "a-1", artifactKind: "document" },
      { ...card, id: "i", ordinal: 2, path: "shots/a.png", title: "Shots", artifactId: "a-2", artifactKind: "images", imageCount: 3 },
      { ...card, id: "p", ordinal: 3, path: "docs/hello.html", title: "Hello", artifactId: "a-3", artifactKind: "page" },
    ]);
    const cards = screen.getAllByTestId("thread-html-row");
    expect(cards.map((el) => el.textContent)).toEqual(["The planDocumentOpen", "Shots3 imagesOpen", "HelloPageOpen"]);
    for (const el of cards.slice(0, 2)) fireEvent.click(el);
    expect(runCommand.mock.calls.map((c) => [c[0], c[1], (c[2] as { activeThreadId?: string }).activeThreadId])).toEqual([
      ["artifact.open", { artifact: "a-1" }, "s-r1"],
      ["artifact.open", { artifact: "a-2" }, "s-r1"],
    ]);
    expect(screen.queryByTestId("thread-html-lightbox")).toBeNull();
    for (const el of cards.slice(2)) fireEvent.click(el);
    expect(screen.getByTestId("thread-html-lightbox")).toBeTruthy();
    expect(runCommand).toHaveBeenCalledTimes(2);
  });
  it("renders the page in its frame; Source swaps the frame for the file's code and back", async () => {
    mount();
    const c = () => viewer("hello.html");
    expect(await within(c()).findByTestId("thread-html-lightbox-frame")).toBeTruthy();
    const toggle = within(c()).getByTestId("thread-html-source-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(within(c()).queryByTestId("thread-html-lightbox-frame")).toBeNull();
    const source = within(c()).getByTestId("thread-html-source");
    // The file's code view (its lines render in @pierre/diffs' shadow root: e2e/file-tabs.spec.ts).
    await vi.waitFor(() => {
      expect(source.querySelector('[data-testid="file-code"] diffs-container')).not.toBeNull();
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Show page");
    fireEvent.click(toggle);
    expect(within(c()).queryByTestId("thread-html-source")).toBeNull();
    expect(within(c()).getByTestId("thread-html-lightbox-frame")).toBeTruthy();
  });

  it("a page that cannot be rendered says so and why, never a blank box; its source cannot be read either", async () => {
    mount();
    const c = viewer("An older page");
    const failed = await within(c).findByTestId("thread-html-failed");
    expect(failed.textContent).toContain("Could not render this page.");
    expect(failed.textContent).toContain("does not exist");
    expect(within(c).queryByTestId("thread-html-lightbox-frame")).toBeNull();
    expect((await within(c).findByText(/The source cannot be read either/)).textContent).toContain("no file at");
    // Source has nothing to switch to.
    expect(within(c).getByTestId("thread-html-source-toggle").getAttribute("aria-disabled")).toBe("true");
  });

  it("Reload asks for the page again and loads it as written; there is nothing to reload behind the source", async () => {
    mount();
    const c = () => viewer("hello.html");
    const first = await within(c()).findByTestId("thread-html-lightbox-frame");
    fireEvent.click(within(c()).getByTestId("thread-html-reload"));
    // The frame up stays until the daemon answered.
    expect(within(c()).getByTestId("thread-html-lightbox-frame")).toBe(first);
    await vi.waitFor(() => {
      expect(within(c()).getByTestId("thread-html-lightbox-frame")).not.toBe(first);
    });
    fireEvent.click(within(c()).getByTestId("thread-html-source-toggle"));
    expect(within(c()).getByTestId("thread-html-reload").getAttribute("aria-disabled")).toBe("true");
  });

  it("Reload on a page whose file was deleted says it cannot render it, not the preview's bare 404", async () => {
    mount();
    const c = () => viewer("hello.html");
    await within(c()).findByTestId("thread-html-lightbox-frame");
    disk.files.delete("hello.html");
    fireEvent.click(within(c()).getByTestId("thread-html-reload"));
    const failed = await within(c()).findByTestId("thread-html-failed");
    expect(failed.textContent).toContain("does not exist");
    expect(within(c()).queryByTestId("thread-html-lightbox-frame")).toBeNull();
  });

  it("a page that could not render renders once its file is back: on Reload", async () => {
    mount();
    const c = () => viewer("An older page");
    await within(c()).findByTestId("thread-html-failed");
    expect(within(c()).getByTestId("thread-html-reload").getAttribute("aria-disabled")).toBeNull();
    disk.files.add("gone.html");
    fireEvent.click(within(c()).getByTestId("thread-html-reload"));
    expect(await within(c()).findByTestId("thread-html-lightbox-frame")).toBeTruthy();
    expect(within(c()).queryByTestId("thread-html-failed")).toBeNull();
  });

  it("a page that could not render renders once its file is back: by itself, when the file is written", async () => {
    mount();
    const c = () => viewer("An older page");
    await within(c()).findByTestId("thread-html-failed");
    disk.files.add("gone.html");
    // The card's watch reads the file's stamp every second (stores/fileStamps.ts).
    expect(await within(c()).findByTestId("thread-html-lightbox-frame")).toBeTruthy();
  });

  it("open in side panel opens the file in the thread's own panel", () => {
    mount();
    fireEvent.click(within(viewer("hello.html")).getByTestId("thread-html-panel"));
    expect(openFileInPanel).toHaveBeenCalledWith("thread:s-r1", { project: "repo-cf", base: CF, path: `${CF}/docs/hello.html` });
  });
});

describe("the open page (Expand)", () => {
  it("gives a trusted page its file's bridge, for the thread it is shown in", async () => {
    disk.artifactId = "verified";
    const host = vi.spyOn(bridgeHost, "createBridgeHost");
    try {
      mount();
      viewer("hello.html");
      await screen.findByTestId("thread-html-lightbox-frame");
      expect(host.mock.calls.map(([frame]) => frame.page)).toContainEqual({ kind: "trusted", path: expect.stringContaining("hello.html") as string, thread: "s-1" });
    } finally {
      host.mockRestore();
    }
  });

  it("does not lend a thread's bridge to an untrusted file, even on expand", async () => {
    disk.sandbox = true;
    const host = vi.spyOn(bridgeHost, "createBridgeHost");
    try {
      mount();
      viewer("hello.html");
      await screen.findByTestId("thread-html-lightbox-frame");
      expect(screen.getByTestId("page-trust")).toBeTruthy();
      expect(host.mock.calls.length).toBeGreaterThanOrEqual(1);
      for (const [frame] of host.mock.calls) {
        expect(frame.page.kind).toBe("refused");
      }
    } finally {
      host.mockRestore();
    }
  });

  it("keeps the trust control in the expanded page, outside the inline document", async () => {
    disk.artifactId = "verified";
    mount();
    viewer("hello.html");
    const panel = await screen.findByTestId("thread-html-lightbox");
    expect(await within(panel).findByRole("button", { name: "Page trust" })).toBeTruthy();
  });

  it("asks for an update of a page made for an earlier bridge, in this thread's composer, and closes", async () => {
    disk.artifactId = "verified";
    const host = vi.spyOn(bridgeHost, "createBridgeHost");
    mount();
    const open = viewer("hello.html");
    await screen.findByTestId("thread-html-lightbox-frame");
    act(() => { host.mock.calls.at(-1)?.[0].onOutdated?.(true); });
    host.mockRestore();
    fireEvent.click(within(within(open).getByTestId("page-update")).getByRole("button", { name: "Ask Claude" }));
    expect(getDraft(threadDraftKey("s-r1")).text).toContain("Please update the page ~/src/code-foundry/docs/hello.html");
    expect(screen.queryByTestId("thread-html-lightbox")).toBeNull();
  });

  it("mounts native WebKit only on Open and blocks input behind menus", async () => {
    const messages: Record<string, unknown>[] = [];
    vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => messages.push(m) } } });
    mount();
    expect(messages).toHaveLength(0);
    viewer("hello.html");
    const frame = await screen.findByTestId("thread-html-lightbox-frame");
    expect(frame.dataset.nativePage).toBe("blocked");
    const id = messages.find(m => m.type === "mount")?.id;
    const deliver = (type: string) => {
      act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id, packet: { type } } })); });
    };
    const layout = () => messages.filter(m => m.type === "layout").at(-1);
    deliver("ready");
    deliver("load");
    await waitFor(() => { expect(layout()?.blocked).toBe(false); });
    const menu = render(<div role="menu" />);
    await waitFor(() => { expect(layout()?.blocked).toBe(true); });
    menu.unmount();
    await waitFor(() => { expect(layout()?.blocked).toBe(false); });
    deliver("failed");
    expect(screen.getByTestId("html-view-error")).toBeTruthy();
    expect(messages).toContainEqual({ type: "close", id });
    fireEvent.click(screen.getByTestId("thread-html-close"));
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("is kept per pane scope: away and back it is up again as it was, Close focused, the card under it without a frame; closing forgets it", async () => {
    const view = mount();
    viewer("hello.html");
    const box = () => screen.getByTestId("thread-html-lightbox");
    expect(document.activeElement).toBe(within(box()).getByTestId("thread-html-close"));
    expect(await within(box()).findByTestId("thread-html-lightbox-frame")).toBeTruthy();
    fireEvent.click(within(box()).getByTestId("thread-html-source-toggle"));
    expect(within(box()).getByTestId("thread-html-source")).toBeTruthy();
    // Another thread shown: this pane goes (its modal with it).
    view.unmount();
    expect(screen.queryByTestId("thread-html-lightbox")).toBeNull();
    // Back: up again, its source showing, Close focused.
    mount();
    expect(within(box()).getByTestId("thread-html-path").textContent).toBe("docs/hello.html");
    expect(await within(box()).findByTestId("thread-html-source")).toBeTruthy();
    expect(document.activeElement).toBe(within(box()).getByTestId("thread-html-close"));
    fireEvent.click(within(box()).getByTestId("thread-html-source-toggle"));
    expect(await within(box()).findByTestId("thread-html-lightbox-frame")).toBeTruthy();
    // The modal's frame is the file's one: the card has none.
    expect(page("hello.html").querySelector("iframe")).toBeNull();
    // Escape closes it, and closing forgets it: away and back, no modal.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("thread-html-lightbox")).toBeNull();
    cleanup();
    mount();
    expect(screen.getAllByTestId("thread-html")).toHaveLength(2);
    expect(screen.queryByTestId("thread-html-lightbox")).toBeNull();
  });

  it("takes Escape only from the pane it covers: a field outside it (the bottom terminal, the side panel) keeps its own", () => {
    publish(TURN);
    const outside = vi.fn<(key: string) => void>();
    render(
      <>
        <Pane items={TURN} working />
        <textarea
          data-testid="outside"
          onKeyDown={(e) => {
            outside(e.key);
          }}
        />
      </>,
    );
    viewer("hello.html");
    const field = screen.getByTestId("outside");
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(outside).toHaveBeenCalledWith("Escape");
    expect(screen.getByTestId("thread-html-lightbox")).toBeTruthy();
    fireEvent.keyDown(within(screen.getByTestId("thread-html-lightbox")).getByTestId("thread-html-close"), { key: "Escape" });
    expect(screen.queryByTestId("thread-html-lightbox")).toBeNull();
  });

  it("leaves Escape to the page's find bar, which closes first", async () => {
    mount();
    viewer("hello.html");
    const frame = await screen.findByTestId<HTMLIFrameElement>("thread-html-lightbox-frame");
    fireEvent.load(frame);
    act(() => { window.dispatchEvent(new MessageEvent("message", { data: { type: "cf:here", seq: 1, files: [], theme: false }, origin: "null", source: frame.contentWindow })); });
    act(() => { expect(presentPageFind("open")).toBe(true); });
    fireEvent.keyDown(screen.getByTestId("page-find-input"), { key: "Escape" });
    expect(screen.queryByTestId("page-find")).toBeNull();
    expect(screen.getByTestId("thread-html-lightbox")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("thread-html-lightbox")).toBeNull();
  });
});
