/**
 * The menus' half of the way back (shell/keyboardReturn.ts has the dialogs' and the palette's), in a
 * file of its own because a page's menus (@cf/ui) run it too, and a page has none of the app's stores.
 *
 * A menu whose component takes its close over (it runs the pick once the menu has gone, and puts
 * the keyboard on its row) can leave the keyboard on nothing; the dialog its pick opens would then
 * note nothing. The menu hands it back where the user was instead (menuClosed): its trigger, else
 * what had the keyboard before it opened. A ring shows where the keyboard goes back only when the
 * user came by keyboard: a way back after Escape would draw one after every click otherwise.
 */
import { lastInputWasKeyboard } from "@/lib/inputModality";
import { keyboardFrom } from "@/shell/keyboardAt";

/** A dialog or menu on its way out: what is in it takes the keyboard no more. */
const GOING = '[role="dialog"][data-state="closed"], [role="alertdialog"][data-state="closed"], [role="menu"][data-state="closed"]';

/** Whether `to` may take the keyboard: there, and not in what is going or out of reach. */
export function takes(to: Element): to is HTMLElement {
  return to instanceof HTMLElement && to !== to.ownerDocument.body && to.isConnected && !to.closest(GOING) && !to.closest("[inert]");
}

/** Gives `to` the keyboard, with a ring only for one who came by keyboard; whether it took it. */
export function hand(to: Element | null, ring: boolean): boolean {
  if (to === null || !takes(to)) return false;
  to.focus({ preventScroll: true, focusVisible: ring });
  return to.ownerDocument.activeElement === to;
}

/**
 * The trigger of the menu `el` is in, which Radix hands the keyboard back to: what stands for `el`
 * once its menu has gone. Null outside a menu, and for a context menu, which has none.
 */
export function menuTrigger(el: Element): Element | null {
  const menu = el.closest('[role="menu"][aria-labelledby]');
  const trigger = menu ? el.ownerDocument.getElementById(menu.getAttribute("aria-labelledby") ?? "") : null;
  return trigger && !menu?.contains(trigger) ? trigger : null;
}

/** `el`, then the triggers of the menus it is in, nearest first (a submenu's trigger is in the menu above). */
export function menuWayBack(el: Element): Element[] {
  const way = [el];
  for (let t = menuTrigger(el); t !== null && way.length < 8; t = menuTrigger(t)) way.push(t);
  return way;
}

/**
 * Whether `active` is the frame of a modal dialog that `from` (the menu's trigger, or what had the
 * keyboard before it) is in: the keyboard fell to it as the menu went. The menu is gone before its
 * close autofocus runs, with the keyboard on nothing meanwhile, and the dialog's trap takes it into
 * its frame when anything in the dialog is redrawn then (a list's update, on a busy Mac). That frame
 * is no place the user was, so the keyboard goes on from there as from nothing.
 */
function caught(active: Element, from: Element | null): boolean {
  return from !== null && active.matches('[role="dialog"], [role="alertdialog"]') && active !== from && active.contains(from);
}

/** What had the keyboard as each open menu took it, until that menu closes. Weak: a menu that went while the keyboard was away keeps nothing alive. */
const beforeMenu = new WeakMap<Element, Element>();

/**
 * The menu whose content is `content` took the keyboard from `from` (the focus event's
 * relatedTarget). The first time, as it opens, that is what had the keyboard before it: never
 * something in a menu (focus coming back from its submenu).
 */
export function menuFocused(content: Element, from: Element | null): void {
  if (beforeMenu.has(content)) return;
  const at = keyboardFrom(from);
  if (at === null || at === content.ownerDocument.body || content.contains(at) || at.closest('[role="menu"]')) return;
  beforeMenu.set(content, at);
}

/**
 * The menu whose content is `content` closed with the keyboard in its document (its close
 * autofocus), and forgets what it noted. Returns whether Radix's own hand back to its trigger is
 * not to run.
 *
 * Where its pick put the keyboard somewhere real (a dialog it opened), it stays there: Radix hands
 * it to the trigger once the menu has faded out, which is behind that dialog by then, and a page's
 * dialog (pagelib/dialog.tsx) keeps no trap to take it back. `tookOver`: its component took the
 * close over (it prevented Radix's hand back). Where that left the keyboard on nothing, it goes
 * back to the menu's trigger, else to what had it before the menu opened.
 */
export function menuClosed(content: Element, tookOver: boolean): boolean {
  const was = beforeMenu.get(content) ?? null;
  beforeMenu.delete(content);
  const doc = content.ownerDocument;
  const active = doc.activeElement;
  if (active !== null && active !== doc.body && !content.contains(active) && !caught(active, menuTrigger(content) ?? was)) return true;
  if (!tookOver) return false;
  const ring = lastInputWasKeyboard();
  if (!hand(menuTrigger(content), ring)) hand(was, ring);
  return true;
}
