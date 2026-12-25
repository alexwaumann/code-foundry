// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { create } from "@bufbuild/protobuf";
import { UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { pageOperations } from "../src/api/pageOperations";
import { ArtifactResourceQuerySchema, type ArtifactResourceQuery } from "../src/gen/codefoundry/v1/page_pb";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type {
  Differences, GitFileVersion, GitHistory, ProjectRefs, PublishOwners, PullRequestDetail, PullRequestImage, PullRequestList, ThreadListResult, Worktree, WorktreeListResult,
} from "../src/pagelib/operations";
import { artifactCaller, artifactResource } from "./artifactResources";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { pageReads } from "./pageReads";
import { watchPageResource } from "./pageResources";
import { declaredResult, declaredSelection } from "./pageResults";
import { sampleUsage, type MockUsage } from "./usage";
import { World } from "./world";

/** One watch of the page that q names. */
const follow = (world: World, q: ArtifactResourceQuery, signal: AbortSignal) => watchPageResource(world, artifactCaller(world, q, true), q, signal);

/** A world with a trusted page, and its reads. */
function trustedPage() {
  const world = new World();
  const { pages } = world;
  const bytes = new TextEncoder().encode("<!-- cf:artifact v1 -->");
  pages.world = {
    bytesAt: () => bytes, resolve: path => path, kindAt: () => "file",
    threadExists: () => false, shownBy: () => [],
  };
  const path = HOME + "/dashboard.html";
  const artifactId = "dashboard";
  let { documentId } = pages.script(path, { artifact: artifactId, trusted: "true" });
  // Trusting again is another document: the one refused does not come back.
  const decide = (trusted: boolean) => { ({ documentId } = pages.script(path, { trusted: String(trusted) })); };
  const signal = new AbortController().signal;
  const query = (resource: string, args: object | string, select: readonly string[] = []) => create(ArtifactResourceQuerySchema, {
    resource, argsJson: typeof args === "string" ? args : JSON.stringify(args), path, artifactId, documentId, select: [...select] });
  const read = async <T>(resource: string, args: object | string = {}, select?: readonly string[]) => JSON.parse(await artifactResource(world, query(resource, args, select), signal)) as T;
  const failure = (resource: string, args: object | string = {}, select?: readonly string[]) => read(resource, args, select).then(
    value => { throw new Error("read " + JSON.stringify(value)); },
    (err: unknown) => {
      const e = ConnectError.from(err);
      return { text: e.rawMessage, code: e.findDetails(PageCallFailureSchema)[0]?.code, refused: e.code === Code.InvalidArgument };
    });
  return { world, decide, query, read, failure };
}

/** Two of the mock's pull requests: one with a head commit, one with checks. */
const repo = "alexwaumann/code-foundry", number = 142, headSha = "5eb1d0a142000000000000000000000000000000";
const withChecks = { repo, number: 145 };

it("answers every read that a page may call: a trusted one's, and a plugin's view's of its File tab", () => {
  const reads = [...pageOperations].filter(([, op]) => op.kind === "read").map(([name]) => name);
  expect([...pageReads.keys()].sort()).toEqual(reads.sort());
});

// The daemon's own results, which its tests hold it to.
const results = new URL("../../../internal/pageop/testdata/", import.meta.url);
/** The fields that internal/api's page_reads_test.go selects for a result, where it selects some. */
const checksPart = ["pullRequest.number", "commit.sha", "commit.checks", "fetchedAt", "error"];
const selected: Record<string, string[]> = {
  "pr.get/row.json": ["pullRequest"],
  "pr.get/checks.json": checksPart,
  "pr.get/checks-thread.json": checksPart,
  "pr.get/checks-truncated.json": checksPart,
  "pr.get/work.plugin.json": ["work"],
  "pr.get/work.trusted.json": ["work"],
  "project.list/record.json": ["items.name", "items.repo"],
};
it.each(readdirSync(results).flatMap(op => readdirSync(new URL(op + "/", results)).map(file => [op, file] as const)))(
  "writes %s %s as the daemon does", (op, file) => {
    const raw = readFileSync(new URL(`${op}/${file}`, results), "utf8");
    const select = declaredSelection(op, selected[`${op}/${file}`]);
    expect(JSON.stringify(select(declaredResult(op, JSON.parse(raw))))).toBe(JSON.stringify(JSON.parse(raw)));
  });

it("gives what is declared and nothing else, with the zero values the daemon writes", () => {
  expect((declaredResult("thread.list", { items: [{ id: "s", flags: [{ reason: "private" }], seedPending: true, pinned: false, labels: [], createdAt: "2026-01-01T00:00:00.12Z" }] }) as ThreadListResult).items)
    .toEqual([{ id: "s", projectIds: [], checkouts: [], linkedPullRequests: [], labels: [], createdAt: "2026-01-01T00:00:00.120Z" }]);
  const detail = declaredResult("pr.get", { commit: { sha: "a", current: true, checks: { items: [{ name: "ci", status: "queued" }] } } }) as PullRequestDetail;
  expect(detail.commit.checks).toEqual({ total: 0, passed: 0, failed: 0, pending: 0, skipped: 0, items: [{ id: "", name: "ci", status: "queued", provider: "" }], more: false });
  expect(detail.pullRequest).toMatchObject({ repo: "", number: 0, head: { sha: "" }, review: { requested: { items: [], more: false } } });
  expect(declaredResult("thread.list", {})).toEqual({ items: [], more: false, total: 0, depths: [], pending: [] });
  // An empty file is not a file that is not there.
  const file = { exists: true, etag: "r", size: 0, binary: false, submodule: false, truncated: false };
  expect(declaredResult("diff.file", { ...file, text: "" })).toEqual({ ...file, text: "" });
  expect(declaredResult("diff.file", file)).toEqual(file);
  expect(() => declaredResult("thread.list", { items: [{ id: "s", status: "ASLEEP" }] })).toThrow('"ASLEEP" is not a ThreadStatus');
});

it("checks the page's trust before and after a read", async () => {
  const { world, decide, read } = trustedPage();
  const invoke = vi.spyOn(world, "invoke");
  const projects = await read("project.list");
  expect(projects).toHaveProperty("items");
  decide(false);
  invoke.mockClear();
  await expect(read("thread.list")).rejects.toMatchObject({ code: Code.PermissionDenied });
  expect(invoke).not.toHaveBeenCalled();
  decide(true);
  const late = read("project.list");
  decide(false);
  await expect(late).rejects.toMatchObject({ code: Code.PermissionDenied });
});

it("answers a trusted page that is named by its path alone, as one in a frame is", async () => {
  const { world, decide, query } = trustedPage();
  const framed = () => artifactResource(world, { ...query("project.list", {}), artifactId: "", documentId: "" }, new AbortController().signal);
  expect(JSON.parse(await framed())).toHaveProperty("items");
  await expect(artifactResource(world, { ...query("project.list", {}), artifactId: "" }, new AbortController().signal)).rejects.toMatchObject({ code: Code.PermissionDenied });
  decide(false);
  await expect(framed()).rejects.toMatchObject({ code: Code.PermissionDenied });
});

it("refuses arguments as the daemon does", async () => {
  const { failure } = trustedPage();
  const big = JSON.stringify({ project: "x".repeat(8192) });
  for (const [op, args, text] of [
    ["thread.list", "[]", "the arguments are not a JSON object"],
    ["thread.list", "{every", "the arguments are not valid JSON"],
    ["thread.list", big, "expected an argument object of at most 8 KiB"],
    ["thread.list", { every: true }, 'thread.list does not accept "every"'],
    ["thread.list", { limit: 1.5 }, 'invalid thread.list argument "limit"'],
    ["thread.list", { limit: 0 }, "limit must be a positive integer"],
    ["thread.list", { status: "asleep" }, 'invalid thread.list argument "status": expected one of ["busy" "idle" "attention" "error"]'],
    ["thread.read", {}, 'thread.read needs a thread'],
    ["pr.get", { repo: "nowhere", number }, "repo must be owner/name"],
    ["pr.get", { repo, number: 0 }, 'invalid pr.get argument "number": expected at least 1'],
    ["diff.get", { repo, number, head: "HEAD" }, "a pull request's head is the full SHA of its commit"],
    ["diff.get", { repo, number, head: headSha, base: "main" }, "a pull request's base is the full SHA of its commit"],
    ["diff.get", { repo, number, head: headSha, after: "1" }, "after is not the next of an earlier page"],
    ["diff.get", { repo, number, head: headSha, project: "p", worktree: "/w" }, "expected a checkout (project and worktree) or a pull request (repo and number), not both"],
    ["diff.file", { repo, number, side: headSha, path: "../x" }, "expected a repository-relative file path"],
    ["pr.image", { repo, number, url: "https://example.com/x.png" }, "expected a GitHub image URL"],
    ["pr.get", {}, "name a pull request with repo and number, or a thread"],
    ["pr.get", { repo, "repo-slug": repo, number }, 'pr.get does not accept "repo-slug"'],
    ["pr.list", { branch: "main" }, "a branch is one of a repo: give repo too"],
    ["pr.list", { repo, branch: "main", relation: "authored" }, "a branch's pull requests are of any relation: give no relation with branch"],
  ] as const) {
    expect(await failure(op, args), `${op} ${JSON.stringify(args)}`).toEqual({ text, code: "invalid", refused: true });
  }
});

it("gives a page the fields it selects, in the declared shape", async () => {
  const { read, failure } = trustedPage();
  const mine = { relation: "authored" };
  const { items, account } = await read<PullRequestList>("pr.list", mine);
  expect(await read("pr.list", mine, ["account.login", "items.checks.state", "items.number"])).toEqual({
    account: { login: account?.login }, items: items.map(({ number, checks }) => ({ number, ...(checks && { checks: { state: checks.state } }) })),
  });
  expect(await read("pr.list", mine, ["items.number", "items"])).toEqual({ items });
  expect(await read("pr.list", mine, [])).toHaveProperty("fetchedAt");
  for (const [paths, text] of [
    [["items.nope"], 'pr.list has no field "items.nope" to select'],
    [["items.number.x"], 'pr.list has no field "items.number.x" to select'],
    [["account", ""], 'pr.list has no field "" to select'],
    [["x".repeat(257)], "a path of select is at most 256 characters"],
    [Array.from({ length: 513 }, () => "account"), "select takes at most 512 fields"],
  ] as const) {
    expect(await failure("pr.list", mine, paths), paths[0]).toEqual({ text, code: "invalid", refused: true });
  }
});

it("tells a watch only of the fields it selects", async () => {
  const { world, query } = trustedPage();
  const { gh } = world;
  const stop = new AbortController();
  const watch = (select?: string[]) => {
    const updates = follow(world, query("pr.list", { relation: "authored" }, select), stop.signal);
    return async () => JSON.parse(((await updates.next()).value as { dataJson: string }).dataJson) as PullRequestList;
  };
  const whole = watch(), titles = watch(["items.title"]);
  const before = await whole();
  const { items } = await titles();
  expect(items.length).toBeGreaterThan(1);
  const next = titles(); // asked before the polls: it hears of each as it comes
  // A poll that found nothing new moves the clock alone, which only the whole value has.
  const poll = async (second: number) => {
    gh.dashboard = { ...gh.dashboard, fetchedAt: timestampFromDate(new Date(Date.UTC(2030, 0, 1, 0, 0, second))) };
    gh.dashboardChanged();
    return whole();
  };
  for (const second of [1, 2, 3]) expect(await poll(second)).toEqual({ ...before, fetchedAt: `2030-01-01T00:00:0${String(second)}Z` });
  gh.dashboard = { ...gh.dashboard, authored: gh.dashboard.authored.map((pr, i) => i ? pr : { ...pr, title: "Renamed" }) };
  await poll(4);
  expect(await next).toEqual({ items: [{ title: "Renamed" }, ...items.slice(1)] });
  stop.abort();
});

it("takes an empty choice of a filter as none", async () => {
  const { read } = trustedPage();
  expect(await read("thread.list", { status: "", state: "", project: "" })).toEqual(await read("thread.list"));
});

it("tells a page why a read failed", async () => {
  const { failure } = trustedPage();
  const stale = "a".repeat(40);
  expect(await failure("pr.get", { repo, number: 99999 })).toEqual({
    text: "not found on github: Could not resolve to a PullRequest with the number of 99999.", code: "not-found", refused: false });
  expect(await failure("diff.get", { repo, number, head: stale })).toMatchObject({ code: "changed", refused: false });
  expect(await failure("diff.get", { repo, number, head: headSha, base: stale })).toEqual({ text: "pull request base changed, refresh before reading changes", code: "changed", refused: false });
  expect(await failure("diff.file", { repo, number, side: stale, path: "a" })).toMatchObject({ code: "changed", refused: false });
  expect(await failure("thread.list", { thread: ["s-000000009999"] })).toEqual({ text: "thread s-000000009999 not found", code: "not-found", refused: false });
});

it("reads threads, checks and patches of the mock's world", async () => {
  const { world, read } = trustedPage();
  const { items: threads } = await read<ThreadListResult>("thread.list", { limit: 3 });
  expect(threads).toHaveLength(3);
  const [first] = threads;
  const one = async (id = "") => (await read<ThreadListResult>("thread.list", { thread: [id] })).items[0];
  expect(await one(first?.id.slice(-6))).toEqual(first);
  // What a thread has used is there once it has used something.
  const row = Object.assign(world.threads.get(first?.id ?? "") ?? {}, { usage: [] as MockUsage[], contextTokens: 0 });
  const unused = await one(first?.id);
  for (const name of ["costUsd", "contextTokens"]) expect(unused).not.toHaveProperty(name);
  Object.assign(row, { contextTokens: 410_000, lastResultAt: new Date(), usage: sampleUsage() });
  const used = await one(first?.id);
  expect(used).toMatchObject({ contextTokens: 410_000, contextWindow: 1_000_000, costUsd: expect.any(Number) as number });
  expect((await read<ThreadListResult>("thread.list", { limit: 3 })).items).toContainEqual(used);

  const checks = await read<PullRequestDetail>("pr.get", { ...withChecks, repo: repo.toUpperCase() }, ["pullRequest.repo", "pullRequest.number", "commit.checks"]);
  expect(checks.pullRequest).toEqual(withChecks);
  expect(checks.commit.checks.items).toHaveLength(7);

  const whole = await read<Differences>("diff.get", { repo, number, head: headSha });
  expect(whole).toMatchObject({ head: { commit: headSha }, patch: { offset: 0, size: Buffer.byteLength(whole.patch?.text ?? "") } });
  expect(whole).not.toHaveProperty("next");
  expect(whole.patch?.text).toContain("diff --git");
  // Its files are listed as a checkout's, each with the head commit to read it at.
  expect(whole.items.length).toBe((whole.patch?.text ?? "").split("diff --git ").length - 1);
  expect(whole.items.every((f) => f.headEtag === headSha && !("baseEtag" in f))).toBe(true);
  expect(whole.totals).toEqual({ files: whole.items.length, added: whole.items.reduce((n, f) => n + f.added, 0), deleted: whole.items.reduce((n, f) => n + f.deleted, 0) });
  // Without a head, the one the pull request has now.
  const { head: _, ...now } = await read<Differences>("diff.get", { repo, number });
  expect(now).toEqual({ ...whole, head: undefined });
  // The mock's pull request has no base commit; a base given is then none.
  expect(await read("diff.get", { repo, number, head: headSha, ...(whole.base.commit && { base: whole.base.commit.toUpperCase() }) })).toMatchObject(whole);
});

it("gives a thread its pull requests and its checkout", async () => {
  const { world, read } = trustedPage();
  const linked = [...world.threads.values()].find(t => t.linkedPullRequests.length > 0 && !t.archivedAt);
  if (!linked) throw new Error("no thread with a pull request");
  const [thread] = (await read<ThreadListResult>("thread.list", { thread: [linked.id] })).items;
  expect(thread?.linkedPullRequests[0]).toMatchObject({ repo: expect.stringContaining("/") as string, number: expect.any(Number) as number, url: expect.any(String) as string });
  expect(thread?.checkouts).toContainEqual({ projectId: linked.projectId, path: linked.worktreePath });
});

it("gives only images that the pull request shows", async () => {
  const { world, read, failure } = trustedPage();
  const image = (name: string) => "https://github.com/user-attachments/assets/" + name;
  const detail = world.gh.prDetails.get(repo, number, false);
  detail.body = `![a](${image("shown")}) and <img alt="b" src="${image("html")}"> but [c](${image("link")}) and \`![d](${image("code")})\``;
  vi.spyOn(world.gh.prDetails, "get").mockReturnValue(detail);
  for (const name of ["shown", "html"]) {
    const got = await read<PullRequestImage>("pr.image", { repo, number, url: image(name) });
    expect(got.mime).toBe("image/png");
    expect(Buffer.from(got.contents, "base64").subarray(1, 4).toString()).toBe("PNG");
  }
  for (const name of ["link", "code", "other"]) {
    expect(await failure("pr.image", { repo, number, url: image(name) })).toMatchObject({ code: "not-found", refused: false });
  }
});

it("gives a page a project's checkouts and follows them as the daemon does", async () => {
  const { world, query: asked, read: ask } = trustedPage();
  const project = [...world.projects.values()].find(p => p.git !== false && p.worktrees.length > 1);
  if (!project) throw new Error("no project with worktrees");
  const stop = new AbortController();
  const query = (args: object) => asked("worktree.list", args);
  const read = (args: object) => ask<WorktreeListResult>("worktree.list", args);

  await expect(read({ project: "nowhere" })).rejects.toMatchObject({ rawMessage: 'no project with the id "nowhere"' });
  await expect(read({ worktree: "/nowhere" })).rejects.toMatchObject({ rawMessage: 'no project has a checkout at "/nowhere"' });
  expect((await read({})).items.length).toBeGreaterThan(project.worktrees.length);
  const first = await read({ project: project.id });
  expect(first.items).toHaveLength(project.worktrees.length);
  expect(first.items[0]).toMatchObject({ project: project.id, path: project.path, main: true, state: "current" });

  const updates = follow(world, query({ project: project.id }), stop.signal);
  const next = async () => (await updates.next()).value as { dataJson?: string; error?: string; code?: string };
  expect(JSON.parse((await next()).dataJson ?? "")).toEqual(first);
  const linked = first.items[1]?.path ?? "";
  world.checkout(linked, "");
  world.setDirty(linked, 7);
  const changed = JSON.parse((await next()).dataJson ?? "") as WorktreeListResult;
  expect(changed.items[1]).not.toHaveProperty("branch");
  expect(changed.items[1]?.status).toMatchObject({ modified: 7 });
  expect(changed.items[1]?.status).not.toHaveProperty("upstream");
  // A project that cannot be read is an update with its code and what was read last, and the watch goes on.
  project.error = "project directory: gone";
  world.projectEvents.publish({ event: { case: "projectUpdated", value: world.projectMsg(project) } });
  expect(await next()).toEqual({ error: "cannot read the project's checkouts: project directory: gone", code: "unavailable", dataJson: JSON.stringify(changed) });
  project.error = "";
  project.git = false;
  world.projectEvents.publish({ event: { case: "projectUpdated", value: world.projectMsg(project) } });
  // A folder without Git is its one checkout.
  expect(JSON.parse((await next()).dataJson ?? "")).toEqual({ items: [{ project: project.id, path: project.path, main: true, managed: false, state: "not-git", cleanup: { removable: false }, setup: [], operations: [] }] });
  stop.abort();
});

it("gives one project, workspace and checkout as their lists do, and tells each of its own changes", async () => {
  const { world, query, read, failure } = trustedPage();
  const project = [...world.projects.values()].find(p => p.git !== false && p.worktrees.length > 1);
  if (!project) throw new Error("no project with worktrees");
  const workspace = world.addWorkspace("Platform", [project.id]);
  const worktree = project.worktrees.find(w => w.path !== project.path)?.path ?? "", checkout = { project: project.id, worktree };
  const stop = new AbortController();
  for (const [list, args, change] of [
    ["project.list", { project: project.id }, () => { project.error = "gone"; world.projectEvents.publish({ event: { case: "projectUpdated", value: world.projectMsg(project) } }); }],
    ["workspace.list", { workspace: workspace.id }, () => { workspace.name = "Other"; world.publishWorkspace(workspace); }],
  ] as const) {
    const id = Object.values(args)[0];
    const row = async () => (await read<Record<string, { id: string }[]>>(list)).items?.find(r => r.id === id);
    const before = await row();
    expect(before).toMatchObject(list === "project.list" ? { registeredAt: expect.any(String) as string } : { createdAt: expect.any(String) as string, managedDir: expect.any(String) as string });
    const updates = follow(world, query(list, args), stop.signal);
    const next = async () => (JSON.parse(((await updates.next()).value as { dataJson: string }).dataJson) as { items: unknown[] }).items;
    expect(await next()).toEqual([before]);
    change();
    const after = await next();
    expect(after).not.toEqual([before]);
    expect(after).toEqual([await row()]);
    expect(await failure(list, { [Object.keys(args)[0] ?? ""]: "nowhere" })).toMatchObject({ code: "not-found" });
  }
  project.error = "";

  const updates = follow(world, query("worktree.list", checkout), stop.signal);
  const next = async () => (JSON.parse(((await updates.next()).value as { dataJson: string }).dataJson) as WorktreeListResult).items[0];
  const first = await next();
  expect((await read<WorktreeListResult>("worktree.list", { project: project.id })).items).toContainEqual(first);
  expect(first?.cleanup.reason).not.toBe("");
  world.setDirty(project.path, 3); // another checkout's
  world.setDirty(worktree, 7);
  expect(await next()).toMatchObject({ path: worktree, status: { modified: 7 }, cleanup: { removable: false } });
  expect(await failure("worktree.list", { ...checkout, worktree: "/nowhere" })).toMatchObject({ code: "not-found", text: 'the project has no checkout at "/nowhere"' });

  expect(await read("project.inspect", { path: project.path })).toEqual({ path: project.path, git: true, childRepos: [] });
  expect(await read<PublishOwners>("project.publish-owners")).toMatchObject({ items: [{ login: "dev", kind: "user", allowed: ["public", "private"] }, {}, {}], fetchedAt: expect.any(String) as string });
  stop.abort();
});

it("shows a page what an operation did by the time it has finished, and that a branch is gone", async () => {
  const { world, query, read } = trustedPage();
  const project = [...world.projects.values()].find((p) => p.worktrees.some((w) => !w.isMain && w.branch !== "" && world.listRefs(p.id).refs.includes(`origin/${w.branch}`)));
  const at = project?.worktrees.find((w) => !w.isMain && w.branch !== "" && world.listRefs(project.id).refs.includes(`origin/${w.branch}`));
  if (!project || !at) throw new Error("no pushed worktree");
  const upstream = `origin/${at.branch}`;
  world.setCheckoutStatus(at.path, () => ({ upstream, ahead: 2, behind: 1 }));
  const stop = new AbortController();
  const watch = <T>(resource: string, args: object) => {
    const updates = follow(world, query(resource, { project: project.id, ...args }), stop.signal);
    return async () => JSON.parse(((await updates.next()).value as { dataJson: string }).dataJson) as T;
  };
  const one = watch<WorktreeListResult>("worktree.list", { worktree: at.path });
  const row = async (): Promise<Worktree | undefined> => (await one()).items[0];
  const refs = watch<ProjectRefs>("git.branch.list", {});
  const shown = async () => (await read<WorktreeListResult>("worktree.list", { project: project.id, worktree: at.path })).items[0]?.status?.upstream;
  await row();
  expect((await refs()).items.map((r) => r.name)).toContain(upstream);

  const ctx = create(UiContextSchema, { activeWorktreePath: at.path });
  for (const [command, want] of [["git.push", { ahead: 0, behind: 1 }], ["git.pull", { ahead: 0, behind: 0 }]] as const) {
    await world.invoke(command, ctx, {}, true);
    expect(await shown()).toMatchObject(want);
    expect((await row())?.status?.upstream).toMatchObject(want);
  }

  world.setCheckoutStatus(at.path, () => ({ upstream: "origin/release/v0.3" }));
  expect((await row())?.status?.upstream).toMatchObject({ name: "origin/release/v0.3", gone: false });
  await world.invoke("git.branch.delete", ctx, { project: project.id, branch: "release/v0.3", remote: "true" }, true);
  expect((await refs()).items.map((r) => r.name).filter((name) => name.endsWith("release/v0.3"))).toEqual([]);
  expect((await row())?.status?.upstream).toMatchObject({ name: "origin/release/v0.3", gone: true });
  stop.abort();
});

it("compares a checkout for a page and refuses what changed since", async () => {
  const { world, query: ask, read: askOnce, failure: fails } = trustedPage();
  const worktree = `${HOME}/src/code-foundry`;
  const project = [...world.projects.values()].find(p => p.path === worktree);
  if (!project) throw new Error("no project");
  const rows = [
    { path: "README.md", status: "M", added: 3, deleted: 1, uncommitted: true },
    { path: "src/app.ts", oldPath: "src/main.ts", status: "R", baseMode: "100644", headMode: "100755" },
    { path: "aaa.txt", status: "?", added: 1, uncommitted: true },
  ];
  const files = world.files = new MockFiles(at => at === worktree ? { projectId: project.id, baseRef: "origin/main", files: rows } : undefined);
  files.checkouts = () => [worktree];
  files.onFileTouched = at => { world.checkoutReads.publish(at); };
  const stop = new AbortController();
  const of = (args: object) => ({ project: project.id, worktree, ...args });
  const read = <T>(resource: string, args: object = {}) => askOnce<T>(resource, of(args));
  const failure = async (resource: string, args: object) => { const { code, text } = await fails(resource, of(args)); return `${code ?? ""}: ${text}`; };

  const all = await read<Differences>("diff.get");
  expect(all.items.map(f => [f.path, f.status])).toEqual([["README.md", "modified"], ["aaa.txt", "untracked"], ["src/app.ts", "renamed"]]);
  expect(all).toMatchObject({ base: { kind: "merge-base", ref: "origin/main" }, head: { kind: "working-tree" }, totals: { files: 3, added: 4, deleted: 1 }, unmatchedPaths: [] });
  expect(all.items.map(f => [f.baseMode, f.headMode])).toEqual([[undefined, undefined], [undefined, undefined], ["100644", "100755"]]);
  expect(all.base.commit).toMatch(/^[0-9a-f]{40}$/);
  for (const f of all.items) {
    const sides = [{ side: "merge-base", path: f.oldPath ?? f.path, etag: f.baseEtag }, { side: "working", path: f.path, etag: f.headEtag }];
    for (const side of sides) expect(await read("diff.file", side)).toMatchObject({ exists: side.etag !== "none", etag: side.etag });
  }
  expect((await read<Differences>("diff.get", { head: "HEAD", paths: ["src", "nope"] }))).toMatchObject({ items: [{ path: "src/app.ts" }], unmatchedPaths: ["nope"] });

  const readme = all.items[0];
  const updates = follow(world, ask("diff.get", of({})), stop.signal);
  const next = async () => JSON.parse(((await updates.next()).value as { dataJson: string }).dataJson) as Differences;
  const first = await next();
  expect(first).toMatchObject({ items: [{ path: "README.md", status: "modified" }, { path: "aaa.txt", status: "untracked" }, {}], more: false });
  files.write(`${worktree}/README.md`, "# Other\n");
  expect((await next()).etag).not.toBe(first.etag);
  const now = { side: "working", path: "README.md" };
  expect(await failure("diff.file", { ...now, etag: readme?.headEtag })).toBe("changed: README.md has changed since the comparison");
  expect((await read<GitFileVersion>("diff.file", now)).text).toBe("# Other\n");

  files.extraCompareFiles = 2500;
  const long = await read<Differences>("diff.get");
  expect(long).toMatchObject({ more: true });
  expect(long.items).toHaveLength(2000);
  expect((await read<Differences>("diff.get", { after: long.next })).items).toHaveLength(503);
  files.extraCompareFiles = 2400;
  expect(await failure("diff.get", { after: long.next })).toBe("changed: the comparison has changed since its first page");

  for (const [args, want] of [
    [{ base: "-x" }, 'invalid: ref "-x" cannot start with -'],
    [{ base: "gone/x" }, "not-found: gone/x does not name a commit in this checkout"],
    [{ base: { kind: "index" } }, 'invalid: invalid diff.get argument "base"'],
    [{ paths: [1] }, 'invalid: invalid diff.get argument "paths"'],
    [{ worktree: "/nowhere" }, 'not-found: the project has no checkout at "/nowhere"'],
  ] as const) expect(await failure("diff.get", args)).toBe(want);
  expect(await failure("diff.file", { path: "README.md" })).toBe('invalid: diff.file needs "side"');

  files.extraCompareCommits = 600;
  const log = await read<GitHistory>("git.log");
  expect(log).toMatchObject({ base: { kind: "merge-base", ref: "origin/main" }, head: { kind: "working-tree" }, total: 600 });
  expect(log.head.commit).toBe((await read<Differences>("diff.get", { head: "HEAD" })).head.commit);
  expect(log).toMatchObject({ more: true });
  expect(log.items).toHaveLength(500);
  expect(log.items[0]?.parents).toEqual([log.items[1]?.sha]);
  const older = await read<GitHistory>("git.log", { after: log.next });
  expect(older.items).toHaveLength(100);
  expect(older).not.toHaveProperty("next");
  expect(older.items.at(-1)?.parents).toEqual([]);
  expect(await read<GitHistory>("git.log", { base: { kind: "index" } })).toMatchObject({ items: [], more: false, total: 0 });
  const newest = await read<GitHistory>("git.log", { commit: log.items[0]?.sha });
  expect(newest).toMatchObject({ base: { kind: "ref", commit: log.items[1]?.sha }, head: { kind: "ref", commit: log.items[0]?.sha }, more: false, total: 1 });
  expect(newest.items[0]).toMatchObject({ ...log.items[0], authoredAt: expect.any(String) as string, committedAt: expect.any(String) as string, body: "Why it changed, in a few words.\n\nA second paragraph." });
  expect(await failure("git.log", { commit: log.items[0]?.sha, after: log.next })).toBe("invalid: commit names one commit: give it without base, head, after and limit");
  files.extraCompareCommits = 601;
  expect(await failure("git.log", { after: log.next })).toBe("changed: a side is at another commit since the first page");
  expect(await failure("git.log", { head: { kind: "ref", ref: "gone/x" } })).toBe("not-found: gone/x does not name a commit in this checkout");
  expect(await failure("git.log", { commit: "HEAD" })).toBe('invalid: "HEAD" is not a full sha');
  expect(await failure("git.log", { commit: "0".repeat(40) })).toBe("not-found: this commit is not in this checkout");

  const { items: refs, ...rest } = await askOnce<ProjectRefs>("git.branch.list", { project: project.id });
  expect(rest).toEqual({ defaultBranch: "main", defaultRef: "main", more: false, total: refs.length });
  expect(refs.map(r => r.name)).toEqual(world.listRefs(project.id).refs);
  expect(refs.find(r => r.name === "origin/main")).toEqual({ name: "origin/main", remote: true, committedAt: expect.any(String) as string });
  // One branch, here and on origin: whether it is there.
  expect((await askOnce<ProjectRefs>("git.branch.list", { project: project.id, branch: "main" })).items.map(r => r.name)).toEqual(["main", "origin/main"]);
  expect((await askOnce<ProjectRefs>("git.branch.list", { project: project.id, query: "MAI", limit: 1 })).items).toHaveLength(1);

  // A home folder that is a project: what file.read refuses is counted and nothing more.
  files.extraCompareFiles = 0;
  const main = project.worktrees.find(w => w.path === worktree);
  if (!main) throw new Error("no main checkout");
  main.path = project.path = HOME;
  files.checkouts = () => [HOME];
  const homeFiles = new MockFiles(at => at === HOME ? { projectId: project.id, baseRef: "origin/main", files: [
    { path: ".zshrc", status: "M", added: 1, deleted: 1 }, { path: ".ssh/config", status: "M", added: 5, deleted: 2 },
    { path: "moved", oldPath: ".aws/credentials", status: "R" }, { path: ".code-foundry/daemon.token", status: "?", added: 1 },
  ] } : undefined);
  homeFiles.checkouts = () => [HOME];
  world.files = homeFiles;
  const atHome = await read<Differences>("diff.get", { worktree: HOME });
  expect(atHome).toMatchObject({ items: [{ path: ".zshrc" }], totals: { files: 1, added: 1, deleted: 1 }, refusedFiles: 3 });
  const refusal = await failure("file.read", { project: undefined, worktree: undefined, path: `${HOME}/.ssh/config` });
  expect(refusal).toContain(`keys and Code Foundry's own data may not be read: ${HOME}/.ssh/config`);
  for (const side of ["working", "staged", "merge-base"]) expect(await failure("diff.file", { worktree: HOME, path: ".ssh/config", side })).toBe(refusal);
  expect(await failure("diff.get", { worktree: HOME, paths: [".zshrc", ".ssh/config"] })).toBe(refusal);
  stop.abort();
});
