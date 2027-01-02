/**
 * A page that the user's own act brought to the front of the focused pane takes the keyboard, as
 * one does after a key, the palette or a click on its tab (a focus request, which a pane serves by
 * moving the keyboard into its active tab and asking its page: shell/pageKeyboard.ts). Two acts
 * asked nothing:
 *
 * - A command the window runs for the user from a button or a menu (the Pull Requests row, a
 *   pane's "+", a link in a thread). Its tab came to the front and the keyboard stayed on the
 *   button, so the arrows did nothing in the page it showed.
 * - A page's act that opened a tab with the focus, after the user's press in the page (a pull
 *   request opened from the list). The page that had the keyboard went behind the new tab, and
 *   the shell took the keyboard back.
 *
 * Only the page is asked, never the pane: a tab of the shell's own decides where its keyboard goes
 * (a thread opened from a search puts it in its find bar, and one a row's tag opened leaves the
 * prompt alone). What a thread, the CLI or a page opens without the user's press still leaves the
 * keyboard where it is (#1559): the window does not run those commands, and a page's act needs
 * the press.
 *
 * Only the tab that the act's reply names is asked (InvokeCommandResponse.layout_tab, which the
 * daemon gives a navigation when it took the user's focus), never whichever tab comes to the front
 * next: that may be another act's, a thread's or the user's click. A reply that names none (an
 * older daemon) moves nothing. Nor a page's act that named its own tab and left the keyboard in it:
 * the page moved itself (project.open from a click in it), and asking would take the keyboard out of
 * it and give it back.
 */
import { afterRev, layoutResultOf } from "./commands";
import { keyboardInTab } from "./keyboardFollows";
import { askPageKeyboard } from "./pageKeyboard";
import type { OpenedTab } from "@/api/pageAct";
import { watchCommands } from "@/stores/commands";
import { useLayoutStore } from "@/stores/layout";
import { focusedTab } from "@/stores/selectionBridge";
import { useShellViewStore } from "@/stores/shellView";

function frontTab(): string {
  return focusedTab(useLayoutStore.getState())?.id ?? "";
}

/**
 * The keyboard to the page of `tabId` once the layout holds `rev`, if the tab is then in front of
 * the focused pane. Not when something asked for the keyboard after the commit arrived: a key's
 * own presenter moves it once the commit is in (keyPresenters thenFocus), and its pane asks the
 * page then. Nor when the tab is the one that acted (`own`) and has the keyboard.
 */
async function follow(tabId: string, rev: number, own = false): Promise<void> {
  await afterRev(rev);
  const asked = useShellViewStore.getState().focusRequest.seq;
  // A presenter's .then runs in the microtasks after this one; a task later it has run.
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (useShellViewStore.getState().focusRequest.seq !== asked) return;
  const tab = focusedTab(useLayoutStore.getState());
  if (tab?.id === tabId && !(own && keyboardInTab(tabId))) askPageKeyboard(tabId);
}

/** Whether data is a NavigationResult whose tab took the focus. */
function tookFocus(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { focused?: unknown }).focused === true;
}

function parsed(json: string): unknown {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

/**
 * Watches the commands the window runs for the user (stores/commands.ts watchCommands). A command
 * that put a tab in front of the focused pane asks its page for the keyboard, and so does a layout
 * verb that opens a tab and found it open, and a navigation that took the focus to its tab, which
 * may have been in front already. One that names the tab in front without opening it (a tab's
 * menu: pin, rename; a click's optimistic focus, which moves the keyboard itself) asks nothing.
 */
export function startKeyboardFollowsOpen(): () => void {
  return watchCommands(() => {
    const before = frontTab();
    return (res) => {
      const layout = layoutResultOf(res.resultJson);
      const rev = res.layoutRevision ?? layout?.revision ?? 0;
      const tabId = res.layoutTab ?? layout?.tabId ?? "";
      if (rev > 0 && tabId !== "" && (tabId !== before || layout?.existing === true || tookFocus(parsed(res.resultJson)))) void follow(tabId, rev);
      return false;
    };
  });
}

/**
 * For a page's act that opens a tab (pageAction.ts opensTab), which runs only after the user's
 * press in the page: the tab that its reply names, which took the focus, takes the keyboard
 * (PageAct.opened). `from`: the tab of the page that acted, if it is in one.
 */
export function keyboardToOpened(tab: OpenedTab, from = ""): void {
  if (tab.tabId !== "" && tab.revision > 0) void follow(tab.tabId, tab.revision, tab.tabId === from);
}
