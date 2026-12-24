/**
 * Workspaces (part of the projects area, mock/areas/projects.ts): the workspace.*
 * commands, as internal/api/workspace.go and internal/command/commands_workspace*.go, over World's workspace store (its rules: mock/areas/projectRules.ts).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import type { InvokeOut } from "../gitops";
import type { MockWorkspace, World } from "../world";
import { gitOpResult, editorApp, openEditorOp } from "./projectGitOps";
import { describeWorkspace } from "./projectRules";

/** Registry.projectNamer: a project id's name, else the ref as given. */
export function projectNamer(world: World): (id: string) => string {
  return (id) => world.projects.get(id)?.name ?? id;
}

/** describeWorkspace over World's workspace. */
export function describe(world: World, w: MockWorkspace): string {
  const m = world.workspaceMsg(w);
  return describeWorkspace({ id: w.id, name: w.name, members: m.members ?? [], defaultPrimary: w.defaultPrimary, rootPath: w.rootPath, rootMissing: w.rootMissing ?? false, managedDir: world.managedDirOf(w) }, projectNamer(world));
}

/** A command's answer: the message and the workspace as workspace.list has it now. */
export async function workspaceOut(world: World, message: string, w: MockWorkspace): Promise<InvokeOut> {
  const { items } = (await world.operationResult("workspace.list", { workspace: w.id })) as { items: unknown[] };
  return { message, resultJson: JSON.stringify(items[0]) };
}

/** findWorkspace (the reveal and open commands' lookup): id, or name in any case. */
function findWorkspace(world: World, ref: string): MockWorkspace {
  const w = [...world.workspaces.values()].find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
  if (!w) throw new ConnectError(`workspace ${ref} not found (code-foundry workspace list)`, Code.NotFound);
  return w;
}

/** The workspace arg (`active` for the active one, a row's), else the active workspace. */
function wsRef(ctx: UiContext | undefined, args: Record<string, string>): string {
  const named = (args.workspace ?? "").trim();
  const ref = (named === "active" ? "" : named) || (ctx?.activeWorkspaceId ?? "");
  if (!ref) throw new CommandError("invalid", "name the workspace (an id or a name)");
  return ref;
}

const splitList = (s: string) =>
  s
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter(Boolean);

/**
 * The workspace.* commands. addFolder is workspace.new with only a root: the repositories in it
 * become projects (areas/projects.ts).
 */
