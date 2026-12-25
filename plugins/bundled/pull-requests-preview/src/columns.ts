import type { PullRequest } from "@cf/view";
import { age, key, statusLabel, type Row, type Section } from "./model.js";

// Keep the dashboard's reading order independent of its shrink order. The
// same tracks drive the header and every virtualized row of a section.
const tracks = {
  Repository: [80, .8], "#": [72, 0], Author: [88, .8], Title: [160, 2.4],
  Why: [136, 1.3], "Your review": [136, 1.3], Status: [136, 1.2], Checks: [104, 1],
  Comments: [72, 0], Diff: [96, .6], Age: [48, 0], Merged: [56, 0],
} as const;
type Column = keyof typeof tracks;
const priority: Record<Section, Column[]> = {
  needs: ["Title", "#", "Why", "Repository", "Author", "Checks", "Age", "Diff"],
  reviewed: ["Title", "#", "Your review", "Repository", "Author", "Checks", "Age", "Diff"],
  authored: ["Title", "#", "Status", "Repository", "Checks", "Age", "Comments", "Diff"],
  projects: ["Title", "#", "Status", "Author", "Checks", "Age", "Diff"],
  merged: ["Title", "#", "Merged", "Author", "Diff"],
};

export function columns(section: Section, width: number) {
  let used = 22; // border and padding
  const keep = new Set<Column>();
  for (const name of priority[section]) {
    used += tracks[name][0] + (keep.size ? 12 : 0);
    if (used > width && keep.size >= 3) break;
    keep.add(name);
  }
  const names = (Object.keys(tracks) as Column[]).filter(name => keep.has(name));
  const template = names.map(name => {
    const [min, grow] = tracks[name];
    if (!grow) return min + "px";
    // In a very narrow pane share the remaining space with the title.
    if (names.length === 3) return "minmax(0,1fr)";
    return "minmax(" + min + "px," + grow + "fr)";
  });
  return { names, style: { gridTemplateColumns: template.join(" ") } };
}

export function checksBadge(c: PullRequest["checks"]) {
  if (!c?.total) return { tone: "muted", text: "no checks" };
  if (c.failed) return { tone: "error", text: c.failed + "/" + c.total + " failing" };
  if (c.state === "error" || c.state === "failure") return { tone: "error", text: "failing" };
  if (c.pending) return { tone: "warning", text: c.pending + "/" + c.total + " pending" };
  if (c.state === "pending" || c.state === "expected") return { tone: "warning", text: "pending" };
  return { tone: "success", text: (c.passed + c.skipped) + "/" + c.total + " passed" };
}

export type Layout = ReturnType<typeof columns>;

/** What Reason says. */
export function reasonText(reason?: string) {
  return reason === "Approved" ? "You approved" : reason === "Commented" ? "You commented" : reason ?? "";
}

/** The words of a row's cells, as Cells draws them: what ⌘F finds in a row that is not drawn (VirtualList's getText). */
export function rowText(layout: Layout, { pr, reason, status }: Row, viewer: string | undefined, now: number) {
  const words: Record<Layout["names"][number], string> = {
    Repository: pr.repo.split("/").at(-1) ?? "",
    "#": "#" + pr.number,
    Author: viewer && pr.author?.login.toLowerCase() === viewer.toLowerCase() ? "you" : pr.author?.login || "ghost",
    Title: (pr.draft ? "DRAFT " : "") + (pr.title || key(pr)),
    Why: reasonText(reason),
    "Your review": reasonText(reason),
    Status: statusLabel(status.label),
    Checks: checksBadge(pr.checks).text,
    Comments: pr.partial ? "" : String(pr.commentCount + pr.reviewCount),
    Diff: pr.partial ? "" : "+" + pr.additions.toLocaleString() + " −" + pr.deletions.toLocaleString(),
    Age: age(pr.updatedAt, now),
    Merged: age(pr.mergedAt || pr.updatedAt, now),
  };
  return layout.names.map(n => words[n]).filter(Boolean).join(" ");
}

