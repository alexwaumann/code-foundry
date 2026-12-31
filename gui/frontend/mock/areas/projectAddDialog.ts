/**
 * project.add's dialog (commands_project_add.go, commands_project_add_dialog.go): with ask, the
 * Add Project dialog on the tab that `from` names. The window answers with dialog.answered done
 * and what the user added there (src/stores/addProject.ts), project:<id> or workspace:<id>.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { appDialog } from "../appDialogs";
import { parseGitHubInput } from "../../src/lib/githubRef";
import { CommandError } from "../errors";
import type { InvokeOut } from "../gitops";
import type { World } from "../world";
import { findWorkspace, workspaceOut } from "./projectWorkspaces";

/** AddProjectTabs: project.add --from, and the dialog's tab that it opens. */
export const ADD_PROJECT_TABS: Readonly<Record<string, string>> = { folder: "local", github: "github", new: "new" };

/** project.add with ask and a repository: the GitHub tab on it (commands_project_add.go repoParams). */
function repoParams(values: Record<string, string | undefined>): Record<string, string> {
  if (values.from !== undefined && values.from !== "github") throw new CommandError("invalid", `argument "from": a repository is shown on the GitHub tab: leave out from, or pass github`);
  const repo = values.repo ?? "";
  const parsed = parseGitHubInput(repo);
  if (parsed.kind !== "repo") throw new CommandError("invalid", `argument "repo": ${parsed.kind === "error" ? parsed.message : "use owner/repo or https://github.com/owner/repo"}`);
  return { tab: "github", repo };
}

/** project.add's answer for a project: the project as project.list has it (areas/projects.ts projectOut). */
type ProjectOut = (world: World, message: string, id: string) => Promise<InvokeOut>;

/** Gives project.add its dialog. */
export function addProjectDialog(projectOut: ProjectOut): void {
  appDialog("project.add", {
    view: "project.add",
    name: "the Add Project dialog",
    shows: "project.list",
    threads: true,
    params: (_world, call, values): Record<string, string> => {
      const given = (n: string) => values[n] !== undefined && (call.given?.has(n) ?? true);
      // The dialog asks for the folder: a call that has one needs no ask.
      if (given("path")) throw new CommandError("invalid", `argument "path": a call with path adds it without the Add Project dialog: leave out ask`);
      // A repository is shown on the GitHub tab, looked up; the clone is the user's click there.
      if (given("repo")) return repoParams(values);
      const tab = ADD_PROJECT_TABS[values.from ?? ""] ?? "";
      return tab ? { tab } : {};
    },
    resolve: async (world, value) => {
      const [kind, id = ""] = value.split(/:(.*)/s);
      if (kind === "workspace" && id) {
        const w = findWorkspace(world, id);
        const out = await workspaceOut(world, `the user added the workspace ${w.name} (${w.id}) in the Add Project dialog`, w);
        return { message: out.message, resultJson: JSON.stringify({ workspace: JSON.parse(out.resultJson) as unknown }) };
      }
      if (kind !== "project" || !id) throw new CommandError("invalid", `the Add Project dialog answers with project:<id> or workspace:<id>`);
      const p = world.projects.get(id);
      if (!p) throw new ConnectError(`the project that the user added (${id}) is gone already`, Code.NotFound);
      return projectOut(world, `the user added ${p.name} (${p.id}) in the Add Project dialog`, p.id);
    },
  });
}
