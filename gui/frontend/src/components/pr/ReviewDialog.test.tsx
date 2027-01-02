import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestDetailView } from "@/api/gh";
import type { Notice, NoticeId } from "@/lib/notify";

const notify = vi.hoisted(() => vi.fn<(n: Notice) => NoticeId>());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));
// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));
vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));

const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { dialogShows, openedDialogs } = await import("@/lib/openDialog");
const { openReviewDialog, presentAskedReview, presentReview, ReviewPullRequest } = await import("./openPrTextDialogs");
const { daemon, invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { PR_COMMANDS, seedPrWorld, SLUG, VIEWER } = await import("@/test/prWorld");
const { reviewDraft, setReviewDraft, useReviewDraftsStore, useReviewRunsStore } = await import("@/stores/reviewDialog");
const { pullRequestDetailResource, pullRequestKey } = await import("@/stores/gh");
const { answerConfirm, requestConfirm, useConfirmStore } = await import("@/stores/confirm");
const { resetLayout } = await import("@/stores/layout");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { CONFIRM_ARM_MS } = await import("@/lib/useArmed");
const { layoutOf, pane, seedLayout, space, tab } = await import("@/test/shellLayout");
const { fakeDictation, dictationSnap, typeOver } = await import("@/test/dictation");
const { useSettingsStore } = await import("@/stores/settings");
const { resetDictationForTests, useDictationStore } = await import("@/stores/dictation");

/**
 * The app's review dialog (ReviewPullRequest, ./openPrTextDialogs.ts), as the palette's Review #139 opens it, over
 * the mock's pull requests (src/test/prWorld.ts): #139 is a teammate's and asks for the
 * viewer's review, #142 is the viewer's own, #138 is merged. What it says of each is
 * lib/pr/review.test.ts's; this checks what it shows, sends and does with the answer.
 * e2e/review-dialog.spec.ts keeps the palette's row and a real cmd+Enter.
 */

let world = seedPrWorld();

const byTestId = (id: string) => screen.getByTestId(id);
const queryTestId = (id: string) => screen.queryByTestId(id);
const dialog = () => queryTestId("pr-review-dialog");
const input = () => screen.getByTestId<HTMLTextAreaElement>("pr-review-dialog-input");
const confirm = () => screen.getByTestId<HTMLButtonElement>("pr-review-dialog-confirm");
const segment = (v: string) => byTestId(`pr-review-dialog-${v}`);
const reviews = () => invocationsOf("pr.review").map((i) => [i.args, i.confirmed]);
const notified = () => notify.mock.calls.map(([n]) => [n.level, n.title, n.description]);
const pushed = "b".repeat(40);
const HEAD_139 = "a139".padEnd(40, "0");

/** Lets the daemon's answers and the detail's reads land. */
async function settle(n = 3): Promise<void> {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

/** The dialog for #number, read. */
async function open(number: number, opts: Parameters<typeof openReviewDialog>[1] = {}): Promise<void> {
  act(() => {
    openReviewDialog({ slug: SLUG, number }, opts);
  });
  await settle();
}

const pushTo = (head: string) => (d: PullRequestDetailView) => ({ ...d, pullRequest: { ...d.pullRequest, headSha: head } });

/** A push or a merge GitHub reports while the dialog is open: the daemon's watch brings it. */
async function change(number: number, f: (d: PullRequestDetailView) => PullRequestDetailView): Promise<void> {
  world.update(number, f);
  act(() => {
    pullRequestDetailResource.invalidate(pullRequestKey(SLUG, number));
  });
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  resetDaemon();
  world = seedPrWorld();
  daemon.commands = PR_COMMANDS;
  notify.mockClear();
  pullRequestDetailResource.store.setState({ entries: {} });
  // The world's lists leave #139's head out; GitHub always has one, and the review is of it.
  world.update(139, pushTo(HEAD_139));
  useReviewDraftsStore.setState({ drafts: {} });
  useReviewRunsStore.setState({ running: {} });
  render(<AppDialogOutlet />);
});

afterEach(() => {
  cleanup();
  useConfirmStore.setState({ pending: null });
  vi.useRealTimers();
});

describe("the review dialog", () => {
  it("#139, a teammate's: Review pull request over owner/repo #N and its title, Comment | Approve | Request changes all on, Approve picked; the box has the keyboard", async () => {
    await open(139);
    expect(byTestId("pr-review-dialog-title").textContent).toBe("Review pull request");
    expect(byTestId("pr-review-dialog-repo").textContent).toBe(`${SLUG} #139`);
    expect(byTestId("pr-review-dialog-pr-title").textContent).toBe("feat(thread): JSONL transcript discovery");
    const radios = within(screen.getByRole("radiogroup", { name: "Verdict" })).getAllByRole("radio");
    expect(radios.map((r) => [r.textContent, r.getAttribute("aria-checked"), r.hasAttribute("disabled")])).toEqual([
      ["Comment", "false", false],
      ["Approve", "true", false],
      ["Request changes", "false", false],
    ]);
    expect(queryTestId("pr-review-dialog-own")).toBeNull();
    expect(byTestId("pr-review-dialog-commit").textContent).toBe("Of commit a139000 on jsonl");
    // Nothing to say of one that can be reviewed.
    expect(queryTestId("pr-review-dialog-reason")).toBeNull();
    expect(confirm().getAttribute("aria-label")).toBe("Approve #139");
    expect(document.activeElement).toBe(input());
  });

  it("#142, the viewer's own: Approve and Request changes are off, one line says why, and Comment is picked", async () => {
    await open(142);
    expect(segment("approve").hasAttribute("disabled")).toBe(true);
    expect(segment("request-changes").hasAttribute("disabled")).toBe(true);
    expect(segment("comment").getAttribute("aria-checked")).toBe("true");
    expect(byTestId("pr-review-dialog-own").textContent).toBe("You can’t approve or request changes on your own pull request.");
  });

  it("switching the verdict keeps the text and changes the confirm", async () => {
    await open(139);
    fireEvent.change(input(), { target: { value: "Rename the flag." } });
    fireEvent.click(segment("request-changes"));
    expect(dialog()?.dataset.verdict).toBe("request-changes");
    expect(input().value).toBe("Rename the flag.");
    expect(confirm().textContent).toBe("Request changes");
  });

  it("Request changes and Comment wait for text (blank counts as none), by button and by cmd+Enter; Approve does not", async () => {
    await open(139, { verdict: "request-changes" });
    expect(confirm().disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "   " } });
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    await settle();
    expect(reviews()).toEqual([]);
    expect(confirm().disabled).toBe(true);
    fireEvent.click(segment("comment"));
    expect(confirm().disabled).toBe(true);
    fireEvent.click(segment("approve"));
    expect(confirm().disabled).toBe(false);
  });

  it("cmd+Enter (not Enter) sends pr.review, asked, of the commit it opened on; it closes, says what GitHub did and forgets the draft", async () => {
    await open(139, { verdict: "request-changes" });
    fireEvent.change(input(), { target: { value: "Rename it" } });
    expect(fireEvent.keyDown(input(), { key: "Enter" })).toBe(true); // a newline
    await settle();
    expect(reviews()).toEqual([]);
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    await settle();
    expect(reviews()).toEqual([[{ repo: SLUG, number: "139", verdict: "request-changes", head: HEAD_139, body: "Rename it" }, true]]);
    expect(dialog()).toBeNull();
    expect(notified()).toEqual([["success", "Requested changes on #139", undefined]]);
    expect(useReviewDraftsStore.getState().drafts).toEqual({});
  });

  it("Approve with no text sends no body; while it runs the confirm says so and a second press sends nothing", async () => {
    await open(139);
    const release = world.hold("pr.review");
    fireEvent.click(confirm());
    await settle();
    expect(confirm().textContent).toBe("Approving…");
    expect(confirm().disabled).toBe(true);
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    release();
    await settle();
    expect(reviews()).toEqual([[{ repo: SLUG, number: "139", verdict: "approve", head: HEAD_139 }, true]]);
    expect(dialog()).toBeNull();
  });

  it("Escape and Cancel close it without sending, keeping the verdict and text for the next open", async () => {
    await open(139);
    fireEvent.click(segment("comment"));
    fireEvent.change(input(), { target: { value: "Half a thought" } });
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(dialog()).toBeNull();
    await open(139);
    expect(input().value).toBe("Half a thought");
    expect(segment("comment").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    expect(dialog()).toBeNull();
    expect(reviews()).toEqual([]);
  });

  it("a guarded question waits while it is open, and shows once it closes", async () => {
    await open(139);
    let answered: boolean | null = null;
    void requestConfirm({ title: "Run it?", message: "", confirmLabel: "Run", guarded: true }).then((v) => {
      answered = v;
    });
    expect(useConfirmStore.getState().pending).toBeNull();
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    expect(useConfirmStore.getState().pending?.options.title).toBe("Run it?");
    act(() => {
      answerConfirm(false);
    });
    await settle();
    expect(answered).toBe(false);
  });
});

