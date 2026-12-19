package command

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// A pull request ref names one pull request: "owner/name#123", the value of a
// ContextPullRequest arg and of --context-pr. Its URL is taken too.

var (
	prRefPattern = regexp.MustCompile(`^([^#\s]+)#([1-9][0-9]{0,9})$`)
	prURLPattern = regexp.MustCompile(`^https://github\.com/([^/\s]+/[^/\s]+)/pull/([1-9][0-9]{0,9})/?$`)
)

// ParsePullRequestRef reads "owner/name#123" (or the pull request's URL) as its repository,
// lower case, and number.
func ParsePullRequestRef(v string) (repo string, number int, err error) {
	v = strings.TrimSpace(v)
	m := prRefPattern.FindStringSubmatch(v)
	if m == nil {
		m = prURLPattern.FindStringSubmatch(v)
	}
	if m == nil {
		return "", 0, fmt.Errorf("want a pull request as owner/name#123, got %q", v)
	}
	repo, err = gh.NormalizeSlug(m[1])
	if err != nil {
		return "", 0, fmt.Errorf("want a pull request as owner/name#123, got %q", v)
	}
	n, err := strconv.ParseInt(m[2], 10, 32)
	if err != nil {
		return "", 0, fmt.Errorf("want a pull request as owner/name#123, got %q", v)
	}
	return repo, int(n), nil
}

// PullRequestRef is the ref of a pull request: "owner/name#123".
func PullRequestRef(repo string, number int) string {
	return strings.ToLower(repo) + "#" + strconv.Itoa(number)
}

// NormalizePullRequestRef is v as PullRequestRef spells it.
func NormalizePullRequestRef(v string) (string, error) {
	repo, n, err := ParsePullRequestRef(v)
	if err != nil {
		return "", err
	}
	return PullRequestRef(repo, n), nil
}
