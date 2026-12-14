import type { ReactNode } from "react";
import { MetadataField } from "@cf/ui";
import type { PullRequestDetail } from "@cf/view";
import { Avatar } from "./images.js";
import { Time } from "./common.js";
import type { Links } from "./discussion.js";

export interface MetadataProps { detail: PullRequestDetail; manage?: ReactNode; links: Links; now: number }

export function Metadata({ detail, manage, links, now }: MetadataProps) {
  const pr = detail.pullRequest!;
  const avatar = detail.comments.find(c => c.author === pr.author && c.authorAvatarUrl)?.authorAvatarUrl;
  return <aside className="metadata">
    <MetadataField label="Author">
      <span className="identity"><Avatar login={pr.author} url={avatar} />{pr.author || "ghost"}</span>
    </MetadataField>
    <MetadataField label="Reviewers">
      {detail.reviewers.map(r => {
        const label = r.requested ? "Review requested" : r.stale ? "Outdated" :
          r.state === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? "Approved" :
          r.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? "Changes requested" :
          r.state === "PULL_REQUEST_REVIEW_STATE_COMMENTED" ? "Commented" :
          r.state === "PULL_REQUEST_REVIEW_STATE_DISMISSED" ? "Dismissed" : "Pending";
        const tone = label === "Approved" ? "success" : label === "Changes requested" ? "error" : r.requested ? "warning" : "muted";
        return <div key={(r.isTeam ? "team:" : "user:") + r.login} className={"identity reviewer text-caption " + tone}>
          <Avatar login={r.login} url={r.avatarUrl} />
          <span><span className="login text-body-sm">{r.login}</span><br />{label}</span>
        </div>;
      })}
      {!detail.reviewers.length && <span className="muted">None requested</span>}
      {detail.reviewersTruncated && <button className="text-link" onClick={links.github}>More reviewers on GitHub</button>}
      {manage}
    </MetadataField>
    {pr.createdAt && <MetadataField label="Opened"><Time value={pr.createdAt} now={now} relative /></MetadataField>}
    {pr.updatedAt && <MetadataField label="Updated"><Time value={pr.updatedAt} now={now} relative /></MetadataField>}
    {detail.labels.length > 0 && <MetadataField label="Labels">
      <div className="labels">{detail.labels.map(label => <span key={label.name}>{label.name}</span>)}</div>
      {detail.labelsTruncated && <button className="text-link" onClick={links.github}>More labels on GitHub</button>}
    </MetadataField>}
    {!!detail.commitCount && <MetadataField className="commits" label="Commits">{detail.commitCount}
      {detail.commits.slice(0, 5).map(c => <button key={c.sha} className="muted" title={c.headline}
        onClick={() => links.external("https://github.com/" + pr.repoSlug + "/commit/" + c.sha)}>
        <code>{c.sha.slice(0, 7)}</code> {c.headline}</button>)}
      {detail.commitCount > 5 && <button className="text-link" onClick={links.github}>More on GitHub</button>}
    </MetadataField>}
  </aside>;
}