describe("what it cannot send", () => {
  it("a push while it is open: a line says so, the confirm is off and the text stays; opened again, it reviews the new head", async () => {
    await open(139, { verdict: "comment" });
    fireEvent.change(input(), { target: { value: "Nice" } });
    await change(139, pushTo(pushed));
    expect(byTestId("pr-review-dialog-reason").textContent).toBe(`New commits since this opened (a139000 → bbbbbbb): look at them, then open the review again`);
    // The review would still be of the commit it opened on.
    expect(byTestId("pr-review-dialog-commit").textContent).toBe("Of commit a139000 on jsonl");
    expect(confirm().disabled).toBe(true);
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    await settle();
    expect(reviews()).toEqual([]);
    expect(input().value).toBe("Nice");

    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await open(139);
    expect(queryTestId("pr-review-dialog-reason")).toBeNull();
    expect(input().value).toBe("Nice");
    fireEvent.click(confirm());
    await settle();
    expect(reviews()).toEqual([[{ repo: SLUG, number: "139", verdict: "comment", head: pushed, body: "Nice" }, true]]);
  });

  it("a caller's head that is not the pull request's now is said at once", async () => {
    await open(139, { head: "c".repeat(40) });
    expect(byTestId("pr-review-dialog-reason").textContent).toBe(`New commits since this opened (ccccccc → a139000): look at them, then open the review again`);
    expect(confirm().disabled).toBe(true);
  });

  it("#138, merged: a line says so and nothing can be sent", async () => {
    await open(138);
    expect(byTestId("pr-review-dialog-reason").textContent).toBe("It is merged already");
    expect(confirm().disabled).toBe(true);
  });

  it("closed meanwhile: a line says so and nothing can be sent", async () => {
    await open(139);
    expect(confirm().disabled).toBe(false);
    await change(139, (d) => ({ ...d, pullRequest: { ...d.pullRequest, state: "closed" } }));
    expect(byTestId("pr-review-dialog-reason").textContent).toBe("It is closed: reopen it to review it");
    expect(confirm().disabled).toBe(true);
  });

  it("a read that fails: says why, and Try again reads it again", async () => {
    world.readErrors.set(pullRequestKey(SLUG, 139), new Error("github graphql: 502 Bad Gateway"));
    await open(139);
    expect(byTestId("pr-review-dialog-reason").textContent).toMatch(/^Could not load #139: .*502 Bad Gateway/);
    expect(confirm().disabled).toBe(true);
    world.readErrors.clear();
    fireEvent.click(byTestId("pr-review-dialog-retry"));
    await settle();
    expect(queryTestId("pr-review-dialog-reason")).toBeNull();
    expect(confirm().disabled).toBe(false);
  });
});

describe("a refusal", () => {
  it("said in place; the dialog and its text stay, and the next try clears it", async () => {
    await open(139, { verdict: "comment" });
    fireEvent.change(input(), { target: { value: "Nice" } });
    world.failNext.add("pr.review");
    fireEvent.click(confirm());
    await settle();
    expect(byTestId("pr-review-dialog-error").textContent).toMatch(/^pull request #139: GitHub did not confirm the review/);
    expect(byTestId("pr-review-dialog-error").getAttribute("role")).toBe("alert");
    expect(input().value).toBe("Nice");
    expect(confirm().disabled).toBe(false);
    expect(notified()).toEqual([]);

    // The keepalive's read: the same pull request.
    await change(139, (d) => ({ ...d, fetchedAtMs: Date.now() }));
    expect(queryTestId("pr-review-dialog-error")).not.toBeNull();

    // The daemon gives the same text the first answer for a while; other text is another review.
    fireEvent.change(input(), { target: { value: "Nice, thank you" } });
    fireEvent.click(confirm());
    await settle();
    expect(dialog()).toBeNull();
    expect(reviews()).toHaveLength(2);
  });

  it("pushed to since it was shown: GitHub's changed has it read the pull request again and say what changed, with the words beside it", async () => {
    await open(139, { verdict: "comment" });
    fireEvent.change(input(), { target: { value: "Nice" } });
    // GitHub has the push; the window's copy does not yet.
    world.update(139, pushTo(pushed));
    fireEvent.click(confirm());
    await settle();
    expect(invocationsOf("pr.get").filter((i) => i.args.fresh === "true")).toHaveLength(1);
    // The daemon announces what its fresh read found.
    await change(139, (d) => d);
    expect(byTestId("pr-review-dialog-reason").textContent).toBe("New commits since this opened (a139000 → bbbbbbb): look at them, then open the review again");
    expect(byTestId("pr-review-dialog-error").textContent).toBe("pull request #139 has new commits since it was shown (head bbbbbbb, shown a139000), so nothing was posted; look at them before you review it");
  });

  it("goes when the pull request changes", async () => {
    await open(139);
    world.failNext.add("pr.review");
    fireEvent.click(confirm());
    await settle();
    expect(queryTestId("pr-review-dialog-error")).not.toBeNull();
    await change(139, pushTo(pushed));
    expect(queryTestId("pr-review-dialog-error")).toBeNull();
  });

  it("closed while its review is sent, the review runs on and its refusal is toasted; the draft stays", async () => {
    await open(139, { verdict: "comment" });
    fireEvent.change(input(), { target: { value: "Nice" } });
    world.failNext.add("pr.review");
    const release = world.hold("pr.review");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await settle();
    expect(dialog()).toBeNull();
    release();
    await settle();
    expect(notified()).toEqual([["error", "Could not review #139", expect.stringMatching(/^pull request #139: GitHub did not confirm the review/)]]);
    expect(dialogShows(openedDialogs.getState())).toBe(false);
    expect(useReviewDraftsStore.getState().drafts[pullRequestKey(SLUG, 139)]).toEqual({ verdict: "comment", text: "Nice" });
  });
});

describe("a caller's ask (pr.review with ask)", () => {
  /** The dialog that the caller's ask opens, read, and armed unless `wait` (a caller's ask is guarded). */
  async function asked(params: Record<string, string>, wait = false): Promise<void> {
    act(() => {
      presentAskedReview({ repo: SLUG, number: "139", ...params, id: "d1", window: "w1" });
    });
    await settle();
    if (wait) return;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONFIRM_ARM_MS);
    });
  }
  const answers = () => invocationsOf("dialog.answered").map((i) => i.args);

  it("#139: the caller's verdict and text fill an empty draft; its run carries the ask, and the daemon answers with its result", async () => {
    // A verdict picked with no text is no draft of the user's.
    setReviewDraft({ slug: SLUG, number: 139 }, { verdict: "approve", text: " " });
    await asked({ verdict: "request-changes", body: "Rename the flag.", head: HEAD_139 }, true);
    expect(segment("request-changes").getAttribute("aria-checked")).toBe("true");
    expect(input().value).toBe("Rename the flag.");
    // Guarded: a press in its first moment, timed by the caller, sends nothing.
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm());
    fireEvent.keyDown(input(), { key: "Enter", code: "Enter", metaKey: true });
    fireEvent.keyUp(input(), { key: "Enter", code: "Enter", metaKey: true });
    await settle();
    expect(reviews()).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONFIRM_ARM_MS);
    });
    fireEvent.click(confirm());
    await settle();
    expect(reviews()).toEqual([[{ repo: SLUG, number: "139", verdict: "request-changes", head: HEAD_139, body: "Rename the flag.", dialog: "d1", window: "w1" }, true]]);
    expect(dialog()).toBeNull();
    expect(answers()).toEqual([]);
  });

  it("closed, by Cancel or Escape: the caller hears declined", async () => {
    await asked({});
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await settle();
    await asked({});
    fireEvent.keyDown(input(), { key: "Escape" });
    await settle();
    expect(answers()).toEqual([
      { dialog: "d1", window: "w1", answer: "declined" },
      { dialog: "d1", window: "w1", answer: "declined" },
    ]);
  });

  it("refused: the caller waits on what the user does next; closed then, it hears the refusal the user saw", async () => {
    await asked({ verdict: "comment", body: "Nice" });
    world.failNext.add("pr.review");
    fireEvent.click(confirm());
    await settle();
    const refusal = byTestId("pr-review-dialog-error").textContent;
    expect(answers()).toEqual([]);
    fireEvent.keyDown(input(), { key: "Escape" });
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: refusal }]);
  });

  it.each([
    ["the text", () => { fireEvent.change(input(), { target: { value: "Nice, thanks" } }); }],
    ["the verdict", () => { fireEvent.click(segment("approve")); }],
  ])("refused, then %s changed: the refusal goes, and a close is the user's no", async (_what, change) => {
    await asked({ verdict: "comment", body: "Nice" });
    world.failNext.add("pr.review");
    fireEvent.click(confirm());
    await settle();
    expect(queryTestId("pr-review-dialog-error")).not.toBeNull();
    change();
    expect(queryTestId("pr-review-dialog-error")).toBeNull();
    fireEvent.keyDown(input(), { key: "Escape" });
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  it("closed while its review is sent: nothing then, and the review's refusal, which nothing shows, is the answer", async () => {
    await asked({ verdict: "comment", body: "Nice" });
    world.failNext.add("pr.review");
    const release = world.hold("pr.review");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await settle();
    expect(answers()).toEqual([]);
    release();
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: expect.stringMatching(/^pull request #139: GitHub did not confirm the review/) as string }]);
  });

  it("opened again for a later caller while the first one's review is sent, and left as it was: the later caller hears that an earlier try sent it, not declined", async () => {
    await asked({ verdict: "comment", body: "Nice" });
    const release = world.hold("pr.review");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await settle();
    act(() => {
      presentAskedReview({ repo: SLUG, number: "139", id: "d2", window: "w1" });
    });
    await settle();
    release();
    await settle();
    expect(dialog()).toBeNull();
    // The first caller hears the review itself, from the daemon: its run carried d1.
    expect(reviews()).toEqual([[expect.objectContaining({ dialog: "d1", window: "w1" }), true]]);
    expect(answers()).toEqual([{ dialog: "d2", window: "w1", answer: "gone", value: "#139 was reviewed by an earlier try" }]);
  });
});

describe("the verdict it starts on", () => {
  /** #139 with the viewer's own last review in `state`, as GitHub lists it. */
  const reviewedAs = (state: "approved" | "changes_requested") => (d: PullRequestDetailView) => ({
    ...d,
    reviewers: d.reviewers.map((r) => (r.login === VIEWER ? { ...r, requested: false, state, submittedAtMs: Date.now() } : r)),
  });

  it("is fixed at the first read: a refresh that brings another review of the user's does not change what a press sends", async () => {
    world.update(139, reviewedAs("changes_requested"));
    await open(139);
    expect(dialog()?.dataset.verdict).toBe("request-changes");
    // A cached copy first, then GitHub's: the user approved since.
    await change(139, reviewedAs("approved"));
    expect(dialog()?.dataset.verdict).toBe("request-changes");
    fireEvent.change(input(), { target: { value: "One more thing" } });
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    await settle();
    expect(reviews()).toEqual([[{ repo: SLUG, number: "139", verdict: "request-changes", head: HEAD_139, body: "One more thing" }, true]]);
  });

  it("one that turns out not to be allowed (the user's own pull request) goes to Comment, which waits for text", async () => {
    await open(139);
    expect(dialog()?.dataset.verdict).toBe("approve");
    await change(139, (d) => ({ ...d, pullRequest: { ...d.pullRequest, author: VIEWER } }));
    expect(dialog()?.dataset.verdict).toBe("comment");
    expect(confirm().disabled).toBe(true);
  });
});

describe("a review that is still sent", () => {
  it("closed and opened again for the same pull request: it shows as sending, sends no second one, and keeps what the user wrote since", async () => {
    await open(139, { verdict: "comment" });
    fireEvent.change(input(), { target: { value: "Nice" } });
    const release = world.hold("pr.review");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await open(139);
    expect(confirm().textContent).toBe("Commenting…");
    expect(confirm().disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "Nice. And one more thing" } });
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    release();
    await settle();
    expect(reviews()).toEqual([[{ repo: SLUG, number: "139", verdict: "comment", head: HEAD_139, body: "Nice" }, true]]);
    expect(notified()).toEqual([["success", "Commented on #139 (review)", undefined]]);
    // Written on while it was sent: the dialog and the new text stay.
    expect(input().value).toBe("Nice. And one more thing");
    expect(confirm().textContent).toBe("Submit comment");
  });

  it("opened again and left as it was: the posted review clears the draft and closes it", async () => {
    await open(139, { verdict: "comment" });
    fireEvent.change(input(), { target: { value: "Nice" } });
    const release = world.hold("pr.review");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await open(139);
    release();
    await settle();
    expect(dialog()).toBeNull();
    expect(useReviewDraftsStore.getState().drafts).toEqual({});
  });
});

