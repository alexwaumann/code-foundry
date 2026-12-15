package api

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// What project.GitStatusReader adds to a Worktree (where its counts came from, that its
// upstream is gone) reaches none of the project payloads: ProjectService, the project.list
// command, and the event feed plugins and the GUI read. Checked on a real store, so the
// fields are filled, against the field names each record had before them.
func TestGitStatusFieldsStayInternal(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	cfg := filepath.Join(t.TempDir(), "gitconfig")
	if err := os.WriteFile(cfg, []byte("[user]\n\tname = T\n\temail = t@example.com\n[commit]\n\tgpgsign = false\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_GLOBAL", cfg)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	repo, side := filepath.Join(base, "repo"), filepath.Join(base, "side")
	git := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	write := func(name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(side, name), []byte("x\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	git(base, "init", "-q", "-b", "main", repo)
	git(repo, "commit", "-q", "--allow-empty", "-m", "one")
	git(repo, "worktree", "add", "-q", "-b", "side", side)
	git(repo, "remote", "add", "origin", base) // side tracks a branch origin does not have
	git(repo, "config", "branch.side.remote", "origin")
	git(repo, "config", "branch.side.merge", "refs/heads/side")
	write("one.txt")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	d, err := db.Open(ctx, dbtest.Path(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	b := bus.New()
	store, err := project.Start(ctx, project.Options{DB: d, Bus: b, WorktreeRoot: filepath.Join(base, "wt"),
		AllowedRoot: base, FetchInterval: -1, PollInterval: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	r, err := store.Register(ctx, repo)
	if err != nil {
		t.Fatal(err)
	}
	status, ok := store.GitStatus(r.ID)
	if !ok || status.State != project.GitCurrent || len(status.Checkouts) != 2 || status.Checkouts[1].Untracked != 1 || !status.Checkouts[1].UpstreamGone {
		t.Fatalf("GitStatus = %+v, %v", status, ok)
	}

	projectFields := strings.Fields("defaultBranch error git githubSlug id includeIgnored name originPath path registeredAt remotes worktrees")
	worktreeFields := strings.Fields("branch cleanupReason detached head isMain landed managed mergedClean path projectId status")
	statusFields := strings.Fields(`ahead baseAhead baseBehind baseRef behind conflicted dirty error modified operation
		operationBranch operationStep operationTotal refreshedAt staged untracked upstream`)
	worktrees := 0
	var walk func(where string, v any)
	walk = func(where string, v any) {
		switch v := v.(type) {
		case []any:
			for _, e := range v {
				walk(where, e)
			}
		case map[string]any:
			known := []string(nil)
			if _, ok := v["projectId"]; ok {
				worktrees++
				known = worktreeFields
			} else if _, ok := v["registeredAt"]; ok {
				known = projectFields
			} else if _, ok := v["refreshedAt"]; ok {
				known = statusFields
			}
			for k, e := range v {
				if known != nil && !slices.Contains(known, k) {
					t.Errorf("%s has a new field %q", where, k)
				}
				walk(where, e)
			}
		}
	}
	check := func(where string, payload []byte) {
		t.Helper()
		var v any
		if err := json.Unmarshal(payload, &v); err != nil {
			t.Fatal(err)
		}
		before := worktrees
		walk(where, v)
		if worktrees == before {
			t.Errorf("%s has no worktree: %s", where, payload)
		}
	}

	h := NewProject(store, b)
	list, err := h.List(ctx, connect.NewRequest(&v1.ListProjectsRequest{}))
	if err != nil {
		t.Fatal(err)
	}
	payload, err := protojson.Marshal(list.Msg)
	if err != nil {
		t.Fatal(err)
	}
	check("ListProjects", payload)
	// The path is the one clients already have.
	for i, w := range list.Msg.GetProjects()[0].GetWorktrees() {
		if got := status.Checkouts[i].Path; got != w.GetPath() {
			t.Errorf("checkout %d is at %s, ListProjects says %s", i, got, w.GetPath())
		}
	}

	reg := command.NewRegistry()
	if err := command.RegisterProject(reg, h, nil); err != nil {
		t.Fatal(err)
	}
	res, err := reg.Invoke(ctx, command.Context{}, "project.list", nil)
	if err != nil {
		t.Fatal(err)
	}
	text, err := res.EncodeJSON()
	if err != nil {
		t.Fatal(err)
	}
	check("project.list", []byte(text))

	events := make(chan plugin.FeedEvent, 64)
	feed := NewPluginFeed(NewEvents(EventsDeps{Bus: b, Project: store, Done: ctx.Done()}), nil)
	if err := feed.Feed(ctx, []string{"project"}, func(e plugin.FeedEvent) { events <- e }); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"snapshot", "worktreeUpdated"} {
		for found := false; !found; {
			select {
			case e := <-events:
				if found = strings.Contains(string(e.Event), `"`+want+`"`); found {
					check("the plugin feed's "+want, e.Event)
				}
			case <-time.After(10 * time.Second):
				t.Fatalf("no %s on the plugin feed", want)
			}
		}
		write("two.txt")
		if err := store.Refresh(ctx, r.ID); err != nil {
			t.Fatal(err)
		}
	}
}
