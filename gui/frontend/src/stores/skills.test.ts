import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listSkills, type SkillSourceView, type SkillView } from "@/api/filesystem";
import type { PluginView } from "@/api/plugin";
import { skillSourcesKey } from "@/lib/completion";
import { usePluginsStore } from "./plugins";
import { SEARCHING_AFTER_MS } from "./files";
import { loadSkills, resetSkills, useSkillsLoaded, useSkillsLoading, useSkillsStore, type ListSkillsFn } from "./skills";

vi.mock("@/api/filesystem", () => ({ listSkills: vi.fn(() => Promise.resolve([])) }));

afterEach(() => {
  cleanup();
  resetSkills();
});

const deploy: SkillView = { name: "deploy", description: "Ship it.", scope: "project", projectId: "r1", path: "/h/r1/.claude/skills/deploy/SKILL.md" };
const commit: SkillView = { name: "commit", description: "Commit.", scope: "user", projectId: "", path: "/h/.claude/skills/commit/SKILL.md" };

const R1: SkillSourceView[] = [{ projectId: "r1" }];
const entry = (sources: readonly SkillSourceView[]) => useSkillsStore.getState().byKey[skillSourcesKey(sources)];

/** A fake skill.list whose calls resolve when told to. */
function deferred() {
  const calls: { sources: readonly SkillSourceView[]; includeUser: boolean; resolve: (s: SkillView[]) => void; reject: (e: unknown) => void }[] = [];
  const fn: ListSkillsFn = (sources, includeUser) =>
    new Promise<SkillView[]>((resolve, reject) => {
      calls.push({ sources, includeUser, resolve, reject });
    });
  return { fn, calls };
}

describe("skills store", () => {
  it("loads a source list with the user's skills, keyed by the list", async () => {
    const list = vi.fn<ListSkillsFn>().mockResolvedValue([deploy, commit]);
    const p = loadSkills(R1, list);
    expect(entry(R1)).toEqual({ status: "loading", skills: [] });
    await p;
    expect(list).toHaveBeenCalledWith(R1, true);
    expect(entry(R1)).toEqual({ status: "ready", skills: [deploy, commit] });
    expect(entry([{ projectId: "r1", path: "/h/r1-wt" }])).toBeUndefined();
  });

  it("a first load says slow past SEARCHING_AFTER_MS; a reload of a loaded list is not loading", async () => {
    vi.useFakeTimers();
    try {
      const { fn, calls } = deferred();
      const loading = () => renderHook(() => useSkillsLoading(skillSourcesKey(R1))).result.current;
      expect(loading()).toBe("loading"); // nothing asked yet: the composer asks after its render
      const first = loadSkills(R1, fn);
      expect(loading()).toBe("loading");
      vi.advanceTimersByTime(SEARCHING_AFTER_MS);
      expect(loading()).toBe("slow");
      calls[0]?.resolve([deploy]);
      await first;
      expect(loading()).toBeNull();
      expect(entry(R1)).toEqual({ status: "ready", skills: [deploy] });
      const again = loadSkills(R1, fn);
      vi.advanceTimersByTime(SEARCHING_AFTER_MS);
      expect(loading()).toBeNull();
      calls[1]?.reject(new Error("gone"));
      await again;
      expect(loading()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed first load is not loading: the card goes on without it", async () => {
    const p = loadSkills(R1, () => Promise.reject(new Error("no")));
    await p;
    expect(renderHook(() => useSkillsLoading(skillSourcesKey(R1))).result.current).toBeNull();
    expect(entry(R1)).toEqual({ status: "error", skills: [] });
  });

  it("concurrent loads of one list share a request", async () => {
    const { fn, calls } = deferred();
    const a = loadSkills(R1, fn);
    const b = loadSkills([{ projectId: "r1" }], fn);
    expect(calls).toHaveLength(1);
    calls[0]?.resolve([deploy]);
    await Promise.all([a, b]);
    expect(entry(R1)?.skills).toEqual([deploy]);
  });

  it("a list that changes while its request is in flight: the late answer lands under the old list only", async () => {
    const { fn, calls } = deferred();
    const R2: SkillSourceView[] = [{ projectId: "r1" }, { projectId: "r2" }];
    const old = loadSkills(R1, fn);
    const cur = loadSkills(R2, fn);
    expect(calls.map((c) => c.sources)).toEqual([R1, R2]);
    calls[1]?.resolve([deploy, commit]);
    await cur;
    calls[0]?.resolve([deploy]);
    await old;
    expect(entry(R2)?.skills).toEqual([deploy, commit]);
    expect(entry(R1)?.skills).toEqual([deploy]);
  });

  it("a reload keeps the previous list until it answers, and after it fails", async () => {
    await loadSkills(R1, () => Promise.resolve([deploy]));
    const { fn, calls } = deferred();
    const p = loadSkills(R1, fn);
    expect(entry(R1)).toEqual({ status: "ready", skills: [deploy] });
    calls[0]?.reject(new Error("boom"));
    await p;
    expect(entry(R1)).toEqual({ status: "ready", skills: [deploy] });
    await loadSkills(R1, () => Promise.resolve([deploy, commit]));
    expect(entry(R1)?.skills).toEqual([deploy, commit]);
  });

  it("a first load that fails: nothing to offer", async () => {
    await loadSkills(R1, () => Promise.reject(new Error("boom")));
    expect(entry(R1)).toEqual({ status: "error", skills: [] });
  });
});

describe("useSkillsLoaded", () => {
  const plugins = (enabled: boolean, skill = true) => {
    const hello = { name: "hello", enabled, skills: [{ name: "hello", enabled: skill }] } as unknown as PluginView;
    usePluginsStore.setState({ byName: { hello } });
  };

  it("loads on mount and when the list changes, then on a / only after the plugins' skills changed", () => {
    const calls = vi.mocked(listSkills);
    calls.mockClear();
    plugins(false);
    const hook = renderHook(({ sources, slash }) => {
      useSkillsLoaded(sources, slash);
    }, { initialProps: { sources: R1, slash: false } });
    const slash = (sources: SkillSourceView[]) => {
      hook.rerender({ sources, slash: false });
      hook.rerender({ sources, slash: true });
    };
    expect(calls).toHaveBeenCalledTimes(1);
    slash([...R1]); // an equal list anew, and no plugin changed
    expect(calls).toHaveBeenCalledTimes(1);

    resetSkills(); // nothing in flight
    plugins(true);
    expect(calls).toHaveBeenCalledTimes(1); // not before it is looked at
    slash(R1);
    expect(calls).toHaveBeenCalledTimes(2);
    slash(R1);
    expect(calls).toHaveBeenCalledTimes(2);

    resetSkills();
    plugins(true, false); // the one skill turned off
    slash(R1);
    expect(calls).toHaveBeenCalledTimes(3);

    hook.rerender({ sources: [{ projectId: "r2" }], slash: false });
    expect(calls).toHaveBeenCalledTimes(4);
  });
});
