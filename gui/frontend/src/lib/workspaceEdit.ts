/**
 * What the Edit Workspace dialog sends (components/workspaces/EditWorkspaceDialog.tsx): the user's
 * edits held against the workspace as it stands now, so that a change made elsewhere while the
 * dialog is open (a project added, a rename) is neither undone by Save nor sent twice.
 */
import type { WorkspaceView } from "@/api/workspace";
import { WORKSPACE_PRIMARY } from "./projectSet";

/** The user's edits in the dialog: what they typed, checked, unchecked and picked; null: untouched. */
export interface WorkspaceEdits {
  name: string | null;
  added: readonly string[];
  removed: readonly string[];
  /** Where new threads start as picked: a project id or WORKSPACE_PRIMARY. */
  start: string | null;
}

export const noEdits: WorkspaceEdits = { name: null, added: [], removed: [], start: null };

export interface WorkspaceEditPlan {
  name: string;
  /** The projects in it after Save, by id, sorted as the daemon keeps them. */
  members: readonly string[];
  /** Where new threads start after Save: what the user picked, else what the daemon will use. */
  start: string;
  /** workspace.edit's args for the difference, without the workspace; empty when nothing changed. */
  args: Readonly<Record<string, string>>;
  /** Why Save cannot go, "" when it can. */
  blocked: string;
}

/**
 * Where a workspace starts new threads when its start is taken out (internal/store/workspace
 * FallbackPrimary): the first project of one without a folder of its own, else its folder.
 */
function fallbackStart(w: WorkspaceView, members: readonly string[]): string {
  return (!w.rootPath && members[0]) || WORKSPACE_PRIMARY;
}

/** The plan of `edits` on `w` as it stands, where `registered` holds the projects that still exist. */
export function planWorkspaceEdit(w: WorkspaceView, edits: WorkspaceEdits, registered: readonly string[]): WorkspaceEditPlan {
  const live = w.members.map((m) => m.projectId);
  const remove = edits.removed.filter((id) => live.includes(id));
  const add = edits.added.filter((id) => registered.includes(id) && !live.includes(id));
  const members = [...live.filter((id) => !remove.includes(id)), ...add].sort();
  const liveStart = w.defaultPrimary || fallbackStart(w, live);
  // What the daemon leaves when the call names no start: it moves only off a project taken out.
  const left = remove.includes(liveStart) ? fallbackStart(w, members) : liveStart;
  const picked = edits.start !== null && (edits.start === WORKSPACE_PRIMARY || members.includes(edits.start)) ? edits.start : null;
  const start = picked ?? left;
  const name = edits.name ?? w.name;
  const args: Record<string, string> = {};
  if (name.trim() !== w.name) args.name = name.trim();
  if (remove.length > 0) args["remove-project"] = remove.join(",");
  if (add.length > 0) args["add-project"] = add.join(",");
  if (start !== left) args.primary = start;
  const blocked = members.length === 0 && !w.rootPath ? "A workspace keeps at least one project." : "";
  return { name, members, start, args, blocked };
}
