import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandFailedSchema } from "@/gen/codefoundry/v1/command_pb";
import type { UiContextView } from "@/api/command";
import type { InstalledListView, SkillQuery, SkillRegistriesView, SkillSearchView } from "@/api/skill";
import {
  applySkillFailure,
  browseAction,
  canRunSetup,
  disableSkill,
  dismissSkillFailure,
  installSkill,
  loadMoreSkills,
  onSkillEpoch,
  openSkillMarketplace,
  refreshSkillMarketplaces,
  runSkillSetup,
  searchSkills,
  setSkillMarketplaceDeps,
  updateSkill,
  useSkillMarketplaceStore,
  type SkillMarketplaceDeps,
} from "./skill";

const ctx = (over: Partial<UiContextView> = {}): UiContextView => ({ activeThreadId: "", activeTerminalId: "", activeProjectId: "", activeWorktreePath: "", activeView: "", activeWorkspaceId: "", ...over });

const searchView = (names: string[], next: string | null = null): SkillSearchView => ({
  entries: names.map((name) => ({
    key: `skill:${name}`,
    kind: "skill",
    tier: "enterprise",
    name,
    description: "",
    by: "",
    version: "20261001",
    lastUpdatedMs: null,
    registry: "ai-marketplace",
    path: `enterprise/skills/${name}`,
    keywords: [],
    skills: [],
    setupScript: "",
    state: "not-installed",
    installedVersion: "",
    updateVersion: "",
  })),
  total: names.length,
  next,
});

const installedView = (): InstalledListView => ({ installed: [], pluginsError: "" });
const registriesView = (): SkillRegistriesView => ({ registries: [], error: "", expectedMarketplace: "ai-marketplace" });

/** skill.search's refusal of a page whose last entry moved since. */
const changed = () => new ConnectError("the list changed: start again", Code.FailedPrecondition, undefined, [{ desc: CommandFailedSchema, value: { command: "skill.search", code: "changed" } }]);

