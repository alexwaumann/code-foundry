import { describe, expect, it } from "vitest";
import type { DiffFile } from "../Diff";
import { blankContext, fileOf, linesOf, sectionText } from "./patch";
import { cutPatch, sectionsOf } from "./patchFiles";

const git = [
  "diff --git a/a.ts b/a.ts", "index 1..2 100644", "--- a/a.ts", "+++ b/a.ts", "@@ -1,2 +1,2 @@", " same", "-diff --git a/x b/x", "+two\r", "\\ No newline at end of file",
  "diff --git a/old.ts b/new.ts", "similarity index 100%", "rename from old.ts", "rename to new.ts",
  "diff --git a/pic.png b/pic.png", "new file mode 100644", "index 0..3", "Binary files /dev/null and b/pic.png differ",
  "diff --git a/gone.ts b/gone.ts", "deleted file mode 100644", "--- a/gone.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-x", "",
].join("\n");

const files = async (text: string) => (await cutPatch(text, () => true)) as DiffFile[];

describe("cutPatch", () => {
  it("cuts a git patch into its files and keeps their text as it was", async () => {
    const found = await files(git);
    expect(found).toMatchObject([
      { path: "a.ts", status: "modified", added: 1, deleted: 1, binary: false },
      { path: "new.ts", oldPath: "old.ts", status: "renamed", added: 0, deleted: 0 },
      { path: "pic.png", status: "added", binary: true },
      { path: "gone.ts", status: "deleted", deleted: 1 },
    ]);
    expect(found.map(({ patch }) => patch).join("")).toBe(git);
  });

  it("reads an empty line in a hunk as the blank context line an editor stripped, as a plain diff's section does, and keeps the text as it was", async () => {
    const stripped = ["diff --git a/a.ts b/a.ts", "index 1..2 100644", "--- a/a.ts", "+++ b/a.ts", "@@ -1,4 +1,4 @@", " one", "", "-three", "+THREE", " four", ""].join("\n");
    const [file] = await files(stripped);
    expect(file).toMatchObject({ path: "a.ts", added: 1, deleted: 1, patch: stripped });
    const section = sectionsOf(stripped)[0];
    const read = section && fileOf(section.text, section.git);
    const lines = linesOf(stripped).slice(0, -1);
    const mended = fileOf(sectionText(lines, 0, lines.length), true);
    expect(read).toMatchObject({ problem: null, lines: 5 });
    expect(read?.fileDiff?.hunks.map((h) => [h.deletionCount, h.additionCount, h.unifiedLineCount])).toEqual(mended?.fileDiff?.hunks.map((h) => [h.deletionCount, h.additionCount, h.unifiedLineCount]));
    // A line end of its own stays, and nothing past the hunk is read as one of its lines.
    expect(blankContext("@@ -1,2 +1,2 @@\r\n x\r\n\r\n\n")).toBe("@@ -1,2 +1,2 @@\r\n x\r\n \r\n\n");
    expect(blankContext("@@ -1 +1 @@\n-a\n+b\n\n")).toBe("@@ -1 +1 @@\n-a\n+b\n\n");
  });

  it("has both modes of a file whose mode changed, and of no other", async () => {
    const patch = "diff --git a/a.sh b/a.sh\nold mode 100644\nnew mode 100755\ndiff --git a/b.sh b/b.sh\nnew file mode 100755\nindex 0..1\n--- /dev/null\n+++ b/b.sh\n@@ -0,0 +1 @@\n+x\n";
    const [a, b] = await files(patch);
    expect(a).toMatchObject({ path: "a.sh", baseMode: "100644", headMode: "100755" });
    expect(b).not.toHaveProperty("headMode");
  });

  it("reads a patch that git did not write", async () => {
    expect(await files("Only in b: c\n--- a.txt\t2026-01-01\n+++ b.txt\t2026-01-02\n@@ -1 +1 @@\n-x\n+y\n--- /dev/null\n+++ c.txt\n@@ -0,0 +1 @@\n+z\n")).toMatchObject([
      { path: "b.txt", status: "modified", added: 1, deleted: 1 }, { path: "c.txt", status: "added", added: 1 },
    ]);
  });

  it("has no files for a text that is no patch", async () => {
    expect(await files("")).toEqual([]);
    expect(sectionsOf("hello\n")).toEqual([]);
  });
});
