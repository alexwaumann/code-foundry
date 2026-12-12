const BINARY = /^Binary files (?:a\/(.+)|\/dev\/null) and (?:b\/(.+)|\/dev\/null) differ$/;

/** Paths of the files the diff calls binary (git's "Binary files a/x and b/x differ"). */
export function binaryPaths(text: string): Set<string> {
  const out = new Set<string>();
  if (!text.includes("\nBinary files ")) return out;
  for (const line of text.split("\n")) {
    const m = BINARY.exec(line);
    const path = m?.[2] ?? m?.[1];
    if (path) out.add(path);
  }
  return out;
}
