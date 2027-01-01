import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfirmationView } from "@/api/command";
import type { AskResult, QuestionOptions } from "@/stores/confirm";

// The daemon refuses a destructive command with a ConfirmationRequired detail; runCommand
// shows this dialog and invokes again, confirmed, on a yes.
const invokeCommand = vi.hoisted(() => vi.fn());
class NeedsConfirm extends Error {
  constructor(readonly confirm: ConfirmationView) {
    super(confirm.message);
  }
}
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand,
  confirmationOf: (err: unknown) => (err instanceof NeedsConfirm ? err.confirm : null),
}));
vi.mock("@/lib/notify", () => ({ notify: vi.fn(), notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
const openExternal = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@/api/app", async (orig) => ({ ...(await orig<typeof import("@/api/app")>()), openExternal }));

const { CONFIRM_ARM_MS } = await import("@/lib/useArmed");
const { ConfirmDialog } = await import("./ConfirmDialog");
const { runCommand, runCommandForResult } = await import("@/stores/commands");
const { answerConfirm, ask: askQuestion, requestConfirm, useConfirmStore } = await import("@/stores/confirm");

const ctx = { activeTerminalId: "", activeThreadId: "", activeProjectId: "", activeWorktreePath: "", activeView: "settings", activeWorkspaceId: "" };
const clear = new NeedsConfirm({ command: "memory.remove", title: "Memory: Forget All Preferences", message: "Forget all your preferences?", detail: "New threads start without them. This cannot be undone.", confirmLabel: "Forget all" });
const remove = new NeedsConfirm({ command: "thread.remove", title: "Thread: Remove", message: "Remove thread s-3?" });
const confirmedFlags = () => invokeCommand.mock.calls.map((c) => (c[4] as { confirmed?: boolean } | undefined)?.confirmed ?? false);

beforeEach(() => {
  invokeCommand.mockReset();
  useConfirmStore.setState({ pending: null });
});
afterEach(cleanup);

describe("ConfirmDialog", () => {
  describe("a guarded request", () => {
    const question = { title: "Change Setting", message: "Change it?", confirmLabel: "Change", guarded: true };
    const ok = () => screen.getByTestId<HTMLButtonElement>("confirm-ok");
    /** Whether Change takes a press: it looks the same either way (aria-disabled only). */
    const on = () => ok().getAttribute("aria-disabled") !== "true";
    const wait = (ms: number) => {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    };
    const ask = (req: Parameters<typeof requestConfirm>[0] = question) => {
      let done!: Promise<boolean>;
      act(() => {
        done = requestConfirm(req);
      });
      return done;
    };
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      act(() => {
        answerConfirm(false);
      });
      vi.useRealTimers();
    });

    it("has no button focused and Change off for a moment, then on, looking the same throughout", () => {
      render(<ConfirmDialog />);
      void ask();
      expect(document.activeElement).toBe(screen.getByTestId("confirm-dialog"));
      expect(on()).toBe(false);
      const look = ok().className;
      expect(ok().disabled).toBe(false);
      wait(CONFIRM_ARM_MS - 1);
      expect(on()).toBe(false);
      wait(60);
      expect(on()).toBe(true);
      expect(ok().className).toBe(look);
      expect(document.activeElement).toBe(screen.getByTestId("confirm-dialog"));
    });

    it("⌘Enter while Change is off answers nothing, and once on answers yes", async () => {
      render(<ConfirmDialog />);
      const done = ask();
      const dialog = screen.getByTestId("confirm-dialog");
      const press = () => {
        fireEvent.keyDown(dialog, { key: "Enter", code: "Enter", metaKey: true });
        fireEvent.keyUp(dialog, { key: "Enter", code: "Enter", metaKey: true });
      };
      press();
      expect(useConfirmStore.getState().pending).not.toBeNull();
      wait(CONFIRM_ARM_MS + 60);
      press();
      await expect(done).resolves.toBe(true);
    });

    it("a press on Change while it is off answers nothing", () => {
      render(<ConfirmDialog />);
      const heard = vi.fn();
      void ask().then(heard);
      fireEvent.click(ok());
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });

    it.each([
      ["a key", () => fireEvent.keyDown(window, { code: "Space" }), () => fireEvent.keyUp(window, { code: "Space" })],
      ["a pointer", () => fireEvent.pointerDown(window), () => fireEvent.pointerUp(window)],
      ["a press begun in a page, seen only as it moves", () => fireEvent.pointerMove(window, { buttons: 1 }), () => fireEvent.pointerMove(window, { buttons: 0 })],
    ])("waits for %s held past the wait to be let go, then the wait again", (_name, press, release) => {
      render(<ConfirmDialog />);
      void ask();
      press();
      wait(CONFIRM_ARM_MS * 3);
      expect(on()).toBe(false);
      release();
      wait(CONFIRM_ARM_MS - 1);
      expect(on()).toBe(false);
      wait(1);
      expect(on()).toBe(true);
    });

    it.each([
      ["a key", () => fireEvent.keyDown(window, { code: "Space" }), () => fireEvent.keyUp(window, { code: "Space" })],
      ["a pointer", () => fireEvent.pointerDown(window), () => fireEvent.pointerUp(window)],
    ])("each press of %s starts the wait again", (_name, press, release) => {
      render(<ConfirmDialog />);
      void ask();
      for (let i = 0; i < 5; i++) {
        wait(CONFIRM_ARM_MS - 100);
        press();
        release();
      }
      wait(CONFIRM_ARM_MS - 1);
      expect(on()).toBe(false);
      wait(1);
      expect(on()).toBe(true);
    });

    it("once on, a press elsewhere starts the wait again, and a press on Change does not", () => {
      render(<ConfirmDialog />);
      void ask();
      wait(CONFIRM_ARM_MS);
      fireEvent.pointerDown(ok());
      fireEvent.pointerUp(ok());
      expect(on()).toBe(true);
      fireEvent.pointerDown(screen.getByTestId("confirm-dialog"));
      expect(on()).toBe(false);
    });

    it("once on, a key leaves it on, so Tab can reach Change", () => {
      render(<ConfirmDialog />);
      void ask();
      wait(CONFIRM_ARM_MS);
      fireEvent.keyDown(window, { code: "Tab" });
      fireEvent.keyUp(window, { code: "Tab" });
      expect(on()).toBe(true);
    });

    it("a key that lost its keyup under Command does not keep Change off", () => {
      render(<ConfirmDialog />);
      void ask();
      fireEvent.keyDown(window, { code: "KeyA" });
      fireEvent.keyDown(window, { code: "MetaLeft", key: "Meta" });
      fireEvent.keyUp(window, { code: "MetaLeft", key: "Meta" });
      wait(CONFIRM_ARM_MS + 60);
      expect(on()).toBe(true);
    });

    it("starts over on the next request, whatever was on screen", () => {
      render(<ConfirmDialog />);
      void ask();
      void ask({ ...question, message: "The next one" });
      wait(CONFIRM_ARM_MS + 60);
      expect(on()).toBe(true);
      act(() => {
        answerConfirm(false);
      });
      expect(screen.getByTestId("confirm-dialog").textContent).toContain("The next one");
      expect(on()).toBe(false);
      expect(screen.getByTestId("confirm-dialog").contains(document.activeElement)).toBe(true);
      expect(document.activeElement?.tagName).not.toBe("BUTTON");
    });
  });

  it("the app's own request has Confirm on at once, and no button focused: Enter answers nothing, ⌘Enter yes", async () => {
    render(<ConfirmDialog />);
    let done!: Promise<boolean>;
    act(() => {
      done = requestConfirm({ title: "Remove", message: "Remove it?", confirmLabel: "Remove" });
    });
    const dialog = screen.getByTestId("confirm-dialog");
    expect(screen.getByTestId("confirm-ok").getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(useConfirmStore.getState().pending).not.toBeNull();
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true });
    await expect(done).resolves.toBe(true);
  });

  it("draws no icon, and the main button last, filled, at the right", () => {
    render(<ConfirmDialog />);
    act(() => {
      void requestConfirm({ title: "Remove", message: "Remove it?", confirmLabel: "Remove" });
    });
    const dialog = screen.getByTestId("confirm-dialog");
    expect(dialog.querySelector("svg")).toBeNull();
    expect(dialog.dataset.width).toBe("448");
    const buttons = [...dialog.querySelectorAll("button")];
    expect(buttons.at(-1)).toBe(screen.getByTestId("confirm-ok"));
    expect(buttons.at(-1)?.hasAttribute("data-dialog-main")).toBe(true);
  });

  describe("a question with a destructive button that is not its main one", () => {
    const save: QuestionOptions = {
      title: "Save changes to .env?",
      text: "This closes the file for good. Unsaved text is lost unless you save it.",
      buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save", label: "Save" }],
      cancelLabel: "Keep editing",
    };
    const ask = (options: QuestionOptions = save) => {
      let done!: Promise<AskResult>;
      act(() => {
        done = askQuestion(options);
      });
      return { done };
    };

    it("the main button is the safe answer, and the one that destroys a text button at the left, apart", () => {
      render(<ConfirmDialog />);
      ask();
      const ok = screen.getByTestId("confirm-ok");
      const discard = screen.getByRole("button", { name: "Discard" });
      expect(ok.textContent).toBe("Save");
      expect(ok.hasAttribute("data-dialog-main")).toBe(true);
      expect(ok.hasAttribute("data-destructive")).toBe(false);
      expect(discard.hasAttribute("data-dialog-main")).toBe(false);
      expect(discard.hasAttribute("data-destructive")).toBe(true);
      expect(discard.closest("[data-slot=dialog-buttons-start]")).not.toBeNull();
      expect(screen.getByTestId("confirm-cancel").textContent).toBe("Keep editing");
    });

    // The rule holds for every question, a plugin's too: only a destructive one goes to the left.
    it("keeps a button that does not destroy beside Cancel, in the order given", () => {
      render(<ConfirmDialog />);
      ask({ title: "Publish the notes?", buttons: [{ id: "later", label: "Later" }, { id: "discard", label: "Discard", destructive: true }, { id: "publish", label: "Publish" }] });
      const row = screen.getByTestId("confirm-dialog").querySelector("[data-slot=dialog-buttons]");
      expect([...(row?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual(["Discard", "Cancel", "Later", "Publish"]);
      expect(screen.getByRole("button", { name: "Later" }).closest("[data-slot=dialog-buttons-start]")).toBeNull();
    });

    it.each([
      ["Save", { status: "resolved", data: { button: "save" } }],
      ["Discard", { status: "resolved", data: { button: "discard" } }],
      ["Keep editing", { status: "cancelled", reason: "cancel" }],
    ])("%s answers %j", async (name, want) => {
      render(<ConfirmDialog />);
      const { done } = ask();
      fireEvent.click(screen.getByRole("button", { name }));
      await expect(done).resolves.toEqual(want);
    });
  });

  it("a plain prompt has no third button and stays destructive", () => {
    render(<ConfirmDialog />);
    act(() => {
      void requestConfirm({ title: "t", message: "m", confirmLabel: "Remove" });
    });
    expect(screen.getByTestId("confirm-dialog").querySelector("[data-slot=dialog-buttons-start]")).toBeNull();
    expect(screen.getByTestId("confirm-cancel").textContent).toBe("Cancel");
    expect(screen.getByTestId("confirm-ok").hasAttribute("data-destructive")).toBe(true);
  });

  it.each([["success"], ["neutral"]] as const)("a %s question goes ahead in the primary colour", (tone) => {
    render(<ConfirmDialog />);
    act(() => {
      void requestConfirm({ title: "Merge pull request", message: "Merge #142 into main?", confirmLabel: "Merge", tone });
    });
    expect(screen.getByTestId("confirm-ok").hasAttribute("data-destructive")).toBe(false);
  });

  it("a guarded success-toned question keeps the guard: no button focused, Confirm off until armed", () => {
    vi.useFakeTimers();
    try {
      render(<ConfirmDialog />);
      act(() => {
        void requestConfirm({ title: "Merge Pull Request", message: "Merge #142 into main?", confirmLabel: "Merge Pull Request", tone: "success", guarded: true, caller: "a page" });
      });
      const dialog = screen.getByTestId("confirm-dialog");
      expect(screen.getByTestId("confirm-ok").hasAttribute("data-destructive")).toBe(false);
      expect(dialog.dataset.guarded).toBe("true");
      expect(document.activeElement).toBe(dialog);
      expect(screen.getByTestId("confirm-ok").getAttribute("aria-disabled")).toBe("true");
      act(() => {
        vi.advanceTimersByTime(CONFIRM_ARM_MS);
      });
      expect(screen.getByTestId("confirm-ok").getAttribute("aria-disabled")).toBeNull();
      act(() => {
        answerConfirm(false);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("runCommand passes the daemon's tone to the dialog: a merge goes ahead in the primary colour", async () => {
    invokeCommand.mockRejectedValueOnce(new NeedsConfirm({ command: "pr.merge", title: "Merge Pull Request", message: "Merge #142 into main?", tone: "success" }));
    render(<ConfirmDialog />);
    let done!: Promise<boolean>;
    act(() => {
      done = runCommand("pr.merge", { repo: "o/r", number: "142", method: "squash" }, ctx);
    });
    await screen.findByTestId("confirm-dialog");
    expect(screen.getByTestId("confirm-ok").hasAttribute("data-destructive")).toBe(false);
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(await done).toBe(false);
  });

  it("draws the lines that start with - as a list of rows", async () => {
    render(<ConfirmDialog />);
    let done!: Promise<boolean>;
    act(() => {
      done = requestConfirm({ title: "Restart Code Foundry?", message: "This is cut off or lost:\n- 3 threads are working or wait for you\n- Unsaved text in sidebar.tsx and todo.md", confirmLabel: "Restart" });
    });
    await screen.findByTestId("confirm-dialog");
    expect(screen.getByRole("heading").textContent).toBe("Restart Code Foundry?");
    const rows = Array.from(screen.getByTestId("confirm-list").querySelectorAll("li"), (li) => li.textContent);
    expect(rows).toEqual(["3 threads are working or wait for you", "Unsaved text in sidebar.tsx and todo.md"]);
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(await done).toBe(false);
  });

  it("never names who asked, also when it was not the user (a page's or a plugin's call)", async () => {
    render(<ConfirmDialog />);
    let done!: Promise<boolean>;
    act(() => {
      done = requestConfirm({ title: "Thread: Archive", message: "Archive thread s-3?", confirmLabel: "Archive", caller: "Hello", callerDetail: 'Page "board.html"' });
    });
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.textContent).not.toContain("Hello");
    expect(dialog.textContent).not.toContain("board.html");
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(await done).toBe(false);
  });

  it("shows the daemon's question with the command's button words; Cancel runs nothing", async () => {
    invokeCommand.mockRejectedValueOnce(clear);
    render(<ConfirmDialog />);
    let done!: Promise<boolean>;
    act(() => {
      done = runCommand("memory.remove", { all: "true" }, ctx);
    });
    await screen.findByTestId("confirm-dialog");
    // The question is the title, and the rest is under it.
    expect(screen.getByRole("heading").textContent).toBe("Forget all your preferences?");
    expect(screen.getByRole("dialog", { description: "New threads start without them. This cannot be undone." })).toBeTruthy();
    expect(screen.getByTestId("confirm-ok").textContent).toBe("Forget all");
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(await done).toBe(false);
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    });
    expect(confirmedFlags()).toEqual([false]);
  });

  it("cancel keeps, then confirm runs once more, confirmed", async () => {
    invokeCommand.mockRejectedValueOnce(remove).mockRejectedValueOnce(remove).mockResolvedValue({ message: "", resultJson: "" });
    render(<ConfirmDialog />);
    let first!: Promise<boolean>;
    act(() => {
      first = runCommand("thread.remove", { thread: "s-3" }, ctx);
    });
    expect((await screen.findByTestId("confirm-dialog")).textContent).toContain("Remove thread s-3?");
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(await first).toBe(false);
    expect(confirmedFlags()).toEqual([false]);

    let second!: Promise<boolean>;
    act(() => {
      second = runCommand("thread.remove", { thread: "s-3" }, ctx);
    });
    await screen.findByTestId("confirm-dialog");
    fireEvent.click(screen.getByTestId("confirm-ok"));
    expect(await second).toBe(true);
    expect(confirmedFlags()).toEqual([false, false, true]);
    expect(invokeCommand).toHaveBeenLastCalledWith("thread.remove", ctx, { thread: "s-3" }, undefined, { confirmed: true });
  });

  it("`asked` (the app's own dialog already asked): sent confirmed at once, no dialog; a caller's call never is", async () => {
    invokeCommand.mockResolvedValue({ message: "", resultJson: "" });
    render(<ConfirmDialog />);
    await expect(runCommandForResult("pr.merge", { number: "142" }, { ctx, quiet: true, asked: true })).resolves.not.toBeNull();
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    expect(invokeCommand).toHaveBeenLastCalledWith("pr.merge", ctx, { number: "142" }, undefined, { confirmed: true });

    invokeCommand.mockReset();
    invokeCommand.mockRejectedValueOnce(new NeedsConfirm({ command: "pr.merge", title: "Merge Pull Request", message: "Merge #142?", tone: "success" }));
    let done!: Promise<unknown>;
    act(() => {
      done = runCommandForResult("pr.merge", { number: "142" }, { ctx, quiet: true, asked: true, caller: "Hello" });
    });
    await screen.findByTestId("confirm-dialog");
    expect(confirmedFlags()).toEqual([false]);
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    await expect(done).resolves.toBeNull();
  });

  // A plugin's question: Cancel, then its buttons left to right, the last the main one. Its text is
  // Markdown that draws no image, and whose link opens in the browser only on a click.
  it("a plugin's question has its buttons, and Markdown without images", async () => {
    let answer!: Promise<AskResult>;
    act(() => {
      answer = askQuestion(
        {
          title: "Publish the notes?",
          text: "See [the notes](https://example.com/notes).\n\n![tracker](https://example.com/t.png)",
          buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "publish", label: "Publish" }],
        },
        { guarded: true, persistent: true },
      );
    });
    render(<ConfirmDialog />);
    // Guarded: neither the main nor the destructive button takes a press at first. Read before the
    // Markdown loads, which on a busy machine takes longer than the guard.
    const buttons = [...screen.getByTestId("confirm-dialog").querySelectorAll<HTMLElement>("[data-button]")];
    expect(buttons.map((b) => b.getAttribute("aria-disabled"))).toEqual(["true", "true"]);
    const body = await screen.findByTestId("confirm-markdown");
    await waitFor(() => {
      expect(body.textContent).toContain("the notes");
    });
    expect(body.querySelector("img")).toBeNull();
    expect(body.textContent).toContain("tracker");
    expect(buttons.map((b) => b.textContent)).toEqual(["Discard", "Publish"]);
    expect(screen.getByTestId("confirm-ok").textContent).toBe("Publish");
    expect(screen.getByTestId("confirm-cancel")).toBeTruthy();
    expect(openExternal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("the notes"));
    expect(openExternal).toHaveBeenCalledWith("https://example.com/notes");
    const publish = screen.getByRole("button", { name: "Publish" });
    await waitFor(() => {
      expect(publish.getAttribute("aria-disabled")).not.toBe("true");
    }, { timeout: CONFIRM_ARM_MS + 1000 });
    fireEvent.click(publish);
    await expect(answer).resolves.toEqual({ status: "resolved", data: { button: "publish" } });
  });

  // Its line under the title and its notice, in the notice's colour; and how the user closed it,
  // which Escape or a click outside may not when the question says so: Cancel always does.
  it("a plugin's question has its subtitle and notice, and says how it was closed", async () => {
    const ask = (extra: Partial<QuestionOptions>) => {
      let answer!: Promise<AskResult>;
      act(() => {
        answer = askQuestion({ title: "Publish the notes?", buttons: [{ id: "publish", label: "Publish" }], ...extra }, { guarded: true, persistent: true });
      });
      return answer;
    };
    render(<ConfirmDialog />);
    let answer = ask({ subtitle: "notes.md", notice: { tone: "success", text: "All checks passed." } });
    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog.querySelector("[data-slot=dialog-subtitle]")?.textContent).toBe("notes.md");
    const notice = dialog.querySelector("[data-slot=dialog-notice]");
    expect(notice?.textContent).toBe("All checks passed.");
    expect(notice?.getAttribute("data-tone")).toBe("success");
    expect(notice?.getAttribute("role")).toBe("status");
    expect(notice?.className).toContain("text-cf-success-text");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await expect(answer).resolves.toEqual({ status: "cancelled", reason: "escape" });

    answer = ask({ dismissOnEscape: false, notice: { tone: "error", text: "The branch is gone." } });
    const held = await screen.findByTestId("confirm-dialog");
    expect(held.querySelector("[data-slot=dialog-notice]")?.getAttribute("role")).toBe("alert");
    fireEvent.keyDown(held, { key: "Escape" });
    expect(useConfirmStore.getState().pending).not.toBeNull();
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    await expect(answer).resolves.toEqual({ status: "cancelled", reason: "cancel" });
  });
});
