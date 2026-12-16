import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { MetadataField } from "@cf/ui";
import { Avatar } from "./images.js";
import { Time } from "./common.js";
export function Metadata({ detail, manage, links, now }) {
    const { summary: pr, commit } = detail;
    const avatar = detail.comments.find(c => c.author === pr.author && c.authorAvatarUrl)?.authorAvatarUrl;
    return _jsxs("aside", { className: "metadata", children: [_jsx(MetadataField, { label: "Author", children: _jsxs("span", { className: "identity", children: [_jsx(Avatar, { login: pr.author, url: avatar }), pr.author || "ghost"] }) }), _jsxs(MetadataField, { label: "Reviewers", children: [detail.reviewers.map(r => {
                        const label = r.requested ? "Review requested" : r.stale ? "Outdated" :
                            r.state === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? "Approved" :
                                r.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? "Changes requested" :
                                    r.state === "PULL_REQUEST_REVIEW_STATE_COMMENTED" ? "Commented" :
                                        r.state === "PULL_REQUEST_REVIEW_STATE_DISMISSED" ? "Dismissed" : "Pending";
                        const tone = label === "Approved" ? "success" : label === "Changes requested" ? "error" : r.requested ? "warning" : "muted";
                        return _jsxs("div", { className: "identity reviewer text-caption " + tone, children: [_jsx(Avatar, { login: r.login, url: r.avatarUrl }), _jsxs("span", { children: [_jsx("span", { className: "login text-body-sm", children: r.login }), _jsx("br", {}), label] })] }, (r.isTeam ? "team:" : "user:") + r.login);
                    }), !detail.reviewers.length && _jsx("span", { className: "muted", children: "None requested" }), detail.reviewersTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More reviewers on GitHub" }), manage] }), pr.createdAt && _jsx(MetadataField, { label: "Opened", children: _jsx(Time, { value: pr.createdAt, now: now, relative: true }) }), pr.updatedAt && _jsx(MetadataField, { label: "Updated", children: _jsx(Time, { value: pr.updatedAt, now: now, relative: true }) }), detail.labels.length > 0 && _jsxs(MetadataField, { label: "Labels", children: [_jsx("div", { className: "labels", children: detail.labels.map(label => _jsx("span", { children: label.name }, label.name)) }), detail.labelsTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More labels on GitHub" })] }), !!commit.commitCount && _jsxs(MetadataField, { className: "commits", label: "Commits", children: [commit.commitCount, commit.commits.slice(0, 5).map(c => _jsxs("button", { className: "muted", title: c.headline, onClick: () => links.external("https://github.com/" + pr.repoSlug + "/commit/" + c.sha), children: [_jsx("code", { children: c.sha.slice(0, 7) }), " ", c.headline] }, c.sha)), commit.commitCount > 5 && _jsx("button", { className: "text-link", onClick: links.github, children: "More on GitHub" })] })] });
}
