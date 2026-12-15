package operation

import (
	"regexp"
	"strings"
)

// Lines returns out's non-blank lines, trimmed; a progress line counts as one.
func Lines(out string) []string {
	var ls []string
	for l := range strings.SplitSeq(strings.ReplaceAll(out, "\r", "\n"), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			ls = append(ls, l)
		}
	}
	return ls
}

var spaces = regexp.MustCompile(`\s+`)

// failureSummary picks the most telling line of a failed command's output: a rejected
// ref, then git's fatal:/error:, then gh's last line. The prefix is dropped.
func failureSummary(out string) string {
	ls := Lines(out)
	for _, l := range ls {
		if strings.HasPrefix(l, "! [") {
			return spaces.ReplaceAllString(strings.TrimPrefix(l, "! "), " ")
		}
	}
	for _, prefix := range []string{"fatal: ", "error: "} {
		for _, l := range ls {
			if s, ok := strings.CutPrefix(l, prefix); ok {
				return s
			}
		}
	}
	for i := len(ls) - 1; i >= 0; i-- {
		if !strings.HasPrefix(ls[i], "hint:") && !strings.HasPrefix(ls[i], "$ ") {
			return ls[i]
		}
	}
	return "failed"
}
