/** EventService and the artifact SDK start from the same source snapshots. */
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { SourcedEvent } from "./eventHub";
import type catalog from "./gen/artifact-events.json";
import { ghEvent } from "./github";
import type { World } from "./world";

export const sdkSnapshots: Record<keyof typeof catalog, (world: World) => SourcedEvent[]> = {
  project: world => [{ source: EventSource.PROJECT, event: { event: { case: "project", value: { event: { case: "snapshot", value: { projects: [...world.projects.values()].map((r) => world.projectMsg(r)) } } } } } }],
  workspace: world => [{ source: EventSource.WORKSPACE, event: { event: { case: "workspace", value: world.workspaceSnapshot() } } }],
  threads: world => [{ source: EventSource.THREAD_LIST, event: { event: { case: "threadList", value: world.threadListSnapshot() } } }],
  thread: world => [{ source: EventSource.THREAD, event: { event: { case: "thread", value: world.logs.pendingSnapshot() } } }],
  gh: world => world.gh.snapshotEvents().map(ghEvent),
  gitops: world => [{ source: EventSource.GITOPS, event: { event: { case: "gitops", value: world.gitops.snapshot() } } }],
  settings: world => [{ source: EventSource.SETTINGS, event: { event: { case: "settings", value: { event: { case: "snapshot", value: world.settings.snapshot() } } } } }],
  update: world => [{ source: EventSource.UPDATE, event: { event: { case: "update", value: world.update.event() } } }],
  action: world => [{ source: EventSource.ACTION, event: { event: { case: "action", value: world.actions.snapshot() } } }],
  plugin: world => [{ source: EventSource.PLUGIN, event: { event: { case: "plugin", value: world.plugins.snapshot() } } }],
};
