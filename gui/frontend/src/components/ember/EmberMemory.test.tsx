import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import { memorySources, readMemories, sourceText, type EmberMemoryEntry } from "@/lib/emberMemory";
import { EmberMemory } from "./EmberMemory";

const command = vi.hoisted(() => vi.fn());
const items = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", () => ({ runCommandForResult: command }));
vi.mock("@/stores/thread", () => ({ getThreadItems: items }));
vi.mock("@/stores/threadActions", () => ({ threadContext: (activeThreadId: string) => ({ activeView: "thread", activeThreadId }) }));
const options = { ctx: { activeView: "thread", activeThreadId: "ember" }, quiet: true };

const user = (id: string, text: string, over: Partial<Extract<ThreadItemView, { kind: "user" }>> = {}): ThreadItemView => ({
  id, ordinal: 1, text, kind: "user", parentToolUseId: "", streaming: false, attachments: [], composerText: "", createdAtMs: 0, updatedAtMs: 0, ...over,
});
const message = "Leave internal fixes out of the release notes.";
const fact: EmberMemoryEntry = { id: "m1", kind: "personal", text: "Use short summaries.", source: "Added manually", date: "2026-10-12" };
const list = (...entries: EmberMemoryEntry[]) => ({ resultJson: JSON.stringify({ entries }) });
const click = (name: string) => { fireEvent.click(screen.getByRole("button", { name })); };
function open() {
  render(<EmberMemory threadId="ember" className="" />);
  expect(command).not.toHaveBeenCalled();
  click("Memory");
}

beforeEach(() => {
  command.mockReset().mockResolvedValue(list(fact));
  items.mockReturnValue([user("u1", message)]);
});
afterEach(cleanup);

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
    expect(readMemories('{"entries":[{"kind":"secret"}]}')).toBeNull();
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
    expect(command).toHaveBeenCalledWith("ember.memory.forget", { id: fact.id }, options);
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
});
