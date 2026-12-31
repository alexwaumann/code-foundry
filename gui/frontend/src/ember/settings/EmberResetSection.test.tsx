import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmberResetResult, EmberResetReview } from "@/ember/api/emberReset";
import { EmberResetSection } from "./EmberResetSection";

const api = vi.hoisted(() => ({
  reviewEmberReset: vi.fn<() => Promise<EmberResetReview>>(),
  resetEmber: vi.fn<(review: EmberResetReview, confirmation: string) => Promise<EmberResetResult>>(),
}));
const navigation = vi.hoisted(() => ({ openEmber: vi.fn(), openEmberBoard: vi.fn(), openThread: vi.fn(), closeSettings: vi.fn() }));
vi.mock("@/ember/api/emberReset", () => api);
vi.mock("@/ember/stores/emberPanel", () => navigation);
vi.mock("@/stores/openThread", () => navigation);
vi.mock("@/stores/views", () => ({ ...navigation, useViewsStore: { getState: () => ({ settingsOpen: true }) } }));

const review: EmberResetReview = {
  token: "review-token", threadId: "old", enabled: true, memories: 18, requests: 12, tasks: 24,
  followUps: 6, questions: 1, timers: 0, proposals: 3, messages: 39, earlierChats: 2, blockers: [],
};
const result: EmberResetResult = { threadId: "fresh", enabled: true, resetId: "reset-id" };
const blocker = { title: "Check the release build", detail: "Code Foundry · Running tests", threadId: "worker" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function open() {
  render(<EmberResetSection section={{ id: "reset", title: "Reset Ember", description: "Erase private data." }} />);
  expect(api.reviewEmberReset).not.toHaveBeenCalled();
  click("Review reset…");
}

const input = () => screen.getByRole<HTMLInputElement>("textbox", { name: /Type RESET to confirm/ });
const confirm = () => screen.getByRole<HTMLButtonElement>("button", { name: "Reset Ember" });
const type = (value: string) => { fireEvent.change(input(), { target: { value } }); };

async function submit() {
  await screen.findByRole("dialog", { name: "Reset Ember?" });
  type("RESET");
  fireEvent.click(confirm());
}

beforeEach(() => {
  api.reviewEmberReset.mockResolvedValue(review);
  api.resetEmber.mockResolvedValue(result);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("Reset Ember", () => {
  it("reviews the actual counts, what survives and the permanent loss before accepting only the exact phrase", async () => {
    open();
    const dialog = await screen.findByRole("dialog", { name: "Reset Ember?" });
    for (const text of [
      "18 memories", "12 requests", "24 tasks", "6 scheduled follow-ups", "1 open question", "3 proposals", "0 timers",
      "39 messages in your chat with Ember", "2 earlier chats that previous resets kept", "No copy is kept",
      "other threads, files, shared memory, settings and custom persona",
      "This can’t be undone.",
    ]) expect(dialog.textContent).toContain(text);
    expect(document.activeElement).toBe(input());
    expect(screen.getByRole("textbox", { description: /18 memories.*39 messages in your chat.*custom persona/ })).toBe(input());
    for (const value of ["", "Reset", "reset", "RESE", "RESET ", " RESET", "RESET!", "RESET", "RESETS"]) {
      type(value);
      expect(confirm().disabled).toBe(value !== "RESET");
    }
    fireEvent.click(confirm());
    expect(api.resetEmber).not.toHaveBeenCalled();
  });

  it("names the chats that earlier resets kept, also with no chat now, since the reset deletes them", async () => {
    api.reviewEmberReset.mockResolvedValueOnce({ ...review, messages: 0, earlierChats: 1 });
    open();
    const dialog = await screen.findByRole("dialog", { name: "Reset Ember?" });
    expect(dialog.textContent).toContain("1 earlier chat with EmberKept by previous resets.");
    expect(dialog.textContent).not.toContain("in your chat with Ember");
  });

  it.each(["Cancel", "Close confirmation", "Escape"])("discards a typed confirmation on %s and restores focus without changing anything", async (how) => {
    open();
    await screen.findByRole("textbox");
    type("RESET");
    if (how === "Escape") fireEvent.keyDown(input(), { key: "Escape" });
    else click(how);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole("button", { name: "Review reset…" })); });
    click("Review reset…");
    await screen.findByRole("textbox");
    expect(api.reviewEmberReset).toHaveBeenCalledTimes(2);
    expect(input().value).toBe("");
    expect(confirm().disabled).toBe(true);
    expect(api.resetEmber).not.toHaveBeenCalled();
    expect(navigation.closeSettings).not.toHaveBeenCalled();
  });

  it("ignores an earlier review that finishes after cancel and reopen", async () => {
    const stale = deferred<EmberResetReview>();
    api.reviewEmberReset.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ ...review, blockers: [blocker] });
    open();
    expect(screen.getByRole("status").textContent).toContain("Reviewing reset");
    click("Cancel");
    click("Review reset…");
    await screen.findByText(blocker.title);
    await act(async () => { stale.resolve(review); await stale.promise; });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(blocker.title)).toBeTruthy();
  });

  it.each([
    ["worker", "View task"],
    ["", "View board"],
    ["old", "View board"],
  ])("shows active work with no path to reset and navigates via %s", async (threadId, button) => {
    api.reviewEmberReset.mockResolvedValueOnce({ ...review, blockers: [{ ...blocker, threadId }] });
    open();
    const dialog = await screen.findByRole("dialog", { name: "Ember is still working" });
    expect(dialog.textContent).toContain(blocker.title);
    expect(dialog.textContent).toContain(blocker.detail);
    expect(dialog.textContent).toContain("Nothing has been deleted");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset Ember" })).toBeNull();
    click(button);
    expect(navigation.closeSettings).toHaveBeenCalledOnce();
    if (button === "View task") {
      expect(navigation.openThread).toHaveBeenCalledWith("worker");
      expect(navigation.openEmber).not.toHaveBeenCalled();
    } else {
      expect(navigation.openEmber).toHaveBeenCalledWith("old");
      expect(navigation.openEmberBoard).toHaveBeenCalledOnce();
      expect(navigation.openThread).not.toHaveBeenCalled();
    }
    expect(api.resetEmber).not.toHaveBeenCalled();
  });

  it("lists each blocker and can open a specific worker even while Ember is off", async () => {
    api.reviewEmberReset.mockResolvedValueOnce({ ...review, enabled: false, blockers: [blocker, { ...blocker, title: "Update docs", threadId: "docs" }] });
    open();
    await screen.findByText(blocker.title);
    expect(screen.queryByRole("button", { name: "View board" })).toBeNull();
    click("View task Update docs");
    expect(navigation.openThread).toHaveBeenCalledWith("docs");
    expect(navigation.openEmber).not.toHaveBeenCalled();
    expect(api.resetEmber).not.toHaveBeenCalled();
  });

  it("starts once with the exact review, sleeps until the daemon finishes and wakes before opening the fresh chat", async () => {
    const pending = deferred<EmberResetResult>();
    api.resetEmber.mockReturnValueOnce(pending.promise);
    open();
    await screen.findByRole("textbox");
    vi.useFakeTimers();
    type("RESET");
    fireEvent.click(confirm());
    expect(api.resetEmber).toHaveBeenCalledExactlyOnceWith(review, "RESET");
    expect(api.resetEmber.mock.calls[0]?.[0]).toBe(review);
    expect(screen.getByTestId("ember-flame").hasAttribute("data-asleep")).toBe(false);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByRole("status").textContent).toContain("Resetting Ember…");
    expect(screen.getByTestId("ember-flame").hasAttribute("data-asleep")).toBe(true);
    expect(screen.queryByRole("button")).toBeNull();
    await act(async () => { pending.resolve(result); await pending.promise; });
    expect(screen.getByRole("dialog", { name: "Ember has been reset" }).textContent).toContain("Ember will start fresh.");
    // Ember peeks out again, from nothing.
    expect(screen.getByTestId("ember-flame").querySelector('[data-part="sprite"]')?.getAttribute("opacity")).toBe("0");
    click("Open Ember");
    expect(navigation.closeSettings).toHaveBeenCalledOnce();
    expect(navigation.openEmber).toHaveBeenCalledWith("fresh");
  });

  it("plays all of Ember's motion with Reduce Motion on, and Done stays in Settings", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    open();
    await screen.findByRole("textbox");
    vi.useFakeTimers();
    type("RESET");
    fireEvent.click(confirm());
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(screen.getByTestId("ember-flame").dataset.asleep).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    const flame = screen.getByTestId("ember-flame");
    expect(flame.dataset.still).toBeUndefined();
    const fire = () => flame.querySelector('[data-part="fire"]')?.getAttribute("d");
    const before = fire();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(fire()).not.toBe(before);
    click("Done");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(navigation.closeSettings).not.toHaveBeenCalled();
    expect(navigation.openEmber).not.toHaveBeenCalled();
  });

  it("lets the flame finish falling asleep even when the daemon replies immediately", async () => {
    open();
    await screen.findByRole("textbox");
    vi.useFakeTimers();
    type("RESET");
    fireEvent.click(confirm());
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(screen.getByTestId("ember-flame").dataset.asleep).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(screen.getByText("Ember has been reset")).toBeTruthy();
  });

  it("resets while off without naming an empty chat, opening Ember or waking the flame", async () => {
    const off = { ...review, enabled: false, messages: 0, earlierChats: 0, threadId: "" };
    api.reviewEmberReset.mockResolvedValueOnce(off);
    api.resetEmber.mockResolvedValueOnce({ ...result, enabled: false, threadId: "" });
    open();
    await screen.findByText(/Ember will stay off/);
    expect(screen.queryByText(/your chat with Ember|earlier chat/)).toBeNull();
    await submit();
    expect(api.resetEmber).toHaveBeenCalledExactlyOnceWith(off, "RESET");
    const dialog = await screen.findByRole("dialog", { name: "Ember has been reset" });
    expect(dialog.textContent).toContain("Ember is still off.");
    expect(screen.getByTestId("ember-flame").dataset.asleep).toBe("true");
    expect(screen.queryByRole("button", { name: "Open Ember" })).toBeNull();
    click("Done");
    expect(navigation.openEmber).not.toHaveBeenCalled();
  });

  it("lets the user review again after a failed read and shows new blockers", async () => {
    api.reviewEmberReset.mockRejectedValueOnce(new Error("Daemon unavailable")).mockResolvedValueOnce({ ...review, blockers: [blocker] });
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("Daemon unavailable");
    click("Review again");
    await screen.findByText(blocker.title);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(api.resetEmber).not.toHaveBeenCalled();
  });

  it("discards both the token and phrase after a failed reset and requires another deliberate confirmation", async () => {
    const latest = { ...review, token: "different", memories: 1 };
    api.resetEmber.mockRejectedValueOnce(new Error("Ember’s data changed."));
    api.reviewEmberReset.mockResolvedValueOnce(review).mockResolvedValueOnce(latest);
    open();
    await submit();
    expect((await screen.findByRole("alert")).textContent).toContain("Ember’s data changed.");
    expect(screen.queryByRole("textbox")).toBeNull();
    click("Review again");
    const dialog = await screen.findByRole("dialog", { name: "Reset Ember?" });
    expect(dialog.textContent).toContain("1 memory");
    expect(input().value).toBe("");
    expect(confirm().disabled).toBe(true);
    expect(api.resetEmber).toHaveBeenCalledOnce();
    await submit();
    expect(screen.getByRole("status").textContent).toContain("Resetting Ember…");
    expect(api.resetEmber.mock.calls[1]?.[0]).toBe(latest);
  });
});
