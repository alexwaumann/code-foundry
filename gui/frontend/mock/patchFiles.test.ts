import { describe, expect, it } from "vitest";
import { patchFiles } from "./patchFiles";

// The daemon's cases (internal/pageop/pr_patch_files_test.go), so that the mock lists what it lists.
describe("patchFiles", () => {
  const modified = (path: string, added = 1, deleted = 1) => ({ path, status: "modified", added, deleted, binary: false, submodule: false });
  it.each([
    ["nothing", "", [], 0],
    ["lines like headers in a hunk", "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,2 +1,2 @@\n--- a/b\n+++ b/c\n", [modified("a")], 0],
    ["counts left out", "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\n\\ No newline at end of file\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -0,0 +1 @@\n+z\n", [modified("a"), modified("b", 1, 0)], 0],
    ["added and deleted", "diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1,2 @@\n+a\n+b\ndiff --git a/o b/o\ndeleted file mode 100755\n--- a/o\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n",
      [{ ...modified("n", 2, 0), status: "added" }, { ...modified("o", 0, 1), status: "deleted" }], 0],
    ["renamed alone, with spaces", "diff --git a/my old b/my new\nsimilarity index 100%\nrename from my old\nrename to my new\n", [{ ...modified("my new", 0, 0), oldPath: "my old", status: "renamed" }], 0],
    ["a name with a space, binary", "diff --git a/a b.txt b/a b.txt\nnew file mode 100644\nBinary files /dev/null and b/a b.txt differ\n", [{ ...modified("a b.txt", 0, 0), status: "added", binary: true }], 0],
    ["quoted names", "diff --git \"a/t\\303\\251\\tx\" \"b/t\\303\\251\\tx\"\n--- \"a/t\\303\\251\\tx\"\n+++ \"b/t\\303\\251\\tx\"\n@@ -1 +1 @@\n-a\n+b\n", [modified("té\tx")], 0],
    ["a name that is not UTF-8", "diff --git \"a/\\377\" \"b/\\377\"\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/ok b/ok\n@@ -1 +1 @@\n-a\n+b\n", [modified("ok")], 1],
    ["a file that became a link", "diff --git a/l b/l\nold mode 100644\nnew mode 120000\n", [{ ...modified("l", 0, 0), status: "type-changed", baseMode: "100644", headMode: "120000" }], 0],
    ["a repository inside", "diff --git a/sub b/sub\nindex 1..2 160000\n--- a/sub\n+++ b/sub\n@@ -1 +1 @@\n-Subproject commit 1\n+Subproject commit 2\n", [{ ...modified("sub"), submodule: true }], 0],
  ])("%s", (_, patch, files, skipped) => {
    expect(patchFiles(patch)).toEqual({ files, skipped });
  });
});
