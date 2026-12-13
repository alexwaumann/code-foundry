import { useEffect, useState } from "react";
import { ArrowLeft, ChevronDown, CircleCheck, CircleDashed, CircleX, Copy, ExternalLink, FileDiff, MessageSquare, PanelsTopLeft, RefreshCw, UserPlus } from "@cf/icons";
import { Markdown, parsePullRequestUrl, useDraft, useResource, useView, view, type PullRequestDetail, type PullRequestTarget } from "@cf/view";
import { Changes, Empty, PullIcon, Rollup, Time, useActions, useClock } from "./common.js";
import { Avatar, attachment } from "./images.js";
import { Discussion, type Links } from "./discussion.js";
import type { Location } from "./patch.js";
import { Files } from "./files.js";
import { Lifecycle } from "./lifecycle.js";
import { checkTone } from "./readiness.js";
import { Feedback, type Editor } from "./compose.js";
import { reviewAccess, verdicts, type ReviewDraft } from "./feedback.js";
import { ReviewerPicker } from "./reviewers.js";

type Actions = ReturnType<typeof useActions>;

type Picker = { manage?: () => void; links: Links };

function Checks({ detail, manage, links }: { detail: PullRequestDetail } & Picker) {
  const pr = detail.pullRequest!;
  return <>
    <details open={!!pr.checks?.failed || detail.checks.length <= 6}>
      <summary className="text-heading">Checks <Rollup pr={pr} /></summary>
      {!detail.checks.length && <p className="muted">{pr.checks?.total ? "Check details unavailable" : "No checks reported"}</p>}
      {detail.checks.map((check, i) => {
        const result = check.conclusion.replace("CHECK_CONCLUSION_", "").toLowerCase().replaceAll("_", " ");
        const outcome = checkTone(check);
        const pending = outcome === "pending" || outcome === "approval";
        const skip = outcome === "skipped";
        const Icon = pending || skip ? CircleDashed : outcome === "success" ? CircleCheck : CircleX;
        const tone = pending ? "warning" : skip ? "muted" : outcome;
        const label = check.name || check.workflow || check.app || "Check";
        const hint = [check.workflow, check.name, check.description].filter(Boolean).join(" · ");
        return <div key={i} className="check">
          <Icon className={tone} aria-label={pending ? "Pending" : result} />
          {check.url ? <button className="check-link" title={hint} onClick={() => links.external(check.url)}>
            <span>{label}</span><ExternalLink />
          </button> : <span title={hint}>{label}</span>}
          {(tone === "error" || skip || outcome === "approval") &&
            <span className={tone + " text-caption"}>{outcome === "approval" ? "Needs approval" : result}</span>}
        </div>;
      })}
      {detail.checksTruncated && <button className="text-link" onClick={links.github}>More checks on GitHub</button>}
    </details>
    <section>
      <div className="headline manage">
        <h2 className="text-heading">Reviewers</h2>
        {manage && <button className="push icon" title="Manage reviewers" aria-label="Manage reviewers" onClick={manage}><UserPlus /></button>}
      </div>
      {!detail.reviewers.length && <p className="muted">None requested</p>}
      {detail.reviewers.map(reviewer => {
        const label = reviewer.requested ? "Requested" : reviewer.stale ? "Outdated" :
          reviewer.state === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? "Approved" :
          reviewer.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? "Changes requested" :
          reviewer.state === "PULL_REQUEST_REVIEW_STATE_COMMENTED" ? "Commented" :
          reviewer.state === "PULL_REQUEST_REVIEW_STATE_DISMISSED" ? "Dismissed" : "Pending";
        return <div key={(reviewer.isTeam ? "team:" : "user:") + reviewer.login} className="reviewer">
          <span className="identity"><Avatar login={reviewer.login} url={reviewer.avatarUrl} />@{reviewer.login}</span>
          <span className={"text-caption " + (label === "Approved" ? "success" : label === "Changes requested" ? "error" : "muted")}>{label}</span>
        </div>;
      })}
      {detail.reviewersTruncated && <button className="text-link" onClick={links.github}>More reviewers on GitHub</button>}
    </section>
    {detail.labels.length > 0 && <section>
      <h2 className="text-heading">Labels</h2>
      <div className="labels">{detail.labels.map(label => <span key={label.name} className="text-caption">{label.name}</span>)}</div>
      {detail.labelsTruncated && <button className="text-link" onClick={links.github}>More labels on GitHub</button>}
    </section>}
  </>;
}

