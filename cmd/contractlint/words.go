package main

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
)

// words are the words that the contract does not use for a value, with the one it uses. One
// idea has one word everywhere: queued or pending, running, done, failed, cancelled, a thread
// that wants attention, and a pr.
var words = []struct {
	word, instead string
	// among: only beside one of these values, where it is a state of something that runs. A
	// toast of the level error did not fail.
	among []string
}{
	{"canceled", "cancelled", nil},
	{"finished", "done", nil},
	{"completed", "done", nil},
	{"succeeded", "done", nil},
	{"success", "done", []string{"running", "queued", "failed"}},
	{"ok", "done", []string{"running", "queued", "failed"}},
	{"in-progress", "running", nil},
	{"error", "failed", []string{"running", "done", "stopped"}},
	{"errored", "failed", nil},
	{"stopped", "cancelled", []string{"done"}},
	{"needs", "attention", nil},
	{"needs-attention", "attention", nil},
	{"builtin", "built-in", nil},
	{"followup", "follow-up", nil},
	{"pull-request", "pr", nil},
	{"warn", "warning", nil},
}

// gitHubs are the sets whose values are GitHub's, and keep its words: what people read there
// and in its docs. Only the spelling is ours.
var gitHubs = []string{
	"CheckConclusion", "CheckRollupState", "CheckStatus", "Mergeable", "MergeStatus",
	"PullRequestState", "ReviewDecision", "ReviewState",
}

// kept are the sets that keep a word which the others do not use. A report says how the work
// ended, and is told apart from the thread that gives it: that one is idle, its work is
// finished. Who waits for a report, or lists threads by theirs, says the same word.
var kept = map[string]string{
	"ReportFilter":                "finished",
	"ThreadReportStatus":          "finished",
	"ThreadSubscriptionCondition": "finished",
	"ThreadSubscribeUntil":        "finished",
	"thread.list --report":        "finished",
	"thread.subscribe --until":    "finished",
}

// statuses are the types that a field may be called status for. Everything else has a state: how
// far it is, in one word. A status is what somebody says or what stands beside a state: what a
// thread does while its state says whether it runs, what an open pull request waits for, how its
// task went by its own report, how the user answered a dialog (resolved or cancelled, the result
// envelope of every dialog), what Git says of a file, and what GitHub calls so.
var statuses = []string{"CheckStatus", "DialogStatus", "FileChange", "MergeStatus", "PullRequestStatus", "ThreadReportArgsStatus", "ThreadReportStatus", "ThreadStatus"}

// planned are the types whose at is not when something happened, which has a name of its own
// (createdAt, archivedAt), but what the thing is set for.
var planned = []string{"EmberFollowUp", "EmberFollowUpChange", "WaitTarget"}

// ids are the sets whose values are not words but the names that somebody else gave.
var ids = map[string]string{
	"--model":               "Claude Code's ids of its models",
	"Model":                 "as --model",
	"threads.default_model": "as --model",
	"models.utility":        "as --model",
	"ember.model":           "as --model",
}

func isID(e enum) bool {
	_, ok := ids[e.name[strings.LastIndex(e.name, " ")+1:]]
	return ok
}

var kebab = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

// spelled is e's values in lower case with hyphens, without the name of their type.
func spelled(e enum) []string {
	cut := len(shared(e.values))
	if len(e.values) == 1 {
		// Nothing to compare with: the prefix is the type's name.
		if name := strings.ToUpper(strings.Join(split(e.name), "_")) + "_"; strings.HasPrefix(e.values[0], name) {
			cut = len(name)
		}
	}
	out := make([]string, len(e.values))
	for i, v := range e.values {
		out[i] = v
		if !kebab.MatchString(v) {
			out[i] = strings.Join(split(v[cut:]), "-")
		}
	}
	return out
}

// shared is the beginning that all values of a wire enum have: "THREAD_STATUS_".
func shared(values []string) string {
	prefix := values[0]
	for _, v := range values {
		for !strings.HasPrefix(v, prefix) {
			prefix = prefix[:len(prefix)-1]
		}
	}
	if prefix != strings.ToUpper(prefix) || len(values) == 1 {
		return ""
	}
	return prefix[:strings.LastIndex(prefix, "_")+1]
}

// word is the contract's word for a value that is spelled right.
func word(e enum, value string, beside []string) string {
	if slices.Contains(gitHubs, e.name) || kept[e.name] == value {
		return value
	}
	for _, w := range words {
		if w.word == value && (w.among == nil || slices.ContainsFunc(w.among, func(v string) bool { return slices.Contains(beside, v) })) {
			return w.instead
		}
	}
	return value
}

// unset reports a value that stands for there being none.
func unset(e enum, value string) bool {
	return value == "unspecified" || (value == "unknown" || strings.HasPrefix(value, "unknown-")) && !slices.Contains(gitHubs, e.name)
}

// agreed is e's values as the contract would have them, sorted and without one for none.
func agreed(e enum) []string {
	var out []string
	values := spelled(e)
	for _, v := range values {
		if !unset(e, v) {
			out = append(out, word(e, v, values))
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// split is a name's words in lower case: headRepoSlug, head-repo-slug and HEAD_REPO_SLUG are
// the same three.
func split(name string) []string {
	var out []string
	var word []rune
	end := func() {
		if len(word) > 0 {
			out = append(out, string(word))
		}
		word = nil
	}
	runes := []rune(name)
	for i, r := range runes {
		if strings.ContainsRune("-_. ", r) {
			end()
			continue
		}
		if unicode.IsUpper(r) && i > 0 && (!unicode.IsUpper(runes[i-1]) || i+1 < len(runes) && unicode.IsLower(runes[i+1])) {
			end()
		}
		word = append(word, unicode.ToLower(r))
	}
	end()
	return out
}

// join is words as a name of the same style as like.
func join(words []string, like string) string {
	if strings.Contains(like, ".") {
		return strings.Join(words, ".")
	}
	if strings.Contains(like, "-") || len(words) == 0 {
		return strings.Join(words, "-")
	}
	out := words[0]
	for _, w := range words[1:] {
		out += strings.ToUpper(w[:1]) + w[1:]
	}
	return out
}