describe("the draft", () => {
  it("a verdict picked with no text is not kept: the next open starts on the dialog's own", async () => {
    await open(139);
    fireEvent.click(segment("request-changes"));
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await open(139);
    expect(segment("approve").getAttribute("aria-checked")).toBe("true");
  });

  it("the user's text, and the verdict they picked with it, win over a caller's; a caller's verdict goes with text the user left unpicked", async () => {
    await open(139);
    fireEvent.click(segment("comment"));
    fireEvent.change(input(), { target: { value: "Nice" } });
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await open(139, { verdict: "approve", body: "The caller's" });
    expect(segment("comment").getAttribute("aria-checked")).toBe("true");
    expect(input().value).toBe("Nice");
    fireEvent.click(byTestId("pr-review-dialog-cancel"));

    act(() => {
      setReviewDraft({ slug: SLUG, number: 139 }, { verdict: null, text: "Unpicked" });
    });
    await open(139, { verdict: "request-changes", body: "The caller's" });
    expect(segment("request-changes").getAttribute("aria-checked")).toBe("true");
    expect(input().value).toBe("Unpicked");
  });
});

describe("the palette's Review #139 (presentReview)", () => {
  it("opens the dialog for the pull request in front (stores/context.ts); with none, the palette asks for the arguments", async () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    useThreadsStore.setState({ byId: {}, order: [] });
    expect(presentReview()).toBe(false);
    expect(dialogShows(openedDialogs.getState())).toBe(false);
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-pr", "pullrequest", "", { params: { slug: SLUG, number: "139" } })]), "p-1")]));
    expect(presentReview()).toBe(true);
    const review = openedDialogs.getState().find((e) => e.open && e.definition === (ReviewPullRequest as unknown));
    expect(review?.props).toMatchObject({ pr: { slug: SLUG, number: 139 } });
    resetLayout();
  });
});

