// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { CallOrigin, UiContextSchema, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { World } from "./world";

/**
 * `ask` (internal/command dialog_test.go): a page's call from a click waits for the action's
 * dialog in the window in front, which answers with dialog.answered or the action's own run;
 * without ask nothing opens, and what is left out is the error it always was.
 */
const click = Object.assign(create(UiContextSchema, { origin: CallOrigin.PAGE }), { afterClick: true }) as UiContext;
const page = create(UiContextSchema, { origin: CallOrigin.PAGE });
const plugin = create(UiContextSchema, { origin: CallOrigin.PLUGIN });
const cli = create(UiContextSchema, { origin: CallOrigin.CLI });
const windowAt = create(UiContextSchema, { activeView: "projects" });

function fixture() {
  const world = new World();
  const leave = world.clients.join("w1", { visible: true, focused: true });
  const shown: { name: string; params: Record<string, string> }[] = [];
  const watching = new AbortController();
  void (async () => {
    for await (const i of world.intents.subscribe(watching.signal)) {
      if (i.intent?.case === "showView") shown.push({ name: i.intent.value.name ?? "", params: { ...i.intent.value.params } });
    }
  })().catch(() => undefined);
  const invoke = (name: string, ctx: UiContext, args: Record<string, string> = {}) => (async () => world.invoke(name, ctx, args, false, true))();
  const ask = (name: string, ctx: UiContext, args: Record<string, string> = {}) => (async () => world.invoke(name, ctx, args, "ask", true))();
  const asked = async (view: string) => {
    await vi.waitFor(() => {
      expect(shown.some((s) => s.name === view)).toBe(true);
    });
    return shown.find((s) => s.name === view)?.params ?? {};
  };
  const answer = (params: Record<string, string>, a: string, value = "") => invoke("dialog.answered", windowAt, { dialog: params.id ?? "", window: params.window ?? "", answer: a, ...(value && { value }) });
  return { world, shown, invoke, ask, asked, answer, leave, stop: () => { watching.abort(); } };
}

const json = (out: Awaited<ReturnType<World["invoke"]>>) => (typeof out === "string" ? null : (JSON.parse(out.resultJson || "null") as unknown));
const failure = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e);
  if (err instanceof ConnectError) return { code: err.code, message: err.rawMessage };
  const e = err as { kind?: string; detail?: { why?: string }; message?: string };
  return { kind: e.kind, why: e.detail?.why, message: e.message ?? "" };
};

it("a page's click waits for what the user does: a project, a workspace, or no", async () => {
  const projectId = [...new World().projects.keys()][0] ?? "";
  {
    const { ask, asked, answer, invoke, stop } = fixture();
    const call = ask("project.add", click, { from: "github" });
    const params = await asked("project.add");
    expect(params).toEqual({ tab: "github", id: expect.any(String) as string, window: "w1" });
    // Another window's answer is none.
    expect((await failure(answer({ ...params, window: "w2" }, "done", `project:${projectId}`))).code).toBe(Code.FailedPrecondition);
    // Nor is a run of another command that names the dialog.
    expect(await failure(invoke("workspace.new", windowAt, { name: "x", projects: projectId, dialog: params.id ?? "", window: "w1" }))).toMatchObject({ kind: "invalid" });
    await answer(params, "done", `project:${projectId}`);
    expect(json(await call)).toMatchObject({ id: projectId });
    stop();
  }
  {
    const { world, ask, asked, answer, stop } = fixture();
    const w = world.addWorkspace("store", [projectId]);
    const call = ask("project.add", click);
    const params = await asked("project.add");
    expect(params.tab).toBeUndefined();
    await answer(params, "done", `workspace:${w.id}`);
    expect(json(await call)).toMatchObject({ workspace: { id: w.id, name: "store" } });
    stop();
  }
  {
    const { ask, asked, answer, stop } = fixture();
    const call = ask("workspace.new", click, { name: "shop" });
    await answer(await asked("workspace.new"), "declined");
    expect(await failure(call)).toMatchObject({ kind: "unavailable", why: "declined", message: "the user closed the New Workspace dialog" });
    stop();
  }
});

