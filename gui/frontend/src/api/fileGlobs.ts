/** Whether a file view that is for some files only draws the file at a path: its name matches the
 * pattern that the daemon made of the manifest's globs (hostkit.FileGlobsPattern). "" is every
 * file.
 *
 * The flags are "isu", which with Go's (?is) agree on every name in
 * pluginsdk/unstable/hostkit/testdata/file_globs.json: u for Unicode's simple case folding (the
 * Kelvin sign is k) and for ? as one code point, s for a newline in a name. The daemon refuses
 * the page a file outside them, so this only has to say what it says. */
export function fileMatcher(pattern: string): (path: string) => boolean {
  if (!pattern) return () => true;
  let re: RegExp;
  try {
    re = new RegExp(pattern, "isu");
  } catch {
    return () => false; // the daemon made it: nothing that it refuses is matched here
  }
  // A view is drawn many times a second, and a pattern with three * takes milliseconds on a long
  // name that it does not match.
  const seen = new Map<string, boolean>();
  return (path) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    let hit = seen.get(name);
    if (hit === undefined) {
      if (seen.size >= 256) seen.clear();
      hit = re.test(name);
      seen.set(name, hit);
    }
    return hit;
  };
}
