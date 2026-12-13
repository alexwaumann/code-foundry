import { create } from "@bufbuild/protobuf";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { GetDashboardResponseSchema, PullRequestDetailSchema } from "../src/gen/codefoundry/v1/gh_pb";
import type { HastNode } from "../src/lib/inlineHtml";
import { isCommitSha } from "./ghRules";
import type { World } from "./world";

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

// The mock has no installed plugin for the document. Resolve destinations
// against its own current layout and GitHub fixtures.
export function navigateArtifact(world: World, caller: string, command: string, args: Record<string, string>): string {
  const unavailable = () => new Error("pull request destination unavailable");
  const { kind, path, url, headSha } = args;
  if (command === "pr.search.open") {
    if (kind !== "open" && kind !== "merged") throw unavailable();
    const dashboard = create(GetDashboardResponseSchema, world.gh.getDashboard());
    const search = (kind === "open" ? dashboard.projectOpen : dashboard.projectMerged)?.searchUrl;
    if (dashboard.dashboardsDisabled || !search?.startsWith("https://github.com/search?")) throw unavailable();
    return JSON.stringify(search);
  }
  const repo = args.repo, number = Number(args.number);
  if (!number || !repo) throw unavailable();
  if (command === "pr.show" || command === "pr.diff.show") {
    const diff = command === "pr.diff.show";
    if (path && (Buffer.byteLength(path) > 4096 || /[\r\n\0]/.test(path) || path.split("/").some(v => !v || v === "." || v === ".."))) throw unavailable();
    const tab = {
      id: "", kind: diff ? "prdiff" : "pullrequest", title: (diff ? "Diff #" : "#") + String(number),
      params: { slug: repo, number: String(number), ...(path ? { path } : {}) },
    };
    const { result } = world.layout.apply({ op: "open_surface", tab, focus: true, user: false }, "", {}, false);
    return JSON.stringify({ existing: !!result.existing, focused: true });
  }
  if (command.startsWith("pr.thread.")) {
    if (command === "pr.thread.task" && !["checks", "review", "conversations", "conflicts", "behind", "review-request"].includes(kind ?? "")) throw unavailable();
    return JSON.stringify({ repo, number, caller, kind });
  }
  if (command === "pr.github.open" || command === "pr.link.copy") return JSON.stringify("https://github.com/" + repo + "/pull/" + String(number));
  const d = create(PullRequestDetailSchema, world.gh.prDetails.get(repo, number, false));
  const pr = d.pullRequest;
  if (pr?.repoSlug !== repo || pr.number !== number) throw unavailable();
  if (command === "pr.branch.copy") {
    if (!headSha || !isCommitSha(headSha) || pr.headSha.toLowerCase() !== headSha.toLowerCase() || !pr.headRef || /\p{Cc}/u.test(pr.headRef)) throw unavailable();
    return JSON.stringify(pr.headRef);
  }
  if (command !== "pr.link.open" || !url || /[\\\p{Cc}]/u.test(url)) throw unavailable();
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw unavailable();
  const matches = (c: { url: string; body: string }) => c.url === url || contains(c.body, url);
  if (d.checks.some(c => c.url === url) || d.commits.some(c => isCommitSha(c.sha) && url === "https://github.com/" + repo + "/commit/" + c.sha) ||
      contains(d.body, url) || d.comments.some(matches) || d.reviewThreads.some(t => t.comments.some(matches))) return JSON.stringify({ url, caller });
  throw unavailable();
}
