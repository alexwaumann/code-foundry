package plugin_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func TestPageDetailDestinations(t *testing.T) {
	const branch, open = "pr.branch.copy", "pr.link.open"
	const base = "https://github.com/owner/repo"
	sha := strings.Repeat("a", 40)
	body := "[Guide](https://docs.example.org/guide?a=b&c=d) [PR](/owner/repo/pull/3) " +
		"![Image](https://example.org/img) `https://example.org/code`\n\n" +
		"[Reference][1]\n\n[1]: https://example.org/ref"
	comments := func(list ...*v1.PullRequestComment) []*v1.PullRequestComment { return list }
	detail := &v1.PullRequestDetail{
		PullRequest:   &v1.PullRequest{RepoSlug: "Owner/Repo", Number: 7, HeadRef: "feature/one", HeadSha: sha},
		Body:          body,
		Commits:       []*v1.PullRequestCommit{{Sha: sha}},
		Checks:        []*v1.CheckRun{{Url: "https://ci.example.org/result"}},
		Comments:      comments(&v1.PullRequestComment{Url: base + "/pull/7#r1", Body: "See https://example.org/bare."}),
		ReviewThreads: []*v1.PullRequestReviewThread{{Comments: comments(&v1.PullRequestComment{Body: "[Comment](https://example.org/thread)"})}},
	}
	github := &fakeGitHub{detail: detail}
	e := newEnv(t, func(o *plugin.Options) { o.GitHub = github })
	req, _, _, call := e.frontendCalls()
	const prefix = `{"repo":"owner/repo","number":7,`
	copyArgs := prefix + `"headSha":"` + sha + `"}`
	call(req, false, branch, copyArgs, plugin.ErrInvalidArgument)
	req.Interactive = true
	if got := call(req, false, branch, copyArgs, nil); string(got.JSON) != `"feature/one"` {
		t.Fatal(string(got.JSON))
	}
	call(req, false, branch, prefix+`"branch":"injected"}`, plugin.ErrInvalidArgument)
	call(req, false, branch, prefix+`"headSha":"no"}`, plugin.ErrInvalidArgument)
	call(req, false, branch, strings.Replace(copyArgs, sha, strings.Repeat("c", 40), 1), plugin.ErrFailedPrecondition)
	visit := func(link string, want error) {
		t.Helper()
		got := call(req, false, open, prefix+fmt.Sprintf(`"url":%q}`, link), want)
		if want == nil {
			var d struct{ URL, Caller string }
			if err := json.Unmarshal(got.JSON, &d); err != nil || d.URL != link || d.Caller != "demo" {
				t.Fatalf("link %s: %s", link, got.JSON)
			}
		}
	}
	for _, link := range []string{"https://docs.example.org/guide?a=b&c=d", base + "/pull/3", "https://example.org/ref", "https://github.com/Owner/Repo/commit/" + sha, base + "/pull/7#r1", "https://example.org/thread", "https://example.org/bare", "https://ci.example.org/result"} {
		visit(link, nil)
	}
	for _, link := range []string{"https://example.org/img", "https://example.org/code", base + "/pull/7#r2", "https://example.org/ref?extra", "https://ci.example.org/"} {
		visit(link, plugin.ErrFailedPrecondition)
	}
	for _, link := range []string{"", "file:///secret", "javascript:run()", "https://a@b.com/x", "https://example.org\\host"} {
		visit(link, plugin.ErrInvalidArgument)
	}
	detail.Body = ""
	visit("https://example.org/ref", plugin.ErrFailedPrecondition)
	github.err = errors.New("offline")
	visit("https://example.org/thread", plugin.ErrFailedPrecondition)
	for _, q := range github.asked {
		if q != "owner/repo#7 refresh=false" {
			t.Errorf("read %s", q)
		}
	}
}
