import { expect, it } from "bun:test";
import type { Dashboard, PullRequest } from "@cf/view";
import { chartMonths, queueItems, summaries, updated } from "../src/dashboard";
import { filtered, queues } from "../src/model";

function pr(number: number, repo = "org/atlas", author = "me") {
  return {
    number, repo, author: { login: author }, title: "Fix " + number, state: "open", status: "ready", needs: [],
    review: { decision: "approved", requested: { items: [], more: false }, latest: { items: [], more: false } },
    head: { branch: "b" + number }, base: { branch: "main" },
    mergeStatus: "clean", updatedAt: new Date(2026, 1, number).toISOString(),
  } as unknown as PullRequest;
}
const list = (items: PullRequest[], total = items.length) => ({ items, more: total > items.length, total });
function fixture() {
  return {
    authenticated: true, disabled: false,
    account: { login: "me" }, trackedRepos: ["ORG/Atlas", "org/other"],
    authored: list([pr(1)]), reviewRequested: list([{ ...pr(2), needs: [{ kind: "review", reason: "requested" }] }]), reviewed: list([pr(3)]),
    recentlyMerged: list([pr(17), pr(18), pr(19, "elsewhere/lib")]),
    projectMerged: { ...list([pr(17), pr(20, "org/atlas", "someone")], 9), searchUrl: "merged" },
    projectOpen: { ...list([
      pr(1), pr(2), pr(3), pr(4, "ORG/Atlas"), pr(5, "org/other"), pr(6),
    ], 14), searchUrl: "open" },
    fetchedAt: "2026-12-06T02:18:00Z", projectsFetchedAt: "2026-12-06T01:11:00Z",
  } as Dashboard;
}

it("accounts for the capped searches and only subtracts tracked, hidden personal merges", () => {
  const d = fixture();
  const rows = queues(d);
  const s = summaries(d, rows, false);
  expect(s.merged).toEqual({ count: 10, subtitle: "3 involving you · 7 more", capped: true, search: "merged" });
  expect(s.projects.count).toBe(11);
  expect(s.projects.capped).toBe(true);
  expect(rows.projects[0]?.status.label).toBe("Approved");
  const page = queueItems(rows, s, "all", false);
  expect(page.links).toEqual([
    "needs-org/atlas#2", "reviewed-org/atlas#3", "authored-org/atlas#1",
    "projects-org/atlas#6", "projects-org/atlas#4", "projects-org/other#5", "projects-cap",
    "merged-org/atlas#17", "merged-org/atlas#18", "merged-org/atlas#20", "merged-elsewhere/lib#19", "merged-cap",
  ]);
  expect(page.entries.get("projects:org/atlas")).toEqual({ kind: "repo", repo: "org/atlas", count: 2 });
});

it("counts all of the viewer's merges when GitHub returned only the first of them", () => {
  const d = fixture();
  d.recentlyMerged = list(d.recentlyMerged.items, 163);
  d.projectMerged = { ...list([pr(17), pr(20, "org/atlas", "someone"), pr(21)]), searchUrl: "merged" };
  const rows = queues(d);
  expect(rows.merged.filter(r => !r.involved).map(r => r.pr.number)).toEqual([20]); // #21 is the viewer's own
  const s = summaries(d, rows, false);
  // The search on GitHub has the projects' merges, which are all here.
  expect(s.merged).toEqual({ count: 164, subtitle: "163 involving you · 1 more", capped: true, search: undefined });
  expect(queueItems(rows, s, "merged", false).ids.at(-1)).toBe("merged-cap");
  expect(summaries(d, filtered(rows, "Fix 17", "", false), true).merged).toMatchObject({ count: 1, capped: true });
  // Both are cut: what neither returned may be the same ones, and is not counted twice.
  d.projectMerged = { ...d.projectMerged, total: 160, more: true };
  expect(summaries(d, queues(d), false).merged).toMatchObject({ count: 164, search: "merged" });
});

it("filters only loaded rows and excludes unmatched searches from keyboard navigation", () => {
  const d = fixture();
  const shown = filtered(queues(d), "Fix", "Org/Atlas", false);
  const s = summaries(d, shown, true);
  expect(s.merged.count).toBe(3);
  expect(s.projects.count).toBe(2);
  expect(queueItems(shown, s, "projects", true).links).toEqual(["projects-org/atlas#6", "projects-org/atlas#4"]);
  d.projectOpen = { ...list([], 8), searchUrl: "" };
  const rows = queues(d);
  const capped = queueItems(rows, summaries(d, rows, false), "projects", false);
  expect(capped.links).toEqual([]);
  expect(capped.ids).toEqual(["projects", "projects-cap"]);
});

it("keeps a personal PR in both relevant queues and labels the viewer's involvement", () => {
  const d = fixture();
  d.authored.items.push(pr(3));
  const rows = queues(d);
  expect(rows.authored.map(r => r.pr.number)).toEqual([3, 1]);
  expect(rows.reviewed.map(r => r.pr.number)).toEqual([3]);
  expect(rows.merged.map(r => !!r.involved)).toEqual([true, true, true, false]);
});

it("shows the older timestamp and marks only the actual current month as partial", () => {
  const d = fixture();
  expect(updated(d)).toBe(d.projectsFetchedAt);
  delete d.projectsFetchedAt;
  expect(updated(d)).toBe(d.fetchedAt);
  d.stats = { months: ["", "2026-12", "2026-11", "2026-10", "2026-09", "2026-08", "2026-07", "2026-06"]
    .map((month, commits) => ({ month, commits, merged: 0 })) };
  const months = chartMonths(d, new Date(2026, 11, 1).getTime());
  expect(months).toHaveLength(6);
  expect(months[0]?.month).toBe("2026-07");
  expect(months.at(-1)?.partial).toBe(true);
  expect(chartMonths(d, new Date(2027, 0, 1).getTime()).some(m => m.partial)).toBe(false);
});
