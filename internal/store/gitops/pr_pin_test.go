package gitops

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// steps is what the runner ran, but for git's read-only questions.
func (f *fakeRunner) steps() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, c := range f.calls {
		if k := runnerKey(c); k != "rev-parse" && k != "remote" && !slices.Contains(c.Args, "--get") {
			out = append(out, c.String())
		}
	}
	return out
}

// TestCreatePRFailures: what ran, what is reported and who is told when creating a pull
// request stops at each of its steps.
func TestCreatePRFailures(t *testing.T) {
	tests := []struct {
		name      string
		ghBin     string
		reply     map[string]operation.Result
		prepare   func(t *testing.T, dir string)
		opts      CreatePROptions
		summary   string
		steps     []string
		pushed    bool
		refreshes []string
	}{
		{
			name:      "detached",
			prepare:   func(t *testing.T, dir string) { git(t, dir, "switch", "-q", "--detach") },
			summary:   "HEAD is detached: check out a branch first",
			refreshes: []string{"Refresh ra"},
		},
		{
			name: "no title, and a commit without a subject",
			prepare: func(t *testing.T, dir string) {
				git(t, dir, "commit", "-q", "--allow-empty", "--allow-empty-message", "-m", "")
			},
			summary:   "no title given and HEAD has no commit subject",
			steps:     []string{"git log -1 --format=%s"},
			refreshes: []string{"Refresh ra"},
		},
		{
			name:      "the push is refused",
			opts:      CreatePROptions{Title: "T"},
			reply:     map[string]operation.Result{"push": {Combined: "fatal: could not read from remote\n", Err: errExit}},
			summary:   "could not read from remote",
			steps:     []string{"git push origin feat"},
			refreshes: []string{"Refresh ra"},
		},
		{
			name:    "creating fails after the push",
			opts:    CreatePROptions{Title: "T"},
			reply:   map[string]operation.Result{"gh pr create": {Combined: "pull request create failed: GraphQL: No commits between main and feat (createPullRequest)\n", Err: errExit}},
			summary: "pull request create failed: GraphQL: No commits between main and feat (createPullRequest)",
			steps: []string{"git push origin feat", "git config --replace-all branch.feat.remote origin",
				"git config --replace-all branch.feat.merge refs/heads/feat", "gh pr create --head feat --title T --body '' --repo me/a"},
			pushed:    true,
			refreshes: []string{"Refresh ra"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fr, bridge := &fakeRunner{reply: tt.reply}, &fakeGitHub{}
			w := newWorld(t, Options{Runner: fr, Gh: "gh", GitHub: bridge})
			sub := bus.Subscribe[operation.Event](w.bus, 16)
			defer sub.Close()
			git(t, w.a, "switch", "-q", "-c", "feat")
			commit(t, w.a, "f.txt", "x\n", "feat: add thing")
			if tt.prepare != nil {
				tt.prepare(t, w.a)
			}
			tt.opts.WorktreePath = w.a
			op := mustOp(t)(w.m.CreatePR(context.Background(), tt.opts))
			if op.OK() || op.Summary != tt.summary || op.URL != "" {
				t.Errorf("op ok=%v summary=%q url=%q, want a failure with %q", op.OK(), op.Summary, op.URL, tt.summary)
			}
			if got := fr.steps(); !slices.Equal(got, tt.steps) {
				t.Errorf("ran %q\nwant %q", got, tt.steps)
			}
			if got := git(t, w.a, "ls-remote", "origin", "feat") != ""; got != tt.pushed {
				t.Errorf("origin has feat = %v, want %v", got, tt.pushed)
			}
			_ = w.m.Close()
			if !slices.Equal(w.projects.Calls, tt.refreshes) {
				t.Errorf("project calls = %v, want %v", w.projects.Calls, tt.refreshes)
			}
			if got := bridge.notifications(); len(got) != 0 {
				t.Errorf("GitHub was told of %v, want nothing", got)
			}
			// One operation: started, finished.
			if ev := next(t, sub); ev.Type != operation.Started || ev.Op.Kind != operation.KindPRCreate {
				t.Errorf("first event = %+v", ev)
			}
			if ev := next(t, sub); ev.Type != operation.Finished || ev.Op.ID != op.ID {
				t.Errorf("second event = %+v", ev)
			}
			select {
			case ev := <-sub.C():
				t.Errorf("one more event: %+v", ev)
			default:
			}
		})
	}
}

// A project whose GitHub repository is not known leaves the repository to gh.
func TestPRWithoutSlug(t *testing.T) {
	const url = "https://github.com/me/a/pull/3"
	fr := &fakeRunner{reply: map[string]operation.Result{"gh pr view": {Stdout: url + "\n"}, "gh pr create": {Stdout: url + "\n"}}}
	w := newWorld(t, Options{Runner: fr, Gh: "gh", GitHub: &fakeGitHub{}})
	wantOK(t, mustOp(t)(w.m.OpenPR(t.Context(), w.b)), "opened pull request #3")
	wantOK(t, mustOp(t)(w.m.CreatePR(t.Context(), CreatePROptions{WorktreePath: w.b, Title: "T"})), "created pull request #3")
	want := []string{"gh pr view main --json url,number --jq .url", "open " + url, "git push", "gh pr create --head main --title T --body ''"}
	if got := fr.steps(); !slices.Equal(got, want) {
		t.Errorf("ran %q\nwant %q", got, want)
	}
}

// Opening is one operation in the checkout, the launch included; a browser that does not
// start fails it, and it still says which pull request it was.
func TestOpenPRTranscriptAndFailedLaunch(t *testing.T) {
	const url = "https://github.com/me/a/pull/42"
	fr := &fakeRunner{reply: map[string]operation.Result{"gh pr view": {Stdout: url + "\n", Combined: url + "\n"}}}
	w := newWorld(t, Options{Runner: fr, Gh: "gh"})
	src := mkdir(t, w.a, "src")
	op := mustOp(t)(w.m.OpenPR(t.Context(), src))
	wantOK(t, op, "opened pull request #42")
	want := "$ gh pr view main --json url,number --jq .url --repo me/a\n" + url + "\n$ open " + url + "\n"
	if op.Output != want || op.Title != "Open PR for main" || op.Kind != operation.KindPROpen || op.ProjectID != "ra" || op.WorktreePath != src {
		t.Errorf("op = %+v, want the transcript\n%s", op, want)
	}
	if got := fr.called("open")[0].Dir; got != src {
		t.Errorf("open ran in %s, want %s", got, src)
	}
	fr.reply["open"] = operation.Result{Combined: "No application knows how to open URL\n", Err: errExit}
	op = mustOp(t)(w.m.OpenPR(t.Context(), w.a))
	wantFailed(t, op, "No application knows how to open URL")
	if op.URL != url {
		t.Errorf("url = %q, want %q", op.URL, url)
	}
	if n := len(w.journal.Snapshot().Ops); n != 2 {
		t.Errorf("%d operations, want one for each request", n)
	}
	if strings.Contains(op.Title, filepath.Base(src)) {
		t.Errorf("title = %q", op.Title)
	}
}
