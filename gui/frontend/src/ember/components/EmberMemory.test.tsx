import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import { memorySources, readMemories, sourceText, type EmberMemoryEntry } from "@/ember/lib/emberMemory";
import { forgetEmberNotes } from "@/ember/stores/emberNotes";
import { More } from "@/ember/test/emberMore";
import { pickFromMore } from "@/ember/test/emberMorePick";

const command = vi.hoisted(() => vi.fn());
const items = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult: command }));
vi.mock("@/stores/thread", async (orig) => ({ ...(await orig<typeof import("@/stores/thread")>()), getThreadItems: items }));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), threadContext: (activeThreadId: string) => ({ activeView: "thread", activeThreadId }) }));
const options = { ctx: { activeView: "thread", activeThreadId: "ember" }, quiet: true };

const user = (id: string, text: string, over: Partial<Extract<ThreadItemView, { kind: "user" }>> = {}): ThreadItemView => ({
  id, ordinal: 1, text, kind: "user", parentToolUseId: "", streaming: false, attachments: [], composerText: "", createdAtMs: 0, updatedAtMs: 0, ...over,
});
const message = "Leave internal fixes out of the release notes.";
const fact: EmberMemoryEntry = { id: "m1", kind: "personal", text: "Use short summaries.", source: "Added manually", date: "2026-10-12" };
const list = (...items: EmberMemoryEntry[]) => ({ resultJson: JSON.stringify({ items }) });
const click = (name: string) => { fireEvent.click(screen.getByRole("button", { name })); };
function open() {
  render(<More threadId="ember" />);
  expect(command).not.toHaveBeenCalled();
  pickFromMore("Memory");
}

beforeEach(() => {
  command.mockReset().mockResolvedValue(list(fact));
  items.mockReturnValue([user("u1", message)]);
});
afterEach(() => {
  cleanup();
  forgetEmberNotes();
});

