/**
 * Workspaces (part of the projects area, mock/areas/projects.ts): the workspace.*
 * commands, as internal/api/workspace.go and internal/command/commands_workspace*.go, over World's workspace store (its rules: mock/areas/projectRules.ts).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import type { InvokeOut } from "../gitops";
import type { MockWorkspace, WorkspaceEdit, World } from "../world";
import { andList } from "../asksThread";
import { legible, tildePath } from "../requests";
import { describeWorkspace } from "./projectRules";
import { appDialog } from "../appDialogs";
import { showsToast, undoPrincipal } from "../undoCaller";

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

/** One thing that an edit changed, in the order an undo puts it back (internal/store/workspace undo.go Changes). */
interface Part { id: string; field: "member" | "primary" | "name" | "root"; before: string; after: string }

function changes(before: MockWorkspace, after: MockWorkspace): Part[] {
  const parts: Part[] = [];
  for (const id of before.members) if (!after.members.includes(id)) parts.push({ id, field: "member", before: "in", after: "out" });
  if (before.defaultPrimary !== after.defaultPrimary) parts.push({ id: "primary", field: "primary", before: before.defaultPrimary, after: after.defaultPrimary });
  for (const id of after.members) if (!before.members.includes(id)) parts.push({ id, field: "member", before: "out", after: "in" });
  if (before.name !== after.name) parts.push({ id: "name", field: "name", before: before.name, after: after.name });
  if (before.rootPath !== after.rootPath) parts.push({ id: "root", field: "root", before: before.rootPath, after: after.rootPath });
  return parts;
}

function current(w: MockWorkspace, p: Part): string {
  switch (p.field) {
    case "member": return w.members.includes(p.id) ? "in" : "out";
    case "primary": return w.defaultPrimary;
    case "name": return w.name;
    case "root": return w.rootPath;
  }
}

/**
 * out with the undo of the edit from before to after, recorded for the caller (Command.Undo): each
 * part is put back where it stands as the edit left it, and left as it is where it changed since.
 */
