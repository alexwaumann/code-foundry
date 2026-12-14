import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Plus } from "@cf/icons";
import { Avatar } from "./images.js";
import { Time } from "./common.js";
export function Metadata({ detail, manage, links, now }) {
    const pr = detail.pullRequest;
    const avatar = detail.comments.find(c => c.author === pr.author && c.authorAvatarUrl)?.authorAvatarUrl;
    return _jsxs("aside", { className: "metadata text-caption", children: [_jsxs("section", { children: [_jsx("h2", { children: "Author" }), _jsxs("span", { className: "identity", children: [_jsx(Avatar, { login: pr.author, url: avatar }), pr.author || "ghost"] })] }), _jsxs("section", { children: [_jsx("h2", { children: "Reviewers" }), detail.reviewers.map(r => {
                        const label = r.requested ? "Review requested" : r.stale ? "Outdated" :
                            r.state === "PULL_REQUEST_REVIEW_STATE_APPROVED" ? "Approved" :
                                r.state === "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" ? "Changes requested" :
                                    r.state === "PULL_REQUEST_REVIEW_STATE_COMMENTED" ? "Commented" :
                                        r.state === "PULL_REQUEST_REVIEW_STATE_DISMISSED" ? "Dismissed" : "Pending";
                        const tone = label === "Approved" ? "success" : label === "Changes requested" ? "error" : r.requested ? "warning" : "muted";
                        return _jsxs("div", { className: "identity reviewer " + tone, children: [_jsx(Avatar, { login: r.login, url: r.avatarUrl }), _jsxs("span", { children: [_jsx("span", { className: "login", children: r.login }), _jsx("br", {}), label] })] }, (r.isTeam ? "team:" : "user:") + r.login);
                    }), !detail.reviewers.length && _jsx("span", { className: "muted", children: "None requested" }), detail.reviewersTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More reviewers on GitHub" }), manage && _jsx("button", { className: "icon", title: "Manage reviewers", "aria-label": "Manage reviewers", onClick: manage, children: _jsx(Plus, {}) })] }), pr.createdAt && _jsxs("section", { children: [_jsx("h2", { children: "Opened" }), _jsx(Time, { value: pr.createdAt, now: now, relative: true })] }), pr.updatedAt && _jsxs("section", { children: [_jsx("h2", { children: "Updated" }), _jsx(Time, { value: pr.updatedAt, now: now, relative: true })] }), detail.labels.length > 0 && _jsxs("section", { children: [_jsx("h2", { children: "Labels" }), _jsx("div", { className: "labels", children: detail.labels.map(label => _jsx("span", { children: label.name }, label.name)) }), detail.labelsTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More labels on GitHub" })] }), !!detail.commitCount && _jsxs("section", { className: "commits", children: [_jsx("h2", { children: "Commits" }), detail.commitCount, detail.commits.slice(0, 5).map(c => _jsxs("button", { className: "muted", title: c.headline, onClick: () => links.external("https://github.com/" + pr.repoSlug + "/commit/" + c.sha), children: [_jsx("code", { children: c.sha.slice(0, 7) }), " ", c.headline] }, c.sha)), detail.commitCount > 5 && _jsx("button", { className: "text-link", onClick: links.github, children: "More on GitHub" })] })] });
}