it("the dialog's own run is the answer: a refused one leaves it open, and the next counts", async () => {
  const { world, ask, asked, invoke, stop } = fixture();
  const projectId = [...world.projects.keys()][0] ?? "";
  world.addWorkspace("shop", [projectId]);
  const call = ask("workspace.new", click, { name: "shop", projects: projectId });
  const params = await asked("workspace.new");
  expect(params).toMatchObject({ name: "shop", projects: projectId });
  const run = (name: string) => invoke("workspace.new", windowAt, { name, projects: projectId, dialog: params.id ?? "", window: "w1" });
  await expect(run("shop")).rejects.toThrow();
  await run("shop 2");
  expect(json(await call)).toMatchObject({ name: "shop 2" });
  stop();
});

it("a window that lost the daemon for a moment comes back to its dialog", async () => {
  const { world, ask, asked, answer, leave, stop } = fixture();
  const call = ask("workspace.new", click, { name: "shop" });
  const params = await asked("workspace.new");
  // The window's events stream went (sleep), and came back under the window's id.
  leave();
  await new Promise((r) => setTimeout(r, 10));
  world.clients.join("w1", { visible: true, focused: true });
  await answer(params, "declined");
  expect(await failure(call)).toMatchObject({ kind: "unavailable", why: "declined" });
  stop();
});

it("a save from a dialog whose wait is gone runs all the same, and answers nobody", async () => {
  const { world, shown, ask, asked, invoke, answer, leave, stop } = fixture();
  world.clients.graceMs = 1;
  const projectId = [...world.projects.keys()][0] ?? "";
  const call = ask("workspace.new", click, { name: "shop" });
  const params = await asked("workspace.new");
  // The window was away for longer than the grace: the daemon pruned its dialog, and tells it.
  leave();
  expect(await failure(call)).toMatchObject({ kind: "unavailable" });
  expect(shown.at(-1)).toEqual({ name: "dialog.close", params: { id: params.id, window: "w1", said: "The New Workspace dialog closed while this window was away." } });
  world.clients.join("w1", { visible: true, focused: true });
  const run = { name: "shop", projects: projectId, dialog: params.id ?? "", window: "w1" };
  expect(json(await invoke("workspace.new", windowAt, run))).toMatchObject({ name: "shop" });
  expect((await failure(answer(params, "declined"))).code).toBe(Code.FailedPrecondition);
  // A daemon that restarted does not know the id either.
  expect(json(await (async () => new World().invoke("workspace.new", windowAt, { ...run, name: "shop 2" }, false, true))())).toMatchObject({ name: "shop 2" });
  stop();
});

it("who may ask, and without ask nothing opens", async () => {
  const { shown, ask, invoke, leave, stop } = fixture();
  for (const ctx of [page, plugin]) expect(await failure(ask("project.add", ctx))).toMatchObject({ kind: "unavailable", why: "gesture" });
  expect(await failure(ask("workspace.list", cli))).toMatchObject({ kind: "invalid" });
  expect(await failure(invoke("workspace.new", cli, { name: "x" }))).toMatchObject({ kind: "invalid", message: expect.stringContaining("pass ask for the New Workspace dialog") as string });
  expect(await failure(invoke("project.add", click))).toMatchObject({ kind: "invalid", message: expect.stringContaining("pass ask for the Add Project dialog") as string });
  expect(shown).toEqual([]);
  leave();
  expect(await failure(ask("project.add", click))).toMatchObject({ kind: "unavailable", why: "unavailable", message: expect.stringContaining("no app window is open") as string });
  stop();
});

