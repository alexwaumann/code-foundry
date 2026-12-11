/**
 * The no-project composer's "or pick" line: which projects and workspaces it offers, and
 * how many of them fit on its one line.
 */

/** A place the line offers: a project or a workspace, by id. */
export type RecentPlace = { kind: "project"; id: string } | { kind: "workspace"; id: string };

/** How many places the line offers at most. */
export const RECENT_PLACES = 3;

/** What recentPlaces reads of a thread. */
export interface PlaceUse {
  projectId: string;
  workspaceId: string;
  lastActivityAtMs: number | null;
  createdAtMs: number | null;
}

/**
 * The places most recently worked in, most recent first, at most `limit`: a thread in a
 * workspace counts for the workspace, any other for its project (its primary); a thread
 * without a project counts for nothing. A thread's time is its last activity, else its
 * creation. Places no longer registered are skipped. Fewer than `limit` worked in: the rest
 * come from the registry, projects in its order, then workspaces.
 */
export function recentPlaces(threads: readonly PlaceUse[], projects: readonly string[], workspaces: readonly string[], limit = RECENT_PLACES): RecentPlace[] {
  const knownProject = new Set(projects);
  const knownWorkspace = new Set(workspaces);
  const latest = new Map<string, { place: RecentPlace; at: number }>();
  for (const t of threads) {
    let place: RecentPlace;
    if (t.workspaceId) {
      if (!knownWorkspace.has(t.workspaceId)) continue;
      place = { kind: "workspace", id: t.workspaceId };
    } else {
      if (!t.projectId || !knownProject.has(t.projectId)) continue;
      place = { kind: "project", id: t.projectId };
    }
    const key = placeKey(place);
    const at = t.lastActivityAtMs ?? t.createdAtMs ?? 0;
    const seen = latest.get(key);
    if (!seen || at > seen.at) latest.set(key, { place, at });
  }
  const out = [...latest.values()].sort((a, b) => b.at - a.at).map((e) => e.place);
  const fill: RecentPlace[] = [...projects.map((id) => ({ kind: "project" as const, id })), ...workspaces.map((id) => ({ kind: "workspace" as const, id }))];
  for (const p of fill) {
    if (out.length >= limit) break;
    if (!latest.has(placeKey(p))) out.push(p);
  }
  return out.slice(0, limit);
}

/** A place as one string: the project id, or "ws:<workspace id>" (lib/compose draftKey's spelling). */
export function placeKey(p: RecentPlace): string {
  return p.kind === "workspace" ? `ws:${p.id}` : p.id;
}

/** The inverse of placeKey. */
export function placeOf(key: string): RecentPlace {
  return key.startsWith("ws:") ? { kind: "workspace", id: key.slice(3) } : { kind: "project", id: key };
}

/** The widths fitPlaces weighs, in px. */
export interface PlaceWidths {
  /** The room the line has. */
  avail: number;
  /** The lead ("or pick"). */
  lead: number;
  /** Each entry at its natural width, in order. */
  entries: readonly number[];
  /** The gap between neighbours. */
  gap: number;
}

/**
 * How many entries the line shows, first ones first, so it stays on one line: all that fit
 * after the lead, at least one. `squeeze`: even that one does not fit whole, so its name is
 * cut with an ellipsis.
 */
export function fitPlaces(w: PlaceWidths): { count: number; squeeze: boolean } {
  if (w.entries.length === 0) return { count: 0, squeeze: false };
  let used = w.lead;
  let count = 0;
  for (const e of w.entries) {
    // Half a pixel of slack: measured widths are fractional.
    if (used + w.gap + e > w.avail + 0.5) break;
    used += w.gap + e;
    count++;
  }
  if (count > 0) return { count, squeeze: false };
  return { count: 1, squeeze: true };
}
