import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadSDK } from "./testSDK";

/** What has come on screen, by the element: each observer is told of its own. */
const observers = new Set<{ el: Element; tell: (entries: { isIntersecting: boolean }[]) => void }>();
function show(text: string) {
  act(() => { for (const o of observers) if (o.el.textContent === text) o.tell([{ isIntersecting: true }]); });
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", class {
    private readonly entries: { el: Element; tell: (entries: { isIntersecting: boolean }[]) => void }[] = [];
    constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(el: Element) { const o = { el, tell: this.tell }; this.entries.push(o); observers.add(o); }
    disconnect() { for (const o of this.entries) observers.delete(o); }
  });
});
afterEach(() => { cleanup(); observers.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const snap = {
  instance: "reader/file/file:1:/r/docs/a.md", version: 1, model: {}, state: null, draft: null,
  reads: ["file.stat", "file.viewable"], commands: ["file.open"], actions: [], requests: [], theme: {},
};

async function openPage() {
  const sdk = await loadSDK();
  await import("./MarkdownBody");
  sdk.deliver("snapshot", snap);
  const last = (type: string) => sdk.sent(type).at(-1) as unknown as { id: number; command: string; args: { paths?: string[] } & object };
  return {
    ...sdk, last,
    answer(type: "read" | "invoke", result: object) { sdk.deliver("response", { id: last(type).id, result: { asked: false, exitCode: 0, message: "", ...result } }); },
  };
}
/** Not in act: the parser loads, and the chips draw, between its tries. */
const soon = (check: () => void) => vi.waitFor(check);
const viewable = (paths: Record<string, boolean>) => ({ items: Object.entries(paths).map(([path, ok]) => ({ path, viewable: ok, missing: !ok })) });

it("looks for a relative path beside the document, then from its checkout", async () => {
  await loadSDK();
  const { candidates } = await import("./pathChecks");
  expect(candidates("src/a.ts", "/r/docs", "/r")).toEqual(["/r/docs/src/a.ts", "/r/src/a.ts"]);
  expect(candidates("../a.md", "/r/docs", "/r")).toEqual(["/r/a.md", "/a.md"]);
  expect(candidates("a.md", "/r", "/r")).toEqual(["/r/a.md"]);
  expect(candidates("/etc/a.conf", "/r", "/r")).toEqual(["/etc/a.conf"]);
  expect(candidates("~/notes/a.md", "/r", undefined)).toEqual(["~/notes/a.md"]);
  expect(candidates("a.md", "~/notes", undefined)).toEqual(["~/notes/a.md"]);
  expect(candidates("../../a.md", "~/notes", undefined)).toEqual([]);
  expect(candidates("a.md", "notes", undefined)).toEqual([]);
});

it("asks about the paths on screen in one call, and draws a chip for each that the viewer shows", async () => {
  const page = await openPage();
  const ui = render(<div className="cf-markdown"><page.Markdown base="/r/docs" checkout="/r"
    text={"Run `npm test`. See `src/a.ts:12`, `b.md`, `gone.ts` and `src/a.ts:12`.\n\nLater: `far.go`.\n\n```\nsrc/a.ts\n```"} /></div>);
  await soon(() => { expect(ui.container.querySelectorAll("code").length).toBeGreaterThan(4); });
  for (const text of ["src/a.ts:12", "b.md", "gone.ts"]) show(text);
  await soon(() => { expect(page.counts("read")).toBe(1); });
  expect(page.last("read")).toMatchObject({ command: "file.viewable" });
  // Each place once, also for a path that is there twice; not `far.go`, which is not on screen yet.
  expect([...(page.last("read").args.paths ?? [])].sort()).toEqual(["/r/b.md", "/r/docs/b.md", "/r/docs/gone.ts", "/r/docs/src/a.ts", "/r/gone.ts", "/r/src/a.ts"]);
  page.answer("read", { ok: true, data: viewable({ "/r/docs/src/a.ts": false, "/r/src/a.ts": true, "/r/docs/b.md": true, "/r/b.md": true, "/r/docs/gone.ts": false, "/r/gone.ts": false }) });
  await soon(() => { expect([...ui.container.querySelectorAll<HTMLElement>("[role=button][data-path]")].map((b) => b.dataset.path)).toEqual(["src/a.ts", "b.md", "src/a.ts"]); });
  expect([...ui.container.querySelectorAll("code")].map((c) => c.textContent)).toEqual(["npm test", "gone.ts", "far.go", "src/a.ts"]);

  show("far.go");
  await soon(() => { expect(page.counts("read")).toBe(2); });
  expect(page.last("read").args.paths).toEqual(["/r/docs/far.go", "/r/far.go"]);
});

it("opens the file at its line, and says why it did not", async () => {
  const page = await openPage();
  const onLinkError = vi.fn();
  render(<div className="cf-markdown"><page.Markdown base="/r" text="`a.ts:3-9`" onLinkError={onLinkError} /></div>);
  await soon(() => { expect(observers.size).toBe(1); });
  show("a.ts:3-9");
  await soon(() => { expect(page.counts("read")).toBe(1); });
  page.answer("read", { ok: true, data: viewable({ "/r/a.ts": true }) });
  fireEvent.keyDown(await screen.findByRole("button"), { key: "Enter" });
  expect(page.last("invoke")).toMatchObject({ command: "file.open", args: { path: "/r/a.ts", line: 3, endLine: 9 } });
  page.answer("invoke", { ok: false, error: "Nothing is there." });
  await soon(() => { expect(onLinkError.mock.calls).toEqual([[""], ["Nothing is there."]]); });
});

it("leaves code as it is without a base", async () => {
  const page = await openPage();
  const ui = render(<div className="cf-markdown"><page.Markdown text="`src/a.ts`" /></div>);
  await soon(() => { expect(ui.container.querySelector("code")?.textContent).toBe("src/a.ts"); });
  expect(observers.size).toBe(0);
  expect(page.counts("read")).toBe(0);
});

it("is found by the path as written, folders and all, which a chip does not draw", async () => {
  // The page's find marks with CSS highlights, which jsdom does not have.
  vi.stubGlobal("Highlight", class { priority = 0; });
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal("CSSStyleSheet", class { replaceSync() { /* the colours */ } });
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 10, 10, 10);
  const page = await openPage();
  const ui = render(<div className="cf-markdown"><page.Markdown base="/r" text="See `internal/api/x.go:12`, and internal/api in prose." /></div>);
  await soon(() => { expect(observers.size).toBe(1); });
  const search = async (query: string, id: number) => {
    page.deliver("find", { id, query });
    await soon(() => { expect(page.sent("found").at(-1)).toMatchObject({ id }); });
    return page.sent("found").at(-1)?.total;
  };
  try {
    // While it is code, and once it is a chip: each a find of its own, which reads the page afresh.
    expect(await search("internal/api", 1)).toBe(2);
    page.deliver("findEnd", {});
    show("internal/api/x.go:12");
    await soon(() => { expect(page.counts("read")).toBe(1); });
    page.answer("read", { ok: true, data: viewable({ "/r/internal/api/x.go": true }) });
    expect((await screen.findByRole("button")).textContent).toBe("x.go:12");
    expect(await search("internal/api", 2)).toBe(2);
  } finally {
    // Before the stubs go: an open find paints on each change, unmounting too.
    page.deliver("findEnd", {});
  }
  expect(ui.container.querySelector("[hidden]")).toBeNull();
});
