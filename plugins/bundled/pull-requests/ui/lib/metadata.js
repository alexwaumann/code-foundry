import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { MetadataField } from "@cf/ui";
import { Avatar } from "./images.js";
import { Time } from "./common.js";
export function Metadata({ detail, manage, withdraw, links, now }) {
    const { pullRequest: pr, commit } = detail;
    const author = pr.author?.login ?? "";
    const avatar = pr.author?.avatarUrl || detail.comments.items.find(c => c.author?.login === author && c.author.avatarUrl)?.author?.avatarUrl;
    return _jsxs("aside", { className: "metadata", children: [_jsx(MetadataField, { label: "Author", children: _jsxs("span", { className: "identity", children: [_jsx(Avatar, { login: author, url: avatar }), author || "ghost"] }) }), _jsxs(MetadataField, { label: "Reviewers", children: [detail.reviewers.items.map(r => {
                        const label = r.requested ? "Review requested" : r.stale ? "Outdated" :
                            r.state === "approved" ? "Approved" :
                                r.state === "changes-requested" ? "Changes requested" :
                                    r.state === "commented" ? "Commented" :
                                        r.state === "dismissed" ? "Dismissed" : "Pending";
                        const tone = label === "Approved" ? "success" : label === "Changes requested" ? "error" : r.requested ? "warning" : "muted";
                        return _jsxs("div", { className: "identity reviewer text-caption " + tone, children: [_jsx(Avatar, { login: r.login, url: r.avatarUrl }), _jsxs("span", { children: [_jsx("span", { className: "login text-body-sm", children: r.login }), _jsx("br", {}), label] }), r.requested && withdraw?.(r)] }, r.kind + ":" + r.login);
                    }), !detail.reviewers.items.length && _jsx("span", { className: "muted", children: "None requested" }), detail.reviewers.more && _jsx("button", { className: "text-link", onClick: links.github, children: "More reviewers on GitHub" }), manage] }), pr.createdAt && _jsx(MetadataField, { label: "Opened", children: _jsx(Time, { value: pr.createdAt, now: now, relative: true }) }), pr.updatedAt && _jsx(MetadataField, { label: "Updated", children: _jsx(Time, { value: pr.updatedAt, now: now, relative: true }) }), detail.labels.items.length > 0 && _jsxs(MetadataField, { label: "Labels", children: [_jsx("div", { className: "labels", children: detail.labels.items.map(label => _jsx("span", { children: label.name }, label.name)) }), detail.labels.more && _jsx("button", { className: "text-link", onClick: links.github, children: "More labels on GitHub" })] }), !!commit.commits.total && _jsxs(MetadataField, { className: "commits", label: "Commits", children: [commit.commits.total, commit.commits.items.slice(0, 5).map(c => _jsxs("button", { className: "muted", title: c.subject, onClick: () => links.external("https://github.com/" + pr.repo + "/commit/" + c.sha), children: [_jsx("code", { children: c.sha.slice(0, 7) }), " ", c.subject] }, c.sha)), commit.commits.total > 5 && _jsx("button", { className: "text-link", onClick: links.github, children: "More on GitHub" })] })] });
}
