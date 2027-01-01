import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Notice, NoticeId } from "@/lib/notify";

const notify = vi.hoisted(() => vi.fn<(n: Notice) => NoticeId>());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));
// This window's events stream, which a caller's ask names.
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/gh", async (orig) => ({ ...(await orig<typeof import("@/api/gh")>()), ...(await import("@/test/prWorld")).prGhFakes }));

const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { openedDialogs } = await import("@/lib/openDialog");
const { openRequestReviewDialog, presentAskedRequestReview, presentRequestReview, RequestReview } = await import("./openRequestReview");
const { daemon, invocationsOf, resetDaemon } = await import("@/test/daemonFakes");
const { PR_COMMANDS, seedPrWorld, SLUG } = await import("@/test/prWorld");
const { useReviewerRecentsStore } = await import("@/stores/reviewerRecents");
const { pullRequestDetailResource } = await import("@/stores/gh");
const { resetLayout } = await import("@/stores/layout");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");
const { CONFIRM_ARM_MS } = await import("@/lib/useArmed");
const { layoutOf, pane, seedLayout, space, tab } = await import("@/test/shellLayout");

/**
 * The app's Request a Review dialog (RequestReview, ./openRequestReview.ts) over the mock's pull requests
 * (src/test/prWorld.ts): #145 open, with kim, ana and acme/core asked already; #138 merged. Which
 * people the list offers for what is typed is lib/pr/reviewerPick.test.ts; this checks the
 * dialog: the search's pace, the keys, the requests one after the other, and a caller's answer.
 */

let world = seedPrWorld();

const byTestId = (id: string) => screen.getByTestId(id);
const dialog = () => screen.queryByTestId("request-review-dialog");
const input = () => screen.getByTestId<HTMLInputElement>("request-review-input");
const confirm = () => screen.getByTestId<HTMLButtonElement>("request-review-dialog-confirm");
const groups = () => screen.queryAllByTestId("request-review-group").map((g) => g.textContent);
const rows = () => screen.queryAllByTestId("request-review-row").map((r) => [r.dataset.key, r.getAttribute("aria-selected"), r.getAttribute("aria-disabled")]);
const highlighted = () => screen.queryAllByTestId("request-review-row").find((r) => r.dataset.highlighted)?.dataset.key;
const rowOf = (key: string) => {
  const row = screen.queryAllByTestId("request-review-row").find((r) => r.dataset.key === key);
  if (!row) throw new Error(`no row ${key}`);
  return row;
};
const picked = () => screen.queryAllByTestId("request-review-row").filter((r) => r.getAttribute("aria-selected") === "true").map((r) => r.dataset.key);
const requests = () => invocationsOf("pr.request-review").map((i) => i.args);
const answers = () => invocationsOf("dialog.answered").map((i) => i.args);
const notified = () => notify.mock.calls.map(([n]) => [n.level, n.title, n.description]);

