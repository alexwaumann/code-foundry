/** What the picker of recent dictations shows, as pure functions (docs/notes/dictation-recent.md). */
import type { RecentDictation } from "@/api/picker";
import { DAY, formatAge, formatDuration, SECOND } from "@/lib/duration";

/** Lower case with no accents, as people type a search. */
function plain(s: string): string {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** The dictations whose words or app have every word of the search, in the order they came. */
export function searchDictations(items: readonly RecentDictation[], query: string): RecentDictation[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return items.filter((d) => {
    const hay = plain(`${d.text}\n${d.app}`);
    return words.every((w) => hay.includes(w));
  });
}

const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** Whole days between two times on the calendar here; a day may be an hour short or long. */
function daysBetween(atMs: number, now: number): number {
  return Math.round((midnight(now) - midnight(atMs)) / DAY);
}

/** A day's heading: "Today", "Yesterday", then its weekday, then its date. */
export function dayHeading(atMs: number, now: number): string {
  const days = daysBetween(atMs, now);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  const d = new Date(atMs);
  return days < 7 ? d.toLocaleDateString([], { weekday: "long" }) : d.toLocaleDateString([], { month: "long", day: "numeric" });
}

export interface DayGroup {
  heading: string;
  items: RecentDictation[];
}

/** The dictations by day, newest first. */
export function byDay(items: readonly RecentDictation[], now: number): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const d of items) {
    const heading = dayHeading(d.atMs, now);
    const last = groups.at(-1);
    if (last?.heading === heading) last.items.push(d);
    else groups.push({ heading, items: [d] });
  }
  return groups;
}

/** When, in a row: how long ago today, and the time of day under another day's heading. */
export function dictationTime(atMs: number, now: number): string {
  if (daysBetween(atMs, now) <= 0) return formatAge(atMs, now, { hours: true, minutes: true });
  return new Date(atMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Under the whole text: what became of it when it was not simply pasted, its app, and its length. */
export function dictationDetail(d: RecentDictation): string {
  const length = `${formatDuration(Math.max(d.seconds, 1) * SECOND, { minutes: true, seconds: true })} of speech`;
  const parts = [d.app, length].filter(Boolean);
  if (d.fate === "copied") return ["Left on the clipboard", ...parts].join(" · ");
  if (d.fate === "lost") return ["Not pasted", ...parts].join(" · ");
  return parts.join(" · ");
}

/** The dictation `by` rows from `id`, stopping at the ends; the first when `id` is not among them. */
export function step(items: readonly RecentDictation[], id: number | null, by: number): number | null {
  const at = items.findIndex((d) => d.id === id);
  if (at < 0) return items[0]?.id ?? null;
  return items[Math.max(0, Math.min(items.length - 1, at + by))]?.id ?? null;
}
