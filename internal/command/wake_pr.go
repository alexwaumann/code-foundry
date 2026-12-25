package command

import (
	"strconv"
	"strings"
)

// A pull request that a thread waits for, or snoozes until (thread.subscribe, thread.unsubscribe,
// thread.snooze), is named like any other: repo (owner/name) and number. The store takes it as
// owner/name#123.

// wakeRepoArg and wakeNumberArg are that pull request's arguments; what is said of it, why.
func wakeRepoArg(why string) ArgSpec {
	return ArgSpec{Name: "repo", Type: String, Description: "The pull request's repository, owner/name, with number: " + why}
}

func wakeNumberArg() ArgSpec {
	return ArgSpec{Name: "number", Type: Int, Description: "The pull request's number, with repo"}
}

// wakePR is the pull request repo and number name, owner/name#123, or "" for none. One without
// the other is an error, unless alone is the number's meaning without a repo (thread.snooze:
// one of the thread's own pull requests), which then comes back as "#123".
func wakePR(a Args, alone bool) (string, error) {
	repo, n := strings.TrimSpace(a.String("repo")), a.Int("number")
	switch {
	case repo == "" && !a.Has("number"):
		return "", nil
	case repo != "" && !a.Has("number"):
		return "", InvalidArg("number", "give the pull request's number with repo")
	case n <= 0:
		return "", InvalidArg("number", "a pull request's number is at least 1")
	case repo == "" && alone:
		return "#" + strconv.Itoa(n), nil
	case repo == "":
		return "", InvalidArg("repo", "give the pull request's repository, owner/name, with number")
	case strings.Count(repo, "/") != 1 || strings.HasPrefix(repo, "/") || strings.HasSuffix(repo, "/"):
		return "", InvalidArg("repo", "%q is not owner/name", repo)
	}
	return repo + "#" + strconv.Itoa(n), nil
}