function withUndo(world: World, ctx: UiContext | undefined, command: string, label: string, before: MockWorkspace, after: MockWorkspace, out: InvokeOut): InvokeOut {
  const parts = changes(before, after);
  if (parts.length === 0) return out;
  const undoJson = world.undos.record(undoPrincipal(ctx), command, label, () => {
    const done: string[] = [], refused: { part: string; code: string; error: string }[] = [];
    for (const p of parts) {
      const w = world.workspaces.get(after.id);
      const now = w && current(w, p);
      if (!w) refused.push({ part: p.id, code: "not-found", error: `workspace ${after.name} is gone` });
      else if (now === p.before) done.push(p.id);
      else if (now !== p.after) refused.push({ part: p.id, code: "changed", error: `it is ${now ?? ""} since` });
      else {
        const e: WorkspaceEdit = p.field === "member" ? (p.before === "in" ? { add: [p.id], remove: [] } : { add: [], remove: [p.id] })
          : { add: [], remove: [], [p.field]: p.before };
        try {
          world.editWorkspace(w.id, e);
          done.push(p.id);
        } catch (err) {
          refused.push({ part: p.id, code: "failed", error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    return Promise.resolve({ done, refused });
  });
  return undoJson ? { ...out, undoJson } : out;
}

/** editLabel: what workspace.edit's call does, as its undo's toast says it. */
function editLabel(w: MockWorkspace, a: Record<string, string>, name: (id: string) => string): string {
  const of = `“${w.name}”`;
  const removed = splitList(a["remove-project"] ?? "").map(name), added = splitList(a["add-project"] ?? "").map(name);
  const renamed = (a.name ?? "").trim() !== "", primary = (a.primary ?? "") !== "", root = (a.root ?? "") !== "";
  if (added.length === 0 && !renamed && !primary && !root && removed.length > 0) return `Removed ${andList(removed)} from ${of}`;
  if (removed.length === 0 && !renamed && !primary && !root && added.length > 0) return `Added ${andList(added)} to ${of}`;
  if (removed.length === 0 && added.length === 0 && !primary && !root && renamed) return `Renamed ${of} to “${(a.name ?? "").trim()}”`;
  if (removed.length === 0 && added.length === 0 && !renamed && !root && primary) return `Changed where new threads start in ${of}`;
  return `Edited ${of}`;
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
  appDialog("workspace.edit", {
    view: "workspace.edit",
    name: "the Edit Workspace dialog",
    shows: "workspace.list",
    params: (_w, call, values) => {
      const given = (n: string) => values[n] !== undefined && (call.given?.has(n) ?? true);
      if (given("root")) throw new CommandError("invalid", 'argument "root": the Edit Workspace dialog does not ask for root: give it without ask');
      // The window names workspaces by id; one that does not exist is refused here, not in the dialog.
      const params: Record<string, string> = { workspace: findWorkspace(world, wsRef(call, values)).id };
      for (const n of ["name", "add-project", "remove-project", "primary"]) if (given(n)) params[n] = values[n] ?? "";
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
      // Only taking a project out asks: nothing else here loses anything. Not where the toast
      // offers the undo that puts it back (Undo.AskedUnlessToast).
      confirmIf: (ctx, a) => (a["remove-project"] ?? "") !== "" && !(showsToast(ctx) && undoPrincipal(ctx) !== ""),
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
      run: async (ctx, a) => {
        const ref = wsRef(ctx, a);
        const e = { name: (a.name ?? "").trim(), remove: splitList(a["remove-project"] ?? ""), add: splitList(a["add-project"] ?? ""), primary: a.primary ?? "", root: a.root ?? "" };
        if (!e.name && e.remove.length === 0 && e.add.length === 0 && !e.primary && !e.root) {
          throw new CommandError("invalid", "invalid argument: workspace: say what to change: --name, --add-project, --remove-project, --primary or --root");
        }
        const was = findWorkspace(world, ref);
        const before = { ...was, members: [...was.members] }, label = editLabel(was, a, name);
        // Every part checked, then all of them or none.
        const w = world.editWorkspace(ref, e);
        const did = [...(e.remove.length > 0 ? [`removed ${e.remove.map(name).join(", ")}`] : []), ...(e.add.length > 0 ? [`added ${e.add.map(name).join(", ")}`] : [])];
        const msg = `workspace ${describe(world, w)}`;
        return withUndo(world, ctx, "workspace.edit", label, before, w, await workspaceOut(world, did.length > 0 ? `${did.join(", ")}; ${msg}` : msg, w));
      },
    }),
    verb("workspace.rename", {
      run: async (ctx, a) => {
        const was = findWorkspace(world, wsRef(ctx, a));
        const before = { ...was, members: [...was.members] };
        const w = world.editWorkspace(was.id, { name: a.name ?? "", remove: [], add: [] });
        return withUndo(world, ctx, "workspace.rename", `Renamed “${before.name}” to “${(a.name ?? "").trim()}”`, before, w, await workspaceOut(world, `renamed workspace ${describe(world, w)}`, w));
      },
    }),
    verb("workspace.remove", {
      // Its undo puts it all back, the folder too: not where the toast offers it
      // (Undo.AskedUnlessToast).
      confirmIf: (ctx) => !(showsToast(ctx) && undoPrincipal(ctx) !== ""),
      confirm: (_ctx, a) => {
        const w = [...world.workspaces.values()].find((x) => x.id === a.workspace || x.name.toLowerCase() === (a.workspace ?? "").toLowerCase());
        if (!w) return "";
        const question = `Remove the workspace “${w.name}”?`;
        if (w.rootPath) return [question, `Its root folder ${tildePath(w.rootPath)} stays with everything in it. The projects stay.`];
        return [question, "Its folder goes to the Trash with its instructions and skills. The projects stay."];
      },
      run: (ctx, a) => {
        const gone = world.removeWorkspace(a.workspace ?? "");
        const out = { message: `removed workspace ${a.workspace ?? ""}`, resultJson: "" };
        const undoJson = world.undos.record(undoPrincipal(ctx), "workspace.remove", `Removed workspace “${gone.name}”`, () => {
          const done: string[] = [], refused: { part: string; code: string; error: string }[] = [];
          if (world.workspaces.has(gone.id)) done.push(gone.id);
          else if ([...world.workspaces.values()].some((x) => x.name.toLowerCase() === gone.name.toLowerCase())) {
            refused.push({ part: gone.id, code: "changed", error: `a workspace named “${gone.name}” was made since` });
          } else {
            world.restoreWorkspace(gone);
            done.push(gone.id);
          }
          return Promise.resolve({ done, refused });
        });
        return undoJson ? Promise.resolve({ ...out, undoJson }) : out.message;
      },
    }),
    // workspace.remove's way back: the mock's undo restores the workspace itself, and the
    // internal check refuses every other caller before this runs.
    verb("workspace.restore", {
      run: () => {
        throw new CommandError("refused", "workspace.restore runs only as an undo's way back");
      },
    }),
    // commands_workspace_instructions.go: composer.open in the workspace's folder, with the draft.
    verb("workspace.instructions.edit", {
      run: (ctx, a) => {
        const w = findWorkspace(world, wsRef(ctx, a));
        const raw: Record<string, string> = { workspace: w.id, primary: "workspace", text: instructionsDraft(world, w) };
        if (a.focus !== undefined) raw.focus = a.focus;
        return world.invoke("composer.open", ctx, raw);
      },
    }),
  ];
}

/** instructionsDraft (commands_workspace_instructions.go): where the instructions and skills are, ending where the user goes on. */
function instructionsDraft(world: World, w: MockWorkspace): string {
  const dir = (w.rootPath || world.managedDirOf(w)).replace(/\/+$/, "");
  const file = `${dir}/${w.instructions || "CLAUDE.md"}`;
  const rest = ` They reach every thread in the workspace, so keep them to what spans its projects. Its skills go in ${dir}/.claude/skills/<name>/SKILL.md.`;
  if (!w.instructions) return `Write the instructions of workspace ${w.name}: they go in ${file}.${rest} They should say: `;
  return `Change the instructions of workspace ${w.name}: they are in ${file}.${rest} Read them, then change them: `;
}
