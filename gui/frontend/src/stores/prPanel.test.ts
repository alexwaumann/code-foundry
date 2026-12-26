import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestDetailView } from "@/api/gh";

const invokeCommand = vi.hoisted(() => vi.fn());
const listCommands = vi.hoisted(() => vi.fn(() => Promise.resolve([])));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand, listCommands }));

const getPullRequestDetail = vi.hoisted(() => vi.fn());
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), getPullRequestDetail }));

const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

const { pullRequestDetailResource, pullRequestKey } = await import("./gh");
const { applyLayoutOp } = await import("@/api/layout");
const { layoutSettled, resetFakeLayout, threadSeed } = await import("@/test/fakeLayout");
const { tabPlace } = await import("@/shell/host");
const { useLayoutStore } = await import("./layout");
const { openPullRequestLink } = await import("@/components/markdown/prLinks");
const { openPullRequestInPanel, reviewArgs, submitReview, usePrPanelStore } = await import("./prPanel");

const SLUG = "acme/repo";
const view = (body: string, lastError = "") => ({ body, lastError, pullRequest: { repoSlug: "", revision: 0 } }) as PullRequestDetailView;
const entry = (key: string) => pullRequestDetailResource.store.getState().entries[key];

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  usePrPanelStore.setState({ reviewing: {} });
  await resetFakeLayout(threadSeed("a"));
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("submitReview", () => {
  it("runs pr.review with the trimmed body and stays busy until the detail is read again; a second submit meanwhile sends nothing", async () => {
    const ref = { slug: SLUG, number: 5 };
    const key = pullRequestKey(SLUG, 5);
    getPullRequestDetail.mockResolvedValueOnce(view("before"));
    const release = pullRequestDetailResource.watch(key);
    await vi.waitFor(() => {
      expect(entry(key)?.data?.body).toBe("before");
    });
    const reread = deferred<PullRequestDetailView>();
    getPullRequestDetail.mockReturnValueOnce(reread.promise);
    invokeCommand.mockResolvedValueOnce({ message: "Approved #5", resultJson: "{}" });
    const busy = () => usePrPanelStore.getState().reviewing[key] ?? false;

    const first = submitReview(ref, "approve", "  LGTM \n", "c0ffee");
    // Busy with the verdict: the Review button says "Approving…".
    expect(busy()).toBe("approve");
    await vi.waitFor(() => {
      expect(getPullRequestDetail).toHaveBeenCalledTimes(2);
    });
    await expect(submitReview(ref, "approve", "again", "c0ffee")).resolves.toBe(false);
    expect(invokeCommand).toHaveBeenCalledTimes(1);
    expect(invokeCommand).toHaveBeenCalledWith("pr.review", expect.anything(), { repo: SLUG, number: "5", verdict: "approve", body: "LGTM", head: "c0ffee" });
    expect(busy()).toBe("approve");
    reread.resolve(view("after"));
    await expect(first).resolves.toBe(true);
    expect(busy()).toBe(false);
    expect(entry(key)?.data?.body).toBe("after");
    // The review in Comments and the header's chip show it: no success toast.
    expect(notify).not.toHaveBeenCalled();
    release();
  });

  it("an empty approval sends no body; a refusal is toasted with GitHub's message, re-reads, and frees the button without waiting for that read", async () => {
    const ref = { slug: SLUG, number: 6 };
    const key = pullRequestKey(SLUG, 6);
    getPullRequestDetail.mockResolvedValueOnce(view("d"));
    const release = pullRequestDetailResource.watch(key);
    await vi.waitFor(() => {
      expect(entry(key)?.data?.body).toBe("d");
    });
    const reread = deferred<PullRequestDetailView>();
    getPullRequestDetail.mockReturnValueOnce(reread.promise);
    invokeCommand.mockRejectedValueOnce(new ConnectError("failed precondition: Review Can not approve your own pull request", Code.FailedPrecondition));

    await expect(submitReview(ref, "approve", "   ", "")).resolves.toBe(false);
    expect(invokeCommand).toHaveBeenCalledWith("pr.review", expect.anything(), { repo: SLUG, number: "6", verdict: "approve" });
    expect(notify).toHaveBeenCalledWith({ level: "error", title: "pr.review failed", description: expect.stringContaining("Can not approve your own") as unknown });
    expect(getPullRequestDetail).toHaveBeenCalledTimes(2);
    // The re-read is still in flight; the busy flag is already gone.
    expect(entry(key)?.loading).toBe(true);
    expect(usePrPanelStore.getState().reviewing).toEqual({});
    reread.resolve(view("d2"));
    await vi.waitFor(() => {
      expect(entry(key)?.data?.body).toBe("d2");
    });
    release();
  });

  it("reviewArgs trims the body and leaves an empty one out, as a head nobody knows", () => {
    expect(reviewArgs({ slug: "o/r", number: 7 }, "request-changes", "  Fix it\n", "c0ffee")).toEqual({ repo: "o/r", number: "7", verdict: "request-changes", body: "Fix it", head: "c0ffee" });
    expect(reviewArgs({ slug: "o/r", number: 7 }, "approve", " \n", "")).toEqual({ repo: "o/r", number: "7", verdict: "approve" });
  });
});

