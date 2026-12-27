import { afterEach, describe, expect, it, vi } from "vitest";
import { endOnPressBelow } from "./pressBelow";

/** A box with the editor's rows, each 19px high from the top, and a fake editor of `text`. */
function setUp(text: string, drawn = text.split("\n").length) {
  const box = document.createElement("div");
  const rows: HTMLElement[] = [];
  for (let line = 1; line <= drawn; line++) {
    const row = document.createElement("div");
    row.dataset.line = String(line);
    row.getBoundingClientRect = () => ({ top: (line - 1) * 19, bottom: line * 19 }) as DOMRect;
    rows.push(row);
    box.append(row);
  }
  const button = document.createElement("button");
  box.append(button);
  document.body.append(box);
  const editor = { getText: () => text, focus: vi.fn(), getViewState: vi.fn(), setSelections: vi.fn() };
  const stop = endOnPressBelow(box, () => editor, (line) => rows[line - 1] ?? null);
  return { box, button, editor, stop };
}

function press(on: Element, clientY: number, init: MouseEventInit = {}): MouseEvent {
  const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true, composed: true, button: 0, clientY, ...init });
  on.dispatchEvent(e);
  return e;
}

afterEach(() => { document.body.replaceChildren(); });

describe("a press below the last line of the editor", () => {
  it("puts the caret at the end of the text, before WebKit moves anything", () => {
    const { box, editor } = setUp("port = 1\nhost = \"a\"\n");
    const e = press(box, 3 * 19 + 40);
    expect(e.defaultPrevented).toBe(true);
    expect(editor.focus).toHaveBeenCalledWith({ lineNumber: 3, character: 0 });
  });

  it("at the end of a last line with text", () => {
    const { box, editor } = setUp("one\ntwo");
    press(box, 2 * 19 + 1);
    expect(editor.focus).toHaveBeenCalledWith({ lineNumber: 2, character: 3 });
  });

  it.each([
    ["on a line", 19 + 5, {}],
    ["with a key held, which extends or adds a selection", 200, { shiftKey: true }],
    ["with another button", 200, { button: 2 }],
  ])("leaves the caret to the editor %s", (_, clientY, init) => {
    const { box, editor } = setUp("one\ntwo");
    const e = press(box, clientY, init);
    expect(e.defaultPrevented).toBe(false);
    expect(editor.focus).not.toHaveBeenCalled();
  });

  it("leaves a press on something of its own, such as a button, alone", () => {
    const { button, editor } = setUp("one\ntwo");
    expect(press(button, 200).defaultPrevented).toBe(false);
    expect(editor.focus).not.toHaveBeenCalled();
  });

  it("does nothing while the last line is not drawn, as in a long file scrolled up", () => {
    const { box, editor } = setUp("one\ntwo\nthree", 2);
    expect(press(box, 200).defaultPrevented).toBe(false);
    expect(editor.focus).not.toHaveBeenCalled();
  });

  it("stops", () => {
    const { box, editor, stop } = setUp("one");
    stop();
    press(box, 200);
    expect(editor.focus).not.toHaveBeenCalled();
  });
});