function Description({ detail, prTarget, actions, allowWrites, manage, links, now }: {
  now: number;
  detail: PullRequestDetail; prTarget: PullRequestTarget; actions: Actions; allowWrites: boolean;
} & Picker) {
  // This component is keyed by the source. Drop local values when the
  // authoritative description changes, including a change to task order.
  const [checked, setChecked] = useState(new Map<number, boolean>());
  const editable = allowWrites && detail.viewerCanUpdate && !actions.busy;
  const [hidden, hide] = useDraft("hideDescription", false);
  return <div className="overview">
    <aside><Checks detail={detail} manage={manage} links={links} /></aside>
    <section className="body">
      <h2 className="text-heading"><button className="disclosure" aria-expanded={!hidden} onClick={() => hide(!hidden)}>
        Description <ChevronDown className="muted" />
      </button></h2>
      {!hidden && (detail.body ? <div className="markdown"><Markdown {...links.markdown} text={detail.body} taskOverrides={checked}
        onTask={editable ? async ({ index, text }, value) => {
          const previous = checked;
          setChecked(new Map(checked).set(index, value));
          const saved = await actions.run("task", () =>
            view.invoke("pr.checkbox", { ...prTarget, index, text, checked: value }), "Task updated");
          if (!saved) setChecked(previous);
        } : undefined} />
      </div> : <p className="muted">No description provided.</p>)}
      <Discussion detail={detail} now={now} links={links} />
    </section>
  </div>;
}

const threadActions = [
  ["pr.thread.ask", "Ask a question"], ["pr.thread.explain", "Explain this PR"],
  ["pr.thread.fix", "Fix findings"], ["pr.thread.link", "Link to thread"],
] as const;

