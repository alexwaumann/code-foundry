import type { Board, Status } from "./data.js";
import { groups, key, statusLabel, type Row, type Section } from "./model.js";

type Rows = Record<Section, Row[]>;
type Search = "open" | "merged";
interface Summary { count: number; subtitle: string; search?: Search; capped?: boolean }
type Entry =
  | { kind: "section"; section: Section }
  | { kind: "repo"; repo: string; count: number }
  | { kind: "row"; section: Section; row: Row }
  | { kind: "cap"; section: Section; search?: Search };

export function updated(d: Pick<Status, "fetchedAt" | "projectsFetchedAt">) {
  return d.fetchedAt && d.projectsFetchedAt && Date.parse(d.projectsFetchedAt) < Date.parse(d.fetchedAt)
    ? d.projectsFetchedAt : d.fetchedAt;
}

export function chartMonths(d: Board, now: number) {
  const date = new Date(now);
  const current = date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0");
  return (d.stats?.months ?? []).filter(m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m.month)).slice(0, 6).reverse().map(m => {
    const date = new Date(m.month + "-01T12:00:00");
    const label = date.toLocaleDateString(undefined, { month: "short" });
    const full = date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    return { ...m, label, full, partial: m.month === current };
  });
}

function hidden(list?: Board["projectOpen"]) {
  return list ? Math.max(0, list.total - list.items.length) : 0;
}

const join = (...parts: (string | number)[]) => parts.filter(Boolean).join(" · ");

export function summaries(d: Board, rows: Rows, filtered: boolean): Record<Section, Summary> {
  const requested = rows.needs.filter(r => r.reason === "Requested" || r.reason === "Team request").length;
  const again = rows.needs.length - requested;
  const counts = new Map<string, number>();
  const rank = (r: Row) => r.status.label === "Ready to merge" ? 5.5 : r.status.rank;
  for (const { status } of [...rows.authored].sort((a, b) => rank(a) - rank(b))) {
    const label = statusLabel(status.label).split(" · ")[0]!;
    const key = label.startsWith("CI ") ? label : label === "Conflicts" ? "with conflicts" : label.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const authored = [...counts].slice(0, 2).map(([name, n]) => n + " " + name).join(" · ");
  const mine = rows.merged.filter(r => r.involved);
  // The project search counts even the viewer's merges missing from its
  // returned page. Remove only those in tracked repos from the hidden count.
  const tracked = new Set(d.trackedRepos.map(repo => repo.toLowerCase()));
  const returned = new Set(d.projectMerged?.items.map(key));
  const overlap = mine.filter(({ pr }) => tracked.has(pr.repo.toLowerCase()) && !returned.has(key(pr))).length;
  // GitHub counts all of the viewer's merges and returns the first. The rest may be in the hidden
  // part of the project search too, so they are not counted twice.
  const involved = filtered ? mine.length : Math.max(mine.length, d.recentlyMerged.total);
  const more = rows.merged.length - mine.length +
    (filtered ? 0 : Math.max(0, hidden(d.projectMerged) - overlap - (involved - mine.length)));
  return {
    needs: { count: rows.needs.length, subtitle: join(requested && requested + " requested", again && again + " to review again") || "Nothing waiting" },
    reviewed: { count: rows.reviewed.length, subtitle: "open, waiting on the author" },
    authored: { count: rows.authored.length, subtitle: authored || "none open" },
    projects: {
      count: rows.projects.length + (filtered ? 0 : hidden(d.projectOpen)), subtitle: "in your projects, updated in the last month",
      capped: hidden(d.projectOpen) > 0, search: d.projectOpen?.searchUrl ? "open" : undefined,
    },
    merged: {
      count: involved + more, subtitle: join(involved && involved + " involving you", more && more + " more") || "No merges",
      capped: hidden(d.projectMerged) > 0 || hidden(d.recentlyMerged) > 0,
      // The search on GitHub has the projects' merges, so it is all of them only when that is the one cut.
      search: hidden(d.projectMerged) > 0 && d.projectMerged?.searchUrl ? "merged" : undefined,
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
        const repo = row.pr.repo.toLowerCase();
        const list = repos.get(repo) ?? [];
        list.push(row);
        repos.set(repo, list);
      }
      for (const [repo, list] of repos) {
        entries.set(section + ":" + repo, { kind: "repo", repo, count: list.length });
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

// Whole-count ticks, on the same scale as the app's activity plots.
export function countScale(max: number) {
  const raw = Math.max(1, max / 4);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = Math.floor(([1, 2, 2.5, 5, 10].find(n => n * magnitude >= raw) ?? 10) * magnitude);
  const top = Math.max(1, Math.ceil(max / step)) * step;
  return { top, ticks: Array.from({ length: top / step + 1 }, (_, i) => i * step) };
}
