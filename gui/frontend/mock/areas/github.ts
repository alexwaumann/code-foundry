/**
 * GitHub: the dashboard, pull request details, reviews, merges and linked pull requests.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). A command is an entry of `commands`; one named like an entry of
 * World.registry replaces it. A service's RPCs are an export named after the service, which
 * replace the server's own methods of that name.
 *
 * The pull request detail panel's commands (internal/command commands_pr*.go) run over
 * mock/prDetail.ts's fixtures; pr.get and pr.list (commands_pr_get.go, commands_pr_list.go)
 * print the reads of their names; thread.pr.link (commands_thread_prlink.go) runs over
 * World.linkPullRequestByHand and World.unlinkPullRequestByHand. pr.task (mock/prTask.ts,
 * mock/prThreads.ts) stays in World's registry: it starts threads.
 */
import {
  type GhService,
  PullRequestMergeMethod,
  ReviewerKind,
} from "../../src/gen/codefoundry/v1/gh_pb";
import { LinkedPullRequestSchema } from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { publicJson } from "../publicValue";
import { threadRecord } from "../publicRecords";
import { WorktreeDetailSchema } from "../../src/gen/codefoundry/v1/project_pb";
import { GetBranchesPullRequestsResponseSchema } from "../../src/gen/codefoundry/v1/gh_pb";
import { create, toJsonString } from "@bufbuild/protobuf";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { appDialog } from "../appDialogs";
import { verb } from "../command";
import { CommandError } from "../errors";
import { isCommitSha, prDetailCall } from "../ghRules";
import type { InvokeOut } from "../gitops";
import { afterClick, callerThread, givenArg } from "../invoke";
import { methodNames, methodWords, reviewVerdicts } from "../prDetail";
import { prGet, prList } from "../prGet";
import { linkedPullRequestMsg } from "../world";
import type { AreaCommands, AreaService } from "./area";
import { othersAsked } from "../othersAsked";

type Args = Record<string, string>;

/** checkPullRequestArgs (commands_pr.go): a positive number, then a repo. */
function checkPullRequestArgs(a: Args): [string, number] {
  const n = Number(a.number ?? "0");
  if (!(n > 0)) throw new CommandError("invalid", "number must be a positive pull request number");
  if ((a.repo ?? "").trim() === "") throw new CommandError("invalid", "repo is required");
  return [a.repo ?? "", n];
}

function argsOk(a: Args): boolean {
  try {
    checkPullRequestArgs(a);
    return true;
  } catch {
    return false;
  }
}

/** checkHeadSHA (commands_pr_state.go): why --head is refused, "" when it is not. A page has to give one. */
function headRefused(ctx: UiContext | undefined, a: Args): string {
  const sha = a.head ?? "";
  if (!sha && ctx?.origin === CallOrigin.PAGE) return "a page has to say which commit the user saw: head is the commit.sha of pr.get, whose checks the page shows";
  return sha && !isCommitSha(sha) ? "head must be a full commit SHA" : "";
}

function checkHeadSha(ctx: UiContext | undefined, a: Args): void {
  const why = headRefused(ctx, a);
  if (why) throw new CommandError("invalid", why);
}

/** A result with protojson of msg, as Result{JSON: proto.Message} encodes. */
function out(message: string, json: unknown): Promise<InvokeOut> {
  return Promise.resolve({ message, resultJson: JSON.stringify(json) });
}

/** autoMergeConfirm (commands_pr_merge.go): pr.auto-merge's question, and pr.merge's with auto. */
function autoMergeConfirm(a: Args): string {
  const words = methodWords[a.method ?? ""];
  if (!words || !argsOk(a)) return "";
  return `Turn on auto-merge for #${a.number ?? ""} in ${a.repo ?? ""}? GitHub merges it with ${words} once its required checks and reviews pass.`;
}