export function workspaceCommands(world: World, addFolder: (root: string, name: string, primary: string) => Promise<InvokeOut>): CommandEntry[] {
  const name = projectNamer(world);
  const inWorkspaceView = (ctx: UiContext | undefined) => Boolean(ctx?.activeWorkspaceId) || !ctx?.activeView || ctx.activeView === "projects";
  return [
    verb("workspace.new", {
      run: (_ctx, a) => {
        const members = splitList(a.projects ?? "");
        if (members.length === 0 && !(a.root ?? "")) throw new CommandError("invalid", 'argument "projects": name at least one project (or a root)');
        if (members.length === 0) return addFolder(a.root ?? "", a.name ?? "", a.primary ?? "");
        if (!(a.name ?? "").trim()) throw new CommandError("invalid", 'argument "name": name the workspace');
        const w = world.addWorkspace(a.name ?? "", members, { root: a.root ?? "", primary: a.primary ?? "" });
        return workspaceOut(world, `created workspace ${describe(world, w)}`, w);
      },
    }),
    verb("workspace.list", {
      run: async (_ctx, a) => {
        // The read takes an id; a person writes a name too.
        const ref = (a.workspace ?? "").trim();
        const list = ref ? [findWorkspace(world, ref)] : world.workspaceList();
        const json = JSON.stringify(await world.operationResult("workspace.list", ref ? { workspace: list[0]?.id ?? "" } : {}));
        return { message: list.length === 0 ? "no workspaces" : list.map((w) => describe(world, w)).join("\n"), resultJson: json };
      },
    }),
    verb("workspace.edit", {
      // Only taking a project out asks: nothing else here loses anything.
      confirm: (ctx, a) => {
        if (!(a["remove-project"] ?? "")) return "";
        const named = (a.workspace ?? "").trim();
        const ref = (named === "active" ? "" : named) || (ctx?.activeWorkspaceId ?? "");
        if (!ref) return "";
        const w = [...world.workspaces.values()].find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
        return w ? `Remove ${name(a["remove-project"] ?? "")} from workspace ${w.name}? Nothing on disk is deleted, and its threads keep their checkouts; new threads in the workspace no longer check it out.` : "";
      },
      run: (ctx, a) => {
        const ref = wsRef(ctx, a);
        const add = a["add-project"] ?? "", rm = a["remove-project"] ?? "", primary = a.primary ?? "", root = a.root ?? "";
        if (!add && !rm && !primary && !root) throw new CommandError("invalid", "invalid argument: workspace: say what to change: --add-project, --remove-project, --primary or --root");
        // In this order, stopping at the first refusal.
        let w: MockWorkspace | undefined;
        const did: string[] = [];
        if (add) {
          w = world.addWorkspaceProject(ref, add);
          did.push(`added ${name(add)}`);
        }
        if (rm) {
          w = world.removeWorkspaceProject(ref, rm);
          did.push(`removed ${name(rm)}`);
        }
        if (primary) w = world.setWorkspacePrimary(ref, primary);
        if (root) w = world.setWorkspaceRoot(ref, root);
        if (!w) throw new CommandError("invalid", "invalid argument: workspace: say what to change");
        const msg = `workspace ${describe(world, w)}`;
        return workspaceOut(world, did.length > 0 ? `${did.join(", ")}; ${msg}` : msg, w);
      },
    }),
    verb("workspace.rename", {
      run: (ctx, a) => {
        const w = world.renameWorkspace(wsRef(ctx, a), a.name ?? "");
        return workspaceOut(world, `renamed workspace ${describe(world, w)}`, w);
      },
    }),
    verb("workspace.remove", {
      confirm: (_ctx, a) => {
        const w = [...world.workspaces.values()].find((x) => x.id === a.workspace || x.name.toLowerCase() === (a.workspace ?? "").toLowerCase());
        if (!w) return "";
        if (w.rootPath) return `Remove workspace ${w.name}? Its root folder ${w.rootPath} and everything in it stay; only the workspace and its links go.`;
        return `Remove workspace ${w.name}? Its instructions and skills are deleted too.`;
      },
      run: (_ctx, a) => {
        world.removeWorkspace(a.workspace ?? "");
        return `removed workspace ${a.workspace ?? ""}`;
      },
    }),
    verb("workspace.reveal", {
      when: inWorkspaceView,
      run: (ctx, a) => {
        const dir = world.workspaceDirOf(findWorkspace(world, wsRef(ctx, a)));
        return Promise.resolve({ message: `revealed ${dir}`, resultJson: JSON.stringify({ path: dir }) });
      },
    }),
    verb("workspace.open.editor", {
      when: inWorkspaceView,
      run: async (ctx, a) => {
        const ref = wsRef(ctx, a);
        const bundle = (a.app ?? "").trim();
        if (!bundle) throw new CommandError("invalid", "name the editor app by its bundle id (editor list lists them)");
        const w = findWorkspace(world, ref);
        let app: ReturnType<typeof editorApp>;
        try {
          app = editorApp(bundle);
        } catch (err) {
          // installedEditor's refusal is the command's ArgError, without the store's prefix.
          throw err instanceof CommandError ? new CommandError("invalid", err.message.replace(/^invalid argument: /, "")) : err;
        }
        const dir = world.workspaceDirOf(w);
        const op = await openEditorOp(world, dir, "", 0, app.bundleId);
        gitOpResult(op);
        return { message: `opened ${dir} in ${app.name}`, resultJson: JSON.stringify({ path: dir, app: app.bundleId }) };
      },
    }),
  ];
}