// A thread's ask waits only for the window to say that it showed the dialog (shown), or that the
// user has it open already (busy), which the app leaves as it is; a caller that waits hears busy
// as too-many (dialog_test.go TestAThreadsAskIsAcknowledged, TestAskWhileTheUserHasTheDialogOpen).
it("a thread's ask is acknowledged, and a dialog the user has open is left as it is", async () => {
  const { world, ask, asked, answer, shown, stop } = fixture();
  const id = [...world.threads.keys()][0] ?? "";
  const watching = new AbortController();
  // A window shows the thread: its WatchThread stream is open.
  void (async () => {
    const events = world.logs.watch(id, watching.signal);
    while (!(await events.next()).done) {
      // Nothing to read here.
    }
  })().catch(() => undefined);
  await vi.waitFor(() => {
    expect(world.logs.viewed(id)).toBe(true);
  });
  const thread = create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: id });
  let call = ask("project.add", thread, { from: "github" });
  let params = await asked("project.add");
  expect(params).toMatchObject({ tab: "github", ack: "true", window: "w1" });
  await answer(params, "shown");
  expect(json(await call)).toBeNull();
  expect((await call as { message: string }).message).toBe("opened the Add Project dialog in the app; project.list shows what the user does there");
  shown.length = 0;
  call = ask("project.add", thread);
  params = await asked("project.add");
  await answer(params, "busy");
  expect(await failure(call)).toMatchObject({ kind: "unavailable", why: "too-many", message: expect.stringContaining("the user has the Add Project dialog open already") as string });
  shown.length = 0;
  shown.length = 0;
  let waits = ask("workspace.new", click);
  params = await asked("workspace.new");
  await answer(params, "busy");
  expect(await failure(waits)).toMatchObject({ why: "too-many" });
  // A window that could not show it declines with why: unavailable, and not the user's no.
  shown.length = 0;
  call = ask("project.add", thread);
  params = await asked("project.add");
  await answer(params, "declined", "no room");
  expect(await failure(call)).toMatchObject({ why: "unavailable", message: "the app's window could not show the Add Project dialog: no room" });
  shown.length = 0;
  waits = ask("workspace.new", click);
  params = await asked("workspace.new");
  await answer(params, "declined", "no room");
  expect(await failure(waits)).toMatchObject({ why: "unavailable", message: "the app's window could not show the New Workspace dialog: no room" });
  // What it asked about went while it showed: it did show, and the user said nothing. Cancelled,
  // which pages keep quiet about, in the window's words alone; gone names what went.
  shown.length = 0;
  waits = ask("workspace.new", click);
  params = await asked("workspace.new");
  expect(await failure(answer(params, "gone", " "))).toMatchObject({ kind: "invalid" });
  await answer(params, "gone", "the project was removed while its dialog was open");
  expect(await failure(waits)).toMatchObject({ kind: "unavailable", why: "cancelled", message: "the project was removed while its dialog was open" });
  shown.length = 0;
  call = ask("project.add", thread);
  params = await asked("project.add");
  await answer(params, "gone", "the project was removed while its dialog was open");
  expect(await failure(call)).toMatchObject({ why: "cancelled", message: "the project was removed while its dialog was open" });
  watching.abort();
  stop();
});

// worktree.cleanup with ask and nothing that would go: no dialog, and ok with none removed, as a run
// that found nothing answers (TestWorktreeCleanupAskNone); the same when the window's own look finds
// none by then (TestWorktreeCleanupDialogFindsNothing). Another dialog always has something to ask.
it("the Clean Up Worktrees dialog with nothing to ask answers none removed", async () => {
  const { world, ask, asked, answer, shown, stop } = fixture();
  const out = await ask("worktree.cleanup", click, { project: "repo-cf" });
  expect(typeof out === "string" ? out : out.message).toBe("No merged worktrees to remove");
  expect(json(out)).toEqual({ projectId: "repo-cf", removed: [] });
  expect(shown.filter((s) => s.name === "worktree.cleanup")).toEqual([]);
  const [path = ""] = world.addLeftovers("repo-cf", true).slice(-1);
  expect(await failure(ask("worktree.cleanup", click, { project: "repo-cf", worktree: "/elsewhere" }))).toMatchObject({ kind: "invalid" });
  const waits = ask("worktree.cleanup", click, { project: "repo-cf" });
  const params = await asked("worktree.cleanup");
  expect(params.project).toBe("repo-cf");
  await answer(params, "nothing");
  expect(json(await waits)).toEqual({ projectId: "repo-cf", removed: [] });
  expect(world.projects.get("repo-cf")?.worktrees.some((w) => w.path === path)).toBe(true);
  shown.length = 0;
  const add = ask("project.add", click);
  const added = await asked("project.add");
  expect(await failure(answer(added, "nothing"))).toMatchObject({ kind: "invalid", message: expect.stringContaining("always has something to ask") as string });
  await answer(added, "declined");
  expect(await failure(add)).toMatchObject({ why: "declined" });
  stop();
});

