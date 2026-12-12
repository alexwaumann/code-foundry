import { EmberService } from "@/gen/codefoundry/v1/ember_pb";
import { toCompareView, toSidesView, type CompareFileSidesView, type CompareView } from "./compare";
import { daemon } from "./endpoint";
import { orOutdatedDaemon } from "./errors";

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
  const client = await daemon.client(EmberService);
  try {
    const { versions } = await client.listVersions({ taskId }, { signal });
    return versions.map(({ taskId, version, updatedAtMs, title, outcome, branch, warning }) => ({
      taskId, version, updatedAtMs: Number(updatedAtMs), title, outcome, branch, warning,
    }));
  } catch (err) {
    throw orOutdatedDaemon(err);
  }
}

export async function getEmberVersion(taskId: string, version: number, signal?: AbortSignal): Promise<CompareView> {
  const client = await daemon.client(EmberService);
  try {
    const { comparison } = await client.getVersion({ taskId, version }, { signal });
    if (!comparison) throw new Error("This version has no saved comparison.");
    return toCompareView(comparison, { kind: "merge-base" }, { kind: "working" });
  } catch (err) {
    throw orOutdatedDaemon(err);
  }
}

export async function getEmberVersionFile(taskId: string, version: number, path: string, signal?: AbortSignal): Promise<CompareFileSidesView> {
  const client = await daemon.client(EmberService);
  try {
    const { sides } = await client.getVersionFile({ taskId, version, path }, { signal });
    if (!sides) throw new Error("This file was not saved with the version.");
    return toSidesView(sides, true);
  } catch (err) {
    throw orOutdatedDaemon(err);
  }
}
