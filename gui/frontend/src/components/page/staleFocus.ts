/**
 * While a page has the keyboard, the shell's `activeElement` is still what had it before, though
 * the shell no longer has the keyboard: WebKit told that element `blur` as the page took it, and
 * nothing more. A command that a key pressed in the page runs would read it as where the keyboard
 * is (keyboardElement, quickHasFocus), and its focus() on that element would change nothing, so the
 * keyboard would stay in the page.
 *
 * `clearStaleFocus` clears it, and no handler hears that: the element's own blur handlers would
 * act as if the user had left it again (a picker closes, a name being edited is saved). It then
 * hears what it would have heard had it kept the focus: a `focusout` when the shell's focus goes
 * elsewhere, and the focus again when the shell gets the keyboard back with nothing else focused (a
 * page that closes). Its text, caret and selection are its own and do not change: an editor puts
 * its caret back as it takes the focus, as it does after any blur.
 *
 * An element that has gone by then (the sidebar folded over a name being edited, the composer of a
 * thread the pane no longer shows), or is hidden, disabled or inert, hears nothing more and is not
 * focused again: its own unmount or hiding is what ends it, as when it had the focus. Only a weak
 * reference is kept, so that what is gone is not held.
 */

/** The element cleared, until the shell's focus goes somewhere. */
let held: { ref: WeakRef<HTMLElement>; stop: () => void } | null = null;

/** The element, if it can still be where the shell's focus is: in the document, shown, enabled, not inert. */
function usable(ref: WeakRef<HTMLElement>): HTMLElement | null {
  const el = ref.deref();
  if (!el?.isConnected || el.matches(":disabled") || el.closest("[inert]")) return null;
  // jsdom has no layout, and no checkVisibility: there everything is shown.
  if ("checkVisibility" in el && !el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true })) return null;
  return el;
}

export function clearStaleFocus(el: HTMLElement): void {
  held?.stop();
  // In WebKit a blur in a document without the keyboard fires focusout alone, and blur too where
  // it has it (jsdom); neither is for the element's handlers.
  const quiet = (e: Event) => { if (e.target === el) e.stopImmediatePropagation(); };
  window.addEventListener("blur", quiet, true);
  window.addEventListener("focusout", quiet, true);
  try {
    el.blur();
  } finally {
    window.removeEventListener("blur", quiet, true);
    window.removeEventListener("focusout", quiet, true);
  }
  if (document.activeElement === el) return;
  const ref = new WeakRef(el);
  /** A press that takes the focus from the element, to what it pressed or to nothing. */
  let pressed = false;
  const stop = () => {
    if (held?.ref === ref) held = null;
    window.removeEventListener("focusin", onFocusIn, true);
    window.removeEventListener("mousedown", onMouseDown);
    window.removeEventListener("focus", onWindowFocus, true);
  };
  const leave = (to: EventTarget | null) => {
    stop();
    usable(ref)?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to instanceof Element ? to : null }));
  };
  function onFocusIn(e: FocusEvent) {
    if (e.target === ref.deref()) stop();
    else leave(e.target);
  }
  // In the bubble phase, after the handlers that keep the focus where it is (preventDefault).
  function onMouseDown(e: MouseEvent) {
    if (e.defaultPrevented || (e.target instanceof Node && ref.deref()?.contains(e.target))) return;
    pressed = true;
    // A press onto nothing focusable focuses nothing, and no focusin comes.
    setTimeout(() => { if (held?.ref === ref && pressed) leave(null); });
  }
  // The shell got the keyboard back: WebKit would have given the focus to the element again.
  function onWindowFocus(e: FocusEvent) {
    // The window's own focus: an element's comes here too, in the capture phase.
    if (e.target instanceof Node || pressed || document.activeElement !== document.body) return;
    stop();
    usable(ref)?.focus({ preventScroll: true });
  }
  window.addEventListener("focusin", onFocusIn, true);
  window.addEventListener("mousedown", onMouseDown);
  window.addEventListener("focus", onWindowFocus, true);
  held = { ref, stop };
}

/** Tests: forget the element cleared. */
export function resetStaleFocus(): void {
  held?.stop();
}
