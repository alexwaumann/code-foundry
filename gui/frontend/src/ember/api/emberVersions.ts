import { EmberService } from "@/gen/codefoundry/v1/ember_pb";
import type { EmberVersionFiles } from "@/pagelib/operations";
import { toComparison } from "@/api/changes";
import { toSidesView, type CompareFileSidesView, type CompareView } from "@/api/compare";
import { daemon } from "@/api/endpoint";
import { read } from "@/api/reads";

export interface EmberVersionView {
  taskId: string;
  version: number;
  updatedAtMs: number;
  title: string;
  outcome: string;
  branch: string;
  warning: string;
}

/** Newest first. An empty history is possible for tasks completed before capture. */
export async function listEmberVersions(taskId: string, signal?: AbortSignal): Promise<readonly EmberVersionView[]> {
  const { items } = await read("ember.task.versions", { id: taskId }, { signal });
  return items.map((v) => ({
    taskId: v.taskId, version: v.version, updatedAtMs: v.updatedAt ? Date.parse(v.updatedAt) : 0,
    title: v.title, outcome: v.outcome ?? "", branch: v.branch ?? "", warning: v.warning ?? "",
  }));
}

/** A saved result's files, as the Diff tab draws them. Files that file.read refuses are not among them. */
export async function getEmberVersion(taskId: string, version: number, signal?: AbortSignal): Promise<CompareView> {
  return toVersionView(await read("ember.task.version", { id: taskId, version }, { signal }));
}

export function toVersionView(v: EmberVersionFiles): CompareView {
  return toComparison(v, v.more);
}

/**
 * Both sides of one saved file, screenshots whole. It keeps its RPC: ember.task.version.file
 * cuts bytes at what one answer holds, and a saved screenshot is often more.
 */
export async function getEmberVersionFile(taskId: string, version: number, path: string, signal?: AbortSignal): Promise<CompareFileSidesView> {
  const client = await daemon.client(EmberService);
  const { sides } = await client.getVersionFile({ taskId, version, path }, { signal });
  if (!sides) throw new Error("This file was not saved with the version.");
  return toSidesView(sides, true);
}
