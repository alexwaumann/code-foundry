import { fireEvent, cleanup, render, screen } from "@testing-library/react";
import { create } from "@bufbuild/protobuf";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import type { PageBridge } from "@/stores/bridgeHost";
import { PageAccessSchema, PageOwnerSource } from "@/gen/codefoundry/v1/page_pb";

/** A thread's page viewer gives a trusted page the bridge, for that thread when it owns the page. */
const CF = "/Users/dev/src/code-foundry";
const PAGE = `${CF}/docs/hello.html`;

const grantPage = vi.hoisted(() => ({ page: null as unknown }));
vi.mock("@/api/files", async (orig) => {
  const { toPageAccessView } = await import("@/api/page");
  return {
    ...(await orig<typeof import("@/api/files")>()),
    previewFile: () =>
      Promise.resolve({ url: "http://127.0.0.1:1/preview/g/docs/hello.html", scope: CF, singleFile: false, page: toPageAccessView(grantPage.page as Parameters<typeof toPageAccessView>[0]) }),
  };
});
vi.mock("@/components/files/HtmlFrame", () => ({
  HtmlFrame: ({ bridge, testId }: { bridge?: PageBridge; testId: string }) => <div data-testid={testId} data-bridge={bridge?.kind === "trusted" ? `${bridge.path} ${bridge.thread}` : "refused"} />,
}));

const { buildRows, buildTurns, decodeTimelineKey, timelineKey } = await import("@/lib/threadTimeline");
const { structOf, useThreadStore } = await import("@/stores/thread");
const { ThreadContext } = await import("./context");
const { PaneOverlay } = await import("./InlineHtml");
const { TimelineRowView } = await import("./rows");

const base = { parentToolUseId: "", createdAtMs: 1, updatedAtMs: 1, streaming: false };
const ITEMS: ThreadItemView[] = [
  { ...base, id: "u", ordinal: 1, kind: "user", text: "Show the page.", attachments: [], composerText: "" },
  { ...base, id: "h1", ordinal: 2, kind: "html", path: "docs/hello.html", title: "", baseDir: CF },
];

function mount() {
  useThreadStore.setState((s) => ({ logs: { ...s.logs, "s-r1": { seq: 2, byId: Object.fromEntries(ITEMS.map((it) => [it.id, it])), order: ITEMS.map((it) => it.id), pending: [], mcp: null, commands: [], agents: [] } } }));
  const rows = buildRows(buildTurns(ITEMS.map((it) => decodeTimelineKey(timelineKey(structOf(it))))), { fold: () => undefined, working: true });
  return render(
    <ThreadContext.Provider value={{ threadId: "s-r1", cwd: CF }}>
      <PaneOverlay scope="s-r1" threadId="s-r1">
        <div data-testid="thread-timeline">
          {rows.map((r) => (
            <TimelineRowView key={r.key} row={r} />
          ))}
        </div>
      </PaneOverlay>
    </ThreadContext.Provider>,
  );
}

afterEach(() => {
  cleanup();
  useThreadStore.setState({ logs: {}, expanded: {}, folds: {}, pageModals: {} });
});

const owned = (over: object = {}) =>
  create(PageAccessSchema, {
    path: PAGE,
    trusted: true,
    artifactId: "a",
    ownerThread: "s-other",
    ownerSource: PageOwnerSource.WRITTEN,
    owners: [
      { threadId: "s-other", source: PageOwnerSource.WRITTEN },
      { threadId: "s-r1", source: PageOwnerSource.SHOWN },
    ],
    ...over,
  });

describe("the page viewer's bridge", () => {
  it.each([
    ["a trusted page acts for the thread it is shown in, one of its owners", owned(), `${PAGE} s-r1`],
    ["one this thread does not own acts for its first owner", owned({ owners: [{ threadId: "s-other", source: PageOwnerSource.WRITTEN }] }), `${PAGE} s-other`],
    ["one no thread owns has the bridge without a thread", owned({ ownerThread: "", owners: [] }), `${PAGE} `],
    ["an untrusted page cannot borrow its thread's bridge", owned({ trusted: false }), "refused"],
    ["a file outside the allowed roots has none", create(PageAccessSchema, { unavailableReason: "outside your home folder" }), "refused"],
    ["no word of the page: none", undefined, "refused"],
  ])("%s", async (_name, page, bridge) => {
    grantPage.page = page;
    mount();
    fireEvent.click(screen.getByTestId("thread-html-row"));
    const frame = await screen.findByTestId("thread-html-lightbox-frame");
    expect(frame.dataset.bridge).toBe(bridge);
  });
});
