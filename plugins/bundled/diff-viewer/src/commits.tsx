import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, ExternalLink } from "@cf/icons";
import { Collapsible, CollapsibleContent, CollapsibleTrigger, ListBox, Tip } from "@cf/ui";
import { useResource, view, type CheckoutCommit, type DiffSource, type GitHistory } from "@cf/view";
import { IconButton } from "./buttons.js";
import { age, commitRows, count, ROW } from "./rows.js";
import { useNow } from "./useNow.js";

const HEADING = 32;
export const commitsHeight = (commits: number, height: number, beside: boolean, open: boolean) => HEADING + (open ? commitRows(commits, height, beside) * ROW : 0);

/** The commits between two sides, read again when `stamp` is another one. The last ones stay until then. Null reads nothing. */
export function useCommits(target: { project: string; worktree: string; base: DiffSource; head: DiffSource } | null, stamp: string | null) {
  const key = JSON.stringify(target);
  const [read, setRead] = useState<{ of: string; log: GitHistory } | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    const asked = JSON.parse(key) as typeof target;
    if (!asked || stamp === null) return;
    const stop = new AbortController();
    void view.read("git.log", asked, stop).then((result) => {
      if (!stop.signal.aborted && result.ok) setRead({ of: key, log: result.data });
    });
    return () => stop.abort();
  }, [key, stamp, again]);
  const reload = useCallback(() => setAgain((n) => n + 1), []);
  return { log: read?.of === key ? read.log : null, reload };
}

const subjectOf = ({ subject }: Pick<CheckoutCommit, "subject">) => subject || "(no message)";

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
  onPick: (commit: CheckoutCommit) => void;
  beside: boolean;
  height: number;
}

/** The commits of the comparison. One that is picked is compared with its parent, and the list stays as it is. */
export function CommitList({ log: { items: commits, total }, current, open, onOpen, onPick, beside, height }: CommitListProps) {
  const shas = useMemo(() => commits.map(({ sha }) => sha), [commits]);
  const bySha = useMemo(() => new Map(commits.map((commit) => [commit.sha, commit])), [commits]);
  const pick = useCallback((sha: string) => { const commit = bySha.get(sha); if (commit) onPick(commit); }, [bySha, onPick]);
  return <Collapsible className="commits" open={open} onOpenChange={onOpen}>
    <CollapsibleTrigger className="heading text-body-sm"><ChevronRight />Commits<span className="place text-caption">{total}</span></CollapsibleTrigger>
    <CollapsibleContent>
      <div className="list"><ListBox label="Commits" items={shas} current={current} onPick={pick} rowHeight={ROW} maxHeight={commitRows(commits.length, height, beside) * ROW}
        tip={(sha) => { const commit = bySha.get(sha); return commit && { label: subjectOf(commit), whenTruncated: true }; }}
        renderItem={(sha) => {
          const commit = bySha.get(sha);
          return commit && <><span className="subject">{subjectOf(commit)}</span><span className="sha text-caption-sm">{commit.shortSha}</span><Age at={commit.authoredAt} /></>;
        }} /></div>
      {total > commits.length && <p className="foot text-caption-sm">First {commits.length} of {count(total, "commit")}</p>}
    </CollapsibleContent>
  </Collapsible>;
}

/** Above the diff of one commit: its message, and the way to it on GitHub. */
export function CommitBand({ projectId, worktree, sha, commit, onUrl }: { projectId: string; worktree: string; sha: string; commit: CheckoutCommit | undefined; onUrl: (url: string) => void }) {
  const [details, setDetails] = useState<CheckoutCommit | null>(null);
  const slug = useResource("project.list", { project: projectId }, { select: ["items.repo"] }).data?.items[0]?.repo;
  useEffect(() => {
    const stop = new AbortController();
    // One commit with its whole message: it never changes, so it is read once.
    void view.read("git.log", { project: projectId, worktree, commit: sha }, stop).then((result) => { if (!stop.signal.aborted && result.ok) setDetails(result.data.items[0] ?? null); });
    return () => stop.abort();
  }, [projectId, worktree, sha]);
  const shown = details ?? commit;
  return <section className="commit" aria-label="Commit">
    <div className="line">
      <Tip label={shown ? subjectOf(shown) : ""} whenTruncated maxLines={8}><p className="subject text-body-sm">{shown && subjectOf(shown)}</p></Tip>
      <span className="sha text-caption-sm">{shown?.shortSha ?? sha.slice(0, 7)}</span>
      <Age at={shown?.authoredAt} />
      {slug && <IconButton icon={ExternalLink} label="Open on GitHub" onClick={() => onUrl(`https://github.com/${slug}/commit/${sha}`)} />}
    </div>
    {shown?.shallow && <p className="text-caption">This clone stops here, so its parent is not on this machine and every file reads as added.</p>}
    {details?.body && <p className="body text-caption">{details.body}</p>}
  </section>;
}