/** Opens a pull request in thread a's tabs and waits for the layout to have it. */
async function openIn(ref: { slug: string; number: number }, target = "thread:a"): Promise<void> {
  openPullRequestInPanel(ref, target);
  await layoutSettled();
}

describe("one tab for a pull request, however its slug is spelled", () => {
  const tabs = () => tabPlace("thread:a").tabs;
  /** #5's one tab. (Which spelling it keeps: the skipped test below.) */
  const shown = () => {
    const open = tabs().filter((t) => t.params.number === "5");
    expect(open).toHaveLength(1);
    return open[0]?.id;
  };

  it("the tab keeps the slug it was opened with, and another spelling focuses its pane", async () => {
    await openIn({ slug: "Acme/Repo", number: 5 });
    await openIn({ slug: "acme/repo", number: 6 });
    const held = tabs().find((t) => t.params.number === "5")?.id ?? "";
    await applyLayoutOp({ op: "move_tab", tab: held, pane: useLayoutStore.getState().tabs[held]?.paneId ?? "", edge: "bottom" });
    await layoutSettled();
    await openIn({ slug: "acme/repo", number: 5 });
    expect(tabs().find((t) => t.id === held)?.params.slug).toBe("Acme/Repo");
    const place = tabPlace("thread:a");
    expect(place.focused).toBe(place.groups.findIndex((g) => g.tabs.some((t) => t.id === held)));
  });

  it.each([
    ["a mixed-case tab, then lower case", "Acme/Repo", "acme/repo"],
    ["a lower-case tab, then mixed case", "acme/repo", "Acme/Repo"],
    ["two other spellings", "ACME/repo", "acme/REPO"],
  ])("%s: it switches to the first", async (_name, first, second) => {
    await openIn({ slug: first, number: 5 });
    await openIn({ slug: "acme/repo", number: 6 });
    await openIn({ slug: second, number: 5 });
    expect(tabs()).toHaveLength(2);
    expect(tabPlace("thread:a").groups[0]?.active?.id).toBe(shown());
  });

  it("a link in another case lands on the tab", async () => {
    await openIn({ slug: "Acme/Repo", number: 5 });
    expect(openPullRequestLink("thread:a")("https://github.com/acme/repo/pull/5")).toBe(true);
    await layoutSettled();
    expect(tabs()).toHaveLength(1);
    shown();
  });

  it("with the tab in another pane, opening it again switches to that pane's tab", async () => {
    await openIn({ slug: "acme/repo", number: 5 });
    await openIn({ slug: "acme/repo", number: 6 });
    const held = tabs().find((t) => t.params.number === "5")?.id ?? "";
    // #5 to a pane of its own, below; #6 shows.
    await applyLayoutOp({ op: "move_tab", tab: held, pane: useLayoutStore.getState().tabs[held]?.paneId ?? "", edge: "bottom" });
    await applyLayoutOp({ op: "focus_tab", tab: tabs().find((t) => t.params.number === "6")?.id ?? "" });
    await layoutSettled();
    expect(tabPlace("thread:a").groups).toHaveLength(2);
    await openIn({ slug: "acme/repo", number: 5 });
    const place = tabPlace("thread:a");
    const at = place.groups.findIndex((g) => g.tabs.some((t) => t.id === held));
    expect(place.groups[at]?.tabs).toHaveLength(1);
    expect(place.groups[at]?.active?.id).toBe(shown());
    expect(place.focused).toBe(at);
  });
});
