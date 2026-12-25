/**
 * thread.placement: where a new thread with these projects, branch and mode would go, per
 * project, before it is made. The composer's Work in picker and the thread card's Run in menu
 * read it.
 */
import type { PlacedInProject, PlacementOutcome, PlacementReport } from "@/pagelib/operations";
import type { DaemonConnection } from "./endpoint";
import { read } from "./reads";

/** new: a worktree would be made; share: an existing checkout; folder: a plain folder; refused: the create would fail (message). */
export type PlacementOutcomeView = PlacementOutcome;

export interface MemberPlacementView {
  projectId: string;
  projectName: string;
  outcome: PlacementOutcomeView;
  /** new: the worktree's path ("" while the branch is named at create); share: the checkout; folder: the folder. */
  path: string;
  /** The checkout's branch (HEAD); "" when detached or not known. */
  branch: string;
  /** refused: the create's error. */
  message: string;
}

export interface PlacementView {
  /** The branch a worktree-mode create would use; "" in checkout mode or when named at create. */
  branch: string;
  branchNamedAtCreate: boolean;
  /** One per project, in project id order. */
  members: MemberPlacementView[];
}

export function toMemberPlacementView(m: PlacedInProject): MemberPlacementView {
  return { projectId: m.projectId, projectName: m.projectName, outcome: m.outcome, path: m.path ?? "", branch: m.branch ?? "", message: m.message ?? "" };
}

export function toPlacementView(r: PlacementReport): PlacementView {
  return { branch: r.branch ?? "", branchNamedAtCreate: r.branchNamedAtCreate ?? false, members: r.projects.map(toMemberPlacementView) };
}

/** A read: nothing is made. */
export async function checkPlacement(
  req: { projectIds: string[]; branch: string; checkoutMode: boolean },
  conn?: DaemonConnection,
  signal?: AbortSignal,
): Promise<PlacementView> {
  return toPlacementView(await read("thread.placement", { projects: req.projectIds, branch: req.branch, checkout: req.checkoutMode }, { conn, signal }));
}
