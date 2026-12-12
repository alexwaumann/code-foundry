package plugin_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func TestPageDetailDestinations(t *testing.T) {
	const branch, open = "pr.branch.copy", "pr.link.open"
	const base = "https://github.com/owner/repo"
	sha := strings.Repeat("a", 40)
	body := "[Guide](https://docs.example.org/guide?a=b&c=d) [PR](/owner/repo/pull/3) " +
		"![Image](https://example.org/img) `https://example.org/code`\n\n" +
		"[Reference][1]\n\n[1]: https://example.org/ref"
	snapshot := map[string]any{
		"pullRequest":   map[string]any{"repoSlug": "Owner/Repo", "number": 7, "headRef": "feature/one", "headSha": sha},
		"body":          body,
		"commits":       []any{map[string]string{"sha": sha}},
		"checks":        []any{map[string]string{"url": "https://ci.example.org/result"}},
		"comments":      []any{map[string]string{"url": base + "/pull/7#r1", "body": "See https://example.org/bare."}},
		"reviewThreads": []any{map[string]any{"comments": []any{map[string]string{"body": "[Comment](https://example.org/thread)"}}}},
	}
	e := resources(t, func(_ context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		if q != (plugin.ResourceQuery{Name: "pr.detail", Repo: "owner/repo", Number: 7}) {
			t.Errorf("unexpected lookup: %+v", q)
		}
		return json.Marshal(map[string]any{"detail": snapshot})
	})
	req, _, _, call := e.frontendCalls(branch, "pr.detail", open)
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
	snapshot["body"] = ""
	visit("https://example.org/ref", plugin.ErrFailedPrecondition)
}

func TestPageDestinationsRequireDetailRead(t *testing.T) {
	e := resources(t, func(context.Context, plugin.ResourceQuery) (json.RawMessage, error) {
		t.Error("ungranted read")
		return nil, nil
	})
	req, _, _, call := e.frontendCalls("pr.branch.copy", "pr.link.open")
	req.Interactive = true
	call(req, false, "pr.link.open", `{"repo":"a/b","number":2,"url":"https://example.org/"}`, plugin.ErrFailedPrecondition)
	call(req, false, "pr.branch.copy", `{"repo":"a/b","number":2,"headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}`, plugin.ErrFailedPrecondition)
}
