package pageop

import (
	"encoding/json"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A pull request's files are read from its patch as Git writes it: the names of a rename, a
// copy or a deleted file, quoted names, modes, binary files and repositories, and lines that
// look like headers inside a hunk.
func TestPatchFiles(t *testing.T) {
	type file = pageapi.ComparedFile
	for name, tc := range map[string]struct {
		patch   string
		want    []file
		skipped int
	}{
		"nothing": {"", []file{}, 0},
		"a change": {"diff --git a/a.go b/a.go\nindex 1..2 100644\n--- a/a.go\n+++ b/a.go\n@@ -1,3 +1,3 @@\n x\n-y\n+z\n w\n",
			[]file{{Path: "a.go", Status: pageapi.FileModified, Added: 1, Deleted: 1}}, 0},
		"lines like headers in a hunk": {"diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,2 +1,2 @@\n--- a/b\n+++ b/c\n",
			[]file{{Path: "a", Status: pageapi.FileModified, Added: 1, Deleted: 1}}, 0},
		"counts left out": {"diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\n\\ No newline at end of file\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -0,0 +1 @@\n+z\n",
			[]file{{Path: "a", Status: pageapi.FileModified, Added: 1, Deleted: 1}, {Path: "b", Status: pageapi.FileModified, Added: 1}}, 0},
		"added and deleted": {"diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1,2 @@\n+a\n+b\ndiff --git a/o b/o\ndeleted file mode 100755\n--- a/o\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n",
			[]file{{Path: "n", Status: pageapi.FileAdded, Added: 2}, {Path: "o", Status: pageapi.FileDeleted, Deleted: 1}}, 0},
		"renamed with a change": {"diff --git a/x/old b/y/new\nsimilarity index 90%\nrename from x/old\nrename to y/new\n--- a/x/old\n+++ b/y/new\n@@ -1 +1 @@\n-a\n+b\n",
			[]file{{Path: "y/new", OldPath: "x/old", Status: pageapi.FileRenamed, Added: 1, Deleted: 1}}, 0},
		"renamed alone, with spaces": {"diff --git a/my old b/my new\nsimilarity index 100%\nrename from my old\nrename to my new\n",
			[]file{{Path: "my new", OldPath: "my old", Status: pageapi.FileRenamed}}, 0},
		"copied": {"diff --git a/a b/b\nsimilarity index 100%\ncopy from a\ncopy to b\n",
			[]file{{Path: "b", OldPath: "a", Status: pageapi.FileCopied}}, 0},
		"a name with a space, not renamed": {"diff --git a/a b.txt b/a b.txt\nnew file mode 100644\nindex 0..1\nBinary files /dev/null and b/a b.txt differ\n",
			[]file{{Path: "a b.txt", Status: pageapi.FileAdded, Binary: true}}, 0},
		"quoted names": {"diff --git \"a/t\\303\\251\\tx\" \"b/t\\303\\251\\tx\"\n--- \"a/t\\303\\251\\tx\"\n+++ \"b/t\\303\\251\\tx\"\n@@ -1 +1 @@\n-a\n+b\n",
			[]file{{Path: "té\tx", Status: pageapi.FileModified, Added: 1, Deleted: 1}}, 0},
		"a name that is not UTF-8": {"diff --git \"a/\\377\" \"b/\\377\"\n--- \"a/\\377\"\n+++ \"b/\\377\"\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/ok b/ok\n--- a/ok\n+++ b/ok\n@@ -1 +1 @@\n-a\n+b\n",
			[]file{{Path: "ok", Status: pageapi.FileModified, Added: 1, Deleted: 1}}, 1},
		"a mode": {"diff --git a/run b/run\nold mode 100644\nnew mode 100755\n",
			[]file{{Path: "run", Status: pageapi.FileModified, BaseMode: "100644", HeadMode: "100755"}}, 0},
		"a file that became a link": {"diff --git a/l b/l\nold mode 100644\nnew mode 120000\n--- a/l\n+++ b/l\n@@ -1 +1 @@\n-text\n+target\n",
			[]file{{Path: "l", Status: pageapi.FileTypeChanged, BaseMode: "100644", HeadMode: "120000", Added: 1, Deleted: 1}}, 0},
		"a repository inside": {"diff --git a/sub b/sub\nindex 1..2 160000\n--- a/sub\n+++ b/sub\n@@ -1 +1 @@\n-Subproject commit 1\n+Subproject commit 2\n",
			[]file{{Path: "sub", Status: pageapi.FileModified, Submodule: true, Added: 1, Deleted: 1}}, 0},
		"a binary patch": {"diff --git a/i.png b/i.png\nindex 1..2 100644\nGIT binary patch\nliteral 3\nKcmZ?l\n\nliteral 0\nHcmV?d00001\n\n",
			[]file{{Path: "i.png", Status: pageapi.FileModified, Binary: true}}, 0},
		"cut in a hunk": {"diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,9 +1,9 @@\n-a\n+b\n c",
			[]file{{Path: "a", Status: pageapi.FileModified, Added: 1, Deleted: 1}}, 0},
		"carriage returns": {"diff --git a/a b/a\r\n--- a/a\r\n+++ b/a\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n",
			[]file{{Path: "a", Status: pageapi.FileModified, Added: 1, Deleted: 1}}, 0},
	} {
		t.Run(name, func(t *testing.T) {
			got, skipped := patchFiles(tc.patch)
			g, _ := json.Marshal(got)
			w, _ := json.Marshal(tc.want)
			if string(g) != string(w) || skipped != tc.skipped {
				t.Errorf("got %s, %d skipped\nwant %s, %d", g, skipped, w, tc.skipped)
			}
		})
	}
}