describe("the review dialog's mic", () => {
  beforeEach(() => {
    vi.useRealTimers();
    useSettingsStore.setState({ snapshot: { values: { "dictation.enabled": "true", "dictation.learn_corrections": "true" }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
  });

  afterEach(() => {
    resetDictationForTests();
    fakeDictation.reset();
    useSettingsStore.setState({ snapshot: null });
  });

  /** The dialog for #139 with real timers, once its pull request is read. */
  async function show(): Promise<void> {
    act(() => {
      openReviewDialog({ slug: SLUG, number: 139 }, { verdict: "comment" });
    });
    await vi.waitFor(() => {
      expect(queryTestId("pr-review-dialog-pr-title")?.textContent).toBe("feat(thread): JSONL transcript discovery");
    });
  }

  it("a phrase lands in its text after a space; Escape stops dictating before it cancels", async () => {
    const snap = dictationSnap();
    fakeDictation.publish(snap);
    await show();
    await vi.waitFor(() => {
      expect(useDictationStore.getState().snapshot).toBe(snap);
    });
    const box = byTestId("pr-review-dialog");
    fireEvent.change(input(), { target: { value: "Read it." } });
    fireEvent.click(within(box).getByTestId("dictation-mic"));
    await within(box).findByTestId("dictation-pill");
    act(() => {
      fakeDictation.phrase("Looks good to me.");
    });
    await vi.waitFor(() => {
      expect(input().value).toBe("Read it. Looks good to me.");
    });
    fireEvent.keyDown(input(), { key: "Escape" });
    await within(box).findByTestId("dictation-mic");
    expect(fakeDictation.calls.at(-1)).toMatch(/^stop dict-\d+ false$/);
    // Still open: the first Escape only stopped dictating.
    expect(dialog()).not.toBeNull();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(dialog()).toBeNull();
  });

  it("submitting hands over what the user corrected in the dictated text", async () => {
    fakeDictation.publish(dictationSnap());
    await show();
    fireEvent.click(await screen.findByTestId("dictation-mic"));
    await screen.findByTestId("dictation-pill");
    act(() => {
      fakeDictation.phrase("Ask Kovalchik.");
    });
    await vi.waitFor(() => {
      expect(input().value).toBe("Ask Kovalchik.");
    });
    typeOver(input(), "Kovalchik", "Kowalczyk");
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    await vi.waitFor(() => {
      expect(fakeDictation.corrections).toEqual([{ written: "Ask Kovalchik.", edited: "Ask Kowalczyk." }]);
    });
    await vi.waitFor(() => {
      expect(reviews()).toEqual([[{ repo: SLUG, number: "139", verdict: "comment", head: HEAD_139, body: "Ask Kowalczyk." }, true]]);
    });
  });

  it("cancelled while its send waits for the last phrase, it sends nothing and keeps the text", async () => {
    fakeDictation.publish(dictationSnap());
    await show();
    fireEvent.click(await screen.findByTestId("dictation-mic"));
    await screen.findByTestId("dictation-pill");
    act(() => {
      fakeDictation.phrase("Not yet.");
    });
    await vi.waitFor(() => {
      expect(input().value).toBe("Not yet.");
    });
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    fireEvent.click(byTestId("pr-review-dialog-cancel"));
    await vi.waitFor(() => {
      expect(dialog()).toBeNull();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(reviews()).toEqual([]);
    expect(reviewDraft(useReviewDraftsStore.getState(), { slug: SLUG, number: 139 }).text).toBe("Not yet.");
  });
});
