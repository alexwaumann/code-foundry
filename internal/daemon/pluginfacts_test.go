package daemon

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/fsx/fsxtest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gh/ghtest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

func TestCheckoutOf(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	repo, nested := filepath.Join(root, "repo"), filepath.Join(root, "repo", "trees", "b")
	for _, dir := range []string{filepath.Join(repo, "src"), nested} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(repo, filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	s := &project.Snapshot{Projects: []project.Project{
		{ID: "p-1", Worktrees: []project.Worktree{{Path: repo}, {Path: nested}}},
		{ID: "p-2", Worktrees: []project.Worktree{{Path: filepath.Join(root, "re")}}},
	}}
	for _, tt := range []struct{ name, path, project, checkout, file string }{
		{"in a checkout", "repo/src/a.go", "p-1", repo, "src/a.go"},
		{"in a checkout inside another", "repo/trees/b/a.go", "p-1", nested, "a.go"},
		{"through a link", "link/src/a.go", "p-1", repo, "src/a.go"},
		{"a file that is not there", "repo/src/no/such/a.go", "p-1", repo, "src/no/such/a.go"},
		{"the same, through a link", "link/no/such/a.go", "p-1", repo, "no/such/a.go"},
		{"beside the checkouts", "other/a.go", "", "", ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if p, c, f := checkoutOf(s, filepath.Join(root, tt.path)); p != tt.project || c != tt.checkout || f != tt.file {
				t.Errorf("got %q %q %q, want %q %q %q", p, c, f, tt.project, tt.checkout, tt.file)
			}
		})
	}
	t.Run("in another case", func(t *testing.T) {
		fsxtest.NeedInsensitive(t, root)
		if p, c, _ := checkoutOf(s, filepath.Join(root, "REPO/src/a.go")); p != "p-1" || c != repo {
			t.Errorf("got %q %q", p, c)
		}
	})
}

// The conditions hear how complete and how current the checks are, not only which there are.
func TestPullRequestChecksFact(t *testing.T) {
	store := ghtest.New(nil)
	f := pluginFacts{gh: store}
	pr := gh.PullRequest{Number: 7, HeadSHA: "c1"}
	counted := func(n int) gh.PullRequest { p := pr; p.Checks.Total = n; return p }
	runs := []gh.CheckRun{{Name: "test", App: "github-actions", Status: gh.StatusCompleted, Conclusion: gh.ConclusionSuccess}}
	for _, tt := range []struct {
		name      string
		detail    gh.PullRequestDetail
		truncated bool
		failure   string
	}{
		{"complete", gh.PullRequestDetail{PullRequest: pr, Checks: runs}, false, ""},
		{"truncated", gh.PullRequestDetail{PullRequest: pr, Checks: runs, ChecksTruncated: true}, true, ""},
		{"older copy", gh.PullRequestDetail{PullRequest: pr, Checks: runs, LastError: "offline"}, false, "offline"},
		{"as many as counted", gh.PullRequestDetail{PullRequest: counted(1), Checks: runs}, false, ""},
		{"older than the counts", gh.PullRequestDetail{PullRequest: counted(2), Checks: runs}, false, "GitHub counts 2 checks and 1 were read"},
		{"counted and truncated", gh.PullRequestDetail{PullRequest: counted(2), Checks: runs, ChecksTruncated: true}, true, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			store.SetPullRequest("o/r", tt.detail)
			l, err := f.PullRequestChecks(context.Background(), "o/r", 7)
			if err != nil {
				t.Fatal(err)
			}
			if len(l.Runs) != 1 || l.Runs[0].Name != "test" || l.Runs[0].Conclusion != "success" || l.Head != "c1" ||
				l.Truncated != tt.truncated || l.Failure != tt.failure {
				t.Errorf("got %+v", l)
			}
		})
	}
	store.SetError(errors.New("offline"))
	if l, err := f.PullRequestChecks(context.Background(), "o/r", 7); err == nil {
		t.Errorf("no error, but %+v", l)
	}
}
