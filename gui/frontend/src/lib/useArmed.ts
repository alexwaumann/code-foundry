import { useEffect, useState } from "react";

/** How long a guarded request's Confirm stays off, from its content showing and from each press. */
export const CONFIRM_ARM_MS = 600;

/** The buttons a guarded request's wait keeps off: a press on one, once on, is the answer. */
const ANSWER = "[data-confirm-answer]";

/**
 * Whether a request's Confirm can be pressed: at once for the app's own; for a guarded one,
 * once CONFIRM_ARM_MS have passed with no key or pointer pressed or let go and nothing still
 * down, so neither a press begun on something else nor a run of presses can end on it. Once
 * on, a pointer press anywhere but the answers starts the wait again. Keys do not: Tab
 * has to reach Confirm, and ⌘Enter press it. A change of `again` starts it again too.
 * Here rather than in components/confirm: the dialog frame (components/ui/dialog.tsx) uses it.
 */
export function useArmed(guarded: boolean, again?: unknown): boolean {
  const [armed, setArmed] = useState(!guarded);
  // A content that becomes guarded, or whose `again` changes, is off from its first render: an
  // effect would leave one frame in which it takes a press.
  const [seen, setSeen] = useState({ guarded, again });
  if (seen.guarded !== guarded || !Object.is(seen.again, again)) {
    setSeen({ guarded, again });
    setArmed(!guarded);
  }
  useEffect(() => {
    if (!guarded) return;
    const held = new Set<string>();
    let on = false;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const restart = () => {
      clearTimeout(wait);
      on = false;
      setArmed(false);
      wait = setTimeout(() => {
        if (held.size > 0) return;
        on = true;
        setArmed(true);
      }, CONFIRM_ARM_MS);
    };
    const released = () => {
      if (!on) restart();
    };
    const keyDown = (e: KeyboardEvent) => {
      held.add(e.code);
      if (!on) restart();
    };
    const keyUp = (e: KeyboardEvent) => {
      // macOS sends no keyup for a key released while Command is down.
      if (e.key === "Meta") held.clear();
      held.delete(e.code);
      released();
    };
    const pointerDown = (e: Event) => {
      held.add("pointer");
      if (!on || !(e.target instanceof Element && e.target.closest(ANSWER))) restart();
    };
    const pointerUp = () => {
      held.delete("pointer");
      released();
    };
    // A press begun outside the window's documents (in a page) shows only in `buttons`.
    const pointerMove = (e: PointerEvent) => {
      if (e.buttons !== 0) pointerDown(e);
      else if (held.has("pointer")) pointerUp();
    };
    const lost = () => {
      held.clear();
      released();
    };
    const listen: [string, EventListener][] = [
      ["keydown", keyDown as EventListener],
      ["keyup", keyUp as EventListener],
      ["pointerdown", pointerDown],
      ["pointerup", pointerUp],
      ["pointercancel", pointerUp],
      ["pointermove", pointerMove as EventListener],
    ];
    for (const [type, fn] of listen) window.addEventListener(type, fn, true);
    window.addEventListener("blur", lost);
    restart();
    return () => {
      clearTimeout(wait);
      for (const [type, fn] of listen) window.removeEventListener(type, fn, true);
      window.removeEventListener("blur", lost);
    };
    // `again` changing starts the wait over: what the button does has changed (a push to the pull request).
  }, [guarded, again]);
  return armed;
}