/** A deferred answer per call, so a test decides the order answers arrive in. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

let calls: { name: string; args: Record<string, string>; ctx?: UiContextView }[];
let runResult: (name: string) => { message: string; resultJson: string } | null;
let runError: string;

function install(over: Partial<SkillMarketplaceDeps> = {}): void {
  calls = [];
  runResult = () => ({ message: "ok", resultJson: "{}" });
  runError = "";
  setSkillMarketplaceDeps({
    search: (q: SkillQuery) => Promise.resolve(searchView(q.text ? [q.text] : ["a", "b"])),
    installed: () => Promise.resolve(installedView()),
    registries: () => Promise.resolve(registriesView()),
    run: (name, args, opts) => {
      calls.push({ name, args, ...(opts.ctx ? { ctx: opts.ctx } : {}) });
      const res = runResult(name);
      if (res === null && runError) opts.onError?.(runError);
      return Promise.resolve(res);
    },
    context: () => ctx({ activeThreadId: "s-1" }),
    reveal: () => {},
    reloadDelayMs: 0,
    ...over,
  });
}

beforeEach(() => { install(); });
afterEach(() => { setSkillMarketplaceDeps(null); });

describe("search", () => {
  it("keeps the newest query's answer and drops an older one that arrives late", async () => {
    const answers = { sq: deferred<SkillSearchView>(), sql: deferred<SkillSearchView>() };
    install({ search: (q) => (q.text === "sq" ? answers.sq : answers.sql).promise });
    const first = searchSkills("sq");
    const second = searchSkills("sql", "enterprise", "skill");
    expect(useSkillMarketplaceStore.getState().query).toEqual({ text: "sql", tier: "enterprise", kind: "skill" });
    answers.sql.resolve(searchView(["sql-helper"]));
    await second;
    answers.sq.resolve(searchView(["stale"]));
    await first;
    const s = useSkillMarketplaceStore.getState();
    expect(s.search?.entries.map((e) => e.name)).toEqual(["sql-helper"]);
    expect(s.searching).toBe(false);
  });

  it("aborts the request in flight for an older query", async () => {
    const signals: AbortSignal[] = [];
    install({
      search: (_q, _limit, _offset, signal) => {
        if (signal) signals.push(signal);
        return Promise.resolve(searchView([]));
      },
    });
    const a = searchSkills("a");
    const b = searchSkills("ab");
    await Promise.all([a, b]);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
  });

  it("reports a failed search and keeps the last hits", async () => {
    await searchSkills("x");
    install({ search: () => Promise.reject(new Error("daemon down")) });
    await searchSkills("y");
    const s = useSkillMarketplaceStore.getState();
    expect(s.searchError).toBe("daemon down");
    expect(s.search?.entries.map((e) => e.name)).toEqual(["x"]);
  });

  it("asks for SKILL_SEARCH_LIMIT hits", async () => {
    const limits: number[] = [];
    install({ search: (_q, limit) => (limits.push(limit), Promise.resolve(searchView([]))) });
    await searchSkills("");
    expect(limits).toEqual([200]);
  });
});

describe("paging", () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `s${String(i)}`);
  const shown = () => useSkillMarketplaceStore.getState().search?.entries.map((e) => e.name) ?? [];
  let epoch: number;
  let asked: [number, number][];
  /** A marketplace of `n` hits, a page at a time as the daemon gives them: next is the read and the offset. */
  const catalogue = (n: number) => {
    epoch = 1;
    asked = [];
    install({
      search: (_q, limit, after) => {
        const [read, at] = after ? after.split(":").map(Number) : [epoch, 0];
        const offset = at ?? 0;
        asked.push([limit, offset]);
        if (read !== epoch) return Promise.reject(changed());
        const end = Math.min(offset + limit, n);
        return Promise.resolve({ ...searchView(names(n).slice(offset, end), end < n ? `${String(epoch)}:${String(end)}` : null), total: n });
      },
    });
  };

  it("adds the next page after what is loaded, in order, and stops at the end", async () => {
    catalogue(450);
    await searchSkills("");
    await loadMoreSkills();
    await loadMoreSkills();
    await loadMoreSkills();
    expect(asked).toEqual([[200, 0], [200, 200], [200, 400]]);
    expect(shown()).toEqual(names(450));
  });

  it("asks once while a page is on its way", async () => {
    catalogue(450);
    await searchSkills("");
    await Promise.all([loadMoreSkills(), loadMoreSkills()]);
    expect(asked).toEqual([[200, 0], [200, 200]]);
  });

  it("a new search drops a page that arrives late", async () => {
    const page = deferred<SkillSearchView>();
    install({ search: (q, _l, after) => (after ? page.promise : Promise.resolve({ ...searchView(q.text ? ["new"] : names(200), q.text ? null : "200"), total: q.text ? 1 : 450 })) });
    await searchSkills("");
    const more = loadMoreSkills();
    await searchSkills("new");
    page.resolve({ ...searchView(["late"]), total: 450 });
    await more;
    expect(shown()).toEqual(["new"]);
    expect(useSkillMarketplaceStore.getState().loadingMore).toBe(false);
  });

  it("a page of a newer read reads the list again rather than skip or repeat hits", async () => {
    catalogue(450);
    await searchSkills("");
    epoch = 2;
    await loadMoreSkills();
    await flush();
    expect(asked).toEqual([[200, 0], [200, 200], [400, 0]]);
    expect(shown()).toEqual(names(400));
  });

  it("a read of the same query keeps every page loaded, in pages the daemon gives", async () => {
    catalogue(1000);
    await searchSkills("");
    for (let i = 0; i < 3; i++) await loadMoreSkills();
    expect(shown()).toHaveLength(800);
    asked = [];
    await searchSkills("");
    expect(asked).toEqual([[500, 0], [300, 500]]);
    expect(shown()).toEqual(names(800));
  });

  it("another query starts from the first page", async () => {
    catalogue(450);
    await searchSkills("");
    await loadMoreSkills();
    asked = [];
    await searchSkills("x");
    expect(asked).toEqual([[200, 0]]);
  });

  it("a failed page keeps what is loaded and says why, until the next try", async () => {
    let down = true;
    install({
      search: (_q, limit, after) => {
        const offset = Number(after ?? 0);
        if (offset > 0 && down) return Promise.reject(new Error("daemon down"));
        return Promise.resolve({ ...searchView(names(450).slice(offset, offset + limit), offset + limit < 450 ? String(offset + limit) : null), total: 450 });
      },
    });
    await searchSkills("");
    await loadMoreSkills();
    expect(shown()).toHaveLength(200);
    expect(useSkillMarketplaceStore.getState().loadMoreError).toBe("daemon down");
    down = false;
    await loadMoreSkills();
    expect(shown()).toHaveLength(400);
    expect(useSkillMarketplaceStore.getState().loadMoreError).toBe("");
  });
});

