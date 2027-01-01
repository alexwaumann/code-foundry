// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { answerButton, answerConfirm, confirmShown, registerOwnDialog, requestChoice, requestConfirm, requestQuestion, textBlocks, useConfirmStore, withdrawConfirm } from "./confirm";

const app = { title: "Remove", message: "Remove it?", confirmLabel: "Remove" };
const guarded = (message: string) => ({ title: "Change", message, confirmLabel: "Change", guarded: true });
const shown = () => useConfirmStore.getState().pending?.message;
const settled = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  useConfirmStore.setState({ pending: null });
});

describe("a guarded request", () => {
  it("opens at once when nothing is open", () => {
    void requestConfirm(guarded("one"));
    expect(shown()).toBe("one");
    answerConfirm(false);
  });

  it("waits behind the app's dialog and does not answer it", async () => {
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

  it("waits behind a three-way prompt too", async () => {
    const heard = vi.fn();
    void requestChoice({ ...app, alternateLabel: "Discard" }).then(heard);
    void requestConfirm(guarded("one"));
    expect(useConfirmStore.getState().pending?.alternateLabel).toBe("Discard");
    await settled();
    expect(heard).not.toHaveBeenCalled();
    answerConfirm(false);
    expect(shown()).toBe("one");
    answerConfirm(false);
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

describe("withdrawConfirm", () => {
  it("takes back the open question as a no", async () => {
    const req = guarded("one");
    const asked = requestConfirm(req);
    withdrawConfirm(req);
    await expect(asked).resolves.toBe(false);
    expect(shown()).toBeUndefined();
  });

  it("takes back a waiting one and leaves what is open alone", async () => {
    const heard = vi.fn();
    void requestConfirm(app).then(heard);
    const req = guarded("one");
    const asked = requestConfirm(req);
    withdrawConfirm(req);
    await expect(asked).resolves.toBe(false);
    expect(shown()).toBe("Remove it?");
    expect(heard).not.toHaveBeenCalled();
    answerConfirm(false);
    expect(shown()).toBeUndefined();
  });

  it("does nothing to a dialog that is not this request's", async () => {
    const heard = vi.fn();
    void requestConfirm(app).then(heard);
    withdrawConfirm(guarded("never asked"));
    await settled();
    expect(heard).not.toHaveBeenCalled();
    expect(shown()).toBe("Remove it?");
    answerConfirm(false);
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

describe("a plugin's question", () => {
  const question = (title: string) => ({ title, message: "Save the **notes**?", confirmLabel: "", guarded: true as const, buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save", label: "Save" }] });

  it("answers with the button pressed, or how it was closed", async () => {
    const pressed = requestQuestion(question("one"));
    const closed = requestQuestion(question("two"));
    const dismissed = requestQuestion(question("three"));
    expect(useConfirmStore.getState().pending?.title).toBe("one");
    answerButton("save");
    await expect(pressed).resolves.toEqual({ button: "save" });
    expect(useConfirmStore.getState().pending?.title).toBe("two");
    answerConfirm(false, "outside");
    await expect(closed).resolves.toEqual({ reason: "outside" });
    answerConfirm(false);
    await expect(dismissed).resolves.toEqual({ reason: "close" });
  });

  it("waits behind the app's dialog, and is not dropped by the user's own request", async () => {
    void requestConfirm(app);
    const asked = question("one");
    const answer = requestQuestion(asked);
    expect(confirmShown(asked)).toBe(false);
    answerConfirm(false);
    expect(confirmShown(asked)).toBe(true);
    const mine = requestConfirm(app);
    expect(shown()).toBe("Remove it?");
    expect(confirmShown(asked)).toBe(false);
    answerConfirm(true);
    await expect(mine).resolves.toBe(true);
    expect(confirmShown(asked)).toBe(true);
    answerButton("discard");
    await expect(answer).resolves.toEqual({ button: "discard" });
  });

  it("is taken back as closed, open or waiting", async () => {
    const open = question("one");
    const waits = question("two");
    const a = requestQuestion(open);
    const b = requestQuestion(waits);
    withdrawConfirm(waits);
    await expect(b).resolves.toEqual({ reason: "close" });
    withdrawConfirm(open);
    await expect(a).resolves.toEqual({ reason: "close" });
    expect(shown()).toBeUndefined();
  });
});

describe("a plugin's dialog", () => {
  const question = { title: "Publish?", message: "", confirmLabel: "", guarded: true as const, buttons: [{ id: "publish", label: "Publish" }] };

  it("holds a plugin's question back, and lets a page's own question come over it", async () => {
    const plugin = create<{ open: boolean }>()(() => ({ open: true }));
    const stop = registerOwnDialog(plugin, (s) => s.open, { questionsOnly: true });
    const asked = requestQuestion(question);
    void requestConfirm(guarded("its action asks"));
    expect(shown()).toBe("its action asks");
    answerConfirm(false);
    expect(shown()).toBeUndefined();
    plugin.setState({ open: false });
    await settled();
    expect(useConfirmStore.getState().pending?.title).toBe("Publish?");
    answerButton("publish");
    await expect(asked).resolves.toEqual({ button: "publish" });
    stop();
  });

  // A page's question while its own dialog is on top is that dialog's child: the dialog waits for
  // it, so it does not wait for the dialog, and goes before a question that does.
  it("lets a child of its dialog come over it at once, before what waits", async () => {
    const plugin = create<{ open: boolean }>()(() => ({ open: true }));
    const stop = registerOwnDialog(plugin, (s) => s.open, { questionsOnly: true });
    const background = requestQuestion(question);
    expect(shown()).toBeUndefined();
    const child = requestQuestion({ ...question, title: "Discard the draft?", child: true });
    expect(useConfirmStore.getState().pending?.title).toBe("Discard the draft?");
    answerConfirm(false, "escape");
    await expect(child).resolves.toEqual({ reason: "escape" });
    expect(shown()).toBeUndefined();
    plugin.setState({ open: false });
    await settled();
    expect(useConfirmStore.getState().pending?.title).toBe("Publish?");
    answerButton("publish");
    await expect(background).resolves.toEqual({ button: "publish" });
    stop();
  });
});
