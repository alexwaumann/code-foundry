import { describe, expect, expectTypeOf, it } from "vitest";
import type { GetDashboardResponse, PullRequest, PullRequestDetail } from "./operations";
import { sameSelection, type FieldPath, type Selected } from "./select";
import type { HostResult, PageReads, PageResources, ReadOptions, ResourceResult, useResource, ViewClient } from "./view";

describe("sameSelection", () => {
  it.each([
    [undefined, ""],
    [[], ""],
    [["title"], '["title"]'],
    [["title", "checks.state", "title"], '["checks.state","title"]'],
    [["checks.state", "title"], '["checks.state","title"]'],
  ])("%j", (select, key) => {
    expect(sameSelection(select)).toBe(key);
  });
});

describe("the types of select", () => {
  type Dashboard = FieldPath<GetDashboardResponse>;

  it("names the fields of a result, through objects that may be missing and through lists", () => {
    expectTypeOf<"fetchedAt" | "viewer" | "viewer.login" | "authored" | "authored.number" | "authored.checks.state" | "projectOpen.pullRequests">().toExtend<Dashboard>();
    expectTypeOf<FieldPath<{ rows?: { id: string }[]; n: number | null; at: { by: string } | null }>>().toEqualTypeOf<"rows" | "rows.id" | "n" | "at" | "at.by">();
  });

  it("has no other path", () => {
    expectTypeOf<"nope">().not.toExtend<Dashboard>();
    expectTypeOf<"authored.0">().not.toExtend<Dashboard>();
    expectTypeOf<"authored.length">().not.toExtend<Dashboard>();
    expectTypeOf<"fetchedAt.length">().not.toExtend<Dashboard>();
    expectTypeOf<"authored.">().not.toExtend<Dashboard>();
    expectTypeOf<"">().not.toExtend<Dashboard>();
  });

  it("leaves only what is selected, in the shape of the result", () => {
    expectTypeOf<Selected<GetDashboardResponse, "authored.number" | "authored.checks.state" | "viewer.login">>().toEqualTypeOf<{
      viewer?: { login: string };
      authored: { number: number; checks?: { state: NonNullable<PullRequest["checks"]>["state"] } }[];
    }>();
    expectTypeOf<Selected<{ at: { by: string; on: string } | null }, "at.by">>().toEqualTypeOf<{ at: { by: string } | null }>();
  });

  it("takes an object or a list whole where its own name is selected, also beside a path below it", () => {
    expectTypeOf<Selected<GetDashboardResponse, "authored" | "authored.number">>().toEqualTypeOf<{ authored: PullRequest[] }>();
    expectTypeOf<Selected<PullRequestDetail, never>>().toEqualTypeOf<PullRequestDetail>();
  });

  it("ends in a type that contains itself", () => {
    interface Tree { name: string; children: Tree[] }
    expectTypeOf<"children.children.name">().toExtend<FieldPath<Tree>>();
  });

  it("has a path for every read and every resource", () => {
    expectTypeOf<{ [K in keyof PageReads]: [FieldPath<PageReads[K][1]>] extends [never] ? K : never }[keyof PageReads]>().toEqualTypeOf<never>();
    expectTypeOf<{ [K in keyof PageResources]: [FieldPath<PageResources[K][1]>] extends [never] ? K : never }[keyof PageResources]>().toEqualTypeOf<never>();
  });

  // These are only compiled: what a page writes, and what its data then is.
  const compiled = (page: (view: ViewClient, use: typeof useResource, signal: AbortSignal) => unknown) => { expect(page).toBeInstanceOf(Function); };

  it("checks the list of a read against its operation and narrows the data", () => {
    compiled((view, _, signal) => {
      type Title = HostResult<{ detail?: { pullRequest?: { title: string } } }>;
      const target = { repo: "a/b", number: 1 };
      expectTypeOf(view.read("pr.detail", target, { select: ["detail.pullRequest.title"] })).resolves.toEqualTypeOf<Title>();
      expectTypeOf(view.read("pr.detail", target, { signal, select: ["detail.pullRequest.title"] })).resolves.toEqualTypeOf<Title>();
      for (const whole of [view.read("pr.detail", target), view.read("pr.detail", target, signal), view.read("pr.detail", target, { signal })]) {
        expectTypeOf(whole).resolves.toEqualTypeOf<HostResult<PageReads["pr.detail"][1]>>();
      }
      // @ts-expect-error: the result has no such field
      void view.read("pr.detail", target, { select: ["detail.pullRequest.titel"] });
      // @ts-expect-error: this is a field of another read
      void view.read("pr.viewer", {}, { select: ["detail.pullRequest.title"] });
    });
  });

  it("checks the list of a watch, and of useResource", () => {
    compiled((view, use) => {
      type Rows = { authored: { number: number }[] };
      view.watch("pr.dashboard", {}, (result) => { expectTypeOf(result).toEqualTypeOf<ResourceResult<Rows>>(); }, { select: ["authored.number"] });
      view.watch("pr.dashboard", {}, (result) => { expectTypeOf(result).toEqualTypeOf<ResourceResult<GetDashboardResponse>>(); });
      expectTypeOf(use("pr.dashboard", {}, ["authored.number"]).data).toEqualTypeOf<Rows | undefined>();
      expectTypeOf(use("pr.dashboard", {}).data).toEqualTypeOf<GetDashboardResponse | undefined>();
      const fields = ["authored.number", "viewer.login"] as const;
      expectTypeOf(use("pr.dashboard", null, fields).data).toEqualTypeOf<{ viewer?: { login: string }; authored: { number: number }[] } | undefined>();
      // @ts-expect-error: the result has no such field
      view.watch("pr.dashboard", {}, () => {}, { select: ["authored.nope"] });
      // @ts-expect-error: the result has no such field
      use("pr.dashboard", {}, ["authored.number", "nope"]);
    });
  });

  it("lets a page wrap a read of any name", () => {
    compiled((view) => {
      async function must<K extends keyof PageReads>(name: K, ...args: PageReads[K][0]): Promise<PageReads[K][1]> {
        const got = await view.read(name, ...args);
        if (!got.ok || got.asked) throw new Error("no data");
        return got.data;
      }
      async function some<P extends FieldPath<GetDashboardResponse>>(options: ReadOptions<P>) {
        const got = await view.read("pr.dashboard", {}, options);
        return got.ok && !got.asked ? got.data : undefined;
      }
      return [must, some];
    });
  });
});
