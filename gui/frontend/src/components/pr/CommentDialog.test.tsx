import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Notice, NoticeId } from "@/lib/notify";

const notify = vi.hoisted(() => vi.fn<(n: Notice) => NoticeId>());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));
// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));
vi.mock("@/api/dictation", async (orig) => ({ ...(await orig<typeof import("@/api/dictation")>()), ...(await import("@/test/dictation")).fakeDictationApi }));

const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { openedDialogs } = await import("@/lib/openDialog");
const { CommentOnPullRequest, openCommentDialog, presentAskedComment, presentComment } = await import("./openPrTextDialogs");
const { daemon, invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { PR_COMMANDS, seedPrWorld, SLUG } = await import("@/test/prWorld");
const { setCommentDraft, useCommentDraftsStore, useCommentRunsStore } = await import("@/stores/commentDialog");
const { closeAsked } = await import("@/stores/askedDialog");
const { pullRequestDetailResource, pullRequestKey } = await import("@/stores/gh");
const { resetLayout } = await import("@/stores/layout");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { CONFIRM_ARM_MS } = await import("@/lib/useArmed");
const { layoutOf, pane, seedLayout, space, tab } = await import("@/test/shellLayout");
const { markdownBody } = await import("@/pagelib/parts");
const { fakeDictation, dictationSnap } = await import("@/test/dictation");
const { resetDictationForTests, useDictationStore } = await import("@/stores/dictation");
const { useSettingsStore } = await import("@/stores/settings");

/**
 * The app's comment dialog (CommentOnPullRequest, ./openPrTextDialogs.ts) over the mock's pull requests
 * (src/test/prWorld.ts): #139 a teammate's, #138 merged. How it opens, keeps a draft, sends and
 * answers a caller is the review dialog's too (stores/prTextDialog.ts, ReviewDialog.test.tsx);
 * this checks what is its own: no verdict, any pull request, Write and Preview.
 * e2e/comment-dialog.spec.ts keeps the page's Comment, the cursor and undo across Preview.
 */

let world = seedPrWorld();

const byTestId = (id: string) => screen.getByTestId(id);
const queryTestId = (id: string) => screen.queryByTestId(id);
const dialog = () => queryTestId("pr-comment-dialog");
const input = () => screen.getByTestId<HTMLTextAreaElement>("pr-comment-dialog-input");
const confirm = () => screen.getByTestId<HTMLButtonElement>("pr-comment-dialog-confirm");
const comments = () => invocationsOf("pr.comment").map((i) => [i.args, i.confirmed]);
const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
const notified = () => notify.mock.calls.map(([n]) => [n.level, n.title, n.description]);
const draftOf = (n: number) => useCommentDraftsStore.getState().drafts[pullRequestKey(SLUG, n)]?.text;

/** Lets the daemon's answers and the detail's reads land. */
async function settle(n = 3): Promise<void> {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

/** The dialog for #number, read. */
async function open(number: number, opts: Parameters<typeof openCommentDialog>[1] = {}): Promise<void> {
  act(() => {
    openCommentDialog({ slug: SLUG, number }, opts);
  });
  await settle();
}

/** The dialog that a caller's ask opens, read, and armed unless `wait` (a caller's ask is guarded). */
async function asked(params: Record<string, string>, wait = false): Promise<void> {
  act(() => {
    presentAskedComment({ repo: SLUG, number: "139", id: "d1", window: "w1", ...params });
  });
  await settle();
  if (wait) return;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CONFIRM_ARM_MS);
  });
}

// Preview's renderer loads on first use; here once, before the fake timers.
beforeAll(async () => {
  await markdownBody.load();
});

