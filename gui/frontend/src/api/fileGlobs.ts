/** Whether a file view that is for some files only draws the file at a path: its name matches the
 * pattern that the daemon made of the manifest's globs (hostkit.FileGlobsPattern). "" is every
 * file.
 *
 * The flags are "isu", which with Go's (?is) agree on every name in
 * pluginsdk/unstable/hostkit/testdata/file_globs.json: u for Unicode's simple case folding (the
 * Kelvin sign is k) and for ? as one code point, s for a newline in a name. The daemon refuses
 * the page a file outside them, so this only has to say what it says.
 *
 * One pattern gives one function, so that a surface that a plugin event sends again compares
 * equal (useShallow) and what depends on the chosen surface does not run again. There are as many
 * as there are manifests with files. A glob has at most two *, so the worst name takes about a
 * millisecond and a result needs no cache. */
export function fileMatcher(pattern: string): (path: string) => boolean {
  let matches = matchers.get(pattern);
  if (!matches) {
    matches = compile(pattern);
    matchers.set(pattern, matches);
  }
  return matches;
}

const matchers = new Map<string, (path: string) => boolean>();

function compile(pattern: string): (path: string) => boolean {
  if (!pattern) return () => true;
  let re: RegExp;
  try {
    re = new RegExp(pattern, "isu");
  } catch {
    return () => false; // the daemon made it: nothing that it refuses is matched here
  }
  return (path) => re.test(path.slice(path.lastIndexOf("/") + 1));
}

/** The one array for these globs, for the reason above. */
export function sameFiles(files: readonly string[]): readonly string[] {
  const key = files.join("\n");
  let same = lists.get(key);
  if (!same) {
    same = Object.freeze([...files]);
    lists.set(key, same);
  }
  return same;
}

const lists = new Map<string, readonly string[]>();