describe("open and epochs", () => {
  it("reads everything on open, re-reads on a new epoch while open, not after close", async () => {
    let reads = 0;
    install({ installed: () => (reads++, Promise.resolve(installedView())) });
    const close = openSkillMarketplace();
    await vi.waitFor(() => { expect(useSkillMarketplaceStore.getState().installed).not.toBeNull(); });
    expect(useSkillMarketplaceStore.getState().registries?.expectedMarketplace).toBe("ai-marketplace");
    expect(useSkillMarketplaceStore.getState().search?.entries.map((e) => e.name)).toEqual(["a", "b"]);
    expect(reads).toBe(1);

    onSkillEpoch(5);
    await vi.waitFor(() => { expect(reads).toBe(2); });
    onSkillEpoch(5); // the same epoch again: nothing
    await flush();
    await flush();
    expect(reads).toBe(2);

    close();
    onSkillEpoch(6);
    await flush();
    await flush();
    expect(reads).toBe(2);
    expect(useSkillMarketplaceStore.getState().epoch).toBe(6);
  });

  it("re-runs the current query on a re-read", async () => {
    const texts: string[] = [];
    install({ search: (q) => (texts.push(q.text), Promise.resolve(searchView([q.text]))) });
    await searchSkills("pr");
    const close = openSkillMarketplace();
    await vi.waitFor(() => { expect(texts).toEqual(["pr", "pr"]); });
    close();
  });
});

