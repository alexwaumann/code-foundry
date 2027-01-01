// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { DialogError } from "@/lib/dialogResult";
import { answerButton, answerConfirm, ask, closeQuestion, questionShown, registerOwnDialog, requestConfirm, textBlocks, useConfirmStore, type QuestionOptions } from "./confirm";

const app = { title: "Remove", message: "Remove it?", confirmLabel: "Remove" };
const guarded = (message: string) => ({ title: "Change", message, confirmLabel: "Change", guarded: true });
const shown = () => useConfirmStore.getState().pending?.options.text;
const settled = () => new Promise((r) => setTimeout(r, 0));
const question = (title: string): QuestionOptions => ({ title, text: "Save the **notes**?", buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save", label: "Save" }] });
/** A plugin's question as pluginQuestion.ts asks it. */
const plugin = { guarded: true, persistent: true };

beforeEach(() => {
  useConfirmStore.setState({ pending: null });
});

describe("ask", () => {
  it("answers with the button pressed, or how the question closed", async () => {
    const pressed = ask(question("one"));
    answerButton("save");
    await expect(pressed).resolves.toEqual({ status: "resolved", data: { button: "save" } });
    for (const reason of ["cancel", "close", "escape", "outside"] as const) {
      const closed = ask(question(reason));
      closeQuestion(reason);
      await expect(closed).resolves.toEqual({ status: "cancelled", reason });
    }
    expect(shown()).toBeUndefined();
  });

  it("takes no button that it does not show", async () => {
    const asked = ask(question("one"));
    answerButton("publish");
    expect(useConfirmStore.getState().pending?.options.title).toBe("one");
    answerButton("discard");
    await expect(asked).resolves.toEqual({ status: "resolved", data: { button: "discard" } });
  });

  it.each([0, 4])("refuses %i buttons: a question has one to three", async (n) => {
    const buttons = Array.from({ length: n }, (_, i) => ({ id: `b${String(i)}`, label: `B${String(i)}` }));
    const asked = ask({ title: "Which?", buttons });
    await expect(asked).rejects.toBeInstanceOf(DialogError);
    await expect(asked).rejects.toMatchObject({ code: "invalid" });
    expect(shown()).toBeUndefined();
  });

  it("is taken back by its signal, open or waiting, once", async () => {
    const open = new AbortController();
    const waits = new AbortController();
    const a = ask(question("one"), { ...plugin, signal: open.signal });
    const b = ask(question("two"), { ...plugin, signal: waits.signal });
    waits.abort();
    await expect(b).resolves.toEqual({ status: "cancelled", reason: "aborted" });
    expect(useConfirmStore.getState().pending?.options.title).toBe("one");
    open.abort();
    await expect(a).resolves.toEqual({ status: "cancelled", reason: "aborted" });
    expect(shown()).toBeUndefined();
    answerButton("save");
    await expect(a).resolves.toEqual({ status: "cancelled", reason: "aborted" });
  });

  it("does not open with a signal that was aborted already", async () => {
    const gone = new AbortController();
    gone.abort();
    await expect(ask(question("one"), { signal: gone.signal })).resolves.toEqual({ status: "cancelled", reason: "aborted" });
    expect(shown()).toBeUndefined();
  });

  it("replaces the user's open question with the user's next, which hears close", async () => {
    const first = ask(question("one"));
    const second = ask(question("two"));
    await expect(first).resolves.toEqual({ status: "cancelled", reason: "close" });
    expect(useConfirmStore.getState().pending?.options.title).toBe("two");
    answerButton("save");
    await expect(second).resolves.toEqual({ status: "resolved", data: { button: "save" } });
  });

  it("keeps who asks out of what it shows", () => {
    void ask(question("one"), { guarded: true, caller: "Hello", plainText: true });
    const p = useConfirmStore.getState().pending;
    expect(p?.options).toEqual(question("one"));
    expect(p?.context).toMatchObject({ guarded: true, caller: "Hello", plainText: true });
    closeQuestion("cancel");
  });
});

describe("requestConfirm", () => {
  it("asks with one button that says what happens, in the daemon's plain text", async () => {
    const asked = requestConfirm({ ...app, cancelLabel: "Keep", centered: true, caller: "a page", command: "thread.remove" });
    const p = useConfirmStore.getState().pending;
    expect(p?.options).toEqual({ title: "Remove", text: "Remove it?", buttons: [{ id: "confirm", label: "Remove", destructive: true }], cancelLabel: "Keep", position: "center" });
    expect(p?.context).toMatchObject({ plainText: true, caller: "a page", command: "thread.remove" });
    answerConfirm(true);
    await expect(asked).resolves.toBe(true);
  });

  it.each([
    [undefined, true],
    ["success", false],
    ["neutral", false],
  ] as const)("with tone %s, its button destroys: %s", (tone, destroys) => {
    void requestConfirm({ ...app, ...(tone && { tone }) });
    expect(useConfirmStore.getState().pending?.options.buttons[0]?.destructive).toBe(destroys);
    answerConfirm(false);
  });

  it("is a no for every way it closes without its button", async () => {
    for (const reason of ["cancel", "close", "escape", "outside"] as const) {
      const asked = requestConfirm(app);
      closeQuestion(reason);
      await expect(asked).resolves.toBe(false);
    }
  });

  it("is taken back by its signal as a no, and leaves another's dialog alone", async () => {
    const heard = vi.fn();
    void requestConfirm(app).then(heard);
    const taken = new AbortController();
    const asked = requestConfirm(guarded("one"), taken.signal);
    taken.abort();
    await expect(asked).resolves.toBe(false);
    expect(shown()).toBe("Remove it?");
    expect(heard).not.toHaveBeenCalled();
    answerConfirm(false);
    expect(shown()).toBeUndefined();
  });
});

describe("a guarded question", () => {
  it("opens at once when nothing is open", () => {
    void requestConfirm(guarded("one"));
    expect(shown()).toBe("one");
    answerConfirm(false);
  });

  it("waits behind the app's question and does not answer it", async () => {
    const heard = vi.fn();
    void requestConfirm(app).then(heard);
    const asked = requestConfirm(guarded("one"));
    expect(shown()).toBe("Remove it?");
    await settled();
    expect(heard).not.toHaveBeenCalled();
    answerConfirm(true);
    await settled();
    expect(heard).toHaveBeenCalledWith(true);
    expect(shown()).toBe("one");
    answerConfirm(true);
    await expect(asked).resolves.toBe(true);
  });

  it("opens in turn, oldest first", () => {
    void requestConfirm(guarded("one"));
    void requestConfirm(guarded("two"));
    expect(shown()).toBe("one");
    answerConfirm(false);
    expect(shown()).toBe("two");
    answerConfirm(false);
    expect(shown()).toBeUndefined();
  });

  it("gives way to the app's own request, which cancels it as ever", async () => {
    const asked = requestConfirm(guarded("one"));
    void requestConfirm(app);
    await expect(asked).resolves.toBe(false);
    expect(shown()).toBe("Remove it?");
    answerConfirm(false);
  });

  it("does not open in the moment the app's own request replaces another", async () => {
    void requestConfirm(app);
    const waits = requestConfirm(guarded("one"));
    void requestConfirm({ ...app, message: "Remove this one?" });
    expect(shown()).toBe("Remove this one?");
    answerConfirm(false);
    expect(shown()).toBe("one");
    answerConfirm(true);
    await expect(waits).resolves.toBe(true);
  });

  it("waits behind a dialog of the app's in its own store", async () => {
    const other = create<{ open: boolean }>()(() => ({ open: true }));
    const stop = registerOwnDialog(other, (s) => s.open);
    void requestConfirm(guarded("one"));
    expect(shown()).toBeUndefined();
    other.setState({ open: false });
    await settled();
    expect(shown()).toBe("one");
    answerConfirm(false);
    stop();
  });
});

describe("a persistent question", () => {
  // Sent back to wait by the user's own question, it is the same question: its signal still takes
  // it back, and it does not open later with nobody to hear it.
  it("sent back to wait, is taken back by its signal and does not open again", async () => {
    const taken = new AbortController();
    const asked = ask({ title: "Plugin", buttons: [{ id: "a", label: "A" }] }, { ...plugin, signal: taken.signal });
    void requestConfirm({ title: "User", message: "", confirmLabel: "Go" });
    expect(useConfirmStore.getState().pending?.options.title).toBe("User");
    taken.abort();
    await expect(asked).resolves.toEqual({ status: "cancelled", reason: "aborted" });
    answerConfirm(true);
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("sent back to wait, is still known as itself, and opens again as a new showing", async () => {
    const options = question("one");
    const answer = ask(options, plugin);
    const first = useConfirmStore.getState().seq;
    void requestConfirm(app);
    expect(questionShown(options)).toBe(false);
    answerConfirm(false);
    expect(questionShown(options)).toBe(true);
    expect(useConfirmStore.getState().seq).toBeGreaterThan(first + 1);
    answerButton("save");
    await expect(answer).resolves.toEqual({ status: "resolved", data: { button: "save" } });
  });

  it("waits behind the app's question, and is not dropped by the user's own", async () => {
    void requestConfirm(app);
    const asked = question("one");
    const answer = ask(asked, plugin);
    expect(questionShown(asked)).toBe(false);
    answerConfirm(false);
    expect(questionShown(asked)).toBe(true);
    const mine = requestConfirm(app);
    expect(shown()).toBe("Remove it?");
    expect(questionShown(asked)).toBe(false);
    answerConfirm(true);
    await expect(mine).resolves.toBe(true);
    expect(questionShown(asked)).toBe(true);
    answerButton("discard");
    await expect(answer).resolves.toEqual({ status: "resolved", data: { button: "discard" } });
  });
});

describe("a plugin's dialog", () => {
  const publish: QuestionOptions = { title: "Publish?", buttons: [{ id: "publish", label: "Publish" }] };

  it("holds a persistent question back, and lets a page's own question come over it", async () => {
    const dialog = create<{ open: boolean }>()(() => ({ open: true }));
    const stop = registerOwnDialog(dialog, (s) => s.open, { questionsOnly: true });
    const asked = ask(publish, plugin);
    void requestConfirm(guarded("its action asks"));
    expect(shown()).toBe("its action asks");
    answerConfirm(false);
    expect(useConfirmStore.getState().pending).toBeNull();
    dialog.setState({ open: false });
    await settled();
    expect(useConfirmStore.getState().pending?.options.title).toBe("Publish?");
    answerButton("publish");
    await expect(asked).resolves.toEqual({ status: "resolved", data: { button: "publish" } });
    stop();
  });

  // A page's question while its own dialog is on top is that dialog's child: the dialog waits for
  // it, so it does not wait for the dialog, and goes before a question that does.
  it("lets a child of its dialog come over it at once, before what waits", async () => {
    const dialog = create<{ open: boolean }>()(() => ({ open: true }));
    const stop = registerOwnDialog(dialog, (s) => s.open, { questionsOnly: true });
    const background = ask(publish, plugin);
    expect(useConfirmStore.getState().pending).toBeNull();
    const child = ask({ ...publish, title: "Discard the draft?" }, { ...plugin, child: true });
    expect(useConfirmStore.getState().pending?.options.title).toBe("Discard the draft?");
    closeQuestion("escape");
    await expect(child).resolves.toEqual({ status: "cancelled", reason: "escape" });
    expect(useConfirmStore.getState().pending).toBeNull();
    dialog.setState({ open: false });
    await settled();
    expect(useConfirmStore.getState().pending?.options.title).toBe("Publish?");
    answerButton("publish");
    await expect(background).resolves.toEqual({ status: "resolved", data: { button: "publish" } });
    stop();
  });
});

describe("textBlocks", () => {
  it("splits paragraphs at an empty line and keeps the lines that start with - together as rows", () => {
    expect(textBlocks("This is cut off or lost:\n- 3 threads are working or wait for you\n- Unsaved text in a.go\n\nIt stays off until you press Start in the app.")).toEqual([
      "This is cut off or lost:",
      ["3 threads are working or wait for you", "Unsaved text in a.go"],
      "It stays off until you press Start in the app.",
    ]);
  });

  it("keeps a paragraph's own line breaks", () => {
    expect(textBlocks("One\nTwo")).toEqual(["One\nTwo"]);
  });
});
