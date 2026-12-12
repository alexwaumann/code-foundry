import type { GetDashboardResponse, ProjectPullRequests } from "@cf/view";
import { groups, key, type Row, type Section } from "./model.js";

type Rows = Record<Section, Row[]>;
type Search = "open" | "merged";
interface Summary { count: number; subtitle: string; search?: Search; capped?: boolean }
type Entry =
  | { kind: "section"; section: Section }
  | { kind: "repo"; slug: string; count: number }
  | { kind: "row"; section: Section; row: Row }
  | { kind: "cap"; section: Section; search?: Search };

export function updated(d: GetDashboardResponse) {
  return d.fetchedAt && d.projectsFetchedAt && Date.parse(d.projectsFetchedAt) < Date.parse(d.fetchedAt)
    ? d.projectsFetchedAt : d.fetchedAt;
}

export function chartMonths(d: GetDashboardResponse, now: number) {
  const date = new Date(now);
  const current = date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0");
  return (d.stats?.months ?? []).filter(m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m.month)).slice(0, 6).reverse().map(m => {
    const date = new Date(m.month + "-01T12:00:00");
    const label = date.toLocaleDateString(undefined, { month: "short" });
    const full = date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    return { ...m, label, full, partial: m.month === current };
  });
}

function hidden(list?: ProjectPullRequests) {
  return list ? Math.max(0, list.totalCount - list.pullRequests.length) : 0;
}

const join = (...parts: (string | number)[]) => parts.filter(Boolean).join(" · ");

export function summaries(d: GetDashboardResponse, rows: Rows, filtered: boolean): Record<Section, Summary> {
  const requested = rows.needs.filter(r => r.reason === "Requested" || r.reason === "Team request").length;
  const again = rows.needs.length - requested;
  const blocked = rows.authored.filter(r => r.status.rank <= 5).length;
  const ready = rows.authored.filter(r => r.status.label === "Ready to merge").length;
  const mine = rows.merged.filter(r => r.involved);
  // The project search counts even the viewer's merges missing from its
  // returned page. Remove only those in tracked repos from the hidden count.
  const tracked = new Set(d.trackedSlugs.map(slug => slug.toLowerCase()));
  const returned = new Set(d.projectMerged?.pullRequests.map(key));
  const overlap = mine.filter(({ pr }) => tracked.has(pr.repoSlug.toLowerCase()) && !returned.has(key(pr))).length;
  const merged = rows.merged.length + (filtered ? 0 : Math.max(0, hidden(d.projectMerged) - overlap));
  const more = merged - mine.length;
  return {
    needs: { count: rows.needs.length, subtitle: join(requested && requested + " requested", again && again + " to review again") || "Nothing waiting" },
    reviewed: { count: rows.reviewed.length, subtitle: "Waiting on the author" },
    authored: { count: rows.authored.length, subtitle: join(blocked && blocked + (blocked === 1 ? " needs action" : " need action"), ready && ready + " ready") || "No action needed" },
    projects: {
      count: rows.projects.length + (filtered ? 0 : hidden(d.projectOpen)), subtitle: "Past month in projects",
      capped: hidden(d.projectOpen) > 0, search: d.projectOpen?.searchUrl ? "open" : undefined,
    },
    merged: {
      count: merged, subtitle: join(mine.length && mine.length + " involving you", more && more + " more") || "No merges",
      capped: hidden(d.projectMerged) > 0, search: d.projectMerged?.searchUrl ? "merged" : undefined,
    },
  };
}

// Keyboard order and virtualized display order share the same IDs. The
// repository with the newest match leads, retaining recency within it.
export function queueItems(rows: Rows, summary: Record<Section, Summary>, group: Section | "all", filtered: boolean) {
  const entries = new Map<string, Entry>();
  const links: string[] = [];
  function add(section: Section, row: Row) {
    const id = section + "-" + key(row.pr);
    entries.set(id, { kind: "row", section, row });
    links.push(id);
  }
  for (const section of groups) {
    if (group !== "all" && group !== section) continue;
    const { capped, search } = summary[section];
    if (!rows[section].length && (!capped || filtered)) continue;
    entries.set(section, { kind: "section", section });
    if (section === "projects" || section === "merged") {
      const repos = new Map<string, Row[]>();
      for (const row of rows[section]) {
        const slug = row.pr.repoSlug.toLowerCase();
        const list = repos.get(slug) ?? [];
        list.push(row);
        repos.set(slug, list);
      }
      for (const [slug, list] of repos) {
        entries.set(section + ":" + slug, { kind: "repo", slug, count: list.length });
        for (const row of list) add(section, row);
      }
    } else {
      for (const row of rows[section]) add(section, row);
    }
    if (capped && !filtered) {
      const id = section + "-cap";
      entries.set(id, { kind: "cap", section, search });
      if (search) links.push(id);
    }
  }
  return { entries, links, ids: [...entries.keys()] };
}
