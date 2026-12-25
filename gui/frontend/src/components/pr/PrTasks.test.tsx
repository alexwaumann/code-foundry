import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { dismissNotice } from "@/lib/notify";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { bodyDone, it, trackTests } from "@/test/isolate";
import { dropToasterTimers } from "@/test/toaster";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));
vi.mock("@/api/prWork", async (orig) => { const real = await orig<typeof import("@/api/prWork")>(); return { ...real, watchPrWork: (await import("@/test/prWorkFake")).fakeWatchPrWork(real.prWorkOf) }; });
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

const { invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { seedPrWorld, SLUG, VIEWER } = await import("@/test/prWorld");
const { openPr, pick, press, renderPrPanel, resetPrStores, settle, toastTexts } = await import("@/test/prPanelHarness");
const { addThreads, seedWorld, thread } = await import("@/test/projectsWorld");
const { useProjectsStore } = await import("@/stores/projects");
const { usePrTasksStore } = await import("@/stores/prTasks");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");

/**
 * The readiness rows' thread tasks (TaskButton, stores/prTasks.ts) in a pull request tab
 * against src/test/prWorld.ts: which rows get which button, where it routes, the pr.task
 * args each target sends, the busy state and the toasts. Where a task goes is the daemon's
 * (pr.get's work, internal/command/prwork_test.go), here the mock's port of it
 * (src/test/prWorkFake.ts).
 */

let world: ReturnType<typeof seedPrWorld>;

trackTests();

dropToasterTimers(); // before the file's hooks: the Toaster mounts on fake timers

beforeEach(() => {
  resetDaemon();
  world = seedPrWorld();
  usePrTasksStore.setState({ running: {} });
});

afterEach(async () => {
  // A body that timed out ends first, against its own world (src/test/isolate.ts).
  await bodyDone();
  act(() => {
    dismissNotice();
  });
  cleanup();
  vi.clearAllMocks();
});

const byTestId = (id: string) => screen.getByTestId(id);
const tasks = () => invocationsOf("pr.task").map((i) => i.args);
/** Every task button's label, by kind, in row order. */
const buttons = () => Object.fromEntries(screen.queryAllByTestId("pr-ready-row").flatMap((r) => (r.dataset.task ? [[r.dataset.task, within(r).queryByTestId(`pr-task-${r.dataset.task}`)?.textContent ?? null]] : [])));

/** Sets a thread's linked pull requests (what the daemon publishes). */
function link(id: string, numbers: number[], slug = SLUG): void {
  act(() => {
    useThreadsStore.setState((s) => {
      const t = s.byId[id];
      if (!t) throw new Error(`no ${id}`);
      return { byId: { ...s.byId, [id]: { ...t, linkedPullRequests: numbers.map((number) => ({ slug, number, url: `https://github.com/${slug}/pull/${String(number)}`, linkedAt: null, role: "none" as const, reviewHeadSha: "", reviewedAt: null })) } } };
    });
  });
}

/** Links thread id to #n as its review of head `sha` handed at `at` (what pr.task review leaves). */
function linkReview(id: string, n: number, sha: string, at: number): void {
  act(() => {
    useThreadsStore.setState((s) => {
      const t = s.byId[id];
      if (!t) throw new Error(`no ${id}`);
      const row = { slug: SLUG, number: n, url: `https://github.com/${SLUG}/pull/${String(n)}`, linkedAt: at, role: "review" as const, reviewHeadSha: sha, reviewedAt: at };
      return { byId: { ...s.byId, [id]: { ...t, linkedPullRequests: [...t.linkedPullRequests.filter((l) => l.number !== n), row] } } };
    });
  });
}

/** The seeded projects and threads, with `selected` selected. */
async function fromThread(selected: string): Promise<void> {
  seedWorld();
  await resetPrStores({ kind: "thread", id: selected });
}

function openTargets(kind: string): HTMLElement {
  press(byTestId(`pr-task-${kind}-menu-button`));
  return byTestId(`pr-task-${kind}-menu`);
}

const targets = (menu: HTMLElement) => within(menu).getAllByTestId("pr-task-target").map((i) => ({ text: i.textContent, default: i.dataset.default === "true" }));

function toastOpen(text: string): HTMLElement | null {
  const t = [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")].find((el) => el.textContent.includes(text));
  if (!t) throw new Error(`no toast "${text}": ${toastTexts().join(" | ")}`);
  return within(t).queryByRole("button", { name: "Open" });
}

async function expectToast(text: string): Promise<void> {
  await vi.waitFor(() => {
    expect(toastTexts().some((t) => t.includes(text))).toBe(true);
  });
}

describe("which rows get which button", () => {
  it("#145 from a thread that links it: Fix / Address / Address in this thread; no icon", async () => {
    await fromThread("s-1");
    link("s-1", [145]);
    renderPrPanel();
    await openPr(145);
    expect(buttons()).toEqual({ checks: "Fix in this thread", changes: "Address in this thread", conversations: "Address in this thread" });
    expect(byTestId("pr-task-checks").querySelector("svg")).toBeNull();
  });

  it.each([
    [161, { conflicts: "Resolve in new thread" }],
    [162, { behind: "Update in new thread" }],
    [139, { review: "Review in new thread" }],
  ])("#%i from the Pull Requests page: %o", async (n, want) => {
    await resetPrStores();
    renderPrPanel();
    await openPr(n);
    expect(buttons()).toEqual(want);
  });

  it("none on merged or closed pull requests", async () => {
    await resetPrStores();
    renderPrPanel();
    for (const n of [138, 131]) {
      await openPr(n);
      expect(screen.queryAllByTestId(/^pr-task-/)).toEqual([]);
    }
  });

  it("a viewer who cannot push gets no push task, but still Review when asked", async () => {
    world.update(145, (d) => ({ ...d, viewerCanUpdate: false, viewerPermission: "read", pullRequest: { ...d.pullRequest, author: "teammate-kim" } }));
    world.update(139, (d) => ({ ...d, viewerCanUpdate: false, viewerPermission: "read" }));
    await resetPrStores();
    renderPrPanel();
    await openPr(145);
    expect(screen.queryAllByTestId(/^pr-task-/)).toEqual([]);
    await openPr(139);
    expect(buttons()).toEqual({ review: "Review in new thread" });
  });
});

describe("running pr.task", () => {
  it("into this thread: the button names no thread, the daemon sends it to the selection; the thread shows the task, so no toast", async () => {
    await fromThread("s-1");
    link("s-1", [145]);
    renderPrPanel();
    await openPr(145);
    fireEvent.click(byTestId("pr-task-checks"));
    await settle();
    expect(tasks()).toEqual([{ repo: SLUG, number: "145", kind: "checks" }]);
    await settle();
    expect(toastTexts().join(" ")).not.toContain("Sent to s-1");
  });

  it("an unrelated pull request: new thread by default (listed last); the menu lists the threads that link it, not this one; picking one sends there, Open selects it", async () => {
    await fromThread("s-1");
    link("s-1", [145]);
    link("s-3", [161]);
    link("s-7", [161]); // archived: not offered
    renderPrPanel();
    await openPr(161);
    expect(buttons()).toEqual({ conflicts: "Resolve in new thread" });
    const menu = openTargets("conflicts");
    expect(within(menu).getByText("Resolve the conflicts")).toBeTruthy();
    expect(targets(menu)).toEqual([
      { text: "In Fix resize race", default: false },
      { text: "In a new thread", default: true },
    ]);
    await pick(within(menu).getAllByTestId("pr-task-target")[0] as HTMLElement);
    expect(tasks()).toEqual([{ repo: SLUG, number: "161", kind: "conflicts", thread: "s-3" }]);
    await expectToast("Sent to s-3");
    fireEvent.click(toastOpen("Sent to s-3") as HTMLElement);
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-3" });
  });

  it("forwarded: a thread that links it through its child sends the task there; the toast names the child for this thread, Open selects the child", async () => {
    await fromThread("s-1");
    addThreads(thread("s-kid", { name: "Port the fix", createdBy: "s-1", lastActivityAtMs: Date.now() }));
    link("s-1", [145]);
    link("s-kid", [145]);
    world.forwards.set("s-1", "s-kid");
    renderPrPanel();
    await openPr(145);
    // The child is its creator's, not a target of its own.
    expect(targets(openTargets("checks"))).toEqual([
      { text: "In this thread", default: true },
      { text: "In a new thread", default: false },
    ]);
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    fireEvent.click(byTestId("pr-task-checks"));
    await settle();
    expect(tasks()).toEqual([{ repo: SLUG, number: "145", kind: "checks" }]);
    await expectToast("Sent to Port the fix for this thread");
    expect(toastTexts().join(" ")).not.toContain("thread wait");
    fireEvent.click(toastOpen("Sent to Port the fix for this thread") as HTMLElement);
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-kid" });
  });

  it("no this thread in the menu when the selection does not link the pull request", async () => {
    await fromThread("s-1");
    renderPrPanel();
    await openPr(162);
    expect(targets(openTargets("behind"))).toEqual([{ text: "In a new thread", default: true }]);
  });

  it("a new thread: the button names none; Started thread … with Open", async () => {
    await resetPrStores();
    renderPrPanel();
    await openPr(139);
    fireEvent.click(byTestId("pr-task-review"));
    await settle();
    expect(tasks()).toEqual([{ repo: SLUG, number: "139", kind: "review" }]);
    await expectToast("Started thread s-new-");
    const id = /Started thread (s-new-\d+)/.exec(toastTexts().join(" "))?.[1];
    fireEvent.click(toastOpen("Started thread") as HTMLElement);
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id });
  });

  it("a repository that is no project: the new thread's item says it clones first", async () => {
    await fromThread("s-1");
    act(() => {
      useProjectsStore.setState((s) => ({ order: s.order.filter((id) => s.byId[id]?.githubSlug !== SLUG) }));
    });
    renderPrPanel();
    await openPr(161);
    const items = within(openTargets("conflicts")).getAllByTestId("pr-task-target");
    expect(items.map((i) => i.textContent)).toEqual([`In a new threadClones ${SLUG} first`]);
  });

  it("busy: spinner, aria-disabled; a second press sends nothing; the other rows stay free", async () => {
    await fromThread("s-1");
    link("s-1", [145]);
    const release = world.hold("pr.task");
    renderPrPanel();
    await openPr(145);
    fireEvent.click(byTestId("pr-task-checks"));
    await settle();
    expect(byTestId("pr-task-checks").getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByTestId("pr-task-checks-busy")).not.toBeNull();
    fireEvent.click(byTestId("pr-task-checks"));
    await settle();
    expect(byTestId("pr-task-changes").getAttribute("aria-disabled")).toBeNull();
    release();
    await settle();
    expect(tasks()).toHaveLength(1);
    expect(byTestId("pr-task-checks").getAttribute("aria-disabled")).toBeNull();
  });

  it("a thread removed since: the daemon's message as an error, no Open", async () => {
    await fromThread("s-1");
    link("s-1", [145]);
    world.removedThreads.add("s-1");
    renderPrPanel();
    await openPr(145);
    fireEvent.click(byTestId("pr-task-checks"));
    await expectToast("thread s-1 was removed");
    const t = [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")].find((el) => el.textContent.includes("was removed"));
    expect(t?.dataset.type).toBe("error");
    expect(toastOpen("was removed")).toBeNull();
  });

  it("a refusal toasts the daemon's error", async () => {
    world.failNext.add("pr.task");
    await resetPrStores();
    renderPrPanel();
    await openPr(161);
    fireEvent.click(byTestId("pr-task-conflicts"));
    await expectToast("comes from a fork");
    expect(toastTexts().join(" ")).toContain("Hand Pull Request Task to Thread failed");
    expect(byTestId("pr-task-conflicts").getAttribute("aria-disabled")).toBeNull();
  });
});

describe("the review rows' routing", () => {
  const HEAD = "a1b2c3d".padEnd(40, "0");
  const OLD = "9f8e7d6".padEnd(40, "0");
  const lineOf = (id: string) => within(screen.getAllByTestId("pr-ready-row").find((r) => r.dataset.row === id) as HTMLElement).getByTestId("pr-ready-lines").textContent;
  const reviewTargets = () => targets(openTargets("review"));
  const escape = () => {
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
  };

  beforeEach(() => {
    world.update(139, (d) => ({ ...d, pullRequest: { ...d.pullRequest, headSha: HEAD } }));
  });

  it("a: no review thread: Review in new thread, even from a thread that links it; the menu lists New thread, then the linking threads", async () => {
    await fromThread("s-1");
    link("s-1", [139]);
    link("s-3", [139]);
    renderPrPanel();
    await openPr(139);
    expect(buttons()).toEqual({ review: "Review in new thread" });
    expect(lineOf("review-request")).toBe("teammate-kim asked for your review");
    const menu = openTargets("review");
    expect(within(menu).getByText("Review it (read-only, nothing is submitted)")).toBeTruthy();
    expect(targets(menu)).toEqual([
      { text: "New thread", default: true },
      { text: "Refactor sidebar tree", default: false },
      { text: "Fix resize race", default: false },
    ]);
    await pick(within(menu).getAllByTestId("pr-task-target")[2] as HTMLElement);
    // Then the default (last: a new thread's focus moves the selection off this tab).
    fireEvent.click(byTestId("pr-task-review"));
    await settle();
    expect(tasks()).toEqual([
      { repo: SLUG, number: "139", kind: "review", thread: "s-3" },
      { repo: SLUG, number: "139", kind: "review" },
    ]);
  });

  it("b: a review of an older head: Re-review in same thread sends there; the line names it and the head it reviewed; plain links are not listed", async () => {
    await fromThread("s-1");
    link("s-1", [139]);
    linkReview("s-3", 139, OLD, Date.now() - 60_000);
    renderPrPanel();
    await openPr(139);
    expect(buttons()).toEqual({ review: "Re-review in same thread" });
    expect(lineOf("review-request")).toBe("Changed since Fix resize race reviewed 9f8e7d6");
    const menu = openTargets("review");
    expect(within(menu).getByText("Review what changed (read-only, nothing is submitted)")).toBeTruthy();
    expect(targets(menu)).toEqual([
      { text: "Fix resize race", default: true },
      { text: "New thread", default: false },
    ]);
    escape();
    fireEvent.click(byTestId("pr-task-review"));
    await settle();
    await pick(within(openTargets("review")).getAllByTestId("pr-task-target")[1] as HTMLElement);
    // The button names no thread (the daemon re-reviews in s-3); New thread asks for one.
    expect(tasks()).toEqual([
      { repo: SLUG, number: "139", kind: "review" },
      { repo: SLUG, number: "139", kind: "review", new: "true" },
    ]);
  });

  it("b: the recorded head unknown: reviewed an earlier version", async () => {
    await fromThread("s-1");
    linkReview("s-3", 139, "", Date.now());
    renderPrPanel();
    await openPr(139);
    expect(lineOf("review-request")).toBe("Fix resize race reviewed an earlier version");
  });

  it("c: a review on this head: Open thread opens it and sends nothing; is reviewing with the running mark while it works; New thread still starts one", async () => {
    await fromThread("s-1");
    linkReview("s-3", 139, HEAD, Date.now());
    renderPrPanel();
    await openPr(139);
    expect(buttons()).toEqual({ review: "Open thread" });
    expect(lineOf("review-request")).toBe("Fix resize race reviewed a1b2c3d");
    expect(screen.queryByTestId("pr-review-thread-running")).toBeNull();
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-3": { ...(s.byId["s-3"] as NonNullable<(typeof s.byId)[string]>), state: "connected", status: "busy" } } }));
    });
    expect(lineOf("review-request")).toBe("Fix resize race is reviewing a1b2c3d");
    expect(screen.queryByTestId("pr-review-thread-running")).not.toBeNull();
    expect(reviewTargets()).toEqual([
      { text: "Open thread", default: true },
      { text: "New thread", default: false },
    ]);
    escape();
    fireEvent.click(byTestId("pr-task-review"));
    await settle();
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-3" });
    expect(tasks()).toEqual([]);
    await pick(within(openTargets("review")).getAllByTestId("pr-task-target")[1] as HTMLElement);
    expect(tasks()).toEqual([{ repo: SLUG, number: "139", kind: "review", new: "true" }]);
  });

  it("the thread's name in the line opens it", async () => {
    await fromThread("s-1");
    linkReview("s-3", 139, OLD, Date.now());
    renderPrPanel();
    await openPr(139);
    fireEvent.click(byTestId("pr-review-thread-link"));
    await settle();
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-3" });
  });

  it("your review with the head moved since and no new request: Changed since your review, routed the same way", async () => {
    // No longer asked (the search lists it no more), and reviewed on a commit before the head: the daemon says it needs the viewer's review again.
    world.dashboard = { ...world.dashboard, reviewRequested: world.dashboard.reviewRequested.filter((p) => p.number !== 139) };
    world.update(139, (d) => ({
      ...d,
      pullRequest: { ...d.pullRequest, headSha: "c".repeat(40), reviewRequests: [], latestReviews: [{ author: VIEWER, state: "approved", submittedAtMs: Date.now() - 2 * 3_600_000, commitSha: "b".repeat(40) }] },
      reviewers: [{ login: VIEWER, isTeam: false, isBot: false, avatarUrl: "", state: "approved", submittedAtMs: Date.now() - 2 * 3_600_000, requested: false, stale: true }],
    }));
    await fromThread("s-1");
    renderPrPanel();
    await openPr(139);
    expect(screen.getAllByTestId("pr-ready-row").find((r) => r.dataset.row === "review-stale")?.textContent).toContain("Changed since your review");
    expect(lineOf("review-stale")).toBe("You approved 2h ago");
    expect(buttons()).toEqual({ review: "Review in new thread" });
    fireEvent.click(byTestId("pr-task-review"));
    await settle();
    expect(tasks()).toEqual([{ repo: SLUG, number: "139", kind: "review" }]);
    linkReview("s-3", 139, OLD, Date.now());
    // The daemon's answer follows the link.
    await vi.waitFor(() => {
      expect(buttons()).toEqual({ review: "Re-review in same thread" });
    });
    expect(lineOf("review-stale")).toBe("Changed since Fix resize race reviewed 9f8e7d6");
    // The thread working on something else: no running mark while the review is of an older head.
    act(() => {
      useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-3": { ...(s.byId["s-3"] as NonNullable<(typeof s.byId)[string]>), state: "connected", status: "busy" } } }));
    });
    expect(screen.queryByTestId("pr-review-thread-running")).toBeNull();
  });
});
