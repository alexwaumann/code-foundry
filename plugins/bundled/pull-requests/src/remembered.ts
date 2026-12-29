/**
 * What the pull request pages remember of each repository, in every pull request of it: the
 * reviewers asked last ("reviewers:<repo>"). The pages of the surface share them (rememberShared),
 * which holds 8 KiB of JSON together and refuses any write past that: a full record would keep
 * every later choice from being saved, and say nothing.
 *
 * So each write keeps the record within the limit. The repositories are kept in the order they
 * were last used ("repositories", newest first). When a write does not fit, the reviewers of the
 * repository used longest ago go first, then those of the next one. The value written always
 * stays. The merge method an older version kept ("method:<repo>") is the app's merge dialog's
 * now, and goes with the next write.
 */

export type Kept = Readonly<Record<string, unknown>>;

/** What rememberShared holds for a surface, as JSON. */
export const SHARED_LIMIT = 8 * 1024;

/** The order of use. */
export const ORDER = "repositories";

/** What each repository has, in the order it gives way. */
const KINDS = ["reviewers"] as const;
export type RepositoryValue = (typeof KINDS)[number];

const keyOf = (kind: RepositoryValue, repo: string) => kind + ":" + repo;
const repoOf = (key: string) => /^reviewers:(.+)$/.exec(key)?.[1];
/** What an older version kept and nothing reads now. */
const GONE = /^method:/;
const size = (values: Kept) => new TextEncoder().encode(JSON.stringify(values)).length;

/**
 * The change to `kept` that sets `kind` of `repo` (lower case) to `value`, the repository first in
 * the order of use, and leaves out (null) what has to go for the whole to fit. Null for `value`
 * forgets it.
 */
export function remember(kept: Kept, kind: RepositoryValue, repo: string, value: unknown, limit = SHARED_LIMIT): Record<string, unknown> {
  const name = keyOf(kind, repo);
  const gone = Object.keys(kept).filter((k) => GONE.test(k));
  const next: Record<string, unknown> = Object.fromEntries(Object.entries({ ...kept, [name]: value }).filter(([k, v]) => v !== null && !GONE.test(k)));
  const has = (r: string) => KINDS.some((k) => Object.hasOwn(next, keyOf(k, r)));
  const used = Array.isArray(kept[ORDER]) ? (kept[ORDER] as unknown[]).filter((r): r is string => typeof r === "string") : [];
  // Newest first: this one, then the order kept, then any other with a value (one copied in, say), as the oldest.
  let order = [...new Set([repo, ...used, ...Object.keys(next).flatMap((k) => repoOf(k) ?? [])])].filter(has);
  const change: Record<string, unknown> = { ...Object.fromEntries(gone.map((k) => [k, null])), [name]: value };
  const fits = () => size({ ...next, [ORDER]: order }) <= limit;
  for (const going of KINDS) {
    for (const r of [...order].reverse()) {
      if (fits()) break;
      const key = keyOf(going, r);
      if (key === name || !Object.hasOwn(next, key)) continue;
      delete next[key];
      change[key] = null;
      if (!has(r)) order = order.filter((o) => o !== r);
    }
  }
  change[ORDER] = order;
  return change;
}