beforeEach(() => {
  vi.useFakeTimers();
  resetDaemon();
  world = seedPrWorld();
  daemon.commands = PR_COMMANDS;
  notify.mockClear();
  pullRequestDetailResource.store.setState({ entries: {} });
  useCommentDraftsStore.setState({ drafts: {} });
  useCommentRunsStore.setState({ running: {} });
  render(<AppDialogOutlet />);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the comment dialog", () => {
  it("#139: Comment on pull request over owner/repo #N and its title, Write picked, no verdict; the box has the keyboard and Comment waits for text", async () => {
    await open(139);
    expect(byTestId("pr-comment-dialog-title").textContent).toBe("Comment on pull request");
    expect(byTestId("pr-comment-dialog-repo").textContent).toBe(`${SLUG} #139`);
    expect(byTestId("pr-comment-dialog-pr-title").textContent).toBe("feat(thread): JSONL transcript discovery");
    expect(screen.queryByRole("radiogroup", { name: "Verdict" })).toBeNull();
    const modes = within(screen.getByRole("radiogroup", { name: "Write or preview" })).getAllByRole("radio");
    expect(modes.map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([
      ["Write", "true"],
      ["Preview", "false"],
    ]);
    expect(document.activeElement).toBe(input());
    expect(confirm().getAttribute("aria-label")).toBe("Comment on #139");
    expect(confirm().disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "   " } });
    expect(confirm().disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "Looks good" } });
    expect(confirm().disabled).toBe(false);
    // No key hints in a dialog.
    expect(byTestId("pr-comment-dialog").textContent).not.toContain("⌘");
  });

  it("cmd+Enter (not Enter) posts pr.comment, asked, with the text; it closes, says what GitHub did and forgets the draft", async () => {
    await open(139);
    fireEvent.change(input(), { target: { value: "Looks good" } });
    expect(fireEvent.keyDown(input(), { key: "Enter" })).toBe(true); // a newline
    await settle();
    expect(comments()).toEqual([]);
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    await settle();
    expect(comments()).toEqual([[{ repo: SLUG, number: "139", body: "Looks good" }, true]]);
    expect(dialog()).toBeNull();
    expect(notified()).toEqual([["success", "Commented on #139", undefined]]);
    expect(useCommentDraftsStore.getState().drafts).toEqual({});
  });

  it("#138, merged: a comment goes on it all the same, with nothing said under the box", async () => {
    await open(138);
    expect(queryTestId("pr-comment-dialog-reason")).toBeNull();
    fireEvent.change(input(), { target: { value: "Thanks" } });
    expect(confirm().disabled).toBe(false);
    fireEvent.click(confirm());
    await settle();
    expect(comments()).toEqual([[{ repo: SLUG, number: "138", body: "Thanks" }, true]]);
  });

  it("a refusal stays in place with the text; Cancel keeps the draft for the next open", async () => {
    await open(139);
    world.failNext.add("pr.comment");
    fireEvent.change(input(), { target: { value: "Locked?" } });
    fireEvent.click(confirm());
    await settle();
    expect(byTestId("pr-comment-dialog-error").textContent).toBe("pull request #139: Unable to create comment because issue is locked.");
    expect(input().value).toBe("Locked?");
    fireEvent.click(byTestId("pr-comment-dialog-cancel"));
    await settle();
    expect(dialog()).toBeNull();
    expect(draftOf(139)).toBe("Locked?");
    await open(139);
    expect(input().value).toBe("Locked?");
    expect(queryTestId("pr-comment-dialog-error")).toBeNull();
  });
});

describe("Write and Preview", () => {
  it("Preview draws the Markdown in the box's place, which stays with its text; Write gives the box the keyboard back", async () => {
    await open(139);
    fireEvent.change(input(), { target: { value: "Rename **the flag**" } });
    fireEvent.click(byTestId("pr-comment-dialog-preview"));
    const shown = byTestId("pr-comment-dialog-preview-body");
    expect(within(shown).getByText("the flag", { selector: "strong" })).toBeTruthy();
    // Hidden, not gone: its text, cursor and undo history wait for Write.
    expect(input().value).toBe("Rename **the flag**");
    expect(input().classList.contains("hidden")).toBe(true);
    fireEvent.click(byTestId("pr-comment-dialog-write"));
    expect(queryTestId("pr-comment-dialog-preview-body")).toBeNull();
    expect(input().classList.contains("hidden")).toBe(false);
    expect(document.activeElement).toBe(input());
  });

  it("an empty text has nothing to preview; cmd+Enter posts from Preview too", async () => {
    await open(139);
    fireEvent.click(byTestId("pr-comment-dialog-preview"));
    expect(byTestId("pr-comment-dialog-preview-body").textContent).toBe("Nothing to preview");
    fireEvent.click(byTestId("pr-comment-dialog-write"));
    fireEvent.change(input(), { target: { value: "Ship it" } });
    fireEvent.click(byTestId("pr-comment-dialog-preview"));
    fireEvent.keyDown(byTestId("pr-comment-dialog-preview"), { key: "Enter", metaKey: true });
    await settle();
    expect(comments()).toEqual([[{ repo: SLUG, number: "139", body: "Ship it" }, true]]);
  });
});

