// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { CallOrigin, UiContextSchema, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { World } from "./world";

/**
 * The dialog paths (internal/command commands_project_add_dialog_test.go and
 * commands_dialog_paths_test.go): a page's project.add from a click waits for the Add Project
 * dialog in the window in front, which answers with project.added; workspace.new and action.add
 * without what their dialogs ask open them at once. Without a click, a page gets what it always had.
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
  const asked = async () => {
    await vi.waitFor(() => {
      expect(shown.some((s) => s.name === "project.add")).toBe(true);
    });
    return shown.find((s) => s.name === "project.add")?.params ?? {};
  };
  return { world, shown, invoke, asked, leave, stop: () => { watching.abort(); } };
}

const json = (out: Awaited<ReturnType<World["invoke"]>>) => (typeof out === "string" ? null : (JSON.parse(out.resultJson || "null") as unknown));
const failure = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e);
  if (err instanceof ConnectError) return { code: err.code, message: err.rawMessage };
  const e = err as { kind?: string; detail?: { why?: string }; message?: string };
  return { kind: e.kind, why: e.detail?.why, message: e.message ?? "" };
};

it("a page's click waits for what the user adds: a project, a workspace, or nothing", async () => {
  const projectId = [...new World().projects.keys()][0] ?? "";
  for (const [answer, want] of [
    [{ answer: "project", id: projectId }, { id: projectId }],
    [{ answer: "cancelled" }, { cancelled: true }],
  ] as const) {
    const { invoke, asked, stop } = fixture();
    const call = invoke("project.add", click, { from: "github" });
    const ask = await asked();
    expect(ask).toEqual({ tab: "github", id: expect.any(String) as string, window: "w1" });
    // Another window's answer is none.
    expect((await failure(invoke("project.added", windowAt, { dialog: ask.id ?? "", window: "w2", ...answer }))).code).toBe(Code.FailedPrecondition);
    await invoke("project.added", windowAt, { dialog: ask.id ?? "", window: "w1", ...answer });
    expect(json(await call)).toMatchObject(want);
    stop();
  }
  const { world, invoke, asked, stop } = fixture();
  const w = world.addWorkspace("store", [projectId]);
  const call = invoke("project.add", click);
  const ask = await asked();
  expect(ask.tab).toBeUndefined();
  await invoke("project.added", windowAt, { dialog: ask.id ?? "", window: "w1", answer: "workspace", id: w.id });
  expect(json(await call)).toMatchObject({ workspace: { id: w.id, name: "store" } });
  stop();
});

it("a page or a plugin without a click is refused, and no window is unavailable", async () => {
  const { shown, invoke, leave, stop } = fixture();
  for (const ctx of [page, plugin]) expect(await failure(invoke("project.add", ctx))).toMatchObject({ kind: "unavailable", why: "gesture" });
  expect(shown).toEqual([]);
  leave();
  expect(await failure(invoke("project.add", click))).toMatchObject({ kind: "unavailable", why: "unavailable", message: expect.stringContaining("no app window is open") as string });
  stop();
});

it("workspace.new and action.add without what their dialogs ask open them for a click, and fail for the rest", async () => {
  const { world, shown, invoke, stop } = fixture();
  const projectId = [...world.projects.keys()][0] ?? "";
  const inProject = (ctx: UiContext) => Object.assign(create(UiContextSchema, { ...ctx, activeProjectId: projectId }), "afterClick" in ctx ? { afterClick: true } : {}) as UiContext;
  expect(json(await invoke("workspace.new", click, { name: "x" }))).toBeNull();
  expect(json(await invoke("action.add", inProject(click), { name: "Lint" }))).toBeNull();
  await vi.waitFor(() => {
    expect(shown).toEqual([{ name: "workspace.new", params: {} }, { name: "action.add", params: { project: projectId } }]);
  });
  expect(await failure(invoke("workspace.new", cli, { name: "x" }))).toMatchObject({ kind: "invalid", message: expect.stringContaining("name at least one project") as string });
  expect(await failure(invoke("action.add", inProject(page), { name: "Lint" }))).toMatchObject({ kind: "invalid", message: 'action.add: missing required argument "command"' });
  stop();
});
