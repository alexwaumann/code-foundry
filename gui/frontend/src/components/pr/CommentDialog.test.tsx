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

const { CommentDialogHost } = await import("./CommentDialog");
const { daemon, invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { PR_COMMANDS, seedPrWorld, SLUG } = await import("@/test/prWorld");
const { closeCommentDialog, openCommentDialog, presentAskedComment, presentComment, setCommentDraft, useCommentDialogStore } = await import("@/stores/commentDialog");
const { pullRequestDetailResource, pullRequestKey } = await import("@/stores/gh");
const { resetLayout } = await import("@/stores/layout");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { useGotoPickStore } = await import("@/stores/gotoPick");
const { layoutOf, pane, seedLayout, space, tab } = await import("@/test/shellLayout");
const { markdownBody } = await import("@/pagelib/parts");
const { fakeDictation, dictationSnap } = await import("@/test/dictation");
const { resetDictationForTests, useDictationStore } = await import("@/stores/dictation");
const { useSettingsStore } = await import("@/stores/settings");

/**
 * The app's comment dialog (stores/commentDialog.ts) over the mock's pull requests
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
const draftOf = (n: number) => useCommentDialogStore.getState().drafts[pullRequestKey(SLUG, n)]?.text;

/** Lets the daemon's answers and the detail's reads land. */
async function settle(n = 3): Promise<void> {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

const host = () => {
  if (!document.querySelector("[data-comment-host]")) render(<div data-comment-host><CommentDialogHost /></div>);
};

/** The dialog for #number, read. */
async function open(number: number, opts: Parameters<typeof openCommentDialog>[1] = {}): Promise<void> {
  host();
  act(() => {
    openCommentDialog({ slug: SLUG, number }, opts);
  });
  await settle();
}

/** The dialog that a caller's ask opens, read. */
async function asked(params: Record<string, string>): Promise<void> {
  host();
  act(() => {
    presentAskedComment({ repo: SLUG, number: "139", ...params, id: "d1", window: "w1" });
  });
  await settle();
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
  useCommentDialogStore.setState({ open: null, shown: false, running: {}, refusal: null, drafts: {} });
});

afterEach(() => {
  act(() => {
    closeCommentDialog();
  });
  cleanup();
  vi.useRealTimers();
});

describe("the comment dialog", () => {
  it("#139: Comment over owner/repo #N and its title, Write picked, no verdict; the box has the keyboard and Comment waits for text", async () => {
    await open(139);
    expect(byTestId("pr-comment-dialog-title").textContent).toBe("Comment");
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
    expect(byTestId("pr-comment-dialog-hint").textContent).toBe("Write a comment");
    fireEvent.change(input(), { target: { value: "   " } });
    expect(confirm().disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "Looks good" } });
    expect(byTestId("pr-comment-dialog-hint").textContent).toBe("⌘⏎ submit · esc cancel");
    // No Pick another on one opened for a pull request it named.
    expect(queryTestId("pr-comment-dialog-pick")).toBeNull();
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
    expect(useCommentDialogStore.getState().drafts).toEqual({});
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
    host();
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
  it("the caller's text fills an empty box; its run carries the ask, and the daemon answers with its result", async () => {
    await asked({ body: "From the page" });
    expect(input().value).toBe("From the page");
    fireEvent.click(confirm());
    await settle();
    expect(comments()).toEqual([[{ repo: SLUG, number: "139", body: "From the page", dialog: "d1", window: "w1" }, true]]);
    expect(answers()).toEqual([]);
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

describe("the palette's Comment on #139 (presentComment) and Pick another", () => {
  it("opens the dialog for the pull request in front, with Pick another, which goes back to the pick of any pull request; the draft stays", async () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    useThreadsStore.setState({ byId: {}, order: [] });
    expect(presentComment()).toBe(false);
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-pr", "pullrequest", "", { params: { slug: SLUG, number: "139" } })]), "p-1")]));
    host();
    act(() => {
      expect(presentComment()).toBe(true);
    });
    await settle();
    expect(useCommentDialogStore.getState().open).toMatchObject({ pr: { slug: SLUG, number: 139 }, repick: true });
    fireEvent.change(input(), { target: { value: "Half a thought" } });
    fireEvent.click(byTestId("pr-comment-dialog-pick"));
    await settle();
    expect(dialog()).toBeNull();
    const pick = useGotoPickStore.getState().pick;
    expect(pick).toMatchObject({ kind: "pull request", purpose: "Comment on a pull request" });
    // Merged and closed ones too, when the list has them.
    expect(pick?.openOnly).toBeUndefined();
    expect(draftOf(139)).toBe("Half a thought");
    act(() => {
      useUiStore.getState().closePalette();
    });
    resetLayout();
  });
});
