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

it("a save from a dialog whose wait is gone runs all the same, and answers nobody", async () => {
  const { world, ask, asked, invoke, answer, leave, stop } = fixture();
  const projectId = [...world.projects.keys()][0] ?? "";
  const call = ask("workspace.new", click, { name: "shop" });
  const params = await asked("workspace.new");
  // The window's events stream went and came back (sleep): the daemon pruned its dialog.
  leave();
  expect(await failure(call)).toMatchObject({ kind: "unavailable" });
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