// thread.snooze, thread.move and space.remove with ask: their dialogs, on what the call gives, and
// the window's own run of each answers the caller.
it("the Snooze dialog, the move picker and the Remove Space dialog", async () => {
  const { world, ask, asked, invoke, shown, stop } = fixture();
  const id = [...world.threads.keys()][0] ?? "";
  const snooze = ask("thread.snooze", click, { thread: id, at: "1h" });
  const params = await asked("thread.snooze");
  expect(params.thread).toBe(id);
  expect(Number(params.at) - Date.now()).toBeGreaterThan(59 * 60_000);
  await invoke("thread.snooze", windowAt, { thread: id, at: new Date(Number(params.at)).toISOString(), dialog: params.id ?? "", window: "w1" });
  expect(json(await snooze)).toMatchObject({ done: [id] });
  expect(await failure(ask("thread.snooze", click, { thread: id, save: "true" }))).toMatchObject({ kind: "invalid" });
  // The move picker opens only for a thread that the window offers one, and asks only where to.
  const [movable = "", nowhere = ""] = [...world.threads.values()].filter((t) => t.archivedAt === null && !t.resident && t.id !== id).map((t) => t.id);
  const plain = { workspaceId: "", projectIds: [], setup: null, pendingMove: null, transcriptMissing: false };
  Object.assign(world.threads.get(movable) ?? {}, plain, { projectId: "" });
  Object.assign(world.threads.get(nowhere) ?? {}, plain, { projectId: [...world.projects.keys()][0] ?? "" });
  shown.length = 0;
  void ask("thread.move", click, { thread: movable, project: "web" }).catch(() => undefined);
  expect(await asked("thread.move")).toMatchObject({ thread: movable, project: "web" });
  expect(await failure(ask("thread.move", click, { thread: movable, workspace: "w" }))).toMatchObject({ kind: "invalid" });
  expect((await failure(ask("thread.move", click, { thread: nowhere }))).message).toContain("has nowhere else to run, so the app shows no move picker for it");
  stop();
  const second = fixture();
  if (second.world.layout.state().spaces.length < 2) second.world.layout.apply({ op: "new_space", name: "Two", switch: false });
  const last = second.world.layout.state().spaces.at(-1)?.id ?? "";
  void second.ask("space.remove", click, { space: last, archive: "true" }).catch(() => undefined);
  expect(await second.asked("space.remove")).toMatchObject({ space: last, archive: "true" });
  second.stop();
});

it("the merge and review dialogs: what the call gives is filled in, the window's run answers, and a close after a refusal says it", async () => {
  const { world, ask, asked, answer, stop } = fixture();
  const repo = "alexwaumann/code-foundry";
  const head = world.gh.findPr(repo, 142)?.headSha ?? "";
  const merge = ask("pr.merge", click, { repo, number: "142", method: "rebase", "delete-branch": "false", head });
  const params = await asked("pr.merge");
  expect(params).toEqual({ repo, number: "142", method: "rebase", "delete-branch": "false", head, id: expect.any(String) as string, window: "w1" });
  const run = { repo, number: "142", method: "rebase", head, dialog: params.id ?? "", window: "w1" };
  await world.invoke("pr.merge", windowAt, run, true, true);
  expect(json(await merge)).toMatchObject({ merged: true });

  const review = ask("pr.review", click, { repo, number: "139", verdict: "comment", body: "Nice" });
  const shown = await asked("pr.review");
  expect(shown).toEqual({ repo, number: "139", verdict: "comment", body: "Nice", id: expect.any(String) as string, window: "w1" });
  expect(await failure(answer(shown, "refused", " "))).toMatchObject({ kind: "invalid" });
  await answer(shown, "refused", "pull request #139: GitHub did not confirm the review");
  expect(await failure(review)).toMatchObject({ kind: "unavailable", why: "declined", message: "the user closed the review dialog after its last try was refused: pull request #139: GitHub did not confirm the review" });

  expect(await failure(ask("pr.merge", click, { repo, number: "142", head: "abc" }))).toMatchObject({ kind: "invalid", message: "head must be a full commit SHA" });
  expect(await failure(ask("pr.review", click, { number: "139" }))).toMatchObject({ kind: "invalid" });
  stop();
});