/** linkInFrontTitle (commands_thread_prlink.go): thread.pr.link's row for the pull request in front, "" for none. */
function linkInFrontTitle(ctx: UiContext | undefined): string {
  const m = /^\s*([^\s#]+\/[^\s#]+)#(\d+)\s*$/.exec(ctx?.activePullRequest ?? "");
  return m ? `Link #${String(Number(m[2]))} to a Thread` : "";
}

/** inFrontTitle (commands_pr_merge.go): "Merge #142 “title”" for the pull request in front; "" for none. */
function inFrontTitle(ctx: UiContext | undefined, verbWord: string, titleOf: (slug: string, n: number) => string): string {
  const m = /^\s*([^\s#]+\/[^\s#]+)#(\d+)\s*$/.exec(ctx?.activePullRequest ?? "");
  if (!m) return "";
  const n = Number(m[2]);
  let title = `${verbWord} #${String(n)}`;
  const t = titleOf(m[1] ?? "", n);
  if (t !== "") {
    const r = Array.from(t);
    title += ` “${r.length <= 60 ? t : `${r.slice(0, 59).join("").trim()}…`}”`;
  }
  return title;
}

/**
 * prDialogParams (commands_pr_dialogs.go): what pr.merge, pr.review or pr.comment with ask gives
 * its dialog: the pull request, and the fields of its own the call fills in ("head": the head the
 * caller was shown).
 */
function prDialogParams(ctx: UiContext | undefined, a: Args, fields: readonly string[]): Record<string, string> {
  const [repo, n] = checkPullRequestArgs(a);
  if (a.head && !isCommitSha(a.head)) throw new CommandError("invalid", "head must be a full commit SHA");
  const params: Record<string, string> = { repo, number: String(n) };
  for (const name of fields) {
    if (!givenArg(ctx, name)) continue;
    params[name] = name === "delete-branch" ? String(a[name] === "true") : (a[name] ?? "");
  }
  return params;
}

/** prMergeDialog, prReviewDialog and prCommentDialog: the app's merge, review and comment dialogs, which end with the window's run. */
appDialog("pr.merge", { view: "pr.merge", name: "the merge dialog", shows: "pr.get", params: (_w, c, a) => prDialogParams(c, a, ["head", "method", "delete-branch"]) });
appDialog("pr.review", { view: "pr.review", name: "the review dialog", shows: "pr.get", params: (_w, c, a) => prDialogParams(c, a, ["head", "verdict", "body"]) });
appDialog("pr.comment", { view: "pr.comment", name: "the comment dialog", shows: "pr.get", params: (_w, c, a) => prDialogParams(c, a, ["body"]) });

/** andList (asks.go): "a", "a and b", "a, b and c". */
const andList = (parts: readonly string[]): string => (parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`);

/**
 * prRequestReviewDialog (commands_pr_dialogs.go): the Request a Review dialog, where the user picks
 * several and the dialog asks each with a run of its own; it answers with whom it asked.
 */
appDialog("pr.request-review", {
  view: "pr.request-review",
  name: "the Request a Review dialog",
  shows: "pr.get",
  params: (_w, c, a) => {
    if (givenArg(c, "requested") && a.requested === "false") throw new CommandError("invalid", 'argument "requested": the Request a Review dialog requests reviews: withdraw one without ask');
    return prDialogParams(c, a, ["login", "kind"]);
  },
  resolve: (_w, value, params) => {
    const logins = value.split(",").map((l) => l.trim()).filter((l) => l !== "");
    if (logins.length === 0) throw new CommandError("invalid", 'argument "value": the Request a Review dialog answers with the logins it asked, comma-separated');
    return Promise.resolve({ message: `the user requested reviews from ${andList(logins)} on #${params.number ?? ""} in the Request a Review dialog`, resultJson: "" });
  },
});

const wait = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

export const commands: AreaCommands = (world) => {
  const d = world.gh.prDetails;
  return [
    // commands_worktree_detail.go: the store's cached detail (project/detail.go), only of a registered worktree in a project with git.
    verb("worktree.detail", {
      run: (_c, a) => {
        const detail = prDetailCall(() => world.gh.getWorktreeDetail(a.project ?? "", a.worktree ?? ""));
        return Promise.resolve({ message: "", resultJson: toJsonString(WorktreeDetailSchema, create(WorktreeDetailSchema, detail)) });
      },
    }),
    // commands_pr_branches.go: the branches' pull requests in the order asked (gh activity.go
    // BranchesPullRequests); one bad branch refuses the batch.
    verb("pr.branches", {
      run: (_c, a) => {
        let raw: unknown;
        try {
          raw = JSON.parse(a.branches ?? "");
        } catch {
          raw = undefined;
        }
        if (raw !== null && !Array.isArray(raw)) throw new CommandError("invalid", 'branches: want a JSON list of {"repo": "owner/name", "branch": "..."}');
        const list = ((raw ?? []) as { repo?: string; branch?: string }[]).map((b) => ({ repoSlug: b.repo ?? "", headRef: b.branch ?? "" }));
        const res = prDetailCall(() => world.gh.getBranchesPullRequests(list));
        return Promise.resolve({ message: "", resultJson: toJsonString(GetBranchesPullRequestsResponseSchema, create(GetBranchesPullRequestsResponseSchema, res)) });
      },
    }),
    // The window's own (commands_view_pr_pick.go): the palette's pick of a pull request to merge, review, comment on, ask a
    // review for or link to a thread.
    ...["pr.merge.pick", "pr.review.pick", "pr.comment.pick", "pr.request-review.pick", "thread.pr.link.pick"].map((name) =>
      verb(name, { run: (ctx) => world.emitTo({ intent: { case: "showView", value: { name } } }).cliResult(ctx) }),
    ),
    verb("pr.merge", {
      // pullRequestInFront and inFrontTitle (commands_pr_merge.go): the palette row merges the pull request in front.
      callWhen: (ctx) => (ctx?.activePullRequest ?? "") !== "",
      dynamicTitle: (ctx) => inFrontTitle(ctx, "Merge", (slug, n) => d.knownTitle(slug, n)),
      confirmIf: (ctx, a) => !headRefused(ctx, a),
      confirm: (_ctx, a) => {
        if (!argsOk(a)) return "";
        if (a.auto === "true") return autoMergeConfirm(a);
        return d.mergeConfirm(a.repo ?? "", Number(a.number), a.method ?? "", a["delete-branch"] === "true", a.head ?? "");
      },
      run: async (ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        checkHeadSha(ctx, a);
        const method = methodNames[a.method ?? ""];
        if (method === undefined) throw new CommandError("invalid", "method must be merge, squash, or rebase");
        const deleteBranch = a["delete-branch"] === "true";
        if (a.auto === "true") {
          if (deleteBranch) throw new CommandError("invalid", "auto-merge cannot delete the branch: the repository's own setting does");
          await wait(d.threadDelayMs);
          try {
            const r = prDetailCall(() => d.setAutoMerge(slug, n, true, method, a.head ?? ""));
            return await out(r.message, { merged: false, branchDeleted: false, autoMerge: true });
          } catch (err) {
            // ErrMergeableNow: GitHub will not wait for one it can merge, so it is merged at once.
            if (!(err instanceof Error) || !err.message.includes("clean status")) throw err;
          }
        } else {
          await wait(d.threadDelayMs);
        }
        const r = prDetailCall(() => d.merge(slug, n, method, deleteBranch, a.head ?? ""));
        const msg = r.message || `Merged #${String(n)}${r.sha ? ` (${r.sha.slice(0, 7)})` : ""}`;
        return out(msg, { merged: r.merged, branchDeleted: r.branchDeleted, autoMerge: false });
      },
    }),
    verb("pr.revert", {
      // It only opens a pull request: the user's own call is not asked.
      confirmIf: othersAsked(),
      run: async (ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        await wait(d.threadDelayMs);
        const r = prDetailCall(() => d.revert(slug, n));
        let message = `Opened #${String(r.number)} to revert #${String(n)}: ${r.url}`;
        // linkCallerPR: the new pull request is linked to the thread that ran it, which only the text says.
        const caller = callerThread(ctx);
        if (caller !== "" && r.url !== "") message += `\n${world.linkCallerPR(caller, r.url).line}`;
        return out(message, { number: r.number });
      },
    }),
    verb("pr.request-review", {
      // pullRequestInFront and inFrontTitle (commands_pr.go): the palette row asks for reviews on the pull request in front.
      callWhen: (ctx) => (ctx?.activePullRequest ?? "") !== "",
      dynamicTitle: (ctx) => inFrontTitle(ctx, "Request a Review on", (slug, n) => d.knownTitle(slug, n)),
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const login = (a.login ?? "").trim();
        if (login === "") throw new CommandError("invalid", "login is required");
        const requested = a.requested !== "false";
        const kind = a.kind === "team" ? ReviewerKind.TEAM : ReviewerKind.USER;
        prDetailCall(() => d.setReviewRequest(slug, n, login, kind, requested));
        return requested ? `Requested a review from ${login} on #${String(n)}` : `Withdrew the review request for ${login} on #${String(n)}`;
      },
    }),
    verb("pr.review", {
      // pullRequestInFront and inFrontTitle (commands_pr_review.go): the palette row reviews the pull request in front.
      callWhen: (ctx) => (ctx?.activePullRequest ?? "") !== "",
      dynamicTitle: (ctx) => inFrontTitle(ctx, "Review", (slug, n) => d.knownTitle(slug, n)),
      run: async (ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const v = reviewVerdicts[a.verdict ?? ""];
        if (!v) throw new CommandError("invalid", "verdict must be approve, request-changes, or comment");
        checkHeadSha(ctx, a);
        await wait(d.threadDelayMs);
        // Like the daemon's command: the body as typed; the write checks it.
        const r = prDetailCall(() => d.submitReview(slug, n, v.event, a.body ?? "", a.head ?? "", d.failNext.delete("pr.review")));
        return out(v.done.replace("%d", String(n)) + (r.commitSha ? ` at ${r.commitSha.slice(0, 7)}` : ""), { commitSha: r.commitSha });
      },
    }),
    verb("pr.comment", {
      // pullRequestInFront and inFrontTitle (commands_pr_review.go): the palette row comments on the pull request in front.
      callWhen: (ctx) => (ctx?.activePullRequest ?? "") !== "",
      dynamicTitle: (ctx) => inFrontTitle(ctx, "Comment on", (slug, n) => d.knownTitle(slug, n)),
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        prDetailCall(() => d.postComment(slug, n, a.body ?? ""));
        return `Commented on #${String(n)}`;
      },
    }),
    // --draft=false marks it ready for review. Neither asks: each undoes the other.
    verb("pr.draft", {
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        return prDetailCall(() => d.setDraft(slug, n, a.draft !== "false")).message;
      },
    }),
    // --closed=false opens it again, without a question, as GitHub's button does: only closing asks.
    verb("pr.close", {
      confirmIf: othersAsked((_ctx, a) => a.closed !== "false" && argsOk(a)),
      confirm: (_ctx, a) => (argsOk(a) ? d.closeConfirm(a.repo ?? "", Number(a.number)) : ""),
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        return prDetailCall(() => d.setClosed(slug, n, a.closed !== "false")).message;
      },
    }),
    verb("pr.checkbox", {
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const index = Number(a.index ?? "0");
        if (index < 0 || index > 2 ** 31 - 1) throw new CommandError("invalid", "index must be 0 or more");
        return prDetailCall(() => d.setCheckbox(slug, n, index, a.text ?? "", a.checked === "true")).message;
      },
    }),
    verb("pr.auto-merge", {
      // Only a request it would send asks: on with a method, valid args and head.
      confirmIf: othersAsked((ctx, a) => methodNames[a.method ?? ""] !== undefined && a.on !== "false" && argsOk(a) && !headRefused(ctx, a)),
      confirm: (_ctx, a) => autoMergeConfirm(a),
      run: (ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const off = a.on === "false";
        const m = a.method ?? "";
        let enabled = false;
        let method = PullRequestMergeMethod.UNSPECIFIED;
        let head = "";
        if (off && (m !== "" || (a.head ?? "").trim() !== "")) throw new CommandError("invalid", "--on=false takes no --method or --head");
        if (!off) {
          if (m === "") throw new CommandError("invalid", "method is required to turn auto-merge on (merge, squash, or rebase), or --on=false to turn it off");
          const mm = methodNames[m];
          if (mm === undefined) throw new CommandError("invalid", "method must be merge, squash, or rebase");
          checkHeadSha(ctx, a);
          [enabled, method, head] = [true, mm, a.head ?? ""];
        }
        return prDetailCall(() => d.setAutoMerge(slug, n, enabled, method, head)).message;
      },
    }),
    verb("pr.get", { run: (ctx, a) => prGet(world, a, ctx) }),
    verb("pr.list", { run: (_ctx, a) => prList(world, a) }),
    verb("thread.pr.link", {
      // pullRequestInFront and linkInFrontTitle (commands_thread_prlink.go): the palette row links the pull request in front.
      callWhen: (ctx) => (ctx?.activePullRequest ?? "") !== "",
      dynamicTitle: linkInFrontTitle,
      run: (ctx, a) => {
        pageNamesThread(ctx, a, "thread.pr.link");
        const id = a.thread ?? "";
        if (!id) throw new CommandError("invalid", `argument "thread": name the thread to link it to`);
        const [repo, n] = checkPullRequestArgs(a);
        const ref = `${repo.trim()}#${String(n)}`;
        if (a.linked === "false") {
          const r = world.unlinkPullRequestByHand(id, ref);
          const s = world.thread(id);
          const label = s.name ? `${s.name} (${s.id})` : s.id;
          const pr = `${r.slug}#${String(r.number)}`;
          const msg = r.removed ? `took ${pr} off thread ${label}; it stays off` : `thread ${label} had no ${pr} linked; it stays off`;
          // UnlinkPullRequest's link: no time, as the daemon has none to give.
          return out(msg, { thread: threadRecord(world.threadMsg(s)), linked: false, removed: r.removed, pullRequest: { repo: r.slug, number: r.number, url: r.url } });
        }
        const r = world.linkPullRequestByHand(id, ref);
        const s = world.thread(id);
        const label = s.name ? `${s.name} (${s.id})` : s.id;
        const pr = `${r.link.slug}#${String(r.link.number)}`;
        const msg = r.linked ? `linked ${pr} to thread ${label}` : `thread ${label} already has ${pr} linked`;
        // PullRequestLinked: the thread as a row of thread.list, and the link as its record has it.
        const { slug, ...link } = publicJson(LinkedPullRequestSchema, linkedPullRequestMsg(r.link));
        return out(msg, { thread: threadRecord(world.threadMsg(s)), linked: r.linked, pullRequest: { ...link, repo: slug } });
      },
    }),
  ];
};

