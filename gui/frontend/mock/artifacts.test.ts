// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema, WatchCommandRequestSchema } from "../src/gen/codefoundry/v1/command_pb";
import type { Artifact, ArtifactListResult } from "../src/pagelib/operations";
import { watchCommand } from "./commandWatch";
import { EMBER_THREAD } from "./ember";
import { MockFiles } from "./files";
import { PAGES_ROOT } from "./pages";
import { World } from "./world";
import { findTab, panes, threadTabId } from "./layoutcore/model";

/** The mock daemon with a lead and a worker that it made, and what each may ask. */
function setup() {
  const world = new World();
  const files = (world.files = new MockFiles(() => undefined));
  const [lead, worker] = [...world.threads.values()].filter((t) => !t.createdBy);
  if (!lead || !worker) throw new Error("the fixtures have too few threads");
  worker.createdBy = lead.id;
  const file = (name: string, text = "x") => {
    const path = `${PAGES_ROOT}/${worker.id}/${name}`;
    files.write(path, text);
    return path;
  };
  const run = async <T>(thread: string, name: string, args: Record<string, string> = {}) => {
    // As the thread's own CLI sends it.
    const r = await world.invoke(name, create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: thread }), args, true, true);
    return JSON.parse((typeof r === "string" ? undefined : r.resultJson) ?? "null") as T;
  };
  const listed = async (thread: string) => (await run<ArtifactListResult>(thread, "artifact.list")).items.map((a) => a.id);
  return { world, file, run, listed, worker: worker.id, lead: lead.id };
}

const who = (a: Artifact) => a.threads.map((t) => [t.threadId, t.source, t.viaThreadId ?? ""]);

// internal/store/artifact TestLinks, TestLinkOff.
it("links an artifact to the thread that attaches it and to those above, until one is taken off", async () => {
  const { file, run, listed, worker, lead } = setup();
  const { artifact } = await run<{ artifact: Artifact }>(worker, "artifact.attach", { path: file("plan.md", "# The plan\n"), thread: worker });
  expect([artifact.kind, artifact.title]).toEqual(["document", "The plan"]);
  expect(who(artifact)).toEqual(expect.arrayContaining([[worker, "attach", ""], [lead, "child", worker]]));

  await run(lead, "thread.artifact.link", { artifact: artifact.id, linked: "false", thread: lead });
  expect(await listed(lead)).toEqual([]);
  expect(await listed(worker)).toEqual([artifact.id]);
  await run(lead, "artifact.open", { artifact: artifact.id });
  expect(await listed(lead)).toEqual([]);
  await run(lead, "thread.artifact.link", { artifact: artifact.id, thread: lead });
  expect(await listed(lead)).toEqual([artifact.id]);
});

it("finds an artifact again by its file, and a set of images by its files", async () => {
  const { file, run, worker } = setup();
  const attach = async (path: string) => (await run<{ artifact: Artifact }>(worker, "artifact.attach", { path, thread: worker })).artifact;
  const page = file("a.html", "<title>A &amp; B</title>"), a = file("1.png"), b = file("2.png");
  const first = await attach(page);
  expect(first.title).toBe("A & B");
  expect((await attach(page)).id).toBe(first.id);
  const shots = await attach(`${a}\n${b}`);
  expect([shots.kind, shots.title, shots.files]).toEqual(["images", "2 images", [a, b]]);
  expect((await attach(`${b}\n${a}`)).id).toBe(shots.id);
  expect((await run<Artifact>(worker, "artifact.edit", { artifact: shots.id, title: "Before and after" })).title).toBe("Before and after");
});

// internal/store/artifact TestRemovedThreads.
it("keeps the files of a removed thread that another one links", async () => {
  const { world, file, run, worker, lead } = setup();
  const path = file("notes.html");
  await run(worker, "artifact.attach", { path, thread: worker });
  file("part.png");
  expect(world.artifacts.deletedWith([worker])).toEqual([]);
  expect(world.artifacts.deletedWith([worker, lead])).toEqual([path]);
});

// internal/command TestArtifactAndPageOpenTakeThePlace: --beside names a thread too.
it("opens an artifact in a new pane beside a thread's, on the edge asked for", async () => {
  const { world, file, run, worker, lead } = setup();
  const { artifact } = await run<{ artifact: Artifact }>(worker, "artifact.attach", { path: file("notes.md", "# Notes\n"), thread: worker });
  await run(lead, "thread.open", { thread: lead, focus: "true" });
  const leadPane = () => findTab(world.layout.state(), threadTabId(world.layout.state(), lead))?.pane.id;
  const before = leadPane();
  const r = await run<{ existing: boolean }>(lead, "artifact.open", { artifact: artifact.id, beside: lead.slice(-6), edge: "bottom" });
  expect(r.existing).toBe(false);
  const st = world.layout.state();
  const hit = [...st.spaces.flatMap((sp) => panes(sp.root))].find((p) => (p.tabs ?? []).some((t) => t.params?.path?.endsWith("/notes.md")));
  expect(hit?.id).not.toBe(before);
  expect(hit?.tabs).toHaveLength(1);
  expect(leadPane()).toBe(before);
  await expect(run(lead, "artifact.open", { artifact: artifact.id, beside: "s-cccccccccccc" })).rejects.toThrow(/nor a thread whose tab is open/);
});

