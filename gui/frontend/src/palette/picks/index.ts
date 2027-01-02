import { checkoutPick, worktreePick } from "./checkouts";
import type { PickKind } from "./kind";
import { projectPick } from "./project";
import { threadPick } from "./thread";
import { undoPick } from "./undo";
import { workspacePick } from "./workspace";

/** The kinds the palette can pick (ArgSpec.pick), by the daemon's name: a new kind is a file of this folder and a line here. */
const kinds: Readonly<Record<string, PickKind>> = {
  checkout: checkoutPick,
  project: projectPick,
  thread: threadPick,
  undo: undoPick,
  workspace: workspacePick,
  worktree: worktreePick,
};

/** The pick of a kind, or undefined for one this window cannot pick (a daemon newer than it). */
export function pickKind(name: string): PickKind | undefined {
  return Object.hasOwn(kinds, name) ? kinds[name] : undefined;
}

export type { PickKind, SubjectPage, SubjectPickOpen } from "./kind";
