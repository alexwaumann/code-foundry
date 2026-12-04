/**
 * Telling same-named projects apart: two registered folders can share a name (two `api`
 * checkouts in different parents), and a list that shows only names shows them as one.
 */

/** What nameHint reads of a project. */
export interface NamedProject {
  id: string;
  name: string;
  path: string;
}

const segments = (path: string): string[] => path.split("/").filter((s) => s !== "");

/**
 * The hint shown after a project's name: "" when no other project has its name (compared
 * case-insensitively); else the shortest run of trailing path segments, parent and folder at
 * least, that no other project of that name ends with ("work/api" beside "personal/api";
 * "a/x/api" beside "b/x/api"). The folder is included because a renamed project's name is
 * not its folder's. Computed over every registered project, not a filtered list, so the hint
 * does not change while filtering.
 */
export function nameHint(projects: readonly NamedProject[], id: string): string {
  const me = projects.find((p) => p.id === id);
  if (!me?.path) return "";
  const name = me.name.toLowerCase();
  const others = projects.filter((p) => p.id !== id && p.name.toLowerCase() === name).map((p) => segments(p.path));
  if (others.length === 0) return "";
  const mine = segments(me.path);
  const tail = (segs: readonly string[], n: number) => segs.slice(-n).join("/");
  for (let n = Math.min(2, mine.length); n <= mine.length; n++) {
    const hint = tail(mine, n);
    if (!others.some((o) => o.length >= n && tail(o, n) === hint)) return hint;
  }
  return mine.join("/");
}