describe("actions", () => {
  const entry = { kind: "plugin" as const, name: "enterprise-data", registry: "ai-marketplace" };
  const skill = { kind: "skill" as const, name: "pr-review", registry: "ai-marketplace" };

  it.each([
    ["install a plugin", () => installSkill(entry), "skill.install", { skill: "enterprise-data@ai-marketplace", kind: "plugin" }],
    ["install a skill", () => installSkill(skill), "skill.install", { skill: "pr-review", kind: "skill" }],
    ["disable", () => disableSkill(skill), "skill.enable", { skill: "pr-review", kind: "skill", enabled: "false" }],
    ["update", () => updateSkill(entry), "skill.update", { skill: "enterprise-data@ai-marketplace", kind: "plugin" }],
  ] as const)("%s", async (_name, run, cmd, args) => {
    expect(await run()).toBe(true);
    expect(calls).toEqual([{ name: cmd, args }]);
    expect(useSkillMarketplaceStore.getState().busy).toEqual({});
  });

  it("is busy while it runs and leaves a second click alone", async () => {
    const answer = deferred<{ message: string; resultJson: string } | null>();
    install({ run: (name, args) => (calls.push({ name, args }), answer.promise) });
    const p = installSkill(skill);
    expect(useSkillMarketplaceStore.getState().busy).toEqual({ "skill:pr-review": "install" });
    expect(await installSkill(skill)).toBe(false);
    answer.resolve({ message: "", resultJson: "{}" });
    expect(await p).toBe(true);
    expect(calls).toHaveLength(1);
    expect(useSkillMarketplaceStore.getState().busy).toEqual({});
  });

  it("keeps a failure under the row until the next try succeeds; a declined confirm leaves none", async () => {
    runResult = () => null;
    runError = 'skill pr-review: the directory /Users/me/.claude/skills/pr-review is not one Code Foundry installed';
    expect(await installSkill(skill)).toBe(false);
    expect(useSkillMarketplaceStore.getState().failures["skill:pr-review"]).toEqual({ action: "install", message: runError });

    runError = ""; // the user declined the confirm
    expect(await disableSkill(skill)).toBe(false);
    expect(useSkillMarketplaceStore.getState().failures["skill:pr-review"]).toBeUndefined();

    runResult = () => null;
    runError = "boom";
    await installSkill(skill);
    dismissSkillFailure("skill:pr-review");
    expect(useSkillMarketplaceStore.getState().failures).toEqual({});

    await installSkill(skill);
    runResult = () => ({ message: "ok", resultJson: "{}" });
    await installSkill(skill);
    expect(useSkillMarketplaceStore.getState().failures).toEqual({});
  });

  it("re-reads after an action while the page is open", async () => {
    let reads = 0;
    install({ installed: () => (reads++, Promise.resolve(installedView())) });
    const close = openSkillMarketplace();
    await vi.waitFor(() => { expect(reads).toBe(1); });
    await installSkill(skill);
    await vi.waitFor(() => { expect(reads).toBe(2); });
    close();
  });

  it("runs setup in the context, returns the terminal and reveals it when asked", async () => {
    const revealed: string[] = [];
    install({ reveal: (id) => revealed.push(id) });
    runResult = () => ({ message: "running", resultJson: JSON.stringify({ id: "t-9", labels: { kind: "setup" } }) });
    expect(await runSkillSetup(skill)).toBe("t-9");
    expect(revealed).toEqual([]);
    expect(await runSkillSetup(skill, { reveal: true })).toBe("t-9");
    expect(revealed).toEqual(["t-9"]);
    expect(calls[0]).toEqual({ name: "skill.setup", args: { skill: "pr-review" }, ctx: ctx({ activeThreadId: "s-1" }) });
    runResult = () => null;
    expect(await runSkillSetup(skill, { reveal: true })).toBeNull();
  });

  it("refreshes the marketplaces once at a time", async () => {
    const answer = deferred<{ message: string; resultJson: string } | null>();
    install({ run: (name, args) => (calls.push({ name, args }), answer.promise) });
    const p = refreshSkillMarketplaces();
    expect(useSkillMarketplaceStore.getState().refreshing).toBe(true);
    expect(await refreshSkillMarketplaces()).toBe(false);
    answer.resolve({ message: "", resultJson: "[]" });
    expect(await p).toBe(true);
    expect(calls).toEqual([{ name: "skill.search", args: { fresh: "true" } }]);
    expect(useSkillMarketplaceStore.getState().refreshing).toBe(false);
  });
});

describe("what a row offers", () => {
  it.each([
    ["not installed", { state: "not-installed", updateVersion: "" }, "install"],
    ["installed", { state: "enabled", updateVersion: "" }, "installed"],
    ["disabled", { state: "disabled", updateVersion: "" }, "installed"],
    ["update offered", { state: "enabled", updateVersion: "1.3.9" }, "update"],
  ] as const)("browse: %s", (_name, e, want) => {
    expect(browseAction(e)).toBe(want);
  });

  it.each([
    ["a thread", ctx({ activeThreadId: "s-1" }), true],
    ["a worktree", ctx({ activeWorktreePath: "/w" }), true],
    ["a project", ctx({ activeProjectId: "p" }), true],
    ["nothing", ctx(), false],
  ])("setup with %s", (_name, c, want) => {
    expect(canRunSetup(c)).toBe(want);
  });

  it("applySkillFailure replaces and clears one row", () => {
    const s = applySkillFailure({ a: { action: "install", message: "x" } }, "b", { action: "update", message: "y" });
    expect(Object.keys(s)).toEqual(["a", "b"]);
    expect(applySkillFailure(s, "a", null)).toEqual({ b: { action: "update", message: "y" } });
  });
});
