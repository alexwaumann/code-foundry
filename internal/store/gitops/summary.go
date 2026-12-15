package gitops

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// The summaries match git's English messages; operation.ExecRunner pins LC_ALL=C.

// fetchSummary counts the ref lines `git fetch --prune` printed.
func fetchSummary(out string) string {
	var updated, pruned int
	for _, l := range operation.Lines(out) {
		switch {
		case strings.HasPrefix(l, "- [deleted]") || strings.HasPrefix(l, "x [deleted]"):
			pruned++
		case strings.Contains(l, " -> "):
			updated++
		}
	}
	switch {
	case updated == 0 && pruned == 0:
		return "already up to date"
	case pruned == 0:
		return fmt.Sprintf("fetched %s", plural(updated, "updated ref"))
	case updated == 0:
		return fmt.Sprintf("pruned %s", plural(pruned, "ref"))
	default:
		return fmt.Sprintf("fetched %s, pruned %d", plural(updated, "updated ref"), pruned)
	}
}

var shortstat = regexp.MustCompile(`^\d+ files? changed`)

// pullSummary describes a successful `git pull`.
func pullSummary(out string, rebase bool) string {
	ls := operation.Lines(out)
	stat := ""
	for _, l := range ls {
		if shortstat.MatchString(l) {
			stat = l
		}
	}
	for _, l := range ls {
		switch {
		case strings.HasPrefix(l, "Already up to date") || strings.HasPrefix(l, "Current branch") && strings.HasSuffix(l, "is up to date."):
			return "already up to date"
		case strings.HasPrefix(l, "Successfully rebased"):
			if stat != "" {
				return "rebased: " + stat
			}
			return "rebased onto upstream"
		case l == "Fast-forward":
			if stat != "" {
				return "fast-forwarded: " + stat
			}
			return "fast-forwarded"
		}
	}
	if rebase {
		return "rebased onto upstream"
	}
	if stat != "" {
		return "pulled: " + stat
	}
	return "pulled"
}

// UpToDate is the summary of a push that had nothing to push.
const UpToDate = "already up to date"

// pushSummary describes a successful `git push` of branch.
func pushSummary(out, branch, remote string) string {
	ls := operation.Lines(out)
	for _, l := range ls {
		if strings.HasPrefix(l, "Everything up-to-date") {
			return UpToDate
		}
	}
	for _, l := range ls {
		switch {
		case strings.HasPrefix(l, "* [new branch]"):
			return fmt.Sprintf("pushed %s to %s (new branch)", branch, remote)
		case strings.HasPrefix(l, "+ ") && strings.Contains(l, "(forced update)"):
			return fmt.Sprintf("force-pushed %s to %s", branch, remote)
		}
	}
	return fmt.Sprintf("pushed %s to %s", branch, remote)
}

func plural(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return fmt.Sprintf("%d %ss", n, noun)
}
