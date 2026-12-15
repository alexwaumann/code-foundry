import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, ExternalLink } from "@cf/icons";
import { Collapsible, CollapsibleContent, CollapsibleTrigger, ListBox, Tip } from "@cf/ui";
import { view, type Commit, type CommitDetails, type DiffSource, type GitHistory } from "@cf/view";
import { IconButton } from "./buttons.js";
import { age, commitRows, count, ROW } from "./rows.js";
import { useNow } from "./useNow.js";

const HEADING = 32;
export const commitsHeight = (commits: number, height: number, beside: boolean, open: boolean) => HEADING + (open ? commitRows(commits, height, beside) * ROW : 0);

/** The commits between two sides, read again when `stamp` is another one. The last ones stay until then. Null reads nothing. */
export function useCommits(target: { projectId: string; worktree: string; base: DiffSource; head: DiffSource } | null, stamp: string | null) {
  const key = JSON.stringify(target);
  const [read, setRead] = useState<{ of: string; log: GitHistory } | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    const asked = JSON.parse(key) as typeof target;
    if (!asked || stamp === null) return;
    const stop = new AbortController();
    void view.read("git.log", asked, stop.signal).then((result) => {
      if (!stop.signal.aborted && result.ok && !result.asked) setRead({ of: key, log: result.data });
    });
    return () => stop.abort();
  }, [key, stamp, again]);
  const reload = useCallback(() => setAgain((n) => n + 1), []);
  return { log: read?.of === key ? read.log : null, reload };
}

const subjectOf = ({ subject }: Pick<Commit, "subject">) => subject || "(no message)";

function Age({ at }: { at: string | undefined }) {
  const now = useNow();
  return at ? <Tip label={new Date(at).toLocaleString()}><span className="age text-caption">{age(at, now)}</span></Tip> : null;
}

interface CommitListProps {
  log: GitHistory;
  /** The SHA of the commit that is shown. */
  current: string | undefined;
  open: boolean;
  onOpen: (open: boolean) => void;
  onPick: (commit: Commit) => void;
  beside: boolean;
  height: number;
}

/** The commits of the comparison. One that is picked is compared with its parent, and the list stays as it is. */
export function CommitList({ log: { commits, total }, current, open, onOpen, onPick, beside, height }: CommitListProps) {
  const shas = useMemo(() => commits.map(({ commit }) => commit), [commits]);
  const bySha = useMemo(() => new Map(commits.map((commit) => [commit.commit, commit])), [commits]);
  const pick = useCallback((sha: string) => { const commit = bySha.get(sha); if (commit) onPick(commit); }, [bySha, onPick]);
  return <Collapsible className="commits" open={open} onOpenChange={onOpen}>
    <CollapsibleTrigger className="heading text-body-sm"><ChevronRight />Commits<span className="place text-caption">{total}</span></CollapsibleTrigger>
    <CollapsibleContent>
      <div className="list"><ListBox label="Commits" items={shas} current={current} onPick={pick} rowHeight={ROW} maxHeight={commitRows(commits.length, height, beside) * ROW}
        tip={(sha) => { const commit = bySha.get(sha); return commit && { label: subjectOf(commit), whenTruncated: true }; }}
        renderItem={(sha) => {
          const commit = bySha.get(sha);
          return commit && <><span className="subject">{subjectOf(commit)}</span><span className="sha text-caption-sm">{commit.shortCommit}</span><Age at={commit.authoredAt} /></>;
        }} /></div>
      {total > commits.length && <p className="foot text-caption-sm">First {commits.length} of {count(total, "commit")}</p>}
    </CollapsibleContent>
  </Collapsible>;
}

/** Above the diff of one commit: its message, and the way to it on GitHub. */
export function CommitBand({ projectId, worktree, sha, commit, onUrl }: { projectId: string; worktree: string; sha: string; commit: Commit | undefined; onUrl: (url: string) => void }) {
  const [details, setDetails] = useState<CommitDetails | null>(null);
  const [slug, setSlug] = useState("");
  useEffect(() => {
    const stop = new AbortController();
    void view.read("git.commit", { projectId, worktree, commit: sha }, stop.signal).then((result) => { if (!stop.signal.aborted && result.ok && !result.asked) setDetails(result.data); });
    void view.read("project.list", {}, stop.signal).then((result) => { if (!stop.signal.aborted && result.ok && !result.asked) setSlug(result.data.projects.find(({ id }) => id === projectId)?.githubSlug ?? ""); });
    return () => stop.abort();
  }, [projectId, worktree, sha]);
  const shown = details ?? commit;
  return <section className="commit" aria-label="Commit">
    <div className="line">
      <Tip label={shown ? subjectOf(shown) : ""} whenTruncated maxLines={8}><p className="subject text-body-sm">{shown && subjectOf(shown)}</p></Tip>
      <span className="sha text-caption-sm">{shown?.shortCommit ?? sha.slice(0, 7)}</span>
      <Age at={shown?.authoredAt} />
      {slug && <IconButton icon={ExternalLink} label="Open on GitHub" onClick={() => onUrl(`https://github.com/${slug}/commit/${sha}`)} />}
    </div>
    {shown?.shallow && <p className="text-caption">This clone stops here, so its parent is not on this machine and every file reads as added.</p>}
    {details?.body && <p className="body text-caption">{details.body}</p>}
  </section>;
}
