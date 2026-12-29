import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestDetailView } from "@/api/gh";
import type { Notice, NoticeId } from "@/lib/notify";

const notify = vi.hoisted(() => vi.fn<(n: Notice) => NoticeId>());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));
const opened = vi.hoisted(() => [] as unknown[]);
vi.mock("@/stores/prPanel", async (orig) => ({
  ...(await orig<typeof import("@/stores/prPanel")>()),
  openPullRequestInPanel: (ref: unknown) => {
    opened.push(ref);
    return true;
  },
}));
// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));

const { MergeDialogHost } = await import("./MergeDialog");
const { CONFIRM_ARM_MS } = await import("@/components/confirm/useArmed");
const { daemon, invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { HEAD_142, PR_COMMANDS, seedPrWorld, SLUG } = await import("@/test/prWorld");
const { closeMergeDialog, openMergeDialog, presentAskedMerge, presentMerge, useMergeDialogStore } = await import("@/stores/mergeDialog");
const { mergeMethodDefault, useMergeDefaultsStore } = await import("@/stores/mergeDefaults");
const { pullRequestDetailResource, pullRequestKey } = await import("@/stores/gh");
const { resetLayout } = await import("@/stores/layout");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { useGotoPickStore } = await import("@/stores/gotoPick");
const { layoutOf, pane, seedLayout, space, tab } = await import("@/test/shellLayout");

/**
 * The app's merge dialog (stores/mergeDialog.ts), as the palette's Merge #142 opens it, over the
 * mock's pull requests (src/test/prWorld.ts): #142 can be merged, #146 is from a fork, #161 has
 * conflicts, #162 is behind, #163's checks run, #164 has auto-merge on. What it says of each is
 * lib/pr/merge.test.ts's; this checks what it shows, sends and does with the answer.
 * e2e/merge-dialog.spec.ts keeps the palette's row and a real Enter.
 */

let world = seedPrWorld();

const byTestId = (id: string) => screen.getByTestId(id);
const queryTestId = (id: string) => screen.queryByTestId(id);
const confirm = () => byTestId("pr-merge-dialog-confirm");
const cancel = () => byTestId("pr-merge-dialog-cancel");
const merges = () => invocationsOf("pr.merge").map((i) => [i.args, i.confirmed]);
const pushed = "b".repeat(40);

/** Lets the daemon's answers and the detail's reads land. */
async function settle(n = 3): Promise<void> {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

/** The confirm's moment passes. */
async function arm(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CONFIRM_ARM_MS);
  });
}

/** The dialog for #number, read and armed. */
async function open(number: number, opts: Parameters<typeof openMergeDialog>[1] = {}): Promise<void> {
  if (!document.querySelector("[data-merge-host]")) render(<div data-merge-host><MergeDialogHost /></div>);
  act(() => {
    openMergeDialog({ slug: SLUG, number }, opts);
  });
  await settle();
  await arm();
}

/** A push or a review GitHub reports while the dialog is open: the daemon's watch brings it. */
async function change(number: number, f: (d: PullRequestDetailView) => PullRequestDetailView): Promise<void> {
  world.update(number, f);
  act(() => {
    pullRequestDetailResource.invalidate(pullRequestKey(SLUG, number));
  });
  await settle();
}

const notified = () => notify.mock.calls.map(([n]) => [n.level, n.title, n.description]);

beforeEach(() => {
  vi.useFakeTimers();
  resetDaemon();
  world = seedPrWorld();
  daemon.commands = PR_COMMANDS;
  notify.mockClear();
  opened.length = 0;
  pullRequestDetailResource.store.setState({ entries: {} });
  useMergeDefaultsStore.setState({ bySlug: {} });
  useMergeDialogStore.setState({ open: null, shown: false, running: {}, refusal: null });
});

afterEach(() => {
  act(() => {
    closeMergeDialog();
  });
  cleanup();
  vi.useRealTimers();
});