/**
 * pageNamesThread (commands_thread_prlink.go): a page's call without ask names the thread that the
 * user picked in it, by its whole id, after a click. The thread of the page's context is no pick.
 */
export function pageNamesThread(ctx: UiContext | undefined, a: Record<string, string>, name: string): void {
  if (ctx?.origin !== CallOrigin.PAGE && ctx?.origin !== CallOrigin.PLUGIN) return;
  if (!afterClick(ctx)) throw new CommandError("unavailable", `${name} from a page takes the user's click: a plugin's backend does not call it`, true, { why: "gesture" });
  if (!givenArg(ctx, "thread")) throw new CommandError("invalid", `argument "thread": from a page, pass { ask: true } for the app's thread pick, or the thread that the user picked in the page`);
  const id = a.thread ?? "";
  if (id.length < 3 || !/^s-[^,\s]+$/.test(id)) throw new CommandError("invalid", `argument "thread": expected a thread's whole id`);
}

/** thread.pr.link's thread pick, which a call with ask opens (Guarded: a page asks). */
appDialog("thread.pr.link", {
  view: "thread.pr.link", name: "the thread pick", shows: "thread.list", guarded: true,
  params: (_w, c, a) => {
    for (const name of ["thread", "linked"]) {
      if (givenArg(c, name)) throw new CommandError("invalid", `argument "${name}": the thread pick does not ask for ${name}: give it without ask`);
    }
    const [repo, n] = checkPullRequestArgs(a);
    return { repo: repo.trim(), number: String(n) };
  },
});

/** GhService (internal/api gh.go, gh_activity.go): every RPC over mock/github.ts's GhWorld. */
export const ghService: AreaService<typeof GhService> = (world) => {
  const gh = world.gh;
  // Read per call: a reset (POST /__mock/reset) makes GhWorld a new PrDetailWorld.
  const d = () => gh.prDetails;
  return {
    getViewer: () => ({ viewer: gh.dashboard.viewer, authenticated: gh.authenticated, fetchedAt: gh.dashboard.fetchedAt, lastError: "" }),
    getDashboard: () => gh.getDashboard(),
    getPullRequestDetail: (req) => d().delayed(() => prDetailCall(() => ({ detail: d().get(req.repoSlug, req.number, req.refresh) }))),
    listReviewerCandidates: (req) => prDetailCall(() => d().listCandidates(req.repoSlug, req.number, req.query)),
  };
};
