import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearStaleFocus, resetStaleFocus } from "./staleFocus";

/** What the element's handlers hear, as a handler on the document would. */
let heard: string[] = [];
const hear = (e: Event) => {
  const target = e.target instanceof HTMLElement ? e.target.id : "";
  const related = e instanceof FocusEvent && e.relatedTarget instanceof HTMLElement ? `>${e.relatedTarget.id}` : "";
  heard.push(`${e.type} ${target}${related}`);
};
const TYPES = ["blur", "focusout", "focus", "focusin"];

let field: HTMLInputElement;
let other: HTMLButtonElement;
let plain: HTMLParagraphElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="box"><input id="field" value="hello world"></div><button id="other">x</button><p id="plain">text</p>';
  field = document.getElementById("field") as HTMLInputElement;
  other = document.getElementById("other") as HTMLButtonElement;
  plain = document.getElementById("plain") as HTMLParagraphElement;
  field.focus();
  field.setSelectionRange(3, 5);
  heard = [];
  for (const t of TYPES) document.addEventListener(t, hear, true);
});

afterEach(() => {
  resetStaleFocus();
  for (const t of TYPES) document.removeEventListener(t, hear, true);
  document.body.innerHTML = "";
});

describe("letting the shell's stale focus go", () => {
  it("clears it with nothing heard, and keeps the field's text and selection", () => {
    clearStaleFocus(field);
    expect(document.activeElement).toBe(document.body);
    expect(heard).toEqual([]);
    expect([field.value, field.selectionStart, field.selectionEnd]).toEqual(["hello world", 3, 5]);
  });

  it("gives it the focus again when the shell gets the keyboard back and nothing else took it", () => {
    clearStaleFocus(field);
    window.dispatchEvent(new FocusEvent("focus"));
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([3, 5]);
    // Once: it is the shell's focus again, as before.
    other.focus();
    heard = [];
    window.dispatchEvent(new FocusEvent("focus"));
    expect(document.activeElement).toBe(other);
  });

  it("tells it focusout, as WebKit would have, when the shell's focus goes elsewhere", () => {
    clearStaleFocus(field);
    other.focus();
    expect(heard.filter((h) => h.startsWith("focusout"))).toEqual(["focusout field>other"]);
    // Gone: the shell getting the keyboard back gives it nothing.
    other.blur();
    window.dispatchEvent(new FocusEvent("focus"));
    expect(document.activeElement).toBe(document.body);
  });

  it("tells it focusout when a press takes the focus to nothing", async () => {
    clearStaleFocus(field);
    plain.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    // The window's focus comes with the press: the field is not given it.
    window.dispatchEvent(new FocusEvent("focus"));
    await new Promise((done) => setTimeout(done));
    expect(heard).toEqual(["focusout field"]);
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps it for a press that keeps the focus where it is", () => {
    clearStaleFocus(field);
    plain.addEventListener("mousedown", (e) => { e.preventDefault(); }, { once: true });
    plain.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    window.dispatchEvent(new FocusEvent("focus"));
    expect(document.activeElement).toBe(field);
    expect(heard.filter((h) => h.startsWith("focusout"))).toEqual([]);
  });

  it("ends when it takes the focus itself: a later move is the browser's own", () => {
    clearStaleFocus(field);
    field.focus();
    other.focus();
    expect(heard.filter((h) => h.startsWith("focusout"))).toEqual(["focusout field>other"]);
  });

  // A name being edited in the sidebar, which a cmd+B from the page folded; the composer of a
  // thread the pane no longer shows; a field shown no more, or turned off.
  it.each<[string, () => void]>([
    ["gone", () => { field.remove(); }],
    ["disabled", () => { field.disabled = true; }],
    ["inert", () => { document.getElementById("box")?.setAttribute("inert", ""); }],
    ["hidden", () => { Object.assign(field, { checkVisibility: () => false }); }],
  ])("tells a field that is %s by then nothing, and does not focus it again", (_how, change) => {
    clearStaleFocus(field);
    change();
    window.dispatchEvent(new FocusEvent("focus"));
    expect(document.activeElement).not.toBe(field);
    other.focus();
    expect(heard.filter((h) => h.startsWith("focusout field"))).toEqual([]);
  });
});
