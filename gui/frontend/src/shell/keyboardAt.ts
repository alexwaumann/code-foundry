/**
 * What has the keyboard, for what remembers it to hand it back later: the palette as it opens, a
 * dialog opened from a store (shell/keyboardReturn.ts). That is `document.activeElement`, except
 * while a key pressed in a page runs in the app. The page then has the window's keyboard in a web
 * view of its own, and the shell's focus is nothing (components/page/staleFocus.ts). The page's
 * place in the shell stands for it, as the page's frame does in a browser: handed back there, the
 * keyboard goes back into the page (NativePage's watchKeyboard).
 */

/** The page's place, until the shell's focus next moves. */
let place: HTMLElement | null = null;

export function keyboardAt(): Element | null {
  return keyboardFrom(document.activeElement);
}

/** What has the keyboard when `at` had it last (a focus event's relatedTarget): the page's place stands for nothing there too. */
export function keyboardFrom(at: Element | null): Element | null {
  return place?.isConnected && (at === null || at === document.body) ? place : at;
}

const end = () => {
  place = null;
  window.removeEventListener("focusin", end, true);
  window.removeEventListener("pointerdown", end, true);
};

/** A key pressed in the page whose place is `el` runs in the app now, with nothing focused in the shell. */
export function pageKeyRuns(el: HTMLElement): void {
  end();
  place = el;
  window.addEventListener("focusin", end, true);
  window.addEventListener("pointerdown", end, true);
}

/** The page whose place is `el` has the keyboard no more, or is gone; with no `el`, a page took the keyboard. */
export function pageKeyEnded(el?: HTMLElement): void {
  if (el === undefined || place === el) end();
}

/** Tests: nothing stands for the keyboard. */
export function resetKeyboardAt(): void {
  end();
}
