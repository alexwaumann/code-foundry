import { useEffect, useMemo, useState } from "react";
import { ArrowDownUp, ChevronDown, Copy, ExternalLink, Eye, FileDiff, GitCommitHorizontal, History, MessageSquare, PanelsTopLeft, RefreshCw } from "@cf/icons";
import { Markdown, parsePullRequestUrl, useDraft, useResource, useView, view, type PullRequestTarget } from "@cf/view";
import { Changes, Empty, useActions, useClock } from "./common.js";
import { attachment } from "./images.js";
import { Discussion, type Links } from "./discussion.js";
import type { Location } from "./patch.js";
import { Files } from "./files.js";
import { activity } from "./model.js";
import { Lifecycle } from "./lifecycle.js";
import { Metadata, type MetadataProps } from "./metadata.js";
import { Requirements } from "./requirements.js";
import { Feedback, type Editor } from "./compose.js";
import { reviewAccess, verdicts, type ReviewDraft } from "./feedback.js";
import { ReviewerPicker } from "./reviewers.js";

type Actions = ReturnType<typeof useActions>;

function Description({ detail, prTarget, actions, allowWrites, manage, links, now, login, writable }: {
  login: string; writable: boolean; prTarget: PullRequestTarget; actions: Actions; allowWrites: boolean;
} & MetadataProps) {
  // This component is keyed by the source. Drop local values when the
  // authoritative description changes, including a change to task order.
  const [checked, setChecked] = useState(new Map<number, boolean>());
  const editable = allowWrites && detail.viewerCanUpdate && !actions.busy;
  const [hidden, hide] = useDraft("hideDescription", false);
  return <div className="overview">
    <Metadata detail={detail} manage={manage} links={links} now={now} />
    <section className="body">
      <Requirements detail={detail} target={prTarget} links={links} login={login} actions={actions} writable={writable} />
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
  const [oldest, order] = useDraft("oldest", false);
  const timeline = useMemo(() => d && section === "activity" ? activity(d, oldest) : undefined, [d, section, oldest]);
  function switchTab(next: typeof tab) {
    if (next !== "files") locate(undefined);
    if (next !== section) window.scrollTo(0, 0);
    setTab(next);
  }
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
  const refresh = <button className="control" disabled={!!busy || d?.refreshing}
    onClick={() => void run("refresh", () => view.invoke("pr.refresh", prTarget), "Refreshed")}>
    <RefreshCw className={busy === "refresh" || d?.refreshing ? "spin" : ""} /> Refresh</button>;
  const menu = <>
    {!!available.length && <span className="muted text-caption">Start a thread</span>}
    {available.map(([name, label]) => <button key={name} disabled={!!busy || (name === "pr.thread.fix" && !fresh)}
      onClick={() => void run(name, () => view.invoke(name, prTarget), name === "pr.thread.link" ? "Thread linked" : "")}>
      {label}…
    </button>)}
    <span className="muted text-caption">This pull request</span>
    {!hosted && <button disabled={!!busy} onClick={() => void run("show", () => view.invoke("pr.show", prTarget))}>
      <PanelsTopLeft />Open in app</button>}
    {granted.comment && <button disabled={!!busy || !writable} onClick={() => open("comment")}>
      <MessageSquare />{comment ? "Edit comment" : "Comment"}
    </button>}
    <button disabled={!!busy} onClick={links.github}><ExternalLink />Open on GitHub</button>
    <button aria-keyshortcuts="Meta+Shift+C" disabled={!!busy} onClick={copy}><Copy />Copy link <span className="push muted">⇧⌘C</span></button>
    {pr?.headRef && pr.headSha && snapshot?.commands.includes("pr.branch.copy") &&
      <button disabled={!!busy} onClick={() => void run("branch", () =>
        view.invoke("pr.branch.copy", { ...prTarget, headSha: pr.headSha }), "Branch copied")}><Copy />Copy branch name</button>}
    {refresh}
  </>;
  const review = access?.review && granted.review && <button className={"control" + (access.requested ? " primary" : "")}
    disabled={!!busy || !writable} onClick={() => open("review")}>
    <Eye />{draft ? "Resume review" : access.mine ? verdicts[access.mine].mine : "Review"}
  </button>;
  return <div className="review">
    {stale && <p className="alert warning" role="alert">{pr && "Last known version. "}{error || d?.lastError || "Refresh failed."}</p>}
    {props && editor ? editor === "reviewers" ? <ReviewerPicker key={login} {...props} /> :
      <Feedback {...props} mode={editor} /> : message}
    {!pr || !d ? <>
      <header className="headline queue-title"><span className="repo">{prTarget.repo} #{prTarget.number}</span>
        <div className="push">{refresh}</div></header>
      <Empty title={loading || d?.refreshing || !stale ? "Loading pull request…" : "Couldn’t load pull request"}
        detail={stale ? "Check your GitHub connection and refresh." : undefined} />
    </> : <>
      <Lifecycle detail={d} target={prTarget} actions={actions} login={login} writable={writable} now={now} hosted={hosted}
        menu={menu} review={review} />
      <div className="detail-nav">
        <nav className="tabs" aria-label="Pull request">
          <button aria-pressed={section === "overview"} onClick={() => switchTab("overview")}>Overview</button>
          <button aria-pressed={section === "activity"} onClick={() => switchTab("activity")}>Activity</button>
          {hasFiles && <button aria-pressed={section === "files"} onClick={() => switchTab("files")}>Files</button>}
        </nav>
        {timeline && <>
          <span className="activity-count muted text-caption">
            <History />{timeline.length} {timeline.length === 1 ? "entry" : "entries"} · <GitCommitHorizontal />{d.commitCount}
          </span>
          <button className="sort" onClick={() => order(!oldest)} aria-label={oldest ? "Show newest first" : "Show oldest first"}>
            <ArrowDownUp /><span>{oldest ? "Oldest first" : "Newest first"}</span>
          </button>
        </>}
        <button className="control push diff" title={pr.changedFiles + " files, +" + pr.additions + " −" + pr.deletions} disabled={!!busy} onClick={() => diff()}>
          <FileDiff />Diff <span className="muted">{pr.changedFiles} {pr.changedFiles === 1 ? "file" : "files"}</span><Changes pr={pr} />
        </button>
      </div>
      {!login && !viewer.loading && <p className="alert warning">{viewer.error || viewer.data?.lastError || "Sign in to GitHub to post feedback."}</p>}
      {section === "files" ? pr.headSha ?
        <Files key={pr.headSha + ":" + pr.baseSha} target={{ ...prTarget, headSha: pr.headSha }} baseSha={pr.baseSha} diff={diff}
          location={location?.head === pr.headSha ? location : undefined} clearLocation={() => locate(undefined)} /> :
        <Empty title="Refresh to load the latest commit" /> :
        section === "activity" ? <Discussion detail={d} now={now} timeline={timeline} links={links} /> :
        <Description key={d.body} detail={d} prTarget={prTarget} actions={actions} allowWrites={fresh} login={login} writable={writable} links={links} now={now}
          manage={access?.request && granted.reviewers && writable && !busy ? () => open("reviewers") : undefined} />}
    </>}
  </div>;
}
