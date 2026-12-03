/** The palette's go-to pages' list keys (components/palette/GotoList.tsx). */

/** The key `dir` rows from `key` among `keys`, wrapping; the first (or last) when `key` is not listed; "" for none. */
export function stepKey(keys: readonly string[], key: string, dir: 1 | -1): string {
  if (keys.length === 0) return "";
  const at = keys.indexOf(key);
  if (at < 0) return (dir === 1 ? keys[0] : keys.at(-1)) ?? "";
  return keys[(at + dir + keys.length) % keys.length] ?? "";
}
