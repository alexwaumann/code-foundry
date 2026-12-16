import { describe, expect, it } from "vitest";
import CF_ON_MD from "../../../../internal/skills/files/code-foundry-pages/reference/cf-on.md?raw";
import { pageOperations } from "@/api/pageOperations";
import { MOVED_FIELDS, movedFieldError, PAGE_SOURCES, removedCallError, VIEW_SOURCES } from "./removedFeeds";

describe("what a page is told of a call that was removed", () => {
  it.each([
    ["cf.on", "thread-list", 'cf.on was removed, so this part of the page gets no data. Use cf.watch("thread.list", …) instead of cf.on("thread-list").'],
    ["cf.on", "ember", 'cf.on was removed, so this part of the page gets no data. Use cf.watch("ember.board", …) and cf.watch("ember.status", …) instead of cf.on("ember").'],
    ["cf.on", "ui", 'cf.on was removed, so this part of the page gets no data. Nothing replaces cf.on("ui").'],
    ["cf.on", "toString", "cf.on was removed, so this part of the page gets no data. Use cf.watch for live data instead."],
    ["useEvent", "gitops", 'useEvent was removed, so this part of the page gets no data. Use useResource("git.operations", …) instead of useEvent("gitops").'],
  ] as const)("%s of %s", (call, source, message) => {
    expect(removedCallError(call, source)).toMatchObject({ code: "removed", message });
  });

  it("names only resources that a page can watch", () => {
    for (const name of [...Object.values(PAGE_SOURCES), ...Object.values(VIEW_SOURCES)].flat()) {
      expect(pageOperations.get(name), name).toMatchObject({ kind: "read", watch: true });
    }
  });

  it("names what the skill's table has for the source", () => {
    for (const [source, names] of Object.entries(PAGE_SOURCES)) {
      const row = CF_ON_MD.split("\n").find((line) => line.startsWith(`| \`${source}\` |`));
      expect(row, source).toBeDefined();
      for (const name of names) expect(row).toContain(`\`${name}\``);
    }
  });
});

it("says where what a page looks for in a result is now, and nothing of a word that the page made up", () => {
  expect(movedFieldError("pr.detail", "detail.pullRequest")).toMatchObject({
    call: "pr.detail", code: "removed", message: "pr.detail has no detail.pullRequest any more, which this page reads. Use detail.summary and detail.commit instead.",
  });
  for (const [name, field] of [["pr.detail", "detail.nope"], ["pr.detail", "toString"], ["toString", "name"]] as const) expect(movedFieldError(name, field)).toBeNull();
  // Below the first of these there is nothing left to come across.
  expect(MOVED_FIELDS["pr.detail"]).toEqual(["detail.pullRequest", "detail.checks", "detail.checksTruncated", "detail.commits", "detail.commitCount"]);
});
