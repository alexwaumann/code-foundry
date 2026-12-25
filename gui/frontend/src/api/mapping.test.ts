import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { describe, expect, it } from "vitest";
import { CallOrigin } from "@/gen/codefoundry/v1/command_pb";
import { EventSchema } from "@/gen/codefoundry/v1/events_pb";
import { CheckConclusion, CheckStatus, GhEventSchema, PullRequestDetailSchema } from "@/gen/codefoundry/v1/gh_pb";
import { ProjectEventSchema, ProjectSchema } from "@/gen/codefoundry/v1/project_pb";
import { ThreadListEventSchema } from "@/gen/codefoundry/v1/thread_lifecycle_pb";
import { TerminalEventSchema, TerminalSchema, TerminalState } from "@/gen/codefoundry/v1/terminal_pb";
import { UiIntent_Notify_Level, UiIntentSchema } from "@/gen/codefoundry/v1/ui_pb";
import { WorkspaceEventSchema } from "@/gen/codefoundry/v1/workspace_pb";
import { toUiContext } from "./command";
import { overrideEndpoint } from "./endpoint";
import { toEventView } from "./events";
import { toPullRequestDetailView } from "./gh";
import { isRemoteless, toProjectEventView, toProjectView } from "./project";
import { toTerminalEventView } from "./terminal";
import { toUiIntentView } from "./ui";

describe("terminal mapping", () => {
  it.each([
    [{ event: { case: "updated" as const, value: create(TerminalSchema, { id: "a", state: TerminalState.RUNNING }) } }, { kind: "updated", id: "a" }],
    [{ event: { case: "removedId" as const, value: "b" } }, { kind: "removed", id: "b" }],
  ])("maps TerminalEvent %#", (init, want) => {
    const v = toTerminalEventView(create(TerminalEventSchema, init));
    expect(v?.kind).toBe(want.kind);
    expect(v?.kind === "updated" ? v.terminal.id : v?.id).toBe(want.id);
  });
});

describe("project mapping", () => {
  it("maps git, and tells a remoteless git repository from one without git", () => {
    const wt = [{ projectId: "r", path: "/a", isMain: true }];
    const plain = toProjectView(create(ProjectSchema, { id: "r", worktrees: wt }));
    const local = toProjectView(create(ProjectSchema, { id: "r", git: true, worktrees: wt }));
    const cloned = toProjectView(create(ProjectSchema, { id: "r", git: true, remotes: ["origin"], worktrees: wt }));
    const pending = toProjectView(create(ProjectSchema, { id: "r", git: true }));
    expect([plain.git, local.git]).toEqual([false, true]);
    expect([plain, local, cloned, pending].map(isRemoteless)).toEqual([false, true, false, false]);
  });

  it.each([
    [{ case: "projectRemovedId" as const, value: "r1" }, { kind: "projectRemoved", id: "r1" }],
    [{ case: "worktreeRemoved" as const, value: { projectId: "r1", path: "/p" } }, { kind: "worktreeRemoved", projectId: "r1", path: "/p" }],
  ])("maps ProjectEvent %#", (event, want) => {
    expect(toProjectEventView(create(ProjectEventSchema, { event }))).toEqual(want);
  });
});

describe("command mapping", () => {
  it("sends a call's origin, and none for the app's own controls", () => {
    const ctx = { activeTerminalId: "", activeThreadId: "t-1", activeProjectId: "", activeWorktreePath: "", activeView: "", activeWorkspaceId: "" };
    expect(toUiContext({ ...ctx, origin: "page" }).origin).toBe(CallOrigin.PAGE);
    expect(toUiContext({ ...ctx, origin: "plugin" }).origin).toBe(CallOrigin.PLUGIN);
    expect(toUiContext(ctx).origin).toBe(CallOrigin.UNSPECIFIED);
  });
});

