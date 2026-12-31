/**
 * Moves the keyboard into a pane's body: its page's focus root ([data-focus-root]), else the body
 * itself, focusable only for this once (focusable for good, any press on a blank spot of a tab
 * would take the keyboard out of its prompt).
 */
export function focusPaneBody(body: HTMLElement): void {
  const root = body.querySelector<HTMLElement>("[data-focus-root]");
  if (root) {
    root.focus({ preventScroll: true });
    return;
  }
  body.tabIndex = -1;
  body.addEventListener(
    "blur",
    () => {
      body.removeAttribute("tabindex");
    },
    { once: true },
  );
  body.focus({ preventScroll: true });
}
