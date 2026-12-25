package pageop

import (
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// patchFiles is what a pull request's patch, as GitHub writes it (git diff with its headers),
// says of each file: its name, how it changed and how many lines, in the patch's order. A file
// whose name is not valid UTF-8 is counted in skipped and left out, as a checkout's are. The
// last file of a patch that GitHub cut has the lines that arrived.
func patchFiles(patch string) (files []pageapi.ComparedFile, skipped int) {
	files = []pageapi.ComparedFile{}
	var f *pageapi.ComparedFile
	var oldMode, newMode string
	var bad bool
	// What is left of the hunk being read: a line there is never a header, whatever it begins with.
	var baseLeft, headLeft int
	// The file before f, if it was deleted: Git writes a file that turns into a symlink or a
	// repository, or back, as its deletion and then its addition, and a checkout's list has it
	// once, as a type change.
	var deleted struct {
		path, mode string
		listed     bool
	}
	done := func() {
		if f == nil {
			return
		}
		if oldMode != "" && newMode != "" && oldMode != newMode {
			f.BaseMode, f.HeadMode = oldMode, newMode
		}
		if f.Binary {
			f.Added, f.Deleted = 0, 0
		}
		pair := f.Status == pageapi.FileAdded && deleted.path != "" && deleted.path == f.Path
		switch {
		case pair && deleted.listed:
			g := &files[len(files)-1]
			g.Status, g.Path, g.OldPath = pageapi.FileTypeChanged, f.Path, ""
			g.Added, g.Binary, g.Submodule = f.Added, g.Binary || f.Binary, g.Submodule || f.Submodule
			if deleted.mode != newMode {
				g.BaseMode, g.HeadMode = deleted.mode, newMode
			}
		case pair:
			// Its deletion was counted in skipped already.
		case bad || f.Path == "":
			skipped++
		default:
			files = append(files, *f)
		}
		deleted.path, deleted.mode, deleted.listed = "", "", false
		if f.Status == pageapi.FileDeleted && !pair {
			deleted.path, deleted.mode, deleted.listed = f.Path, oldMode, !bad && f.Path != ""
		}
		f = nil
	}
	for line := range strings.Lines(patch) {
		line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
		if baseLeft > 0 || headLeft > 0 {
			switch {
			case strings.HasPrefix(line, "\\"): // \ No newline at end of file
				continue
			case strings.HasPrefix(line, "+"):
				f.Added++
				headLeft--
				continue
			case strings.HasPrefix(line, "-"):
				f.Deleted++
				baseLeft--
				continue
			case strings.HasPrefix(line, " "), line == "":
				baseLeft--
				headLeft--
				continue
			}
			baseLeft, headLeft = 0, 0 // the hunk ended early: a cut patch
		}
		if rest, ok := strings.CutPrefix(line, "diff --git "); ok {
			done()
			f = &pageapi.ComparedFile{Status: pageapi.FileModified}
			oldMode, newMode, bad = "", "", false
			if a, b, ok := gitHeaderPaths(rest); ok {
				bad = !setPath(&f.OldPath, a) || !setPath(&f.Path, b)
			}
			continue
		}
		if f == nil {
			continue
		}
		switch {
		case strings.HasPrefix(line, "@@ "):
			baseLeft, headLeft = hunkCounts(line)
		case strings.HasPrefix(line, "new file mode "):
			f.Status, newMode = pageapi.FileAdded, strings.TrimPrefix(line, "new file mode ")
			f.Submodule = f.Submodule || newMode == "160000"
		case strings.HasPrefix(line, "deleted file mode "):
			f.Status, oldMode = pageapi.FileDeleted, strings.TrimPrefix(line, "deleted file mode ")
			f.Submodule = f.Submodule || oldMode == "160000"
		case strings.HasPrefix(line, "old mode "):
			oldMode = strings.TrimPrefix(line, "old mode ")
		case strings.HasPrefix(line, "new mode "):
			newMode = strings.TrimPrefix(line, "new mode ")
		case strings.HasPrefix(line, "index "):
			// index abc..def 160000: a repository inside the checkout, on both sides.
			if _, mode, ok := strings.Cut(strings.TrimPrefix(line, "index "), " "); ok {
				f.Submodule = f.Submodule || mode == "160000"
			}
		case strings.HasPrefix(line, "rename from "), strings.HasPrefix(line, "copy from "):
			f.Status = pageapi.FileRenamed
			if strings.HasPrefix(line, "copy ") {
				f.Status = pageapi.FileCopied
			}
			bad = !setPath(&f.OldPath, line[strings.Index(line, " from ")+len(" from "):]) || bad
		case strings.HasPrefix(line, "rename to "), strings.HasPrefix(line, "copy to "):
			bad = !setPath(&f.Path, line[strings.Index(line, " to ")+len(" to "):]) || bad
		case strings.HasPrefix(line, "--- "):
			if name := fileLineName(line); name != "/dev/null" {
				bad = !setPath(&f.OldPath, strings.TrimPrefix(unquoteName(name), "a/")) || bad
			}
		case strings.HasPrefix(line, "+++ "):
			if name := fileLineName(line); name != "/dev/null" {
				bad = !setPath(&f.Path, strings.TrimPrefix(unquoteName(name), "b/")) || bad
			}
		case strings.HasPrefix(line, "Binary files "), line == "GIT binary patch":
			f.Binary = true
		}
	}
	done()
	for i := range files {
		g := &files[i]
		switch {
		case g.Status == pageapi.FileDeleted:
			// Its only name is the base side's.
			g.Path, g.OldPath = g.OldPath, ""
		case g.Status != pageapi.FileRenamed && g.Status != pageapi.FileCopied:
			g.OldPath = ""
		}
	}
	return files, skipped
}

// fileLineName is the name of a "--- a/x" or "+++ b/x" line. Git writes a tab after a name with a
// space in it, quoted or not, and a name's own tab only ever as \t inside quotes.
func fileLineName(line string) string {
	return strings.TrimSuffix(line[len("--- "):], "\t")
}

// setPath sets *to to name, as Git wrote it quoted or not, and reports whether it is valid UTF-8.
func setPath(to *string, name string) bool {
	name = unquoteName(name)
	*to = name
	return utf8.ValidString(name)
}

// unquoteName is a name as Git quotes one with characters it does not write as they are: in
// double quotes, with C's escapes and bytes in octal. Any other is as it is.
func unquoteName(name string) string {
	if len(name) < 2 || name[0] != '"' || name[len(name)-1] != '"' {
		return name
	}
	if u, err := strconv.Unquote(name); err == nil {
		return u
	}
	return name
}

// gitHeaderPaths are the two names of "diff --git a/x b/y", without a/ and b/. Unquoted names
// with spaces are ambiguous there: the header is read as the same name twice, which it is for
// a file that was not renamed, and a renamed one has its names in the lines that follow.
func gitHeaderPaths(rest string) (a, b string, ok bool) {
	if strings.HasPrefix(rest, "\"") {
		end := closingQuote(rest)
		if end < 0 {
			return "", "", false
		}
		a, rest = rest[:end+1], strings.TrimPrefix(rest[end+1:], " ")
		return strings.TrimPrefix(unquoteName(a), "a/"), strings.TrimPrefix(unquoteName(rest), "b/"), true
	}
	if strings.HasSuffix(rest, "\"") {
		start := strings.LastIndex(rest, " \"")
		if start < 0 {
			return "", "", false
		}
		return strings.TrimPrefix(rest[:start], "a/"), strings.TrimPrefix(unquoteName(rest[start+1:]), "b/"), true
	}
	if half := (len(rest) - 1) / 2; len(rest)%2 == 1 && rest[half] == ' ' &&
		strings.HasPrefix(rest, "a/") && rest[half+1:half+3] == "b/" && rest[2:half] == rest[half+3:] {
		return rest[2:half], rest[half+3:], true
	}
	a, b, ok = strings.Cut(rest, " b/")
	return strings.TrimPrefix(a, "a/"), b, ok
}

// closingQuote is the index of the quote that closes the one s begins with, or -1.
func closingQuote(s string) int {
	for i := 1; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case '"':
			return i
		}
	}
	return -1
}

// hunkCounts are the base's and the head's lines of "@@ -a,b +c,d @@": a count left out is 1.
func hunkCounts(line string) (base, head int) {
	fields := strings.Fields(line)
	if len(fields) < 3 {
		return 0, 0
	}
	count := func(r string) int {
		_, n, ok := strings.Cut(r[1:], ",")
		if !ok {
			return 1
		}
		v, err := strconv.Atoi(n)
		if err != nil || v < 0 {
			return 0
		}
		return v
	}
	return count(fields[1]), count(fields[2])
}
