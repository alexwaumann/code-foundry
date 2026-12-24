package main

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

// The repository had a folder of notes, docs/notes, one for each past step. Agents read them as
// if they still held, so it is gone. This keeps it, and what points into it, from coming back,
// in every file and not only in Go.

// notePath is a path into the folder where text names it: at the start of a line, after a space
// or a bracket, or as a link's target. A path that is the whole of a string ("docs/notes/x.md")
// is data: the tests and the mock have made-up repositories with such a file.
var notePath = regexp.MustCompile("(?:^|[\\s(\\[<`*:;,])(?:\\.{1,2}/)*docs/notes/[\\w<{*$-]|\\]\\((?:\\.{1,2}/)*notes/\\w")

// madeUp are the files whose made-up repository has such a path in its text as well.
var madeUp = map[string]string{
	"gui/frontend/mock/patches.ts":                              "a sample patch renames a file there",
	"gui/frontend/mock/prDiff.ts":                               "a sample diff renames a file there",
	"gui/frontend/src/components/diff/PrDiffView.test.tsx":      "a sample diff renames a file there",
	"gui/frontend/src/components/projects/ProjectPage.test.tsx": "a sample sentence lists a file there",
	"gui/frontend/src/components/thread/rows.test.tsx":          "a sample answer names a file there",
}

const noteText = "docs/notes is gone, because its notes were read as if they still held; say the reason in a short comment beside the code, or in the pull request if only the change needs it"

// checkNotes reads every file of the repository at root that git has or would add.
func checkNotes(root string) ([]problem, error) {
	cmd := exec.Command("git", "ls-files", "-z", "--cached", "--others", "--exclude-standard")
	cmd.Dir = root
	list, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("git ls-files: %w", err)
	}
	var out []problem
	for name := range strings.SplitSeq(strings.TrimRight(string(list), "\x00"), "\x00") {
		at := filepath.Join(root, filepath.FromSlash(name))
		// A deleted file is still listed, and a link or a submodule has no text of its own.
		if info, err := os.Lstat(at); errors.Is(err, fs.ErrNotExist) || err == nil && !info.Mode().IsRegular() {
			continue
		}
		text, err := os.ReadFile(at)
		if err != nil {
			return nil, err
		}
		out = append(out, notes(name, text)...)
	}
	return out, nil
}

// notes finds a file in the folder, and the lines of any other that name one.
func notes(name string, text []byte) []problem {
	if within(name, "docs/notes") {
		return []problem{{file: name, line: 1, rule: "notes", text: noteText}}
	}
	if _, ok := madeUp[name]; ok || !bytes.Contains(text, []byte("notes/")) {
		return nil
	}
	var out []problem
	for i, line := range bytes.Split(text, []byte("\n")) {
		if notePath.Match(line) {
			out = append(out, problem{file: name, line: i + 1, rule: "notes", text: noteText})
		}
	}
	return out
}
