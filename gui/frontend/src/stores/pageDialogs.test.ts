import { afterEach, expect, it } from "vitest";
import { addPageDialog, pageDialogOnTop, usePageDialogsStore, type PageDialog } from "./pageDialogs";

const dialog = (docId: string, key: string): PageDialog => ({
  id: `${docId}:${key}`, docId, key, opened: true, drawn: true, inPane: false, native: () => undefined, request: () => undefined,
});

/** A modal layer as the app draws one (components/ui/dialog.tsx, PageDialogs.tsx): the last is on top. */
function layer(pluginDialog?: string): HTMLElement {
  const el = document.createElement("div");
  el.dataset.slot = "dialog-content";
  el.dataset.state = "open";
  if (pluginDialog) el.dataset.pluginDialog = pluginDialog;
  document.body.append(el);
  return el;
}

afterEach(() => {
  usePageDialogsStore.setState({ list: [] });
  document.body.replaceChildren();
});

// The window says a page's question is its dialog's child only for the page whose dialog is on top,
// with nothing of the app's over it: never from what the page says.
it("finds the page whose own dialog is on top", () => {
  expect(pageDialogOnTop("d1")).toBe(false);
  addPageDialog(dialog("d1", "edit"));
  layer("d1:edit");
  expect(pageDialogOnTop("d1")).toBe(true);
  expect(pageDialogOnTop("d2")).toBe(false);
  // Another page's dialog over it.
  addPageDialog(dialog("d2", "pick"));
  layer("d2:pick");
  expect(pageDialogOnTop("d1")).toBe(false);
  expect(pageDialogOnTop("d2")).toBe(true);
  // One of the app's own dialogs over both.
  const app = layer();
  expect(pageDialogOnTop("d2")).toBe(false);
  app.remove();
  expect(pageDialogOnTop("d2")).toBe(true);
});