// internal/command TestEmbersArtifactsAreKept, internal/pageop TestArtifactListKeepsEmbers.
it("keeps what Ember's thread alone links from another thread, until Ember gives it to one", async () => {
  const { world, run, listed, worker } = setup();
  await world.invoke("settings.set", undefined, { key: "ember.enabled", value: "true" });
  const path = `${PAGES_ROOT}/${EMBER_THREAD}/talk.md`;
  world.files?.write(path, "# What we said\n");
  const { artifact } = await run<{ artifact: Artifact }>(EMBER_THREAD, "artifact.attach", { path, thread: EMBER_THREAD });
  const user = async () => {
    const r = await world.invoke("artifact.list", create(UiContextSchema, { origin: CallOrigin.CLI }), { thread: EMBER_THREAD }, true, true);
    return (JSON.parse((typeof r === "string" ? undefined : r.resultJson) ?? "null") as ArtifactListResult).items.map((a) => a.id);
  };
  expect(await user()).toEqual([artifact.id]);
  expect(await listed(EMBER_THREAD)).toEqual([artifact.id]);
  expect(await run<ArtifactListResult>(worker, "artifact.list", { thread: EMBER_THREAD })).toMatchObject({ items: [] });
  for (const [name, args] of [
    ["artifact.open", { artifact: artifact.id }], ["artifact.edit", { artifact: artifact.id, title: "Seen" }], ["artifact.save", { artifact: artifact.id }],
    ["artifact.save", { path }], ["artifact.delete", { artifact: artifact.id }], ["thread.artifact.link", { artifact: artifact.id, thread: worker }],
    ["artifact.list", { artifact: artifact.id }],
  ] as const) {
    await expect(run(worker, name, args), name).rejects.toThrow(/no artifact|no file at/);
  }
  await expect(run(worker, "artifact.attach", { path, thread: worker })).rejects.toThrow(`no file at ${path}`);

  await run(EMBER_THREAD, "thread.artifact.link", { artifact: artifact.id, thread: worker });
  const [given] = (await run<ArtifactListResult>(worker, "artifact.list", { artifact: artifact.id })).items;
  const links = given?.threads.map((t) => t.threadId) ?? [];
  expect(links).toContain(worker);
  expect(links).not.toContain(EMBER_THREAD);
});

// internal/command TestEmbersSavedArtifactTakenOut.
it("keeps a saved artifact that only Ember links, as Ember's, when another thread takes it out of the library", async () => {
  const { world, run, worker } = setup();
  await world.invoke("settings.set", undefined, { key: "ember.enabled", value: "true" });
  const path = `${PAGES_ROOT}/${EMBER_THREAD}/talk.md`;
  world.files?.write(path, "# What we said\n");
  const { artifact } = await run<{ artifact: Artifact }>(EMBER_THREAD, "artifact.attach", { path, thread: EMBER_THREAD });
  await run(EMBER_THREAD, "artifact.save", { artifact: artifact.id });
  const r = await world.invoke("artifact.save", create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: worker }), { artifact: artifact.id, saved: "false" }, false, true);
  expect(typeof r === "string" ? r : r.message).toBe(`took artifact ${artifact.id} out of the library: it is not listed for you any more`);
  expect(world.artifacts.get(artifact.id).links.map((l) => l.threadId)).toEqual([EMBER_THREAD]);
});

// internal/store/thread TestArtifactTagLinks, TestEmbersArtifactsStayEmbers.
it("links what a message tags to the thread, but not one of Ember's", async () => {
  const { world, file, run, listed, worker, lead } = setup();
  const { artifact } = await run<{ artifact: Artifact }>(worker, "artifact.attach", { path: file("plan.md", "# The plan\n"), thread: worker });
  await run(lead, "thread.artifact.link", { artifact: artifact.id, linked: "false", thread: lead });
  await world.invoke("settings.set", undefined, { key: "ember.enabled", value: "true" });
  const path = `${PAGES_ROOT}/${EMBER_THREAD}/talk.md`;
  world.files?.write(path, "# What we said\n");
  const embers = (await run<{ artifact: Artifact }>(EMBER_THREAD, "artifact.attach", { path, thread: EMBER_THREAD })).artifact;
  const tag = (a: Artifact) => `[${a.title}](cf-artifact://${a.id})`;
  await world.invoke("thread.send", create(UiContextSchema, { activeView: "thread" }), { thread: lead, text: "see", "composer-text": `see ${tag(artifact)} and ${tag(embers)}` });
  expect(await listed(lead)).toEqual([artifact.id]);
});

// internal/api command.go Watch: artifact.list's watch tells of an artifact made since, and a new title.
it("follows artifact.list with CommandService.Watch, and refuses a command without one", async () => {
  const { world, file, run, worker } = setup();
  const stop = new AbortController();
  const window = create(UiContextSchema, { activeView: "thread" });
  const req = (name: string) => create(WatchCommandRequestSchema, { name, context: window, args: { limit: "200" } });
  const asError = (err: unknown) => (err instanceof ConnectError ? err : ConnectError.from(err));
  const values = watchCommand(world, req("artifact.list"), stop.signal, asError);
  const next = async () => {
    for (;;) {
      const got = await values.next();
      const value: { dataJson?: string } | undefined = got.done ? undefined : got.value;
      if (value?.dataJson) return (JSON.parse(value.dataJson) as ArtifactListResult).items.map((a) => a.title);
    }
  };
  const before = await next();
  const { artifact } = await run<{ artifact: Artifact }>(worker, "artifact.attach", { path: file("watched.md", "# Watched\n"), thread: worker });
  expect(await next()).toEqual(["Watched", ...before]);
  await run(worker, "artifact.edit", { artifact: artifact.id, title: "Renamed" });
  expect((await next())[0]).toBe("Renamed");
  stop.abort();
  await expect(watchCommand(world, req("artifact.attach"), new AbortController().signal, asError).next()).rejects.toThrow(/has no --watch/);
});
