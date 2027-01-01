/**
 * The Remove Space dialog as a call opens it (components/shell/RemoveSpaceDialog.tsx): its tab's
 * menu, the palette or a key, and a caller's space.remove with ask.
 */
import { defineDialog } from "@/lib/openDialog";
import { openAskedDialog, showAsked } from "@/stores/askedOpenDialog";
import { useLayoutStore } from "@/stores/layout";
import { spaceByRef } from "@/stores/unheldGuards";
import { RemoveSpaceDialog, type RemoveSpaceGiven } from "./RemoveSpaceDialog";

export const RemoveSpace = defineDialog(RemoveSpaceDialog);

/**
 * Opens the dialog for a space, after the menu that asked has closed and handed back the focus.
 * False for a space that the window's layout does not have.
 */
export function openRemoveSpaceDialog(spaceId: string, given: RemoveSpaceGiven = {}): boolean {
  if (!useLayoutStore.getState().spaces[spaceId]) return false;
  queueMicrotask(() => {
    void showAsked(RemoveSpace, { spaceId, given, asked: null }, null);
  });
  return true;
}

/**
 * Remove Space from the palette or a key: the dialog that its tab's menu opens, on the space the call
 * names (an id, a unique id suffix or its name; default: the current one), so that the user is asked
 * one way wherever they start. False for the last space or one the window does not have: the daemon
 * then refuses as it does.
 */
export function presentRemoveSpace(args: Readonly<Record<string, string>> = {}): boolean {
  const layout = useLayoutStore.getState();
  if (layout.spaceOrder.length < 2) return false;
  const spaceId = args.space ? spaceByRef(args.space, layout) : layout.currentSpaceId;
  const to = args.to ? spaceByRef(args.to, layout) : "";
  return spaceId !== "" && openRemoveSpaceDialog(spaceId, { ...(to && { to }), ...(args.archive === "true" && { archive: true }) });
}

/** space.remove with ask (its ShowView): the dialog on what the call gave for the space's threads. */
export function presentAskedRemoveSpace(params: Readonly<Record<string, string>> | undefined): void {
  const spaceId = params?.space ?? "";
  const given: RemoveSpaceGiven = { ...(params?.to && { to: params.to }), ...(params?.archive === "true" && { archive: true }) };
  openAskedDialog(params, RemoveSpace, (asked) => (useLayoutStore.getState().spaces[spaceId] ? { spaceId, given, asked } : "the window does not have that space yet"));
}