describe("the mic beside Write and Preview", () => {
  beforeEach(() => {
    vi.useRealTimers();
    useSettingsStore.setState({ snapshot: { values: { "dictation.enabled": "true" }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
  });

  afterEach(() => {
    resetDictationForTests();
    fakeDictation.reset();
    useSettingsStore.setState({ snapshot: null });
  });

  it("is offered in Write and not in Preview, where what it writes would land unseen", async () => {
    const snap = dictationSnap();
    fakeDictation.publish(snap);
    act(() => {
      openCommentDialog({ slug: SLUG, number: 139 });
    });
    await vi.waitFor(() => {
      expect(useDictationStore.getState().snapshot).toBe(snap);
      expect(queryTestId("pr-comment-dialog-pr-title")).not.toBeNull();
    });
    const box = byTestId("pr-comment-dialog");
    expect(within(box).queryByTestId("dictation-mic")).not.toBeNull();
    fireEvent.click(byTestId("pr-comment-dialog-preview"));
    expect(within(box).queryByTestId("dictation-mic")).toBeNull();
    fireEvent.click(byTestId("pr-comment-dialog-write"));
    expect(within(box).queryByTestId("dictation-mic")).not.toBeNull();
  });
});

describe("a caller's ask (pr.comment with ask)", () => {
  it("the caller's text fills an empty box; guarded, then its run carries the ask, and the daemon answers with its result", async () => {
    await asked({ body: "From the page" }, true);
    expect(input().value).toBe("From the page");
    // A press in its first moment, which the caller could time, sends nothing.
    fireEvent.click(confirm());
    await settle();
    expect(comments()).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONFIRM_ARM_MS);
    });
    fireEvent.click(confirm());
    await settle();
    expect(comments()).toEqual([[{ repo: SLUG, number: "139", body: "From the page", dialog: "d1", window: "w1" }, true]]);
    expect(answers()).toEqual([]);
  });

  it("refused, then the text edited: the refusal goes, and a close is the user's no", async () => {
    await asked({ body: "Locked?" });
    world.failNext.add("pr.comment");
    fireEvent.click(confirm());
    await settle();
    expect(queryTestId("pr-comment-dialog-error")).not.toBeNull();
    fireEvent.change(input(), { target: { value: "Locked? Sorry" } });
    expect(queryTestId("pr-comment-dialog-error")).toBeNull();
    fireEvent.click(byTestId("pr-comment-dialog-cancel"));
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  it("the user's own unsent text wins over the caller's; closed, the caller hears declined", async () => {
    setCommentDraft({ slug: SLUG, number: 139 }, "Mine");
    await asked({ body: "Theirs" });
    expect(input().value).toBe("Mine");
    fireEvent.click(byTestId("pr-comment-dialog-cancel"));
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
    expect(draftOf(139)).toBe("Mine");
  });
});

describe("the draft: the user's unsent text outlives each opening", () => {
  const cancel = async () => {
    fireEvent.click(byTestId("pr-comment-dialog-cancel"));
    await settle();
  };

  /** A press on the backdrop, once Radix listens for one. */
  async function pressOutside(): Promise<void> {
    await settle(1);
    const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
    if (!backdrop) throw new Error("no backdrop");
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    await settle();
  }

  it("closed by Cancel, Escape or a press outside, it opens again on the same text; each pull request has its own", async () => {
    await open(139);
    fireEvent.change(input(), { target: { value: "By Cancel" } });
    await cancel();
    expect(dialog()).toBeNull();
    await open(139);
    expect(input().value).toBe("By Cancel");
    fireEvent.change(input(), { target: { value: "By Escape" } });
    fireEvent.keyDown(input(), { key: "Escape" });
    await settle();
    expect(dialog()).toBeNull();
    await open(139);
    expect(input().value).toBe("By Escape");
    fireEvent.change(input(), { target: { value: "By a press outside" } });
    await pressOutside();
    expect(dialog()).toBeNull();
    await open(138);
    expect(input().value).toBe("");
    await cancel();
    await open(139);
    expect(input().value).toBe("By a press outside");
    expect(comments()).toEqual([]);
  });

  it("a refusal keeps it: in place, after closing on it, and when it came after the dialog closed", async () => {
    await open(139);
    fireEvent.change(input(), { target: { value: "Locked?" } });
    world.failNext.add("pr.comment");
    fireEvent.click(confirm());
    await settle();
    expect(queryTestId("pr-comment-dialog-error")).not.toBeNull();
    expect(input().value).toBe("Locked?");
    fireEvent.keyDown(input(), { key: "Escape" });
    await settle();
    await open(139);
    expect(input().value).toBe("Locked?");

    // Closed while it is posted, then refused: toasted, and the text waits for the next open.
    world.failNext.add("pr.comment");
    const release = world.hold("pr.comment");
    fireEvent.click(confirm());
    await settle();
    await cancel();
    release();
    await settle();
    expect(notified()).toEqual([["error", "Could not comment on #139", "pull request #139: Unable to create comment because issue is locked."]]);
    expect(draftOf(139)).toBe("Locked?");
    await open(139);
    expect(input().value).toBe("Locked?");
  });

  it("a caller's ask fills only a box the user left empty, and what it filled stays as the draft once the user closes it", async () => {
    await asked({ body: "From the page" });
    expect(input().value).toBe("From the page");
    await cancel();
    expect(draftOf(139)).toBe("From the page");
    await open(139);
    expect(input().value).toBe("From the page");
    fireEvent.change(input(), { target: { value: "Mine now" } });
    await cancel();
    await asked({ body: "Theirs", id: "d2" });
    expect(input().value).toBe("Mine now");
    await cancel();
    expect(draftOf(139)).toBe("Mine now");
  });

  it("a second caller while it is open hears busy and changes nothing; the daemon closing it for its caller keeps the text", async () => {
    await asked({});
    fireEvent.change(input(), { target: { value: "Half written" } });
    act(() => {
      presentAskedComment({ repo: SLUG, number: "139", id: "d2", window: "w1", body: "Theirs" });
    });
    await settle();
    expect(answers()).toEqual([{ dialog: "d2", window: "w1", answer: "busy" }]);
    expect(input().value).toBe("Half written");
    // Its caller went: the dialog closes, and nobody hears it.
    act(() => {
      closeAsked({ id: "d1", window: "w1" });
    });
    await settle();
    expect(dialog()).toBeNull();
    expect(answers()).toEqual([{ dialog: "d2", window: "w1", answer: "busy" }]);
    expect(draftOf(139)).toBe("Half written");
    await open(139);
    expect(input().value).toBe("Half written");
  });
});

describe("the palette's Comment on #139 (presentComment)", () => {
  it("opens the dialog for the pull request in front; with none, the palette asks for the arguments", async () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    useThreadsStore.setState({ byId: {}, order: [] });
    expect(presentComment()).toBe(false);
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-pr", "pullrequest", "", { params: { slug: SLUG, number: "139" } })]), "p-1")]));
    act(() => {
      expect(presentComment()).toBe(true);
    });
    await settle();
    const comment = openedDialogs.getState().find((e) => e.open && e.definition === (CommentOnPullRequest as unknown));
    expect(comment?.props).toMatchObject({ pr: { slug: SLUG, number: 139 } });
    expect(dialog()).not.toBeNull();
    resetLayout();
  });
});
