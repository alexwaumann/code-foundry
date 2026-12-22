import { Ban, Check, CircleCheck, CircleDashed, CircleDot, CircleX, Clock, Eye, GitCompareArrows, GitPullRequest, GitPullRequestDraft,
  MessageCircle, RotateCw, TriangleAlert, UserX } from "@cf/icons";
import { Changes, PullIcon, Time } from "./common.js";
import { checksBadge, columns } from "./columns.js";
import { key, sections, statusLabel, type Row, type Section } from "./model.js";

type Layout = ReturnType<typeof columns>;
const headings = { ...sections, authored: "Your open pull requests", projects: "Everything else open in your projects", merged: "Merged in the last 7 days" };
export function TableHeading({ section, count, subtitle, layout }: {
  section: Section; count: number; subtitle: string; layout: Layout;
}) {
  const caption = section === "projects" ? "not yours, not waiting on you · updated in the last month" :
    section === "reviewed" || section === "merged" ? subtitle : "";
  return <>
    <h2 className="section text-heading">{headings[section]} <span>({count})</span>{caption && <span>{caption}</span>}</h2>
    <div className="queue-head text-overline" style={layout.style} aria-hidden="true">
      {layout.names.map(n => <span key={n} className={n === "Age" || n === "Diff" || n === "Merged" ? "right" : ""}>{n}</span>)}
    </div>
  </>;
}

function Status({ status: { label, tone } }: { status: Row["status"] }) {
  const Icon = label === "Conflicts" ? GitCompareArrows : label === "Checks failing" ? CircleX :
    label === "Changes requested" ? TriangleAlert : label === "Behind base" ? Clock : label === "Blocked" ? Ban :
    label === "Draft" ? GitPullRequestDraft : label.startsWith("Awaiting") ? Eye : label === "No reviewers" ? UserX :
    label === "Checks running" ? CircleDot : tone === "success" ? CircleCheck : GitPullRequest;
  return <span className={"pill text-caption " + (label === "Checks running" ? "muted" : tone)}>
    <Icon /><span>{statusLabel(label)}</span>
  </span>;
}

function Reason({ reason }: { reason?: string }) {
  if (reason === "New commits" || reason === "Dismissed") return <span className="warning"><RotateCw />{reason}</span>;
  if (reason === "Approved") return <span className="success"><Check />You approved</span>;
  if (reason === "Changes requested") return <span className="error"><TriangleAlert />Changes requested</span>;
  if (reason === "Commented") return <span className="muted"><MessageCircle />You commented</span>;
  return <span><Eye />{reason}</span>;
}

export function Cells({ layout, row, viewer, now }: { layout: Layout; row: Row; viewer?: string; now: number }) {
  const { pr, reason, status } = row;
  const checks = checksBadge(pr.checks);
  const Badge = checks.tone === "error" ? CircleX : checks.tone === "warning" ? CircleDot : checks.tone === "success" ? CircleCheck : CircleDashed;
  const cells = {
    Repository: <span title={pr.repo} className="muted">{pr.repo.split("/").at(-1)}</span>,
    "#": <span className="muted num"><PullIcon pr={pr} />#{pr.number}</span>,
    Author: <span className="muted">{viewer && pr.author?.login.toLowerCase() === viewer.toLowerCase() ? "you" : pr.author?.login || "ghost"}</span>,
    Title: <span className="row-title" title={pr.title}>{pr.draft && <small>DRAFT</small>}{pr.title || key(pr)}</span>,
    Why: <Reason reason={reason} />,
    "Your review": <Reason reason={reason} />,
    Status: <Status status={status} />,
    Checks: <span className={checks.tone}><Badge />{checks.text}</span>,
    Comments: <span className="muted">{!pr.partial && <><MessageCircle />{pr.commentCount + pr.reviewCount}</>}</span>,
    Diff: pr.partial ? null : <Changes pr={pr} />,
    Age: <Time now={now} value={pr.updatedAt} />,
    Merged: <Time now={now} value={pr.mergedAt || pr.updatedAt} />,
  };
  return layout.names.map(n => <span key={n} className={"cell " + (n === "Title" || n === "Repository" || n === "Author" || n === "#" ? "" : "text-body-sm")}>
    {cells[n]}
  </span>);
}
