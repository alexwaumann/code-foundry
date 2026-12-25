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
    // As git diff wrote them: a tab after a name with a space, a type change as a deletion and an addition.
    ["an added name with a space", "diff --git a/added file.txt b/added file.txt\nnew file mode 100644\nindex 0000000..3e75765\n--- /dev/null\n+++ b/added file.txt\t\n@@ -0,0 +1 @@\n+new\n", [{ ...modified("added file.txt", 1, 0), status: "added" }], 0],
    ["a deleted name with a space", "diff --git a/del me.txt b/del me.txt\ndeleted file mode 100644\nindex 286c5f5..0000000\n--- a/del me.txt\t\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n", [{ ...modified("del me.txt", 0, 1), status: "deleted" }], 0],
    ["a changed name with a space", "diff --git a/foo bar.txt b/foo bar.txt\nindex 814f4a4..4c7442b 100644\n--- a/foo bar.txt\t\n+++ b/foo bar.txt\t\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n", [modified("foo bar.txt")], 0],
    ["a quoted name with a space", "diff --git \"a/tab\\t\\303\\251 x.txt\" \"b/tab\\t\\303\\251 x.txt\"\nindex bca70f3..d169a2f 100644\n--- \"a/tab\\t\\303\\251 x.txt\"\t\n+++ \"b/tab\\t\\303\\251 x.txt\"\t\n@@ -1 +1 @@\n-q\n+q2\n", [modified("tab\té x.txt")], 0],
    ["a file that became a link", "diff --git a/link me b/link me\ndeleted file mode 100644\nindex eb5a316..0000000\n--- a/link me\t\n+++ /dev/null\n@@ -1 +0,0 @@\n-target\ndiff --git a/link me b/link me\nnew file mode 120000\nindex 0000000..dab8c79\n--- /dev/null\n+++ b/link me\t\n@@ -0,0 +1 @@\n+plain.txt\n\\ No newline at end of file\n", [{ ...modified("link me"), status: "type-changed", baseMode: "100644", headMode: "120000" }], 0],
    ["a link that became a file", "diff --git a/link me b/link me\ndeleted file mode 120000\nindex dab8c79..0000000\n--- a/link me\t\n+++ /dev/null\n@@ -1 +0,0 @@\n-plain.txt\n\\ No newline at end of file\ndiff --git a/link me b/link me\nnew file mode 100644\nindex 0000000..9eb589a\n--- /dev/null\n+++ b/link me\t\n@@ -0,0 +1 @@\n+back\n", [{ ...modified("link me"), status: "type-changed", baseMode: "120000", headMode: "100644" }], 0],
    ["a deleted name and an added one", "diff --git a/del me.txt b/del me.txt\ndeleted file mode 100644\nindex 286c5f5..0000000\n--- a/del me.txt\t\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\ndiff --git a/added file.txt b/added file.txt\nnew file mode 100644\nindex 0000000..3e75765\n--- /dev/null\n+++ b/added file.txt\t\n@@ -0,0 +1 @@\n+new\n", [{ ...modified("del me.txt", 0, 1), status: "deleted" }, { ...modified("added file.txt", 1, 0), status: "added" }], 0],
    ["a repository inside", "diff --git a/sub b/sub\nindex 1..2 160000\n--- a/sub\n+++ b/sub\n@@ -1 +1 @@\n-Subproject commit 1\n+Subproject commit 2\n", [{ ...modified("sub"), submodule: true }], 0],
  ])("%s", (_, patch, files, skipped) => {
    expect(patchFiles(patch)).toEqual({ files, skipped });
  });
});
