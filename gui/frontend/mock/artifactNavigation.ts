import { create } from "@bufbuild/protobuf";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { GetDashboardResponseSchema, PullRequestDetailSchema } from "../src/gen/codefoundry/v1/gh_pb";
import type { HastNode } from "../src/lib/inlineHtml";
import { fileTabOf } from "./artifactApps";
import { diffTabOf } from "./diffShow";
import { isCommitSha, prDetailCall } from "./ghRules";
import { pageReadFailed } from "./pageReadFailed";
import type { World } from "./world";

/** Where a navigation leads (internal/store/plugin navigate.go): what the page gets of a tab
 * that has opened, or what the window does, after its question if it has one. */
export interface Destination {
  data?: { existing: boolean; focused: boolean };
  question?: { title: string; message: string; label: string; tone: string }
    | { thread: { repo: string; number: number; operation: string; task: string } };
  handover?: { case: "openUrl" | "copy"; value: string };
}

/** The arguments of an action or a navigation, which are plain values. */
export type Args = Record<string, string | number | boolean | undefined>;

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkRehype);

function contains(body: string, link: string) {
  function visit(node: HastNode): boolean {
    const href = node.properties?.href;
    if (node.tagName === "a" && typeof href === "string" && href && !href.startsWith("#")) {
      try { return new URL(href, "https://github.com/").href === link; } catch { return false; }
    }
    return !!node.children?.some(visit);
  }
  return body && visit(markdown.runSync(markdown.parse(body)));
}

const openUrl = (value: string): Destination => ({ handover: { case: "openUrl", value } });
const copy = (value: string): Destination => ({ handover: { case: "copy", value } });

// The mock has no plugin's page: a trusted file's tab has no thread.
function openTab(world: World, kind: string, title: string, params: Record<string, string>, into: { merge?: boolean } = {}): Destination {
  const { result } = world.layout.apply({ op: "open_surface", tab: { id: "", kind, title, params }, focus: true, user: false, ...into }, "", {}, false);
  return { data: { existing: !!result.existing, focused: true } };
}

const target = ({ repo, number }: Args) => ({ slug: String(repo), number: String(number) });
const address = (a: Args) => `https://github.com/${String(a.repo)}/pull/${String(a.number)}`;

function currentDetail(world: World, a: Args) {
  const d = create(PullRequestDetailSchema, prDetailCall(() => world.gh.prDetails.get(String(a.repo), Number(a.number), false)));
  const { pullRequest } = d;
  if (pullRequest?.repoSlug !== a.repo || pullRequest?.number !== a.number) throw pageReadFailed("pull request unavailable", "unavailable");
  return { ...d, headSha: pullRequest?.headSha ?? "", headRef: pullRequest?.headRef ?? "" };
}

function searchOf(world: World, { kind }: Args): Destination {
  const d = create(GetDashboardResponseSchema, world.gh.getDashboard());
  const url = (kind === "merged" ? d.projectMerged : d.projectOpen)?.searchUrl;
  if (d.dashboardsDisabled || !url?.startsWith("https://github.com/search?")) throw pageReadFailed("project search unavailable", "unavailable");
  return openUrl(url);
}

function branchOf(world: World, a: Args): Destination {
  const { headSha, headRef } = currentDetail(world, a);
  if (headSha.toLowerCase() !== String(a.headSha).toLowerCase() || !headRef || /\p{Cc}/u.test(headRef)) {
    throw pageReadFailed("branch unavailable or head changed, refresh the pull request", "changed");
  }
  return copy(headRef);
}

function linkOf(world: World, a: Args): Destination {
  const d = currentDetail(world, a), url = String(a.url);
  const matches = (c: { url: string; body: string }) => c.url === url || contains(c.body, url);
  const commit = (c: { sha: string }) => isCommitSha(c.sha) && url === `https://github.com/${String(a.repo)}/commit/${c.sha}`;
  if (!d.checks.some(c => c.url === url) && !d.commits.some(commit) && !contains(d.body, url) &&
      !d.comments.some(matches) && !d.reviewThreads.some(t => t.comments.some(matches))) {
    throw pageReadFailed("link unavailable, refresh the pull request", "not-found");
  }
  const to = new URL(url);
  return {
    ...openUrl(to.href),
    ...(to.origin !== "https://github.com" && {
      question: { title: `Open ${to.host} in your browser?`, message: to.href, label: "Open link", tone: "neutral" },
    }),
  };
}

const toThread = (operation: string) => (_world: World, a: Args): Destination =>
  ({ question: { thread: { repo: String(a.repo), number: Number(a.number), operation, task: String(a.kind ?? "") } } });

// file.open declares no result: the page hears that the file has opened, and no more.
function openFile(world: World, a: Args): Destination {
  const { title, params } = fileTabOf(world, a);
  openTab(world, "file", title, params);
  return {};
}

function showDiff(world: World, a: Args): Destination {
  const { title, params } = diffTabOf(world, a as never);
  return openTab(world, "diff", title, params, { merge: true });
}

/** What answers each navigation (internal/pageop file_open.go, diff_show.go, pr_navigation.go, pr_link.go). */
export const navigations: Readonly<Record<string, (world: World, args: Args) => Destination>> = {
  "file.open": openFile,
  "diff.show": showDiff,
  "pr.show": (world, a) => openTab(world, "pullrequest", "#" + String(a.number), target(a)),
  "pr.diff.show": (world, a) => openTab(world, "prdiff", "Diff #" + String(a.number), { ...target(a), ...(a.path ? { path: String(a.path), seq: String(Date.now()) } : {}) }),
  "pr.search.open": searchOf,
  "pr.github.open": (_, a) => openUrl(address(a)),
  "pr.link.copy": (_, a) => copy(address(a)),
  "pr.link.open": linkOf,
  "pr.branch.copy": branchOf,
  "pr.thread.link": toThread("link"),
  "pr.thread.ask": toThread("ask"),
  "pr.thread.explain": toThread("explain"),
  "pr.thread.fix": toThread("fix"),
  "pr.thread.task": toThread("task"),
};