/** Lets the daemon's answers and the detail's reads land. */
async function settle(n = 3): Promise<void> {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The dialog for #number, read. */
async function open(number: number): Promise<void> {
  act(() => {
    openRequestReviewDialog({ slug: SLUG, number });
  });
  await settle();
}

/** Types q and lets GitHub's answer for it land. */
async function search(q: string): Promise<void> {
  fireEvent.change(input(), { target: { value: q } });
  await wait(250);
  await settle();
}

const enter = (meta = false) => fireEvent.keyDown(input(), { key: "Enter", ...(meta && { metaKey: true }) });

beforeEach(() => {
  // jsdom lays nothing out: the highlight's scroll into view is a browser's.
  Element.prototype.scrollIntoView = () => undefined;
  vi.useFakeTimers();
  resetDaemon();
  world = seedPrWorld();
  daemon.commands = PR_COMMANDS;
  notify.mockClear();
  pullRequestDetailResource.store.setState({ entries: {} });
  useReviewerRecentsStore.setState({ bySlug: {} });
  render(<AppDialogOutlet />);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the Request a Review dialog", () => {
  it("#145: Request a review over owner/repo #N and its title; the field has the keyboard; those asked already are listed, quiet, and cannot be picked", async () => {
    await open(145);
    expect(byTestId("request-review-dialog-title").textContent).toBe("Request a review");
    expect(byTestId("request-review-dialog-repo").textContent).toBe(`${SLUG} #145`);
    expect(byTestId("request-review-dialog-pr-title").textContent).not.toBe("");
    expect(document.activeElement).toBe(input());
    expect(groups()).toEqual(["Suggested"]);
    expect(rows()).toEqual([
      ["user:teammate-kim", "false", "true"],
      ["team:acme/core", "false", "true"],
      ["user:teammate-ana", "false", "true"],
    ]);
    enter();
    expect(rows().every(([, picked]) => picked === "false")).toBe(true);
    expect(confirm().textContent).toBe("Request reviews");
    expect(confirm().disabled).toBe(true);
    // No key hints in a dialog.
    expect(byTestId("request-review-dialog").textContent).not.toContain("⌘");
  });

  it("asks GitHub once per word: 250 ms after the last key, and not below two characters", async () => {
    await open(145);
    expect(world.reads.candidates).toEqual([""]);
    fireEvent.change(input(), { target: { value: "e" } });
    await wait(300);
    fireEvent.change(input(), { target: { value: "el" } });
    await wait(100);
    fireEvent.change(input(), { target: { value: "ellis" } });
    await wait(249);
    expect(world.reads.candidates).toEqual([""]);
    await wait(1);
    await settle();
    expect(world.reads.candidates).toEqual(["", "ellis"]);
    expect(groups()).toEqual(["Matches “ellis”"]);
  });

  it("Enter picks the highlighted person (or takes them off) and moves on; ⌘Enter asks each picked, one after the other, closes, and says who", async () => {
    await open(145);
    await search("ellis");
    expect(highlighted()).toBe("user:ada-ellis");
    enter();
    expect(groups()).toEqual(["Picked", "Matches “ellis”"]);
    expect(highlighted()).toBe("user:ben-ellis");
    enter();
    expect(confirm().textContent).toBe("Request 2 reviews");
    // Up to ben in Picked: Enter takes him off, and the highlight stays in Picked.
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    expect(highlighted()).toBe("user:ben-ellis");
    enter();
    expect(confirm().textContent).toBe("Request 1 review");
    expect(highlighted()).toBe("user:ada-ellis");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(highlighted()).toBe("user:ben-ellis");
    enter();
    expect(confirm().textContent).toBe("Request 2 reviews");
    expect(picked()).toEqual(["user:ada-ellis", "user:ben-ellis"]);
    // Plain Enter only picks.
    await settle();
    expect(requests()).toEqual([]);
    enter(true);
    await settle(6);
    expect(requests()).toEqual([
      { repo: SLUG, number: "145", login: "ada-ellis", kind: "user" },
      { repo: SLUG, number: "145", login: "ben-ellis", kind: "user" },
    ]);
    expect(dialog()).toBeNull();
    expect(notified()).toEqual([["success", "Requested reviews", "From ada-ellis and ben-ellis on #145"]]);
    expect(useReviewerRecentsStore.getState().bySlug[SLUG.toLowerCase()]?.map((r) => r.login)).toEqual(["ben-ellis", "ada-ellis"]);
  });

  it("a refusal stays in the dialog with those it was about still picked; those asked go off the picked", async () => {
    await open(145);
    await search("olga");
    enter();
    await search("ada-ell");
    enter();
    fireEvent.click(confirm());
    await settle(6);
    expect(requests().map((a) => a.login)).toEqual(["outside-olga", "ada-ellis"]);
    expect(dialog()).not.toBeNull();
    expect(byTestId("request-review-dialog-error").textContent).toContain("outside-olga");
    expect(picked()).toEqual(["user:outside-olga"]);
    expect(notified()).toEqual([]);
  });

  it("#138 merged: says why nobody can be asked, and takes nothing", async () => {
    await open(138);
    expect(byTestId("request-review-dialog-reason").textContent).toBe("It is merged: only an open pull request takes review requests.");
    expect(input().disabled).toBe(true);
    expect(confirm().disabled).toBe(true);
  });
});

describe("a caller's ask (pr.request-review with ask)", () => {
  const asked = async (params: Record<string, string>) => {
    act(() => {
      presentAskedRequestReview({ repo: SLUG, number: "145", ...params, id: "d1", window: "w1" });
    });
    await settle();
  };

  it("opens with the caller's login picked; guarded, then asks, and the caller hears who was asked", async () => {
    await asked({ login: "teammate-lee", kind: "user" });
    expect(groups()[0]).toBe("Picked");
    expect(confirm().textContent).toBe("Request 1 review");
    // A press in its first moment, which the caller could time, sends nothing.
    fireEvent.click(confirm());
    await settle();
    expect(requests()).toEqual([]);
    await wait(CONFIRM_ARM_MS);
    fireEvent.click(confirm());
    await settle(6);
    expect(requests()).toEqual([{ repo: SLUG, number: "145", login: "teammate-lee", kind: "user" }]);
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "done", value: "teammate-lee" }]);
  });

  it("closed without asking anybody, the caller hears declined", async () => {
    await asked({});
    fireEvent.click(byTestId("request-review-dialog-cancel"));
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  it("refused for everyone and closed: the caller hears the refusal it showed", async () => {
    await asked({ login: "outside-olga", kind: "user" });
    await wait(CONFIRM_ARM_MS);
    fireEvent.click(confirm());
    await settle(6);
    const refusal = byTestId("request-review-dialog-error").textContent;
    expect(answers()).toEqual([]);
    fireEvent.keyDown(input(), { key: "Escape" });
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "refused", value: refusal }]);
  });

  it("refused, then who it asks changed: the refusal goes, and a close is the user's no", async () => {
    await asked({ login: "outside-olga", kind: "user" });
    await wait(CONFIRM_ARM_MS);
    fireEvent.click(confirm());
    await settle(6);
    expect(screen.queryByTestId("request-review-dialog-error")).not.toBeNull();
    await search("ada-ell");
    enter();
    expect(screen.queryByTestId("request-review-dialog-error")).toBeNull();
    fireEvent.keyDown(input(), { key: "Escape" });
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "declined" }]);
  });

  it("some asked and one refused, then closed: the caller hears who was asked", async () => {
    await asked({ login: "outside-olga", kind: "user" });
    await search("ada-ell");
    // A click: a key pressed and not let go (fireEvent sends no keyup) keeps a guarded dialog from arming.
    fireEvent.click(rowOf("user:ada-ellis"));
    await wait(CONFIRM_ARM_MS);
    fireEvent.click(confirm());
    await settle(6);
    expect(requests().map((a) => a.login)).toEqual(["outside-olga", "ada-ellis"]);
    expect(byTestId("request-review-dialog-error").textContent).toContain("outside-olga");
    fireEvent.click(byTestId("request-review-dialog-cancel"));
    await settle();
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "done", value: "ada-ellis" }]);
  });

  it("closed while it asks: the requests go on, and their end answers the caller; a refusal nothing shows is toasted", async () => {
    await asked({ login: "outside-olga", kind: "user" });
    await search("ada-ell");
    // A click: a key pressed and not let go (fireEvent sends no keyup) keeps a guarded dialog from arming.
    fireEvent.click(rowOf("user:ada-ellis"));
    await wait(CONFIRM_ARM_MS);
    const release = world.hold("pr.request-review");
    fireEvent.click(confirm());
    await settle();
    fireEvent.click(byTestId("request-review-dialog-cancel"));
    await settle();
    expect(dialog()).toBeNull();
    expect(answers()).toEqual([]);
    release();
    await settle(6);
    expect(requests().map((a) => a.login)).toEqual(["outside-olga", "ada-ellis"]);
    expect(notified()).toEqual([["error", "Could not request a review", expect.stringContaining("outside-olga")]]);
    expect(answers()).toEqual([{ dialog: "d1", window: "w1", answer: "done", value: "ada-ellis" }]);
  });
});

describe("the palette's Request a Review on #145 (presentRequestReview)", () => {
  it("opens the dialog for the pull request in front; with none, the palette asks for the arguments", async () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    useThreadsStore.setState({ byId: {}, order: [] });
    expect(presentRequestReview()).toBe(false);
    await seedLayout(layoutOf([space(pane("p-1", [tab("t-pr", "pullrequest", "", { params: { slug: SLUG, number: "145" } })]), "p-1")]));
    act(() => {
      expect(presentRequestReview()).toBe(true);
    });
    await settle();
    const request = openedDialogs.getState().find((e) => e.open && e.definition === (RequestReview as unknown));
    expect(request?.props).toMatchObject({ pr: { slug: SLUG, number: 145 } });
    expect(dialog()).not.toBeNull();
    resetLayout();
  });
});
