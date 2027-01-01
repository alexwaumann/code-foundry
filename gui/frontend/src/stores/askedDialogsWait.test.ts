import { beforeEach, expect, it } from "vitest";
import { answerConfirm, requestConfirm, useConfirmStore } from "./confirm";
import { useActionDialogStore } from "./actionDialog";
import { useAddProjectStore } from "./addProject";
import { usePublishDialogStore } from "./publish";
import { useSnoozeDialogStore } from "./snoozeDialog";
import { useNewWorkspaceDialogStore } from "./workspaceActions";
import "@/components/dialog/AppDialogOutlet";
import { defineDialog, openDialog } from "@/lib/openDialog";

/** A dialog that a call opened (lib/openDialog.ts), taken back by its signal. */
const Opened = defineDialog(() => null);
let taken = new AbortController();

const shown = () => useConfirmStore.getState().pending?.message;
const settled = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  useConfirmStore.setState({ pending: null });
});

// The dialogs that ask opens: a page's guarded question would come up over one, and over what the
// user types in it.
it.each([
  ["Add Project", () => { useAddProjectStore.setState({ open: true }); }, () => { useAddProjectStore.setState({ open: false }); }],
  ["Publish", () => { usePublishDialogStore.setState({ open: true }); }, () => { usePublishDialogStore.setState({ open: false }); }],
  ["New Workspace", () => { useNewWorkspaceDialogStore.setState({ open: true }); }, () => { useNewWorkspaceDialogStore.setState({ open: false }); }],
  ["the action editor", () => { useActionDialogStore.setState({ editor: { given: {} } as never }); }, () => { useActionDialogStore.setState({ editor: null }); }],
  ["Snooze", () => { useSnoozeDialogStore.setState({ open: true }); }, () => { useSnoozeDialogStore.setState({ open: false }); }],
  ["a dialog that a call opened", () => { taken = new AbortController(); void openDialog(Opened, undefined, { signal: taken.signal }); }, () => { taken.abort(); }],
])("a page's guarded question waits while %s is open", async (_name, open, close) => {
  open();
  void requestConfirm({ title: "Change", message: "one", confirmLabel: "Change", guarded: true });
  expect(shown()).toBeUndefined();
  close();
  await settled();
  expect(shown()).toBe("one");
  answerConfirm(false);
});
