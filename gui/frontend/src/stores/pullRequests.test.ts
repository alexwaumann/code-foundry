// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import type { PullRequestView } from "@/api/gh";
import { pullRequestView } from "@/test/pullRequests";
import { pullRequestAt, pullRequestKey, pullRequestsRestarted, sweepPullRequests, takePullRequests, usePullRequestsStore } from "./pullRequests";

const at = (key: string) => pullRequestAt(usePullRequestsStore.getState(), key);
const pr = (revision: number, o: Partial<PullRequestView> = {}) => pullRequestView({ repoSlug: "acme/app", number: 1, nodeId: "PR_1", title: `at ${String(revision)}`, revision, ...o });
const hold = (...held: string[]) => {
  sweepPullRequests({ held, projects: [], asked: [] });
};

beforeEach(() => {
  hold();
});

describe("which of two answers is newer", () => {
  it.each<[string, PullRequestView[], string]>([
    ["a higher revision replaces", [pr(1), pr(2)], "at 2"],
    ["a lower one that lands later does not", [pr(2), pr(1)], "at 2"],
    ["nor when GitHub's own time says otherwise", [pr(2, { updatedAtMs: 1 }), pr(1, { updatedAtMs: 9 })], "at 2"],
    ["a whole one gives way to a later placeholder: the daemon says what there is", [pr(1), pr(2, { title: "", partial: true })], ""],
    ["without revisions, the last to arrive", [pr(0, { title: "a" }), pr(0, { title: "b" })], "b"],
    ["one with a revision is not taken back by one without", [pr(3), pr(0)], "at 3"],
  ])("%s", (_name, answers, title) => {
    for (const a of answers) takePullRequests([a]);
    expect(at("acme/app#1")?.title).toBe(title);
  });

  it.each([1, 0])("the same one again (revision %i) is the same object, and nobody hears of it", (revision) => {
    takePullRequests([pr(revision)]);
    const before = usePullRequestsStore.getState();
    takePullRequests([pr(revision)]);
    expect(usePullRequestsStore.getState()).toBe(before);
  });

  it("after a restart the first answer about each is taken whatever its revision, then the rule holds again", () => {
    takePullRequests([pr(500), pr(500, { number: 2, nodeId: "PR_2" })]);
    pullRequestsRestarted();
    expect(at("acme/app#1")?.title).toBe("at 500"); // until then what is known stays on screen
    takePullRequests([pr(20)]);
    expect(at("acme/app#1")?.title).toBe("at 20");
    takePullRequests([pr(19)]);
    expect(at("acme/app#1")?.title).toBe("at 20");
    takePullRequests([pr(21, { number: 2, nodeId: "PR_2" })]);
    expect(at("acme/app#2")?.title).toBe("at 21");
  });
});

describe("names", () => {
  it("the slug's case does not matter", () => {
    expect(takePullRequests([pr(1, { repoSlug: "Acme/App" }), pr(2)])).toEqual(["acme/app#1", "acme/app#1"]);
    expect(at(pullRequestKey("ACME/app", 1))?.title).toBe("at 2");
  });

  it("a renamed repository: one copy, found by both names, also when it was asked for by the old one", () => {
    takePullRequests([pr(1)]);
    expect(takePullRequests([pr(2, { repoSlug: "acme/new" })])).toEqual(["acme/new#1"]);
    expect(Object.keys(usePullRequestsStore.getState().byKey)).toEqual(["acme/new#1"]);
    expect(at("acme/app#1")).toBe(at("acme/new#1"));
    // A late answer from before the rename names the old one.
    expect(takePullRequests([pr(1)])).toEqual(["acme/new#1"]);
    expect(at("acme/app#1")?.title).toBe("at 2");
    takePullRequests([pr(3, { repoSlug: "acme/new" })], "older/app#1");
    expect(at("older/app#1")?.title).toBe("at 3");
  });

  it("another repository takes a name: each pull request keeps its own copy", () => {
    takePullRequests([pr(1)]);
    takePullRequests([pr(2, { repoSlug: "acme/new" })]);
    takePullRequests([pr(3, { nodeId: "PR_X", title: "someone else's" })]);
    expect(at("acme/app#1")?.title).toBe("someone else's");
    expect(at("acme/new#1")?.title).toBe("at 2");
  });

  it("another takes the name of one whose rename was not heard of: the newer answer has it", () => {
    takePullRequests([pr(5)]);
    takePullRequests([pr(4, { nodeId: "PR_X" })]);
    expect(at("acme/app#1")?.nodeId).toBe("PR_1");
    takePullRequests([pr(6, { nodeId: "PR_X" })]);
    expect(at("acme/app#1")?.nodeId).toBe("PR_X");
  });
});

describe("what stays", () => {
  it("only what a holder names, by any of its names, and no name of what went", () => {
    takePullRequests([pr(1), pr(1, { number: 2, nodeId: "PR_2" })]);
    takePullRequests([pr(2, { repoSlug: "acme/new" })]);
    hold("acme/app#1");
    expect(usePullRequestsStore.getState()).toMatchObject({ names: { "acme/app#1": "acme/new#1" } });
    expect(Object.keys(usePullRequestsStore.getState().byKey)).toEqual(["acme/new#1"]);
    hold();
    expect(usePullRequestsStore.getState()).toEqual({ byKey: {}, names: {}, projectOnly: {} });
  });

  it("a thousand polls of changing lists leave the last list's copies", () => {
    for (let i = 0; i < 1000; i++) {
      hold(...takePullRequests([pr(i + 1, { number: i + 1, nodeId: `PR_${String(i)}` }), pr(i + 1, { number: i + 2, nodeId: `PR_${String(i + 1)}` })]));
    }
    expect(Object.keys(usePullRequestsStore.getState().byKey)).toEqual(["acme/app#1000", "acme/app#1001"]);
  });

  it("a detail being read keeps a copy as it was: one of the viewer's lists', or only a project-wide one's", () => {
    const keys = takePullRequests([pr(1), pr(1, { number: 2, nodeId: "PR_2" })]);
    sweepPullRequests({ held: ["acme/app#1"], projects: ["acme/app#2"], asked: keys });
    sweepPullRequests({ held: [], projects: [], asked: keys });
    expect(usePullRequestsStore.getState()).toMatchObject({ projectOnly: { "acme/app#2": true } });
    expect(Object.keys(usePullRequestsStore.getState().projectOnly)).toEqual(["acme/app#2"]);
    expect(at("acme/app#1")).not.toBeNull();
  });
});
