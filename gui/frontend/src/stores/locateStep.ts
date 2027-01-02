/**
 * project.locate's folder step for a caller's ask (internal/command locateStep): the palette at the
 * command's folder prompt, with the project the call names in its context, as Locate Project
 * Folder… opens after the project is picked.
 */
import { openAsked } from "./askedDialog";
import { projectContext } from "./context";
import { paletteOpen } from "./gotoPick";
import { openPaletteAsk } from "./paletteAsk";
import { useProjectsStore } from "./projects";

export const LOCATE_COMMAND = "project.locate";

const known = (id: string) => id in useProjectsStore.getState().byId;

/** ShowView project.locate: the folder step for its project. The user's palette, open for anything, is busy. */
export function presentAskedLocate(params: Readonly<Record<string, string>> | undefined): void {
  const projectId = params?.project ?? "";
  openAsked(params, paletteOpen, (asked) => {
    if (!known(projectId)) return "the window does not list that project yet";
    openPaletteAsk(LOCATE_COMMAND, projectContext(projectId), asked, {
      present: () => known(projectId),
      subscribe: (changed) => useProjectsStore.subscribe(changed),
      goneWhy: "the project was removed while its folder step was open",
      failed: "Could not locate the project folder",
    });
    return null;
  });
}
