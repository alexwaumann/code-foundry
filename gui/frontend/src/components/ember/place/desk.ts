import type { Vec } from "../rig/pose";

/** What is on the page around a composer: whether there is room for Ember, and where it should look. */

/** The composer's card in a dock, or in the dock that this element is in. */
export function composerOf(el: HTMLElement): HTMLElement | null {
  return (el.closest(".dock") ?? el).querySelector<HTMLElement>(".ccard");
}

const meets = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * Whether this box, over the composer, is all on show and hides nothing that is docked there:
 * the pill, a thread's question. One that comes also waits for an open menu.
 * One that `stays` is behind the menu anyway.
 */
export function isClear(el: HTMLElement, box: DOMRect, stays: boolean): boolean {
  const dock = el.closest<HTMLElement>(".dock");
  const pane = dock?.offsetParent?.getBoundingClientRect();
  const composer = composerOf(el);
  if (!dock || !pane || !composer) return true;
  if (box.top < pane.top || box.left < pane.left || box.right > pane.right) return false;
  for (const row of dock.children) {
    if (row.contains(el)) continue;
    const holds = row.contains(composer);
    if (holds && stays) continue;
    // A row that only lays out what is in it has nothing to hide itself.
    const parts = holds || getComputedStyle(row).pointerEvents === "none" ? row.children : [row];
    for (const part of parts) {
      if (part !== composer && meets(box, part.getBoundingClientRect()) && getComputedStyle(part).visibility !== "hidden") return false;
    }
  }
  return true;
}

/** Ember's width where it snaps up a message, as on the composer, how far along the composer that is, and how high over it. */
const WIDE = 50;
const ALONG = .34;
const HIGH = 64;

/** Its box in the air over the composer, or null if something is in the way. */
export function overComposer(el: HTMLElement): DOMRect | null {
  const card = composerOf(el)?.getBoundingClientRect();
  if (!card?.width) return null;
  // Its feet are 65 of the art's 72 units down.
  const feet = card.top - HIGH;
  const box = new DOMRect(card.left + card.width * ALONG, feet - WIDE * 65 / 64, WIDE, WIDE * 9 / 8);
  return isClear(el, box, true) ? box : null;
}

/** Where the user is writing in the composer beside this element, in client pixels. */
export function caretIn(el: HTMLElement): Vec | null {
  const editor = composerOf(el)?.querySelector("[role=textbox]");
  if (!editor) return null;
  const { anchorNode, rangeCount, focusNode, focusOffset } = getSelection() ?? {};
  if (rangeCount && anchorNode && focusNode && focusOffset !== undefined && editor.contains(focusNode)) {
    const range = document.createRange();
    range.setStart(focusNode, focusOffset);
    const box = range.getClientRects()[0] ?? (focusNode instanceof Element ? focusNode : focusNode.parentElement)?.getBoundingClientRect();
    if (box) return { x: box.left, y: box.top + box.height / 2 };
  }
  // Dictated without the keyboard there: the end of the text.
  const end = editor.lastElementChild?.getBoundingClientRect();
  return end ? { x: end.left, y: end.bottom - 10 } : null;
}
