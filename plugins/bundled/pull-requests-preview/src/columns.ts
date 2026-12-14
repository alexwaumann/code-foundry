import type { PullRequest } from "@cf/view";
import type { Section } from "./model.js";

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
  if (c.state === "CHECK_ROLLUP_STATE_ERROR" || c.state === "CHECK_ROLLUP_STATE_FAILURE") return { tone: "error", text: "failing" };
  if (c.pending) return { tone: "warning", text: c.pending + "/" + c.total + " pending" };
  if (c.state === "CHECK_ROLLUP_STATE_PENDING" || c.state === "CHECK_ROLLUP_STATE_EXPECTED") return { tone: "warning", text: "pending" };
  return { tone: "success", text: (c.passed + c.skipped) + "/" + c.total + " passed" };
}
