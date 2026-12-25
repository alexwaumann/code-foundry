// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, expect, it, vi } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { World } from "./world";

/**
 * file.write --save-as (internal/command commands_file_save_as_test.go): the window in front is
 * asked, by a ShowView that names it and carries nothing of what is written, and only that window's
 * answer counts. A thread is refused, and so is a call with no window to ask.
 */
const suggested = `${HOME}/notes/report.md`, picked = `${HOME}/notes/picked.md`;
const cli = create(UiContextSchema, { origin: CallOrigin.CLI });
const windowAt = create(UiContextSchema, { activeView: "thread" });

afterEach(() => {
  vi.useRealTimers();
});

function fixture() {
  const world = new World();
  const files = world.files = new MockFiles(() => undefined);
  const shown: Record<string, string>[] = [];
  const watching = new AbortController();
  // The ShowViews that file.write emits, as every window and events stream gets them.
  void (async () => {
    for await (const i of world.intents.subscribe(watching.signal)) {
      if (i.intent?.case === "showView" && i.intent.value.name === "file.save-as") shown.push({ ...i.intent.value.params });
    }
  })().catch(() => undefined);
  const saveAs = (args: Record<string, string>, ctx = cli, signal?: AbortSignal) => (async () => world.invoke("file.write", ctx, { path: suggested, "save-as": "true", ...args }, false, true, signal))();
  const answer = (args: Record<string, string>) => (async () => world.invoke("file.picked", windowAt, args, false, true))();
  // The nth dialog asked for, once it is.
  const asked = async (n = 1) => {
    await vi.waitFor(() => {
      expect(shown.length).toBeGreaterThanOrEqual(n);
    });
    return shown[n - 1] ?? {};
  };
  return { world, files, shown, saveAs, answer, asked, stop: () => { watching.abort(); } };
}

/** What a call failed with: a CommandError's kind and why, as the RPC turns them into codes (mock/invoke.ts), or a ConnectError's code. */
const failure = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e);
  if (err instanceof ConnectError) return { code: err.code, message: err.rawMessage };
  const e = err as { kind?: string; detail?: { why?: string }; message?: string };
  return { kind: e.kind, why: e.detail?.why, message: e.message ?? "" };
};

it("writes where the user picked, and tells the window no more than where to start", async () => {
  const { world, files, saveAs, answer, asked, stop } = fixture();
  world.clients.join("w1", { visible: true, focused: true });
  world.clients.join("w2", { visible: true, focused: false });
  const call = saveAs({ text: "# Report\n" });
  const ask = await asked();
  expect(ask).toEqual({ id: expect.any(String) as string, window: "w1", folder: `${HOME}/notes`, name: "report.md" });
  // The window behind is not the one asked.
  expect((await failure(answer({ dialog: ask.id ?? "", window: "w2", answer: "picked", path: picked }))).message).toContain("no save dialog waits for that answer");
  await answer({ dialog: ask.id ?? "", window: "w1", answer: "picked", path: picked });
  const out = await call;
  expect(typeof out === "string" ? out : JSON.parse(out.resultJson)).toMatchObject({ path: picked, created: true, unsaved: false });
  expect(files.textOf(picked)).toBe("# Report\n");
  expect(files.kindAt(suggested)).toBeUndefined();
  // A late answer writes nothing.
  expect((await failure(answer({ dialog: ask.id ?? "", window: "w1", answer: "picked", path: suggested }))).message).toContain("it ended");
  // The dialog asked before it replaced: bytes replace what is there.
  const again = saveAs({ contents: btoa("new") });
  const second = await asked(2);
  await answer({ dialog: second.id ?? "", window: "w1", answer: "picked", path: picked });
  const replaced = await again;
  expect(typeof replaced === "string" ? replaced : JSON.parse(replaced.resultJson)).toMatchObject({ path: picked, created: false });
  expect(files.textOf(picked)).toBe("new");
  stop();
});

it("says that the user cancelled, which is no error", async () => {
  const { world, files, saveAs, answer, asked, stop } = fixture();
  world.clients.join("w1", { visible: true, focused: true });
  const call = saveAs({ text: "x" });
  const ask = await asked();
  await answer({ dialog: ask.id ?? "", window: "w1", answer: "cancelled" });
  const out = await call;
  expect(typeof out === "string" ? out : { message: out.message, ...JSON.parse(out.resultJson) as object }).toMatchObject({ message: "the user cancelled the save dialog: nothing was written", cancelled: true, path: "" });
  expect(files.kindAt(suggested)).toBeUndefined();
  stop();
});

it("refuses a browser, no window, a thread, and what the dialog decides", async () => {
  const { world, files, saveAs, answer, asked, stop } = fixture();
  expect(await failure(saveAs({ text: "x" }))).toMatchObject({ kind: "unavailable", why: "unavailable", message: expect.stringContaining("no app window is open") as string });
  world.clients.join("w1", { visible: true, focused: true });
  const call = saveAs({ text: "x" });
  const ask = await asked();
  await answer({ dialog: ask.id ?? "", window: "w1", answer: "no-dialog" });
  expect(await failure(call)).toMatchObject({ kind: "unavailable", why: "unavailable", message: expect.stringContaining("a browser, which has no save dialog") as string });
  const thread = create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: "s-1" });
  expect(await failure(saveAs({ text: "x" }, thread))).toMatchObject({ code: Code.PermissionDenied });
  expect(await failure(saveAs({ text: "x", etag: "e1" }))).toMatchObject({ kind: "invalid" });
  expect(await failure(saveAs({}))).toMatchObject({ kind: "invalid", message: expect.stringContaining("save-as writes what you pass") as string });
  expect(files.kindAt(suggested)).toBeUndefined();
  stop();
});

it("keeps the window busy while it shows a dialog whose caller left", async () => {
  const { world, files, saveAs, answer, asked, stop } = fixture();
  world.clients.join("w1", { visible: true, focused: true });
  const caller = new AbortController();
  const call = saveAs({ text: "x" }, cli, caller.signal);
  const ask = await asked();
  caller.abort();
  expect(await failure(call)).toMatchObject({ code: Code.Canceled });
  expect(await failure(saveAs({ text: "y" }))).toMatchObject({ kind: "unavailable", why: "too-many" });
  // The user picks a place after all: nothing is written there, and the window is free again.
  expect((await failure(answer({ dialog: ask.id ?? "", window: "w1", answer: "picked", path: picked }))).message).toContain("it ended");
  expect(files.kindAt(picked)).toBeUndefined();
  const next = new AbortController();
  const again = failure(saveAs({ text: "z" }, cli, next.signal));
  await asked(2);
  next.abort();
  await again;
  stop();
});

it("ends the dialog when its window goes, and when no place is picked in time", async () => {
  const { world, saveAs, asked, shown, stop } = fixture();
  const leave = world.clients.join("w1", { visible: true, focused: true });
  const call = saveAs({ text: "x" });
  await asked();
  leave();
  expect((await failure(call)).message).toContain("the window closed before a place was picked");
  world.clients.join("w1", { visible: true, focused: true });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const late = saveAs({ text: "x" });
  await vi.waitFor(() => {
    expect(shown).toHaveLength(2);
  });
  const ended = failure(late);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(await ended).toMatchObject({ kind: "unavailable", why: "timeout", message: expect.stringContaining("no place was picked in time (10m0s)") as string });
  stop();
});
