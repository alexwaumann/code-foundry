import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listEmberArchives, readEmberArchive, type EmberArchivePage } from "@/ember/api/emberReset";
import { threadDraftKey } from "@/lib/threadDraft";
import { clearDraft, getDraft, updateDraft } from "@/stores/compose";
import { useEmberStore } from "@/ember/stores/ember";
import { EMBER_THREAD as threadId, EmberWorld } from "@/ember/test/emberBoard";
import { EmberArchiveLink } from "./EmberArchive";
import { More } from "@/ember/test/emberMore";
import { pickFromMore } from "@/ember/test/emberMorePick";

vi.mock("@/ember/api/emberReset", () => ({ listEmberArchives: vi.fn(), readEmberArchive: vi.fn() }));
const command = vi.hoisted(() => vi.fn());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult: command }));

const latest = { id: "latest", atMs: 20_000, messages: 51 };
const older = { id: "older", atMs: 1, messages: 1 };
const text = '[Read](https://example.org) [Launch](cf-task://t-12345678) <a href="file:///test">Open</a> <img src="x" /> <script>run()</script>';
const message = (text: string) => ({ user: true, atMs: 1000, text });
const draft = threadDraftKey(threadId);
const click = (name: string) => { fireEvent.click(screen.getByRole("button", { name })); };

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  useEmberStore.setState({ board: { ...new EmberWorld().board(), resetId: latest.id } });
  vi.mocked(listEmberArchives).mockResolvedValue([latest, older]);
  vi.mocked(readEmberArchive).mockImplementation((id, after) => Promise.resolve({
    messages: id === older.id ? [message("From the first chat")] : after ? [message("Last message")] :
      [message(text), { ...message("Ember’s response"), user: false }, ...Array.from({ length: 48 }, () => message("More"))],
    next: id === latest.id && !after ? "50.latest" : null,
  }));
});

afterEach(() => {
  cleanup();
  clearDraft(draft);
  useEmberStore.setState(useEmberStore.getInitialState());
  vi.resetAllMocks();
});

describe("previous Ember chats", () => {
  it("reads only on demand, renders literal text, and navigates both ways without affecting the composer", async () => {
    updateDraft(draft, { text: "Fresh draft" });
    render(<EmberArchiveLink resetId={latest.id} welcome />);
    const view = await screen.findByRole("button", { name: "View previous chat" });
    expect(readEmberArchive).not.toHaveBeenCalled();
    fireEvent.click(view);
    const dialog = screen.getByRole("dialog", { name: "Previous Ember chat" });
    expect(dialog.textContent).toContain("Read only · Excluded from Ember’s memory");
    const list = await within(dialog).findByRole("list", { name: "Archived messages" });
    expect(list.textContent).toContain(text);
    expect(list.querySelector("button,a,img,script,iframe")).toBeNull();
    expect(list.children[0]?.textContent).toContain("You");
    expect(list.children[1]?.textContent).toContain("Ember");
    expect(list.children).toHaveLength(50);
    expect(readEmberArchive).toHaveBeenCalledExactlyOnceWith(latest.id, "");
    click("Later messages");
    await screen.findByText("Last message");
    expect(screen.queryByText(text)).toBeNull();
    expect(readEmberArchive).toHaveBeenLastCalledWith(latest.id, "50.latest");
    expect(within(dialog).getByRole("status").textContent).toBe("51–51 of 51");
    click("Earlier messages");
    await screen.findByText(text);
    expect(readEmberArchive).toHaveBeenLastCalledWith(latest.id, "");
    click("Back to Ember");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(command).not.toHaveBeenCalled();
    expect(getDraft(draft).text).toBe("Fresh draft");
  });

  it("opens older resets from Requests, ignores late replies and returns to the same search", async () => {
    let finish!: (value: EmberArchivePage) => void;
    const pending = new Promise<EmberArchivePage>((resolve) => { finish = resolve; });
    vi.mocked(readEmberArchive).mockReturnValueOnce(pending);
    render(<More threadId={threadId} />);
    pickFromMore("Requests");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "recent" } });
    fireEvent.click(await screen.findByRole("button", { name: "Previous chats" }));
    fireEvent.keyDown(await screen.findByRole("combobox", { name: "Archived chat" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /1 message$/ }));
    await screen.findByText("From the first chat");
    expect(readEmberArchive).toHaveBeenLastCalledWith(older.id, "");
    await act(async () => {
      finish({ messages: [message("Wrong chat")], next: null });
      await pending;
    });
    expect(screen.queryByText("Wrong chat")).toBeNull();
    click("Back to Requests");
    expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("recent");
    expect(command).not.toHaveBeenCalled();
  });

  it("retries a failed read and closes with the archive control", async () => {
    vi.mocked(readEmberArchive).mockRejectedValueOnce(new Error("Unavailable"));
    render(<EmberArchiveLink resetId={latest.id} welcome />);
    fireEvent.click(await screen.findByRole("button", { name: "View previous chat" }));
    await screen.findByRole("alert");
    click("Try again");
    await screen.findByText(text);
    click("Close archive");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps older archives in Requests when the most recent reset had no chat", async () => {
    const index = Promise.resolve([older]);
    vi.mocked(listEmberArchives).mockReturnValue(index);
    const { rerender } = render(<EmberArchiveLink resetId={latest.id} welcome />);
    await act(async () => { await index; });
    expect(screen.getByText("Ember reset.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<EmberArchiveLink resetId={latest.id} />);
    expect(screen.getByRole("button", { name: "Previous chats" })).toBeTruthy();
    expect(readEmberArchive).not.toHaveBeenCalled();
  });
});
