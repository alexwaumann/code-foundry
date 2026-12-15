package desktop

import (
	"path/filepath"
	"slices"
	"strconv"
)

// lineSyntax is how an editor's CLI takes a line number.
type lineSyntax int

const (
	lineNone  lineSyntax = iota // only the file
	lineGoto                    // -g file:line (VS Code and its forks)
	lineColon                   // file:line
)

var editorLines = map[string]lineSyntax{
	"code": lineGoto, "code-insiders": lineGoto, "cursor": lineGoto, "windsurf": lineGoto,
	"zed": lineColon, "subl": lineColon,
}

// editorArgs fills an editor argv template (PathPlaceholder where the path goes, as
// resolveEditor returns it for PathPlaceholder) with file, at line when the editor
// takes one. `open -a App` and unknown editors get only the file.
func editorArgs(template []string, file string, line int) []string {
	syntax := lineNone
	if len(template) > 0 && line > 0 {
		syntax = editorLines[filepath.Base(template[0])]
	}
	if syntax == lineNone {
		return withPath(template, file)
	}
	target := file + ":" + strconv.Itoa(line)
	argv := withPath(template, target)
	if syntax == lineGoto {
		if i := slices.Index(argv, target); i > 0 {
			argv = slices.Insert(argv, i, "-g")
		}
	}
	return argv
}
