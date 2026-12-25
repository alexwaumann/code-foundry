/** What EventService starts with for each source that has a snapshot of its own. */
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { SourcedEvent } from "./eventHub";
import { ghEvent } from "./github";
import type { World } from "./world";

export const eventSnapshots = {
  project: (world: World): SourcedEvent[] => [{ source: EventSource.PROJECT, event: { event: { case: "project", value: { event: { case: "snapshot", value: { projects: [...world.projects.values()].map((r) => world.projectMsg(r)) } } } } } }],
  workspace: (world: World): SourcedEvent[] => [{ source: EventSource.WORKSPACE, event: { event: { case: "workspace", value: world.workspaceSnapshot() } } }],
  threads: (world: World): SourcedEvent[] => [{ source: EventSource.THREAD_LIST, event: { event: { case: "threadList", value: world.threadListSnapshot() } } }],
  thread: (world: World): SourcedEvent[] => [{ source: EventSource.THREAD, event: { event: { case: "thread", value: world.logs.pendingSnapshot() } } }],
  gh: (world: World): SourcedEvent[] => world.gh.snapshotEvents().map(ghEvent),
  gitops: (world: World): SourcedEvent[] => [{ source: EventSource.GITOPS, event: { event: { case: "gitops", value: world.gitops.snapshot() } } }],
  settings: (world: World): SourcedEvent[] => [{ source: EventSource.SETTINGS, event: { event: { case: "settings", value: { event: { case: "snapshot", value: world.settings.snapshot() } } } } }],
  update: (world: World): SourcedEvent[] => [{ source: EventSource.UPDATE, event: { event: { case: "update", value: world.update.event() } } }],
  action: (world: World): SourcedEvent[] => [{ source: EventSource.ACTION, event: { event: { case: "action", value: world.actions.snapshot() } } }],
  plugin: (world: World): SourcedEvent[] => [{ source: EventSource.PLUGIN, event: { event: { case: "plugin", value: world.plugins.snapshot() } } }],
  // The standing intents (EventsDeps.Standing): one StageComposer for each thread that holds what composer.stage put there.
  ui: (world: World): SourcedEvent[] => [...world.composerHeld.keys()].map((threadId) => ({ source: EventSource.UI, event: { event: { case: "ui", value: { intent: { case: "stageComposer", value: { threadId } } } } } })),
};