describe("Ember memory", () => {
  it("only offers messages the user actually sent, keeping just a reference as provenance", () => {
    const sources = memorySources([
      user("wake", "An internal timer", { wake: { title: "Timer", json: "{}" } }),
      user("skip", "A queued message", { delivery: "queued" }),
      user("skip2", "An unsent message", { delivery: "unsent" }),
      user("sent", message),
    ]);
    expect(Array.from(sources)).toEqual([["Ember chat · sent", message]]);
    expect(sourceText("Ember chat · sent", new Map())).toBe("Message unavailable in this chat");
    expect(readMemories('{"items":[{"kind":"secret"}]}')).toBeNull();
    expect(readMemories("broken")).toBeNull();
  });

  it("saves a corrected project decision linked to a real chat message and shows its source", async () => {
    const entry = { id: "m2", kind: "project", project: "Foundry", text: "Omit internal fixes.", source: "Ember chat · u1" } as const;
    command.mockResolvedValueOnce(list()).mockResolvedValueOnce({}).mockResolvedValueOnce(list(entry));
    open();
    await screen.findByText("What should carry over?");
    click("New memory");
    click("Project");
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "Foundry" } });
    click("Use a message from this chat");
    click(message);
    const field = screen.getByLabelText("What should Ember remember?");
    expect((field as HTMLTextAreaElement).value).toBe(message);
    fireEvent.change(field, { target: { value: entry.text } });
    click("Remember");
    const saved = await screen.findByTestId("ember-memory-entry");
    expect(within(saved).getByText(entry.text)).toBeTruthy();
    expect(command).toHaveBeenCalledWith("ember.memory.add", { kind: "project", project: "Foundry", text: entry.text, source: entry.source }, options);
    click("Source");
    expect(screen.getByText(message).tagName).toBe("BLOCKQUOTE");
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  });

  it("retains an edit when saving fails and reloads the list after a successful edit", async () => {
    command.mockResolvedValueOnce(list(fact)).mockResolvedValueOnce(null).mockResolvedValueOnce({}).mockResolvedValueOnce(list({ ...fact, text: "Shorter." }));
    open();
    await screen.findByText(fact.text);
    click("Edit");
    fireEvent.change(screen.getByLabelText("What should Ember remember?"), { target: { value: "Shorter." } });
    click("Save changes");
    await waitFor(() => { expect(screen.getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(false); });
    click("Save changes");
    await screen.findByText("Memory updated");
    expect(command).toHaveBeenCalledWith("ember.memory.edit", { id: "m1", kind: "personal", text: "Shorter." }, options);
    await screen.findByText("Shorter.");
  });

  it("only copies a personal preference to shared memory after explicit confirmation", async () => {
    open();
    await screen.findByText(fact.text);
    click("Share");
    click("Cancel");
    expect(command).toHaveBeenCalledTimes(1);
    click("Share");
    click("Copy to all threads");
    await screen.findByText("Copied to all threads");
    expect(command).toHaveBeenCalledWith("memory.add", { text: fact.text }, options);
  });

  it("undo restores the actual forgotten text and its project, including changes in another window", async () => {
    const latest = { ...fact, kind: "working", project: "Foundry", text: "Review it tomorrow." } as const;
    command.mockResolvedValueOnce(list(fact)).mockResolvedValueOnce({ resultJson: JSON.stringify(latest) }).mockResolvedValueOnce(list())
      .mockResolvedValueOnce({}).mockResolvedValueOnce(list(latest));
    open();
    await screen.findByText(fact.text);
    click("Forget");
    await screen.findByText("What should carry over?");
    expect(command).toHaveBeenCalledWith("ember.memory.remove", { id: fact.id }, options);
    click("Undo");
    const row = await screen.findByTestId("ember-memory-entry");
    expect(within(row).getByText(latest.text)).toBeTruthy();
    expect(command).toHaveBeenCalledWith("ember.memory.add", { text: latest.text, kind: latest.kind, project: latest.project, source: latest.source }, options);
  });

  it("lets the user trim a long prompt to the daemon's byte limit before saving", async () => {
    open();
    await screen.findByText(fact.text);
    click("New memory");
    const field = screen.getByLabelText("What should Ember remember?");
    fireEvent.change(field, { target: { value: "ü".repeat(2001) } });
    expect(screen.getByRole("alert").textContent).toContain("4,000 bytes");
    expect(screen.getByRole("button", { name: "Remember" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(field, { target: { value: "ü".repeat(2000) } });
    expect(screen.getByRole("button", { name: "Remember" }).hasAttribute("disabled")).toBe(false);
  });

  it("distinguishes failure from an empty list and retries", async () => {
    command.mockResolvedValueOnce(null);
    open();
    await screen.findByText("Couldn’t load memories.");
    click("Retry");
    await screen.findByText(fact.text);
  });

  const field = () => screen.getByLabelText<HTMLTextAreaElement>("What should Ember remember?");
  const type = (value: string) => { fireEvent.change(field(), { target: { value } }); };
  const escape = () => { fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }); };

  it.each([["New memory", "Remember"], ["Edit", "Save changes"]])("%s: what was typed is there after Escape, and after leaving the chat", async (start, submit) => {
    open();
    await screen.findByText(fact.text);
    click(start);
    type("Half a thought");
    escape();
    expect(screen.queryByRole("dialog")).toBeNull();
    pickFromMore("Memory");
    expect(field().value).toBe("Half a thought");
    cleanup();
    render(<More threadId="ember" />);
    pickFromMore("Memory");
    expect(field().value).toBe("Half a thought");
    click(submit);
    await screen.findByText(fact.text);
    escape();
    pickFromMore("Memory");
    await screen.findByText(fact.text);
    expect(screen.queryByLabelText("What should Ember remember?")).toBeNull();
  });

  it.each(["Cancel", "Back to memories"])("%s drops what was typed, and an untouched editor is not kept", async (leave) => {
    open();
    await screen.findByText(fact.text);
    click("New memory");
    type("Never mind");
    click(leave);
    await screen.findByText(fact.text);
    click("New memory");
    expect(field().value).toBe("");
    escape();
    pickFromMore("Memory");
    await screen.findByText(fact.text);
  });

  it("a message remembered meanwhile opens its own editor and leaves the unfinished memory", async () => {
    const prompt: EmberMemoryEntry = { id: "", kind: "personal", text: message, source: "Ember chat · u1" };
    const clear = vi.fn();
    open();
    await screen.findByText(fact.text);
    click("New memory");
    type("Half a thought");
    escape();
    cleanup();
    render(<More threadId="ember" remember={prompt} clear={clear} />);
    expect(field().value).toBe(message);
    click("Cancel");
    await screen.findByText(fact.text);
    click("New memory");
    expect(field().value).toBe("Half a thought");
  });
});
