/** The palette's go-to pages' list keys (components/palette/GotoList.tsx). */

/** The key `dir` rows from `key` among `keys`, wrapping; the first (or last) when `key` is not listed; "" for none. */
export function stepKey(keys: readonly string[], key: string, dir: 1 | -1): string {
  if (keys.length === 0) return "";
  const at = keys.indexOf(key);
  if (at < 0) return (dir === 1 ? keys[0] : keys.at(-1)) ?? "";
  return keys[(at + dir + keys.length) % keys.length] ?? "";
}

/** A line of the list: a group's title, or the row of items[index]. */
export type GotoLine = { title: string } | { index: number };

/** The lines of items: each run of one group starts with its title. */
export function gotoLines<T>(items: readonly T[], groupOf?: (item: T) => string): GotoLine[] {
  if (!groupOf) return items.map((_, index) => ({ index }));
  const lines: GotoLine[] = [];
  let group: string | null = null;
  items.forEach((item, index) => {
    const g = groupOf(item);
    if (g !== group && g !== "") lines.push({ title: g });
    group = g;
    lines.push({ index });
  });
  return lines;
}

/** Whether a line is a group's title, which the keys and the row count pass over. */
export function isTitle(line: GotoLine | undefined): line is { title: string } {
  return line !== undefined && "title" in line;
}
