// @vitest-environment node
import { describe, expect, expectTypeOf, it } from "vitest";
import type { Dashboard as DashboardResult, PullRequest, PullRequestDetail } from "./operations";
import type { FieldPath, Selected } from "./select";
import type { PageReads, PageResources, PageResult, ReadOptions, useResource, ViewClient } from "./view";

describe("the types of select", () => {
  type Dashboard = FieldPath<DashboardResult>;

  it("names the fields of a result, through objects that may be missing and through lists", () => {
    expectTypeOf<"fetchedAt" | "account" | "account.login" | "authored" | "authored.items.number" | "authored.items.checks.state" | "projectOpen.items">().toExtend<Dashboard>();
    expectTypeOf<FieldPath<{ rows?: { id: string }[]; n: number | null; at: { by: string } | null }>>().toEqualTypeOf<"rows" | "rows.id" | "n" | "at" | "at.by">();
  });

  it("has no other path", () => {
    expectTypeOf<"nope">().not.toExtend<Dashboard>();
    expectTypeOf<"authored.items.0">().not.toExtend<Dashboard>();
    expectTypeOf<"authored.items.length">().not.toExtend<Dashboard>();
    expectTypeOf<"fetchedAt.length">().not.toExtend<Dashboard>();
    expectTypeOf<"authored.">().not.toExtend<Dashboard>();
    expectTypeOf<"">().not.toExtend<Dashboard>();
  });

  it("leaves only what is selected, in the shape of the result", () => {
    expectTypeOf<Selected<DashboardResult, "authored.items.number" | "authored.items.checks.state" | "account.login">>().toEqualTypeOf<{
      account?: { login: string };
      authored: { items: { number: number; checks?: Pick<NonNullable<PullRequest["checks"]>, "state"> }[] };
    }>();
    expectTypeOf<Selected<{ at: { by: string; on: string } | null }, "at.by">>().toEqualTypeOf<{ at: { by: string } | null }>();
  });

  it("takes an object or a list whole where its own name is selected, also beside a path below it", () => {
    expectTypeOf<Selected<DashboardResult, "authored.items" | "authored.items.number">>().toEqualTypeOf<{ authored: { items: PullRequest[] } }>();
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
      type Title = PageResult<{ pullRequest: { title: string } }>;
      const target = { repo: "a/b", number: 1 };
      expectTypeOf(view.read("pr.detail", target, { select: ["pullRequest.title"] })).resolves.toEqualTypeOf<Title>();
      expectTypeOf(view.read("pr.detail", target, { signal, select: ["pullRequest.title"] })).resolves.toEqualTypeOf<Title>();
      for (const whole of [view.read("pr.detail", target), view.read("pr.detail", target, { signal })]) {
        expectTypeOf(whole).resolves.toEqualTypeOf<PageResult<PageReads["pr.detail"][1]>>();
      }
      // @ts-expect-error: the result has no such field
      void view.read("pr.detail", target, { select: ["pullRequest.titel"] });
      // @ts-expect-error: this is a field of another read
      void view.read("pr.viewer", {}, { select: ["pullRequest.title"] });
    });
  });

  it("checks the list of a watch, and of useResource", () => {
    compiled((view, use) => {
      type Rows = { authored: { items: { number: number }[] } };
      view.watch("pr.dashboard", {}, (result) => { expectTypeOf(result).toEqualTypeOf<PageResult<Rows>>(); }, { select: ["authored.items.number"] });
      view.watch("pr.dashboard", {}, (result) => { expectTypeOf(result).toEqualTypeOf<PageResult<DashboardResult>>(); });
      expectTypeOf(use("pr.dashboard", {}, { select: ["authored.items.number"] }).data).toEqualTypeOf<Rows | undefined>();
      expectTypeOf(use("pr.dashboard", {}).data).toEqualTypeOf<DashboardResult | undefined>();
      const fields = ["authored.items.number", "account.login"] as const;
      expectTypeOf(use("pr.dashboard", null, { select: fields }).data).toEqualTypeOf<{ account?: { login: string }; authored: { items: { number: number }[] } } | undefined>();
      // @ts-expect-error: the result has no such field
      view.watch("pr.dashboard", {}, () => {}, { select: ["authored.items.nope"] });
      // @ts-expect-error: the result has no such field
      use("pr.dashboard", {}, { select: ["authored.items.number", "nope"] });
      // @ts-expect-error: the fields are in the options
      use("pr.dashboard", {}, ["authored.items.number"]);
    });
  });

  it("lets a page wrap a read of any name", () => {
    compiled((view) => {
      async function must<K extends keyof PageReads>(name: K, ...args: PageReads[K][0]): Promise<PageReads[K][1]> {
        const got = await view.read(name, ...args);
        if (!got.ok) throw new Error("no data");
        return got.data;
      }
      async function some<P extends FieldPath<DashboardResult>>(options: ReadOptions<P>) {
        const got = await view.read("pr.dashboard", {}, options);
        return got.ok ? got.data : undefined;
      }
      return [must, some];
    });
  });
});