describe("ui intent mapping", () => {
  it.each([
    [{ case: "focusTerminal" as const, value: { terminalId: "t" } }, { kind: "focusTerminal", terminalId: "t" }],
    [{ case: "focusThread" as const, value: { threadId: "s1" } }, { kind: "focusThread", threadId: "s1" }],
    [{ case: "focusThread" as const, value: { threadId: "s1", explicit: true } }, { kind: "focusThread", threadId: "s1", explicit: true }],
    [{ case: "showView" as const, value: { name: "help" } }, { kind: "showView", name: "help" }],
    [{ case: "showView" as const, value: { name: "thread.goto.text", params: { id: "q-1" } } }, { kind: "showView", name: "thread.goto.text", params: { id: "q-1" } }],
    [{ case: "focusProject" as const, value: { projectId: "r", worktreePath: "/w" } }, { kind: "focusProject", projectId: "r", worktreePath: "/w" }],
    [{ case: "openPalette" as const, value: { query: "new" } }, { kind: "openPalette", query: "new" }],
    [
      { case: "notify" as const, value: { level: UiIntent_Notify_Level.ERROR, title: "x", body: "y" } },
      { kind: "notify", level: "error", title: "x", body: "y" },
    ],
    [{ case: "notify" as const, value: { title: "x" } }, { kind: "notify", level: "info", title: "x", body: "" }],
    [
      { case: "notify" as const, value: { level: UiIntent_Notify_Level.SUCCESS, title: "Remembered: Use tabs", body: "y" } },
      { kind: "notify", level: "success", title: "Remembered: Use tabs", body: "y" },
    ],
    // A level a newer daemon added that this build does not know: info.
    [{ case: "notify" as const, value: { level: 99 as UiIntent_Notify_Level, title: "x" } }, { kind: "notify", level: "info", title: "x", body: "" }],
    [
      { case: "notify" as const, value: { title: "x", link: "settings:memory", linkLabel: "Show in Settings" } },
      { kind: "notify", level: "info", title: "x", body: "", link: "settings:memory", linkLabel: "Show in Settings" },
    ],
    [{ case: "notify" as const, value: { title: "x", link: "settings:memory" } }, { kind: "notify", level: "info", title: "x", body: "", link: "settings:memory", linkLabel: "Open" }],
    [
      {
        case: "notify" as const,
        value: { title: "Ocean Dusk applied to dark", link: "theme-undo:dark:ocean-dusk:nord", linkLabel: "Undo", secondaryLink: "theme-edit:ocean-dusk", secondaryLinkLabel: "Edit", unlessShowing: "themes" },
      },
      {
        kind: "notify",
        level: "info",
        title: "Ocean Dusk applied to dark",
        body: "",
        link: "theme-undo:dark:ocean-dusk:nord",
        linkLabel: "Undo",
        secondaryLink: "theme-edit:ocean-dusk",
        secondaryLinkLabel: "Edit",
        unlessShowing: "themes",
      },
    ],
    [{ case: "showAgentRun" as const, value: { threadId: "s1", runId: "a1" } }, { kind: "showAgentRun", threadId: "s1", runId: "a1", whenSelected: false }],
    [{ case: "showAgentRun" as const, value: { threadId: "s1", runId: "a1", whenSelected: true } }, { kind: "showAgentRun", threadId: "s1", runId: "a1", whenSelected: true }],
    [{ case: "showThreadItem" as const, value: { threadId: "s1", itemId: "i1" } }, { kind: "showThreadItem", threadId: "s1", itemId: "i1" }],
    [{ case: "stageComposer" as const, value: { threadId: "s1" } }, { kind: "stageComposer", threadId: "s1" }],
  ])("maps %#", (intent, want) => {
    expect(toUiIntentView(create(UiIntentSchema, { intent }))).toEqual(want);
  });

  it("keeps a plugin's origin on the command it hands the GUI, and adds none of its own", () => {
    const intent = (origin: CallOrigin) => toUiIntentView(create(UiIntentSchema, { intent: { case: "invokeCommand", value: { name: "x", caller: "plugin:p", context: { origin } } } }));
    expect(intent(CallOrigin.PLUGIN)).toMatchObject({ context: { origin: "plugin" } });
    const none = intent(CallOrigin.UNSPECIFIED);
    expect(none?.kind === "invokeCommand" && none.context).not.toHaveProperty("origin");
  });
});

describe("gh mapping", () => {
  it("maps a check conclusion it does not know to none, not a failed read", () => {
    const d = create(PullRequestDetailSchema, { pullRequest: { number: 7 }, checks: [{ name: "new", status: CheckStatus.COMPLETED, conclusion: 99 as CheckConclusion }] });
    expect(toPullRequestDetailView(d).checks).toMatchObject([{ name: "new", status: "completed", conclusion: "" }]);
  });
});

describe("events mapping", () => {
  it.each([
    [{ case: "project" as const, value: create(ProjectEventSchema, { event: { case: "snapshot", value: { projects: [] } } }) }, { source: "project", event: { kind: "snapshot", projects: [] } }],
    [{ case: "terminal" as const, value: create(TerminalEventSchema, { event: { case: "removedId", value: "t1" } }) }, { source: "terminal", event: { kind: "removed", id: "t1" } }],
    [{ case: "threadList" as const, value: create(ThreadListEventSchema, { event: { case: "removedId", value: "s1" } }) }, { source: "threadList", event: { kind: "removed", id: "s1" } }],
    [
      { case: "gh" as const, value: create(GhEventSchema, { event: { case: "polled", value: { fetchedAt: timestampFromMs(5000), lastError: "boom", projectsFetchedAt: timestampFromMs(4000), projectsLastError: "busy" } } }) },
      { source: "gh", event: { kind: "polled", fetchedAtMs: 5000, lastError: "boom", projectsFetchedAtMs: 4000, projectsLastError: "busy" } },
    ],
    [{ case: "gh" as const, value: create(GhEventSchema, { event: { case: "repoActivityUpdated", value: { repoSlug: "o/r" } } }) }, { source: "gh", event: { kind: "repoActivity", repoSlug: "o/r" } }],
    [{ case: "ui" as const, value: create(UiIntentSchema, { intent: { case: "openPalette", value: { query: "q" } } }) }, { source: "ui", event: { kind: "openPalette", query: "q" } }],
    [{ case: "workspace" as const, value: create(WorkspaceEventSchema, { event: { case: "removedId", value: "w-1" } }) }, { source: "workspace", event: { kind: "removed", id: "w-1" } }],
  ])("maps %#", (event, want) => {
    expect(toEventView(create(EventSchema, { event }))).toEqual(want);
  });
});

describe("overrideEndpoint", () => {
  it.each([
    ["query wins", "?daemon=http://q:1&token=qt", { VITE_DAEMON_URL: "http://e:2", VITE_DAEMON_TOKEN: "et" }, { baseUrl: "http://q:1", token: "qt" }],
    ["env", "", { VITE_DAEMON_URL: "http://e:2", VITE_DAEMON_TOKEN: "et" }, { baseUrl: "http://e:2", token: "et" }],
    ["none", "?x=1", {}, null],
  ])("%s", (_name, search, env, want) => {
    expect(overrideEndpoint(search, env)).toEqual(want);
  });
});
