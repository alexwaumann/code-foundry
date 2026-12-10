/**
 * Workspaces (part of the projects area, mock/areas/projects.ts): WorkspaceService and the
 * workspace.* commands, as internal/api/workspace.go and internal/command/commands_workspace*.go,
 * over World's workspace store (its rules: mock/areas/projectRules.ts).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { create, toJsonString } from "@bufbuild/protobuf";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { ListWorkspacesResponseSchema, WorkspaceSchema, type WorkspaceService } from "../../src/gen/codefoundry/v1/workspace_pb";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import type { InvokeOut } from "../gitops";
import type { MockWorkspace, World } from "../world";
import type { AreaService } from "./area";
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

/** A command's answer: the message and the Workspace as JSON. */
export function workspaceOut(world: World, message: string, w: MockWorkspace): InvokeOut {
  return { message, resultJson: toJsonString(WorkspaceSchema, create(WorkspaceSchema, world.workspaceMsg(w))) };
}

/** findWorkspace (the reveal and open commands' lookup): id, or name in any case. */
function findWorkspace(world: World, ref: string): MockWorkspace {
  const w = [...world.workspaces.values()].find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
  if (!w) throw new ConnectError(`workspace ${ref} not found (code-foundry workspace list)`, Code.NotFound);
  return w;
}

/** The workspace arg, else the active workspace. */
function wsRef(ctx: UiContext | undefined, args: Record<string, string>): string {
  const ref = (args.workspace ?? "").trim() || (ctx?.activeWorkspaceId ?? "");
  if (!ref) throw new CommandError("invalid", "name the workspace (an id or a name)");
  return ref;
}

const splitList = (s: string) =>
  s
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

export function workspaceCommands(world: World): CommandEntry[] {
  const name = projectNamer(world);
  const inWorkspaceView = (ctx: UiContext | undefined) => Boolean(ctx?.activeWorkspaceId) || !ctx?.activeView || ctx.activeView === "projects";
  return [
    verb("workspace.new", {
      run: (_ctx, a) => {
        const members = splitList(a.projects ?? "");
        if (members.length === 0 && !(a.root ?? "")) throw new CommandError("invalid", 'argument "projects": name at least one project (or a root)');
        const w = world.addWorkspace(a.name ?? "", members, { root: a.root ?? "", primary: a.primary ?? "" });
        return Promise.resolve(workspaceOut(world, `created workspace ${describe(world, w)}`, w));
      },
    }),
    verb("workspace.list", {
      run: () => {
        const list = world.workspaceList();
        const json = toJsonString(ListWorkspacesResponseSchema, create(ListWorkspacesResponseSchema, { workspaces: list.map((w) => world.workspaceMsg(w)) }));
        return Promise.resolve({ message: list.length === 0 ? "no workspaces" : list.map((w) => describe(world, w)).join("\n"), resultJson: json });
      },
    }),
    verb("workspace.add-project", {
      run: (ctx, a) => {
        const w = world.addWorkspaceProject(wsRef(ctx, a), a.project ?? "");
        return Promise.resolve(workspaceOut(world, `added ${name(a.project ?? "")} to workspace ${describe(world, w)}`, w));
      },
    }),
    verb("workspace.remove-project", {
      confirm: (ctx, a) => {
        const ref = (a.workspace ?? "").trim() || (ctx?.activeWorkspaceId ?? "");
        if (!ref) return "";
        const w = [...world.workspaces.values()].find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
        return w ? `Remove ${name(a.project ?? "")} from workspace ${w.name}? Nothing on disk is deleted, and its threads keep their checkouts; new threads in the workspace no longer check it out.` : "";
      },
      run: (ctx, a) => {
        const w = world.removeWorkspaceProject(wsRef(ctx, a), a.project ?? "");
        return Promise.resolve(workspaceOut(world, `removed ${name(a.project ?? "")} from workspace ${describe(world, w)}`, w));
      },
    }),
    verb("workspace.rename", {
      run: (ctx, a) => {
        const w = world.renameWorkspace(wsRef(ctx, a), a.name ?? "");
        return Promise.resolve(workspaceOut(world, `renamed workspace ${describe(world, w)}`, w));
      },
    }),
    verb("workspace.set-primary", {
      run: (ctx, a) => {
        const w = world.setWorkspacePrimary(wsRef(ctx, a), a.primary ?? "");
        return Promise.resolve(workspaceOut(world, `workspace ${describe(world, w)}`, w));
      },
    }),
    verb("workspace.set-root", {
      run: (ctx, a) => {
        const w = world.setWorkspaceRoot(wsRef(ctx, a), a.root ?? "");
        return Promise.resolve(workspaceOut(world, `workspace ${describe(world, w)}`, w));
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
        if (!bundle) throw new CommandError("invalid", "name the editor app by its bundle id (worktree editors lists them)");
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

/** A store error as the RPC answers it (workspaceError). */
function rpc<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof CommandError) throw new ConnectError(err.message, { unavailable: Code.FailedPrecondition, invalid: Code.InvalidArgument, notfound: Code.NotFound }[err.kind]);
    throw err;
  }
}

export const workspaceService: AreaService<typeof WorkspaceService> = (world) => ({
  list: () => ({ workspaces: world.workspaceList().map((w) => world.workspaceMsg(w)) }),
  create: (req) => rpc(() => ({ workspace: world.workspaceMsg(world.addWorkspace(req.name, req.members, { root: req.rootPath, primary: req.defaultPrimary })) })),
  addProject: (req) => rpc(() => ({ workspace: world.workspaceMsg(world.addWorkspaceProject(req.workspace, req.project)) })),
  removeProject: (req) => rpc(() => ({ workspace: world.workspaceMsg(world.removeWorkspaceProject(req.workspace, req.project)) })),
  rename: (req) => rpc(() => ({ workspace: world.workspaceMsg(world.renameWorkspace(req.workspace, req.name)) })),
  setDefaultPrimary: (req) => rpc(() => ({ workspace: world.workspaceMsg(world.setWorkspacePrimary(req.workspace, req.defaultPrimary)) })),
  setRoot: (req) => rpc(() => ({ workspace: world.workspaceMsg(world.setWorkspaceRoot(req.workspace, req.rootPath)) })),
  remove: (req) =>
    rpc(() => {
      world.removeWorkspace(req.workspace);
      return {};
    }),
});
