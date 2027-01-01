/**
 * openDialog in a plugin's page (@cf/ui), as the app has it (lib/openDialog.ts): the page's Dialog
 * (./dialog.tsx) drawn by an outlet that this library mounts by itself as the page opens its first
 * one, a React root of its own at the end of the page's body. The page's own providers do not reach
 * it, so a dialog gets what it needs in its props.
 *
 *   const Rename = defineDialog<{ name: string }, string>(({ props, resolve }) => <DialogContent>…</DialogContent>)
 *   const r = await openDialog(Rename, { name: "v0.30.0" })
 */
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Dialog } from "@/components/ui/page-dialog";
import { DialogOutlet } from "@/lib/DialogOutlet";
import type { DialogResult } from "@/lib/dialogResult";
import type { DialogDefinition, OpenDialogOptions } from "@/lib/dialogDefinition";
import { openDialog as openInOutlet } from "@/lib/openDialog";

export { defineDialog, useBeforeClose, type BeforeClose, type DialogDefinition, type DialogRenderProps, type OpenDialogOptions } from "@/lib/dialogDefinition";
// DialogResult and DialogCancelReason come with the Dialog (./dialog.tsx).
export { DialogError, type DialogErrorCode } from "@/lib/dialogResult";

let mounted = false;

function mountOutlet(): void {
  if (mounted) return;
  mounted = true;
  const root = document.createElement("div");
  root.dataset.dialogOutlet = "";
  document.body.append(root);
  createRoot(root).render(createElement(DialogOutlet, { Dialog }));
}

/**
 * Shows the dialog with `props` over the whole app, and gives what it answered (resolved) or why it
 * has none (cancelled, with the reason). It rejects with a DialogError when it could not ask: the
 * same dialog open already (`busy`), the app refused (`refused`: the page is not in front, or one of
 * the app's dialogs shows), no window opened (`no-window`), or no definition (`invalid`).
 */
export function openDialog<P, R>(definition: DialogDefinition<P, R>, props: P, options?: OpenDialogOptions): Promise<DialogResult<R>> {
  mountOutlet();
  return openInOutlet(definition, props, options);
}
