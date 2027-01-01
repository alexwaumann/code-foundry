/**
 * The publish dialog as a call opens it (components/publish/PublishDialog.tsx): project.publish's
 * presenter (the palette, a key), the project page's button, the index row's link, the project
 * menus, and a caller's project.publish with ask.
 */
import { defineDialog } from "@/lib/openDialog";
import { visibilityOrder, type Visibility } from "@/lib/publish";
import { openAskedDialog, showAsked } from "@/stores/askedOpenDialog";
import { useProjectsStore } from "@/stores/projects";
import { PublishDialog, type GivenPublish } from "./PublishDialog";

export const PublishToGitHub = defineDialog(PublishDialog);

/** project.publish's visibility as the dialog takes it: undefined for none or one it does not know. */
function givenVisibility(v: string | undefined): Visibility | undefined {
  return visibilityOrder.find((x) => x === v);
}

const known = (projectId: string) => projectId !== "" && useProjectsStore.getState().byId[projectId] !== undefined;

/**
 * Opens the publish dialog for a project, after a palette or menu that asked has closed and handed
 * back the focus. False when there is no such project, so that the command falls back to its prompts.
 */
export function openPublishDialog(projectId: string, given: GivenPublish = {}): boolean {
  if (!known(projectId)) return false;
  queueMicrotask(() => {
    void showAsked(PublishToGitHub, { projectId, given, asked: null }, null);
  });
  return true;
}

/** project.publish with ask (its ShowView): the dialog for its project, with what the call gave. */
export function presentAskedPublish(params: Readonly<Record<string, string>> | undefined): void {
  const projectId = params?.project ?? "";
  const given: GivenPublish = { owner: params?.owner, name: params?.name, visibility: givenVisibility(params?.visibility) };
  openAskedDialog(params, PublishToGitHub, (asked) => (known(projectId) ? { projectId, given, asked } : "the window does not list that project yet"));
}