describe("the merge dialog", () => {
  it("#142: the method alone as its heading, the pull request, where and how it merges; the confirm has the keyboard", async () => {
    await open(142);
    expect(byTestId("pr-merge-dialog-title").textContent).toBe("Squash and merge");
    expect(byTestId("pr-merge-dialog-repo").textContent).toBe(`${SLUG} #142`);
    expect(byTestId("pr-merge-dialog-pr-title").textContent).toBe("feat(gui): virtualized sidebar tree with thread rows");
    expect(byTestId("pr-merge-dialog-into").textContent).toBe("IntomainIts commits become 1");
    expect(byTestId("pr-merge-dialog-from").textContent).toBe("Fromfeat/sidebar");
    expect(["merge", "squash", "rebase"].map((m) => byTestId(`pr-merge-dialog-method-${m}`).getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(byTestId("pr-merge-dialog-branch").textContent).toBe("BranchDelete it on GitHub after merging");
    expect(byTestId("pr-merge-dialog-delete-branch").getAttribute("aria-checked")).toBe("true");
    // Nothing to say of one that can be merged.
    expect(queryTestId("pr-merge-dialog-reason")).toBeNull();
    expect(queryTestId("pr-merge-dialog-open")).toBeNull();
    expect(confirm().textContent).toBe("Squash and merge");
    expect(document.activeElement).toBe(confirm());
  });

  it("#142: a press in its first moment sends nothing, nor a key held down; then Merge sends pr.merge once, asked, with the head on screen", async () => {
    render(<MergeDialogHost />);
    act(() => {
      openMergeDialog({ slug: SLUG, number: 142 });
    });
    await settle();
    // The Enter that picked the palette's row, pressed again.
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    await settle();
    expect(merges()).toEqual([]);
    // A key held down repeats; only its first press is an answer, and none while it is down.
    expect(fireEvent.keyDown(confirm(), { key: "Enter", code: "Enter", repeat: true })).toBe(false);
    await arm();
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyUp(confirm(), { key: "Enter", code: "Enter" });
    await arm();
    expect(confirm().hasAttribute("aria-disabled")).toBe(false);
    const release = world.hold("pr.merge");
    fireEvent.click(confirm());
    await settle();
    // Busy in the method's words; a second press sends nothing.
    expect(confirm().textContent).toBe("Squashing and merging…");
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    release();
    await settle();
    expect(merges()).toEqual([[{ repo: SLUG, number: "142", method: "squash", "delete-branch": "true", head: HEAD_142 }, true]]);
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    expect(notified()).toEqual([["success", "Merged #142 (e2e0142)", "deleted origin/feat/sidebar"]]);
  });

  it("#142: its Method changes its words and is the repository's default at once; the branch box; Cancel sends nothing", async () => {
    await open(142);
    fireEvent.click(byTestId("pr-merge-dialog-method-merge"));
    await settle();
    expect(byTestId("pr-merge-dialog-title").textContent).toBe("Merge");
    expect(byTestId("pr-merge-dialog-outcome").textContent).toBe("Its commits and a merge commit");
    expect(confirm().textContent).toBe("Merge");
    expect(mergeMethodDefault(SLUG)).toBe("merge");
    fireEvent.click(byTestId("pr-merge-dialog-delete-branch"));
    expect(byTestId("pr-merge-dialog-delete-branch").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(cancel());
    await settle();
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    expect(merges()).toEqual([]);

    // Opened again: the method it was left at, the branch box afresh.
    await open(142);
    expect(confirm().textContent).toBe("Merge");
    expect(byTestId("pr-merge-dialog-delete-branch").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(byTestId("pr-merge-dialog-delete-branch"));
    fireEvent.click(confirm());
    await settle();
    expect(merges()).toEqual([[{ repo: SLUG, number: "142", method: "merge", "delete-branch": "false", head: HEAD_142 }, true]]);
  });

  it("#146 from a fork: no branch row", async () => {
    await open(146);
    expect(queryTestId("pr-merge-dialog-branch")).toBeNull();
    fireEvent.click(confirm());
    await settle();
    expect(merges().at(-1)?.[0]).toMatchObject({ number: "146", "delete-branch": "false" });
  });

  it.each([
    ["Escape", () => fireEvent.keyDown(byTestId("pr-merge-dialog"), { key: "Escape" })],
    ["Cancel", () => fireEvent.click(cancel())],
  ])("closed by %s, it gives the keyboard back to what had it", async (_how, close) => {
    render(<button data-testid="opener">opener</button>);
    byTestId("opener").focus();
    await open(142);
    expect(document.activeElement).toBe(confirm());
    close();
    await settle();
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    expect(document.activeElement).toBe(byTestId("opener"));
    expect(merges()).toEqual([]);
  });
});

describe("a caller's ask (pr.merge with ask)", () => {
  /** The dialog that the caller's ask opens, read and armed. */
  async function asked(params: Record<string, string>): Promise<void> {
    if (!document.querySelector("[data-merge-host]")) render(<div data-merge-host><MergeDialogHost /></div>);
    act(() => {
      presentAskedMerge({ repo: SLUG, number: "142", ...params, id: "d1", window: "w1" });
    });
    await settle();
    await arm();
  }
  const answers = () => invocationsOf("dialog.answered").map((i) => i.args);

  it("#142: the dialog has the caller's method and branch box; its run carries the ask, and the daemon answers with its result", async () => {
    await asked({ method: "rebase", "delete-branch": "false", head: HEAD_142 });
    expect(byTestId("pr-merge-dialog-title").textContent).toBe("Rebase and merge");
    expect(byTestId("pr-merge-dialog-delete-branch").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(confirm());
    await settle();
    expect(merges()).toEqual([[{ repo: SLUG, number: "142", method: "rebase", "delete-branch": "false", head: HEAD_142, dialog: "d1", window: "w1" }, true]]);
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    expect(answers()).toEqual([]);
  });

  it("closed: the caller hears declined", async () => {
    await asked({});
    fireEvent.click(cancel());
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  it("refused: the caller waits on what the user does next; closed then, it hears the refusal the user saw", async () => {
    await asked({});
    world.failNext.add("pr.merge");
    fireEvent.click(confirm());
    await settle();
    const refusal = byTestId("pr-merge-dialog-error").textContent;
    expect(answers()).toEqual([]);
    fireEvent.click(cancel());
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: refusal }]);
  });

  it("closed while its merge runs: nothing then, and the merge's refusal, which nothing shows, is the answer", async () => {
    await asked({});
    world.failNext.add("pr.merge");
    const release = world.hold("pr.merge");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(cancel());
    await settle();
    expect(answers()).toEqual([]);
    release();
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: expect.stringMatching(/^pull request #142 changed on GitHub/) as string }]);
  });

  it("opened again for a later caller while the first one's merge runs: the later caller hears that an earlier try merged it, not declined", async () => {
    await asked({});
    const release = world.hold("pr.merge");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(cancel());
    await settle();
    act(() => {
      presentAskedMerge({ repo: SLUG, number: "142", id: "d2", window: "w1" });
    });
    await settle();
    release();
    await settle();
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    // The first caller hears the merge itself, from the daemon: its run carried d1.
    expect(merges()).toEqual([[expect.objectContaining({ dialog: "d1", window: "w1" }), true]]);
    expect(answers()).toEqual([{ dialog: "d2", window: "w1", answer: "declined", value: "#142 was merged by an earlier try" }]);
  });
});

describe("a merge that still runs", () => {
  it("#142: closed and opened again: it shows as running, sends no second one, and its outcome closes the dialog", async () => {
    await open(142);
    const release = world.hold("pr.merge");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(cancel());
    await settle();
    await open(142);
    expect(confirm().textContent).toBe("Squashing and merging…");
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    release();
    await settle();
    expect(merges()).toHaveLength(1);
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    expect(notified()).toEqual([["success", expect.stringMatching(/^Merged #142/), expect.anything()]]);
  });
});

describe("a refusal", () => {
  it("#142: GitHub refuses: said in place, the dialog stays and its confirm works again; a refresh that brings the same pull request leaves it", async () => {
    await open(142);
    world.failNext.add("pr.merge");
    fireEvent.click(confirm());
    await settle();
    expect(byTestId("pr-merge-dialog-error").textContent).toMatch(/^pull request #142 changed on GitHub since it was loaded/);
    expect(byTestId("pr-merge-dialog-error").getAttribute("role")).toBe("alert");
    expect(confirm().textContent).toBe("Squash and merge");
    expect(confirm().hasAttribute("aria-disabled")).toBe(false);
    expect(notified()).toEqual([]);

    // The keepalive's read: the same pull request.
    await change(142, (d) => ({ ...d, fetchedAtMs: Date.now() }));
    expect(queryTestId("pr-merge-dialog-error")).not.toBeNull();

    // The next try clears it.
    fireEvent.click(confirm());
    await settle();
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    expect(merges()).toHaveLength(2);
  });

  it("#142: goes when the pull request changes", async () => {
    await open(142);
    world.failNext.add("pr.merge");
    fireEvent.click(confirm());
    await settle();
    expect(queryTestId("pr-merge-dialog-error")).not.toBeNull();
    await change(142, (d) => ({ ...d, pullRequest: { ...d.pullRequest, checks: { ...d.pullRequest.checks, state: "pending" } } }));
    expect(queryTestId("pr-merge-dialog-error")).toBeNull();
  });

  it("#142: closed while its merge runs, the merge runs on and its refusal is toasted", async () => {
    await open(142);
    world.failNext.add("pr.merge");
    const release = world.hold("pr.merge");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(cancel());
    await settle();
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    release();
    await settle();
    expect(notified()).toEqual([["error", "Could not merge #142", expect.stringMatching(/^pull request #142 changed on GitHub/)]]);
    expect(useMergeDialogStore.getState().shown).toBe(false);
  });
});

describe("what it cannot merge now", () => {
  it("#161 (conflicts): the reason under the rows, no confirm; the keyboard on Cancel; Open pull request", async () => {
    await open(161);
    expect(byTestId("pr-merge-dialog-reason").textContent).toBe("Resolve conflicts first");
    expect(confirm()).toHaveProperty("disabled", true);
    expect(document.activeElement).toBe(cancel());
    fireEvent.click(byTestId("pr-merge-dialog-open"));
    await settle();
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    expect(opened).toEqual([{ slug: SLUG, number: 161 }]);
    expect(merges()).toEqual([]);
  });

  it("#162 (behind): the daemon's reason, and Merge when ready turns GitHub's auto-merge on; no branch to delete", async () => {
    await open(162);
    expect(byTestId("pr-merge-dialog-reason").textContent).toBe("Behind main: this repository merges only up-to-date branches");
    expect(confirm().textContent).toBe("Merge when ready");
    expect(queryTestId("pr-merge-dialog-branch")).toBeNull();
    fireEvent.click(confirm());
    await settle();
    expect(merges()).toEqual([[{ repo: SLUG, number: "162", method: "squash", "delete-branch": "false", head: world.detail(162)?.pullRequest.headSha, auto: "true" }, true]]);
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    expect(notified()).toEqual([["success", "Auto-merge on for #162", undefined]]);
    expect(world.detail(162)?.autoMergeEnabled).toBe(true);
  });

  it("#163 (blocked while its checks run): what the daemon knows, in its words", async () => {
    await open(163);
    expect(byTestId("pr-merge-dialog-reason").textContent).toBe("Checks are still running; GitHub does not allow merging yet");
    expect(confirm().textContent).toBe("Merge when ready");
  });

  it("#162 where the repository does not allow auto-merge: no confirm", async () => {
    world.update(162, (d) => ({ ...d, autoMergeAllowed: false }));
    await open(162);
    expect(confirm()).toHaveProperty("disabled", true);
    expect(confirm().textContent).toBe("Squash and merge");
  });

  it("#164 (auto-merge on): says so, and offers to open it", async () => {
    await open(164);
    expect(byTestId("pr-merge-dialog-reason").textContent).toBe("Auto-merge is on (squash): GitHub merges it once it is ready");
    expect(confirm()).toHaveProperty("disabled", true);
    expect(queryTestId("pr-merge-dialog-open")).not.toBeNull();
  });

  it("#142 merged elsewhere while it is open: the confirm goes off and the keyboard to Cancel", async () => {
    await open(142);
    expect(document.activeElement).toBe(confirm());
    await change(142, (d) => ({ ...d, pullRequest: { ...d.pullRequest, state: "merged", mergedAtMs: Date.now() } }));
    expect(byTestId("pr-merge-dialog-reason").textContent).toBe("It is merged already");
    expect(confirm()).toHaveProperty("disabled", true);
    expect(document.activeElement).toBe(cancel());
  });
});

describe("what the confirm does changes while it is open", () => {
  it("#162: a check passes and Merge when ready becomes a merge: it waits again, the keyboard on Cancel, and the branch box shows", async () => {
    await open(162);
    expect(confirm().textContent).toBe("Merge when ready");
    expect(document.activeElement).toBe(confirm());
    await change(162, (d) => ({ ...d, pullRequest: { ...d.pullRequest, mergeState: "clean" } }));
    expect(confirm().textContent).toBe("Squash and merge");
    expect(byTestId("pr-merge-dialog-branch")).not.toBeNull();
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(cancel());
    fireEvent.click(confirm());
    await settle();
    expect(merges()).toEqual([]);
    await arm();
    fireEvent.click(confirm());
    await settle();
    expect(merges().at(-1)?.[0]).toMatchObject({ number: "162", "delete-branch": "true" });
    expect(merges().at(-1)?.[0]).not.toHaveProperty("auto");
  });

  it("#142: blocked now, a merge becomes Merge when ready: it waits again, the keyboard on Cancel", async () => {
    await open(142);
    expect(document.activeElement).toBe(confirm());
    await change(142, (d) => ({ ...d, pullRequest: { ...d.pullRequest, mergeState: "blocked", checks: { ...d.pullRequest.checks, state: "pending" } } }));
    expect(confirm().textContent).toBe("Merge when ready");
    expect(queryTestId("pr-merge-dialog-branch")).toBeNull();
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(cancel());
    fireEvent.click(confirm());
    await settle();
    expect(merges()).toEqual([]);
    await arm();
    fireEvent.click(confirm());
    await settle();
    expect(merges().at(-1)?.[0]).toMatchObject({ number: "142", auto: "true", "delete-branch": "false" });
  });
});

describe("new commits", () => {
  it("#142 pushed to while it is open: says so, the keyboard leaves the confirm, and it waits again; Merge then sends the new head", async () => {
    await open(142);
    await change(142, (d) => ({ ...d, pullRequest: { ...d.pullRequest, headSha: pushed } }));
    expect(byTestId("pr-merge-dialog-moved").textContent).toBe("New commits since this opened (5eb1d0a → bbbbbbb)");
    expect(document.activeElement).toBe(cancel());
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    await settle();
    expect(merges()).toEqual([]);
    await arm();
    fireEvent.click(confirm());
    await settle();
    expect(merges().at(-1)?.[0]).toMatchObject({ head: pushed });
  });

  it("#142 opened for a head that is not its head now (a caller's): says so at once, the keyboard on Cancel", async () => {
    await open(142, { head: "a".repeat(40) });
    expect(byTestId("pr-merge-dialog-moved").textContent).toBe("New commits since this opened (aaaaaaa → 5eb1d0a)");
    expect(document.activeElement).toBe(cancel());
  });
});

describe("reading the pull request", () => {
  it("a read that fails: says why, and Try again reads it again", async () => {
    world.readErrors.set(pullRequestKey(SLUG, 142), new Error("github graphql: 502 Bad Gateway"));
    await open(142);
    expect(byTestId("pr-merge-dialog-reason").textContent).toMatch(/^Could not load #142: .*502 Bad Gateway/);
    expect(confirm()).toHaveProperty("disabled", true);
    expect(queryTestId("pr-merge-dialog-summary")).toBeNull();
    world.readErrors.clear();
    fireEvent.click(byTestId("pr-merge-dialog-retry"));
    await settle();
    expect(queryTestId("pr-merge-dialog-reason")).toBeNull();
    expect(byTestId("pr-merge-dialog-summary")).not.toBeNull();
  });
});

describe("the palette's Merge #142 (presentMerge)", () => {
  it("opens the dialog for the pull request in front (stores/context.ts); with none, the palette asks for the arguments", async () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    useThreadsStore.setState({ byId: {}, order: [] });
    expect(presentMerge()).toBe(false);
    expect(useMergeDialogStore.getState().shown).toBe(false);
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-pr", "pullrequest", "", { params: { slug: SLUG, number: "142" } })]), "p-1")]));
    expect(presentMerge()).toBe(true);
    expect(useMergeDialogStore.getState().open).toMatchObject({ pr: { slug: SLUG, number: 142 }, method: null, repick: true });
    resetLayout();
  });
});

describe("Pick another", () => {
  it("on a dialog the palette opened: it closes and the palette's pick comes back", async () => {
    await open(142, { repick: true });
    fireEvent.click(byTestId("pr-merge-dialog-pick"));
    await settle();
    expect(queryTestId("pr-merge-dialog")).toBeNull();
    expect(useGotoPickStore.getState().pick).toMatchObject({ kind: "pull request", purpose: "Merge a pull request", openOnly: true });
    expect(useUiStore.getState().palette).toMatchObject({ open: true, page: "pullrequests" });
    expect(merges()).toEqual([]);
    act(() => {
      useUiStore.getState().closePalette();
    });
  });

  it("not on a caller's ask, nor on one opened for a pull request it named", async () => {
    await open(142);
    expect(queryTestId("pr-merge-dialog-pick")).toBeNull();
    act(() => {
      closeMergeDialog();
    });
    // A caller's ask, which the window shows while no other such dialog does.
    act(() => {
      presentAskedMerge({ repo: SLUG, number: "145", id: "d1", window: "w1" });
    });
    await settle();
    expect(useMergeDialogStore.getState().open).toMatchObject({ pr: { number: 145 }, repick: false });
    expect(queryTestId("pr-merge-dialog-pick")).toBeNull();
    // Even when its opener asked for one: the caller waits for this pull request's answer.
    act(() => {
      openMergeDialog({ slug: SLUG, number: 142 }, { repick: true, asked: { id: "d2", window: "w1" } });
    });
    expect(useMergeDialogStore.getState().open?.repick).toBe(false);
  });
});