export function Review({ prTarget, hosted }: { prTarget: PullRequestTarget; hosted: boolean }) {
  const { data, error, loading } = useResource("pr.detail", prTarget);
  const snapshot = useView();
  const viewer = useResource("pr.viewer", snapshot?.reads.includes("pr.viewer") ? {} : null);
  const login = viewer.data?.authenticated && !viewer.error && !viewer.data.lastError ? viewer.data.viewer?.login ?? "" : "";
  const [threads, showThreads] = useState(false);
  const available = threadActions.filter(([name]) => snapshot?.commands.includes(name));
  const [editor, setEditor] = useState<Editor>();
  const [draft] = useDraft<ReviewDraft | null>("review", null);
  const [comment] = useDraft<ReviewDraft | null>("comment", null);
  const [tab, setTab] = useDraft<"overview" | "activity" | "files">("tab", "overview");
  const [, selectFile] = useDraft("file", "");
  const [location, locate] = useState<Location>();
  const hasFiles = snapshot?.reads.includes("pr.diff");
  const section = tab === "files" && !hasFiles ? "overview" : tab;
  const now = useClock();
  const actions = useActions();
  const { run, busy, message } = actions;
  const d = data?.detail;
  const pr = d?.pullRequest;
  const diff = (path?: string) => void run("diff", () => view.invoke("pr.diff.show", { ...prTarget, path }));
  const external = (url: string) => void run("link", () => view.invoke("pr.link.open", { ...prTarget, url }));
  function follow(url: string) {
    const ref = parsePullRequestUrl(url);
    if (!ref || (ref.anchored && ref.number === prTarget.number && ref.slug.toLowerCase() === prTarget.repo.toLowerCase())) {
      external(url);
      return;
    }
    const next = { repo: ref.slug, number: ref.number };
    void run("open", () => hosted ? view.invoke("pr.show", next) : view.invoke("surface.open", { surface: "detail", ...next }));
  }
  const links: Links = {
    thread: t => {
      if (!hasFiles || !pr?.headSha || t.isOutdated || t.line < 1 || t.side === "DIFF_SIDE_UNSPECIFIED") {
        diff(t.path);
        return;
      }
      locate({ path: t.path, line: t.line, side: t.side === "DIFF_SIDE_LEFT" ? "old" : "next", head: pr.headSha });
      selectFile(t.path);
      setTab("files");
    },
    external, github: () => void run("github", () => view.invoke("pr.github.open", prTarget)),
    markdown: { image: attachment, linkBase: "https://github.com/", onLink: follow, onExternalLink: external },
  };
  function copy() { void run("copy", () => view.invoke("pr.link.copy", prTarget), "Link copied"); }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || !e.metaKey || !e.shiftKey ||
        e.key.toLowerCase() !== "c" || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      if (!e.repeat) copy();
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  });
  const stale = d?.fetchFailed || error || d?.lastError;
  const access = d && pr && reviewAccess(d, login);
  const fresh = !!d && !stale && !d.refreshing && !!pr && !pr.partial;
  const granted = {
    comment: snapshot?.commands.includes("pr.comment"),
    review: snapshot?.commands.includes("pr.review"),
    reviewers: snapshot?.commands.includes("pr.review.request") && snapshot.reads.includes("pr.reviewers"),
  };
  const writable = fresh && !!login;
  function open(mode: Editor) {
    actions.clear();
    setEditor(mode);
  }
  const props = d && pr && editor && {
    target: prTarget, detail: d, login, writable: writable && !!granted[editor], actions, close: () => setEditor(undefined),
  };
  return <div className="review">
    <header className="headline">
      {pr && <PullIcon pr={pr} />}
      <span className="repo text-label">{prTarget.repo} <span className="muted">#{prTarget.number}</span></span>
      <div className="tools push">
        {!hosted && <button className="control" disabled={!!busy} onClick={() => void run("show", () => view.invoke("pr.show", prTarget))}>
          <PanelsTopLeft />Open in app</button>}
        {!!available.length && <button className="control" aria-expanded={threads}
          onClick={() => showThreads(!threads)}>Threads <ChevronDown /></button>}
        <button className="icon" title="Copy link (⇧⌘C)" aria-label="Copy link" aria-keyshortcuts="Meta+Shift+C" disabled={!!busy}
          onClick={copy}><Copy /></button>
        <button className="icon" title="Open on GitHub" aria-label="Open on GitHub" disabled={!!busy}
          onClick={links.github}><ExternalLink /></button>
        <button className="icon" title="Refresh" aria-label="Refresh" disabled={!!busy || d?.refreshing}
          onClick={() => void run("refresh", () => view.invoke("pr.refresh", prTarget), "Refreshed")}>
          <RefreshCw className={busy === "refresh" || d?.refreshing ? "spin" : ""} /></button>
      </div>
    </header>
    {threads && !!available.length && <div className="tools thread-actions" role="group" aria-label="Thread actions">
      {available.map(([name, label]) => <button className="control" key={name} disabled={!!busy || (name === "pr.thread.fix" && !fresh)}
        onClick={() => void run(name, () => view.invoke(name, prTarget), name === "pr.thread.link" ? "Thread linked" : "")}>
        {label}…
      </button>)}
    </div>}
    {stale && <p className="alert warning" role="alert">{pr && "Last known version. "}{error || d?.lastError || "Refresh failed."}</p>}
    {props && editor ? editor === "reviewers" ? <ReviewerPicker key={login} {...props} /> :
      <Feedback {...props} mode={editor} /> : message}
    {!pr || !d ? <Empty title={loading || d?.refreshing || !stale ? "Loading pull request…" : "Couldn’t load pull request"}
      detail={stale ? "Check your GitHub connection and refresh." : undefined} /> : <>
      <h1 className="text-title" tabIndex={-1}>{pr.title}</h1>
      <div className="meta summary text-body-sm">
        <span className="status">{pr.state === "PULL_REQUEST_STATE_MERGED" ? "Merged" : pr.state === "PULL_REQUEST_STATE_CLOSED" ? "Closed" :
          pr.state === "PULL_REQUEST_STATE_OPEN" ? pr.draft ? "Draft" : "Open" : "Unknown"}</span>
        <span className="identity"><Avatar login={pr.author} />@{pr.author}</span>
        <span className="branches"><code>{pr.baseRef}</code><ArrowLeft /><code>{pr.headRef}</code>
          {pr.headRef && pr.headSha && snapshot?.commands.includes("pr.branch.copy") &&
            <button className="permalink" title="Copy branch name" aria-label="Copy branch name" disabled={!!busy}
              onClick={() => void run("branch", () => view.invoke("pr.branch.copy", { ...prTarget, headSha: pr.headSha }), "Branch copied")}><Copy /></button>}
        </span>
        {pr.createdAt && <span>Opened <Time value={pr.createdAt} now={now} /></span>}
        <span>Updated <Time value={pr.updatedAt} now={now} /></span>
      </div>
      <Lifecycle detail={d} target={prTarget} actions={actions} login={login} writable={writable} now={now} hosted={hosted} />
      <div className="detail-nav">
        <nav className="tabs" aria-label="Pull request">
          <button aria-pressed={section === "overview"} onClick={() => { locate(undefined); setTab("overview"); }}>Overview</button>
          <button aria-pressed={section === "activity"} onClick={() => { locate(undefined); setTab("activity"); }}>Activity</button>
          {hasFiles && <button aria-pressed={section === "files"} onClick={() => setTab("files")}>Files</button>}
        </nav>
        <div className="tools push decisions">
          <button className="control" title={pr.changedFiles + " files, +" + pr.additions + " −" + pr.deletions} disabled={!!busy} onClick={() => diff()}>
            <FileDiff />Diff <span className="muted">{pr.changedFiles} files</span><Changes pr={pr} />
          </button>
          {granted.comment && <button className="control" disabled={!!busy || !writable} onClick={() => open("comment")}>
            <MessageSquare />{comment ? "Edit comment" : "Comment"}
          </button>}
          {access?.review && granted.review && <button className={"control" + (access.requested ? " primary" : "")}
            disabled={!!busy || !writable} onClick={() => open("review")}>
            {draft ? "Resume review" : access.mine ? verdicts[access.mine].mine : "Review"}
          </button>}
        </div>
      </div>
      {!login && !viewer.loading && <p className="alert warning">{viewer.error || viewer.data?.lastError || "Sign in to GitHub to post feedback."}</p>}
      {section === "files" ? pr.headSha ?
        <Files key={pr.headSha + ":" + pr.baseSha} target={{ ...prTarget, headSha: pr.headSha }} baseSha={pr.baseSha} diff={diff}
          location={location?.head === pr.headSha ? location : undefined} clearLocation={() => locate(undefined)} /> :
        <Empty title="Refresh to load the latest commit" /> :
        section === "activity" ? <Discussion detail={d} now={now} timeline links={links} /> :
        <Description key={d.body} detail={d} prTarget={prTarget} actions={actions} allowWrites={fresh} links={links} now={now}
          manage={access?.request && granted.reviewers && writable && !busy ? () => open("reviewers") : undefined} />}
    </>}
  </div>;
}