it("the comment dialog: its text may be left out, the window's run answers with the comment, and without ask the text is required", async () => {
  const { world, shown, ask, asked, answer, invoke, stop } = fixture();
  const repo = "alexwaumann/code-foundry";
  const comment = ask("pr.comment", click, { repo, number: "139" });
  const params = await asked("pr.comment");
  expect(params).toEqual({ repo, number: "139", id: expect.any(String) as string, window: "w1" });
  await world.invoke("pr.comment", windowAt, { repo, number: "139", body: "Looks good", dialog: params.id ?? "", window: "w1" }, true, true);
  expect(await comment).toMatchObject({ message: "Commented on #139" });

  // A merged one takes a comment too; what the call gives fills the box.
  const prefilled = ask("pr.comment", click, { repo, number: "138", body: "Thanks" });
  const second = await vi.waitFor(() => {
    const p = shown.find((s) => s.name === "pr.comment" && s.params.number === "138")?.params;
    expect(p).toBeDefined();
    return p ?? {};
  });
  expect(second).toEqual({ repo, number: "138", body: "Thanks", id: expect.any(String) as string, window: "w1" });
  await answer(second, "declined");
  expect(await failure(prefilled)).toMatchObject({ kind: "unavailable", why: "declined" });

  expect(await failure(invoke("pr.comment", click, { repo, number: "139" }))).toMatchObject({ kind: "invalid" });
  stop();
});

// `pick` (dialog_pick_test.go): thread.goto, pr.goto and file.goto have the user pick in the
// switcher, which opens nothing; the answer is the world's own record of what was picked.
it("a pick answers with the record of what the user picked, and only the user and a click pick", async () => {
  const { world, invoke, asked, answer, shown, stop } = fixture();
  const pick = (name: string, ctx: UiContext, args: Record<string, string> = {}) => (async () => world.invoke(name, ctx, args, "pick", true))();
  const t = [...world.threads.values()][0];
  if (!t) throw new Error("no thread");
  const call = pick("thread.goto", click);
  const params = await asked("thread.goto");
  expect(params).toEqual({ pick: "true", id: expect.any(String) as string, window: "w1" });
  await answer(params, "done", t.id);
  expect(json(await call)).toEqual({ windows: 0, thread: { id: t.id, name: t.name } });

  const bad = pick("pr.goto", cli);
  await answer(await asked("pr.goto"), "done", "acme-shop");
  expect(await failure(bad)).toMatchObject({ kind: "invalid", message: expect.stringContaining("owner/name#number") as string });
  // The user did pick: one that the world has no record of is answered without its title.
  shown.length = 0;
  const unread = pick("pr.goto", cli);
  await answer(await asked("pr.goto"), "done", "acme/shop#13");
  expect(json(await unread)).toEqual({ windows: 0, pullRequest: { repo: "acme/shop", number: 13, title: "" } });

  shown.length = 0;
  expect(await failure(pick("thread.goto", page))).toMatchObject({ kind: "unavailable", why: "gesture" });
  expect(await failure(pick("thread.goto", windowAt))).toMatchObject({ kind: "invalid", message: expect.stringContaining("leave out pick") as string });
  expect(await failure(pick("thread.goto", cli, { text: "true" }))).toMatchObject({ kind: "invalid", message: expect.stringContaining("picks by name") as string });
  expect(await failure(pick("file.goto", cli))).toMatchObject({ kind: "unavailable", why: "invalid", message: expect.stringContaining("no thread's checkouts") as string });
  expect(await failure(pick("pr.open", cli))).toMatchObject({ kind: "invalid", message: expect.stringContaining("has no picker") as string });
  expect(await failure((async () => world.invoke("pr.goto", cli, {}, "ask", true))())).toMatchObject({ kind: "invalid", message: expect.stringContaining("pass pick") as string });
  expect(shown).toEqual([]);
  // Without pick the switchers open as before, and say in how many windows.
  expect(json(await invoke("pr.goto", click))).toEqual({ windows: 1 });
  stop();
});
