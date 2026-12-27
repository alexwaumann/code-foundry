package api

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/plugintest"
)

// openTabs has every tab open already, in the thread private.
type openTabs struct{}

func (openTabs) OpenTab(_ context.Context, tb *layout.Tab, at plugin.Placement) (layout.Result, uint64, error) {
	if tb.Thread != "" || tb.Params["slug"] != "org/repo" || !at.Focus {
		return layout.Result{}, 0, errors.New("wrong tab")
	}
	return layout.Result{Tab: "private", Existing: true}, 7, nil
}

// actionsOver is the plugin store with the app's actions and navigations, over reg.
func actionsOver(t *testing.T, reg *command.Registry) *plugin.Manager {
	t.Helper()
	return actionsTaking(t, reg, 0)
}

// actionsTaking is actionsOver whose pages' calls may take callTime, 0 for the default.
func actionsTaking(t *testing.T, reg *command.Registry, callTime time.Duration) *plugin.Manager {
	t.Helper()
	root, deps := t.TempDir(), pageoptest.Deps()
	providers, err := pageop.Providers(deps)
	if err != nil {
		t.Fatal(err)
	}
	m, err := plugin.New(plugin.Options{
		Dir: filepath.Join(root, "plugins"), DataDir: filepath.Join(root, "data"), LogDir: filepath.Join(root, "logs"),
		DB: dbtest.Open(t), Commands: reg, Secrets: plugintest.NewSecrets(), Bus: deps.Bus, Providers: providers, Tabs: openTabs{},
		CallTime: callTime,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	return m
}

// How an HTML page's act ended is told to it as a plugin's page is told: why it failed, what it
// did, or that its trust ended while it ran, which stops it.
func TestAPageActTellsHowItEnded(t *testing.T) {
	e := newPageEnv(t)
	art := e.artifact(t, "activity.html", "<!-- cf:artifact v1 -->activity")
	reg := command.NewRegistry()
	var runs atomic.Int32
	running := make(chan struct{}, 1)
	if err := reg.Register(command.Command{
		Name: "pr.comment", Title: "Comment", Category: "Test",
		Args: []command.ArgSpec{{Name: "repo", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "body", Type: command.String}},
		Run: func(ctx context.Context, _ command.Context, a command.Args) (command.Result, error) {
			runs.Add(1)
			if a.String("body") == "wait" {
				running <- struct{}{}
				<-ctx.Done()
				return command.Result{}, ctx.Err()
			}
			return command.Result{}, errors.New("the comment is locked")
		},
	}); err != nil {
		t.Fatal(err)
	}
	p := newActingPages(t, e, reg, nil)
	ref := artifactRef(art)
	comment := func(body string) error {
		_, err := p.act(ref, "pr.comment", `{"repo":"org/repo","number":7,"body":"`+body+`"}`, "", false)
		return err
	}

	// A command with no question of its own runs without one, whatever its length. The page hears
	// why it failed, in the words a plugin's page gets.
	for body, want := range map[string]string{
		strings.Repeat("x", 801): "failed_precondition: the comment is locked",
		" ":                      "invalid_argument: a body is required",
	} {
		if err := comment(body); err == nil || err.Error() != want {
			t.Fatalf("got %v, want %s", err, want)
		}
	}
	if runs.Load() != 1 {
		t.Fatalf("ran %d, want the one with a body", runs.Load())
	}

	// Its trust ended while it ran, the command stops.
	stopped := make(chan error, 1)
	go func() { stopped <- comment("wait") }()
	<-running
	e.trust(t, art.Path, false)
	if err := <-stopped; connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("got %v, want the revoked page refused", err)
	}
	art = e.trust(t, art.Path, true)
	ref = artifactRef(art)

	// A navigation says where it leads to the window alone, and asks which thread is to have it
	// even with the page's yes.
	q := p.asked(p.act(ref, "pr.task", `{"repo":"Org/Repo","number":7,"kind":"ask","pick":true}`, "", true))
	if w := q.GetThread(); w.GetRepo() != "org/repo" || w.GetNumber() != 7 || w.GetOperation() != "task" || w.GetTask() != "ask" {
		t.Fatalf("wrong work %v", q)
	}
	if res, err := p.answer(ref, q.GetId(), true); err != nil || res.GetAsked() != nil || res.GetResultJson() != "" {
		t.Fatalf("yes: %v %v", res, err)
	}
	// The page hears the NavigationResult alone; the window, which hands it on, has the tab that
	// took the focus, which it moves the keyboard into (an open tab, in front already).
	if res, err := p.act(ref, "pr.open", `{"repo":"Org/Repo","number":7}`, "", false); err != nil || res.GetResultJson() != `{"existing":true,"focused":true}` ||
		res.GetLayoutTab() != "private" || res.GetLayoutRevision() != 7 {
		t.Fatalf("pr.open: %v %v", res, err)
	}
}

// The file of a page can change while its action runs, by the action itself or an agent. What
// was done is told all the same, without what only the page that asked may have.
func TestAPageActOutlivesAnEdit(t *testing.T) {
	for name, fail := range map[string]error{"done": nil, "failed": errors.New("the branch is protected")} {
		t.Run(name, func(t *testing.T) {
			e := newPageEnv(t)
			const html = "<!-- cf:artifact v1 -->activity"
			art := e.artifact(t, "activity.html", html)
			reg := command.NewRegistry()
			running, release := make(chan struct{}), make(chan struct{})
			if err := reg.Register(command.Command{
				Name: "pr.revert", Title: "Revert", Category: "Test",
				Args: []command.ArgSpec{{Name: "repo", Type: command.String}, {Name: "number", Type: command.Int}},
				Run: func(ctx context.Context, _ command.Context, _ command.Args) (command.Result, error) {
					close(running)
					<-release
					return command.Result{Message: "Reverted", JSON: map[string]any{"number": 8}}, errors.Join(ctx.Err(), fail)
				},
			}); err != nil {
				t.Fatal(err)
			}
			p := newActingPages(t, e, reg, nil)
			go func() {
				<-running
				if err := os.WriteFile(art.Path, []byte(html+"!"), 0o600); err != nil {
					t.Error(err)
				}
				close(release)
			}()
			res, err := p.act(artifactRef(art), "pr.revert", `{"repo":"org/repo","number":7}`, "", false)
			if fail != nil {
				if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.Contains(err.Error(), fail.Error()) {
					t.Fatalf("got %v %v, want why it failed", res, err)
				}
				return
			}
			if err != nil || res.GetMessage() != "Reverted" || res.GetResultJson() != "" {
				t.Fatalf("got %v %v, want the message alone", res, err)
			}
		})
	}
}
