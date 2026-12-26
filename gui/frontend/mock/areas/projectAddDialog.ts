/**
 * A page's project.add from a click waits for the user in the Add Project dialog, as
 * internal/command/commands_project_add_dialog.go: the window in front is named in a ShowView,
 * shows the dialog, and answers with project.added (src/stores/addProject.ts).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import type { InvokeOut } from "../gitops";
import { callSignal } from "../invoke";
import type { World } from "../world";
import { WindowDialogEnded, type AddProjectAnswer } from "../windowDialogs";
import { findWorkspace, workspaceOut } from "./projectWorkspaces";

/** AddProjectTabs: project.add --from, and the dialog's tab that it opens. */
export const ADD_PROJECT_TABS: Readonly<Record<string, string>> = { folder: "local", github: "github", new: "new" };

/** project.add's answer for a project: the project as project.list has it (areas/projects.ts projectOut). */
type ProjectOut = (world: World, message: string, id: string) => Promise<InvokeOut>;

/** The wait of a page's project.add, and project.added, the window's answer to it. */
export function addProjectDialog(world: World, projectOut: ProjectOut) {
  const notShown = (why: string) => new CommandError("unavailable", why, true, { why: "unavailable" });

  async function wait(ctx: UiContext | undefined, tab: string): Promise<InvokeOut> {
    let ans: AddProjectAnswer;
    try {
      ans = await world.addProjectDialogs.ask((id, window) => {
        world.emit({ intent: { case: "showView", value: { name: "project.add", params: { ...(tab && { tab }), id, window } } } });
      }, callSignal(ctx));
    } catch (err) {
      if (!(err instanceof WindowDialogEnded)) throw err;
      switch (err.why) {
        case "no-window":
          throw notShown("no app window is open to show the Add Project dialog: open the app (app.open), or add a folder or a repository that you name");
        case "gone":
          throw notShown("the window closed before anything was added in the Add Project dialog: nothing was added");
        case "busy":
          throw new CommandError("unavailable", "the window in front shows the Add Project dialog for a page already, which the user answers first", true, { why: "too-many" });
        case "timeout":
          // A clone started there may take longer still: what it adds reaches project.list.
          throw new CommandError("unavailable", "nothing was added in the Add Project dialog in time (10m0s): the dialog goes on, and project.list shows the project once the user adds it", true, { why: "running" });
        case "cancelled":
          throw new ConnectError("context canceled", Code.Canceled);
      }
    }
    if ("cancelled" in ans) return { message: "the user closed the Add Project dialog without adding anything", resultJson: JSON.stringify({ cancelled: true }) };
    if ("workspace" in ans) {
      const w = findWorkspace(world, ans.workspace);
      const out = await workspaceOut(world, `the user added the workspace ${w.name} (${w.id}) in the Add Project dialog`, w);
      return { message: out.message, resultJson: JSON.stringify({ workspace: JSON.parse(out.resultJson) as unknown }) };
    }
    const p = world.projects.get(ans.project);
    if (!p) throw new ConnectError(`the project that the user added (${ans.project}) is gone already`, Code.NotFound);
    return projectOut(world, `the user added ${p.name} (${p.id}) in the Add Project dialog`, p.id);
  }

  const added: CommandEntry = verb("project.added", {
    run: (_ctx, a) => {
      const id = a.id ?? "";
      const ans: AddProjectAnswer = a.answer === "project" ? { project: id } : a.answer === "workspace" ? { workspace: id } : { cancelled: true };
      if (!("cancelled" in ans) && !id) throw new CommandError("invalid", "invalid argument: id: a project or a workspace needs the id of the one that the user added");
      if (!world.addProjectDialogs.answered(a.dialog ?? "", a.window ?? "", ans)) {
        throw new ConnectError("no Add Project dialog waits for that answer: the page stopped waiting, and project.list has what was added", Code.FailedPrecondition);
      }
      return Promise.resolve({ message: "", resultJson: "" });
    },
  });

  return { wait, added };
}
