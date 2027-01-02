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
import { andList } from "../asksThread";
import { legible, tildePath } from "../requests";
import { describeWorkspace } from "./projectRules";
import { appDialog } from "../appDialogs";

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

/** findWorkspace (file.open-in's lookup and others): id, or name in any case. */
export function findWorkspace(world: World, ref: string): MockWorkspace {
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
  appDialog("workspace.new", {
    view: "workspace.new",
    name: "the New Workspace dialog",
    shows: "workspace.list",
    params: (_w, call, values) => {
      const given = (n: string) => values[n] !== undefined && (call.given?.has(n) ?? true);
      for (const n of ["root", "primary"]) if (given(n)) throw new CommandError("invalid", `argument "${n}": the New Workspace dialog does not ask for ${n}: give it without ask`);
      const params: Record<string, string> = {};
      for (const n of ["name", "projects"]) if (given(n)) params[n] = values[n] ?? "";
      return params;
    },
  });
  return [
    verb("workspace.new", {
      run: (_ctx, a) => {
        const members = splitList(a.projects ?? "");
        if (members.length === 0 && !(a.root ?? "")) throw new CommandError("invalid", 'argument "projects": name at least one project (or a root), or pass ask for the New Workspace dialog');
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
      confirmIf: (_ctx, a) => (a["remove-project"] ?? "") !== "",
      confirm: (ctx, a) => {
        const removed = splitList(a["remove-project"] ?? "");
        if (removed.length === 0) return "";
        const named = (a.workspace ?? "").trim();
        const ref = (named === "active" ? "" : named) || (ctx?.activeWorkspaceId ?? "");
        if (!ref) return "";
        const w = [...world.workspaces.values()].find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
        if (!w) return "";
        const them = removed.length > 1 ? "their threads keep their checkouts; new threads in the workspace no longer check them out." : "its threads keep their checkouts; new threads in the workspace no longer check it out.";
        const q = `Remove ${andList(removed.map((p) => legible(name(p))))} from workspace ${legible(w.name)}? Nothing on disk is deleted, and ${them}`;
        // The rest of the call waits with it, and a yes carries it out. A question cannot refuse, so a character that the user would not see is written out.
        const adds = splitList(a["add-project"] ?? "");
        const also = [
          ...(a.name ? [`renames it to ${legible(a.name)}`] : []),
          ...(adds.length === 1 ? [`adds the project ${legible(name(adds[0] ?? ""))}`] : []),
          ...(adds.length > 1 ? [`adds the projects ${andList(adds.map((p) => legible(name(p))))}`] : []),
          ...(a.primary ? [`sets where new threads start to ${legible(name(a.primary))}`] : []),
          ...(a.root ? [`points its root at ${legible(tildePath(a.root))}`] : []),
        ];
        return also.length > 0 ? `${q} The same call also ${andList(also)}.` : q;
      },
      run: (ctx, a) => {
        const ref = wsRef(ctx, a);
        const e = { name: (a.name ?? "").trim(), remove: splitList(a["remove-project"] ?? ""), add: splitList(a["add-project"] ?? ""), primary: a.primary ?? "", root: a.root ?? "" };
        if (!e.name && e.remove.length === 0 && e.add.length === 0 && !e.primary && !e.root) {
          throw new CommandError("invalid", "invalid argument: workspace: say what to change: --name, --add-project, --remove-project, --primary or --root");
        }
        // Every part checked, then all of them or none.
        const w = world.editWorkspace(ref, e);
        const did = [...(e.remove.length > 0 ? [`removed ${e.remove.map(name).join(", ")}`] : []), ...(e.add.length > 0 ? [`added ${e.add.map(name).join(", ")}`] : [])];
        const msg = `workspace ${describe(world, w)}`;
        return workspaceOut(world, did.length > 0 ? `${did.join(", ")}; ${msg}` : msg, w);
      },
    }),
    verb("workspace.rename", {
      run: (ctx, a) => {
        const w = world.editWorkspace(wsRef(ctx, a), { name: a.name ?? "", remove: [], add: [] });
        return workspaceOut(world, `renamed workspace ${describe(world, w)}`, w);
      },
    }),
    verb("workspace.remove", {
      confirm: (_ctx, a) => {
        const w = [...world.workspaces.values()].find((x) => x.id === a.workspace || x.name.toLowerCase() === (a.workspace ?? "").toLowerCase());
        if (!w) return "";
        const question = `Remove the workspace “${w.name}”?`;
        if (w.rootPath) return [question, `Its root folder ${tildePath(w.rootPath)} stays with everything in it. The projects stay.`];
        return [question, "Its instructions and skills are deleted. This cannot be undone. The projects stay."];
      },
      run: (_ctx, a) => {
        world.removeWorkspace(a.workspace ?? "");
        return `removed workspace ${a.workspace ?? ""}`;
      },
    }),
  ];
}
