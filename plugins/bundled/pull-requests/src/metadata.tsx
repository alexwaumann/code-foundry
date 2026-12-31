import type { ReactNode } from "react";
import { MetadataField } from "@cf/ui";
import type { PullRequestReviewer } from "@cf/view";
import type { Detail } from "./data.js";
import { Avatar } from "./images.js";
import { Time } from "./common.js";
import type { Links } from "./discussion.js";

export interface MetadataProps {
  detail: Detail;
  /** Beside Reviewers: what asks for more. */
  manage?: ReactNode;
  /** On a review request: what takes it back; undefined when the user cannot. */
  withdraw?: (reviewer: PullRequestReviewer) => ReactNode;
  links: Links;
  now: number;
}

export function Metadata({ detail, manage, withdraw, links, now }: MetadataProps) {
  const { pullRequest: pr, commit } = detail;
  const author = pr.author?.login ?? "";
  const avatar = pr.author?.avatarUrl || detail.comments.items.find(c => c.author?.login === author && c.author.avatarUrl)?.author?.avatarUrl;
  return <aside className="metadata">
    <MetadataField label="Author">
      <span className="identity"><Avatar login={author} url={avatar} />{author || "ghost"}</span>
    </MetadataField>
    <MetadataField label="Reviewers">
      {detail.reviewers.items.map(r => {
        const label = r.requested ? "Review requested" : r.stale ? "Outdated" :
          r.state === "approved" ? "Approved" :
          r.state === "changes-requested" ? "Changes requested" :
          r.state === "commented" ? "Commented" :
          r.state === "dismissed" ? "Dismissed" : "Pending";
        const tone = label === "Approved" ? "success" : label === "Changes requested" ? "error" : r.requested ? "warning" : "muted";
        return <div key={r.kind + ":" + r.login} className={"identity reviewer text-caption " + tone}>
          <Avatar login={r.login} url={r.avatarUrl} />
          <span><span className="login text-body-sm">{r.login}</span><br />{label}</span>
          {r.requested && withdraw?.(r)}
        </div>;
      })}
      {!detail.reviewers.items.length && <span className="muted">None requested</span>}
      {detail.reviewers.more && <button className="text-link" onClick={links.github}>More reviewers on GitHub</button>}
      {manage}
    </MetadataField>
    {pr.createdAt && <MetadataField label="Opened"><Time value={pr.createdAt} now={now} relative /></MetadataField>}
    {pr.updatedAt && <MetadataField label="Updated"><Time value={pr.updatedAt} now={now} relative /></MetadataField>}
    {detail.labels.items.length > 0 && <MetadataField label="Labels">
      <div className="labels">{detail.labels.items.map(label => <span key={label.name}>{label.name}</span>)}</div>
      {detail.labels.more && <button className="text-link" onClick={links.github}>More labels on GitHub</button>}
    </MetadataField>}
    {!!commit.commits.total && <MetadataField className="commits" label="Commits">{commit.commits.total}
      {commit.commits.items.slice(0, 5).map(c => <button key={c.sha} className="muted" title={c.subject}
        onClick={() => links.external("https://github.com/" + pr.repo + "/commit/" + c.sha)}>
        <code>{c.sha.slice(0, 7)}</code> {c.subject}</button>)}
      {commit.commits.total > 5 && <button className="text-link" onClick={links.github}>More on GitHub</button>}
    </MetadataField>}
  </aside>;
}
