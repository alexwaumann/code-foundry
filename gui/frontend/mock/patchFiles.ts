/**
 * A pull request's files, read from its patch as the daemon reads them for diff.get
 * (internal/pageop/pr_patch_files.go): names, how each changed and how many lines, in the
 * patch's order. A file whose name is not valid UTF-8 is counted in skipped and left out.
 */
import type { ComparedFile } from "../src/pagelib/operations";

type File = Omit<ComparedFile, "baseEtag" | "headEtag">;

const utf8 = new TextDecoder("utf-8", { fatal: true });
const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** A name as Git quotes one with characters it does not write as they are; null when its bytes are not UTF-8. */
function unquote(name: string): string | null {
  if (name.length < 2 || !name.startsWith('"') || !name.endsWith('"')) return name;
  const bytes: number[] = [];
  const body = name.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const c = body[i] ?? "";
    if (c !== "\\") {
      bytes.push(...new TextEncoder().encode(c));
      continue;
    }
    const next = body[i + 1] ?? "";
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else if (next in ESCAPES) {
      bytes.push(ESCAPES[next] ?? 0);
      i++;
    } else return name;
  }
  try {
    return utf8.decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

/** The two names of "diff --git a/x b/y", without a/ and b/ (pageop gitHeaderPaths). */
function headerPaths(rest: string): [string | null, string | null] | null {
  if (rest.startsWith('"')) {
    let end = -1;
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === "\\") i++;
      else if (rest[i] === '"') { end = i; break; }
    }
    if (end < 0) return null;
    return [unquote(rest.slice(0, end + 1))?.replace(/^a\//, "") ?? null, unquote(rest.slice(end + 1).replace(/^ /, ""))?.replace(/^b\//, "") ?? null];
  }
  if (rest.endsWith('"')) {
    const start = rest.lastIndexOf(' "');
    if (start < 0) return null;
    return [rest.slice(0, start).replace(/^a\//, ""), unquote(rest.slice(start + 1))?.replace(/^b\//, "") ?? null];
  }
  const half = (rest.length - 1) / 2;
  if (rest.length % 2 === 1 && rest[half] === " " && rest.startsWith("a/") && rest.slice(half + 1, half + 3) === "b/" && rest.slice(2, half) === rest.slice(half + 3)) {
    return [rest.slice(2, half), rest.slice(half + 3)];
  }
  const cut = rest.indexOf(" b/");
  return cut < 0 ? null : [rest.slice(0, cut).replace(/^a\//, ""), rest.slice(cut + 3)];
}

function hunkCounts(line: string): [number, number] {
  const fields = line.split(/\s+/);
  const count = (r = "") => {
    const comma = r.indexOf(",");
    if (comma < 0) return 1;
    const v = Number(r.slice(comma + 1));
    return Number.isInteger(v) && v >= 0 ? v : 0;
  };
  return fields.length < 3 ? [0, 0] : [count(fields[1]), count(fields[2])];
}

export function patchFiles(patch: string): { files: File[]; skipped: number } {
  const files: File[] = [];
  let skipped = 0;
  let f: File | null = null;
  let oldMode = "", newMode = "", bad = false, baseLeft = 0, headLeft = 0;
  const set = (key: "path" | "oldPath", name: string | null) => {
    if (!f) return;
    if (name === null) bad = true;
    else f[key] = name;
  };
  // The file before f, if it was deleted: Git writes a file that turns into a symlink or a
  // repository, or back, as its deletion and then its addition, and a checkout lists it once.
  let deleted = { path: "", mode: "", listed: false };
  const done = () => {
    if (!f) return;
    if (oldMode && newMode && oldMode !== newMode) {
      f.baseMode = oldMode;
      f.headMode = newMode;
    }
    if (f.binary) f.added = f.deleted = 0;
    const pair = f.status === "added" && deleted.path !== "" && deleted.path === f.path;
    const g = files.at(-1);
    if (pair && deleted.listed && g) {
      Object.assign(g, { status: "type-changed", path: f.path, added: f.added, binary: g.binary || f.binary, submodule: g.submodule || f.submodule });
      delete g.oldPath;
      if (deleted.mode !== newMode) Object.assign(g, { baseMode: deleted.mode, headMode: newMode });
    } else if (pair) {
      // Its deletion was counted in skipped already.
    } else if (bad || !f.path) skipped++;
    else files.push(f);
    deleted = f.status === "deleted" && !pair ? { path: f.path, mode: oldMode, listed: !bad && !!f.path } : { path: "", mode: "", listed: false };
    f = null;
  };
  // A name on a "---" or "+++" line: Git writes a tab after one with a space in it.
  const fileName = (line: string) => line.slice(4).replace(/\t$/, "");
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (let line of lines) {
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (f && (baseLeft > 0 || headLeft > 0)) {
      if (line.startsWith("\\")) continue;
      if (line.startsWith("+")) { f.added++; headLeft--; continue; }
      if (line.startsWith("-")) { f.deleted++; baseLeft--; continue; }
      if (line.startsWith(" ") || line === "") { baseLeft--; headLeft--; continue; }
      baseLeft = headLeft = 0;
    }
    if (line.startsWith("diff --git ")) {
      done();
      f = { path: "", status: "modified", added: 0, deleted: 0, binary: false, submodule: false };
      oldMode = newMode = "";
      bad = false;
      const names = headerPaths(line.slice("diff --git ".length));
      if (names) { set("oldPath", names[0]); set("path", names[1]); }
      continue;
    }
    const at: File | null = f;
    if (!at) continue;
    const after = (prefix: string) => line.slice(prefix.length);
    if (line.startsWith("@@ ")) [baseLeft, headLeft] = hunkCounts(line);
    else if (line.startsWith("new file mode ")) { at.status = "added"; newMode = after("new file mode "); at.submodule ||= newMode === "160000"; }
    else if (line.startsWith("deleted file mode ")) { at.status = "deleted"; oldMode = after("deleted file mode "); at.submodule ||= oldMode === "160000"; }
    else if (line.startsWith("old mode ")) oldMode = after("old mode ");
    else if (line.startsWith("new mode ")) newMode = after("new mode ");
    else if (line.startsWith("index ")) { const mode = after("index ").split(" ")[1]; at.submodule ||= mode === "160000"; }
    else if (line.startsWith("rename from ") || line.startsWith("copy from ")) {
      at.status = line.startsWith("copy ") ? "copied" : "renamed";
      set("oldPath", unquote(line.slice(line.indexOf(" from ") + 6)));
    } else if (line.startsWith("rename to ") || line.startsWith("copy to ")) set("path", unquote(line.slice(line.indexOf(" to ") + 4)));
    else if (line.startsWith("--- ")) { const name = fileName(line); if (name !== "/dev/null") set("oldPath", unquote(name)?.replace(/^a\//, "") ?? null); }
    else if (line.startsWith("+++ ")) { const name = fileName(line); if (name !== "/dev/null") set("path", unquote(name)?.replace(/^b\//, "") ?? null); }
    else if (line.startsWith("Binary files ") || line === "GIT binary patch") at.binary = true;
  }
  done();
  for (const g of files) {
    if (g.status === "deleted") { g.path = g.oldPath ?? g.path; delete g.oldPath; }
    else if (g.status !== "renamed" && g.status !== "copied") delete g.oldPath;
  }
  return { files, skipped };
}
