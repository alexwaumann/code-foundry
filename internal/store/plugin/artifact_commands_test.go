package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func TestArtifactCommandReads(t *testing.T) {
	e := newEnv(t, nil)
	s := &v1.Thread{Id: "s-1", Name: "A thread", Branch: "feature", Pinned: true, ClaudeSessionId: "private", WorktreePath: "private"}
	p := &v1.Project{Id: "p-1", Path: "/project", Name: "A project", GithubSlug: "o/r", Remotes: []string{"private"}}
	w := &v1.Workspace{Id: "w-1", Name: "A workspace", Members: []string{"p-1"}, ManagedDir: "private"}
	list := []struct {
		name, group, raw string
		args             []command.ArgSpec
		response         any
		want             string
	}{
		{"thread.list", "threads.read", `{"limit":1,"archived":true}`, []command.ArgSpec{{Name: "limit", Type: command.Int}, {Name: "archived", Type: command.Bool}, {Name: "all", Type: command.Bool}},
			&v1.ListThreadsResponse{Threads: []*v1.Thread{s}}, `"branch":"feature"`},
		{"thread.get", "threads.read", `{"id":"s-1"}`, []command.ArgSpec{{Name: "id", Type: command.String, Context: command.ContextThread, Required: true}}, s, `"pinned":true`},
		{"project.list", "projects.read", "{}", nil, &v1.ListProjectsResponse{Projects: []*v1.Project{p}}, `"githubSlug":"o/r"`},
		{"workspace.list", "projects.read", "{}", nil, &v1.ListWorkspacesResponse{Workspaces: []*v1.Workspace{w}}, `"members":["p-1"]`},
		{"pr.checks", "pr.read", `{"repo-slug":"O/R","number":7}`, []command.ArgSpec{{Name: "repo-slug", Type: command.String}, {Name: "number", Type: command.Int}, {Name: "thread", Type: command.String}},
			command.PullRequestChecksJSON{Repo: "o/r", Number: 7, Checks: []command.CheckRunJSON{{Name: "ci", Workflow: "private", Provider: "gh"}}}, `"provider":"gh"`},
	}
	runs := 0
	for _, tc := range list {
		err := e.reg.Register(command.Command{
			Name: tc.name, Category: "Test", Title: "Read", Args: tc.args, ReadOnly: true,
			Run: func(_ context.Context, c command.Context, a command.Args) (command.Result, error) {
				runs++
				if c.Origin != command.OriginPage || c.CallerThreadID != "" || c.ActiveProjectID != "" || c.ActiveThreadID != a.String("id") {
					t.Fatalf("inherited context: %+v", c)
				}
				switch tc.name {
				case "pr.checks":
					if a.String("repo-slug") != "o/r" || a.Int("number") != 7 {
						t.Fatal("PR arguments")
					}
				case "thread.list":
					if !a.Bool("archived") || a.Int("limit") != 1 {
						t.Fatal("thread filter")
					}
				case "thread.get":
					if c.ActiveThreadID != "s-1" {
						t.Fatal("thread target")
					}
				}
				return command.Result{Message: "private", JSON: tc.response}, nil
			},
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	m := e.start()
	for _, tc := range list {
		if group, err := plugin.ArtifactReadGroup(tc.name, false); err != nil || group != tc.group {
			t.Fatalf("%s: %s %v", tc.name, group, err)
		}
		if _, err := m.WatchArtifactResource(t.Context(), "doc", tc.name, tc.raw); !errors.Is(err, plugin.ErrInvalidArgument) {
			t.Fatalf("watched %s: %v", tc.name, err)
		}
		result := m.ReadArtifactResource(t.Context(), tc.name, tc.raw)
		if result.Err != nil || !json.Valid(result.Data) || strings.Contains(string(result.Data), "private") || !strings.Contains(string(result.Data), tc.want) {
			t.Fatalf("%s: %s %v", tc.name, result.Data, result.Err)
		}
	}
	if s.ClaudeSessionId == "" || len(p.Remotes) == 0 || w.ManagedDir == "" {
		t.Fatal("mutated provider records")
	}
	for _, bad := range []struct{ name, args string }{
		{"thread.list", `{"all":true}`}, {"thread.list", `{"archived":"false"}`}, {"thread.list", `{"limit":1.2}`},
		{"thread.get", "{}"}, {"thread.get", `{"id":"  "}`}, {"thread.get", `{"id":123}`}, {"project.list", `{"group":"threads.read"}`},
		{"pr.checks", "{}"}, {"pr.checks", `{"thread":"s-1"}`}, {"pr.checks", `{"repo-slug":"a/..","number":1}`},
		{"pr.checks", `{"repo-slug":"o/r"}`}, {"pr.checks", `{"repo-slug":"o/r","number":0}`},
		{"companion.status", "{}"}, {"thread.send", "{}"}, {"thread.open", "{}"}, {"page.permissions.get", "{}"},
	} {
		if r := m.ReadArtifactResource(t.Context(), bad.name, bad.args); !errors.Is(r.Err, plugin.ErrInvalidArgument) || r.Data != nil {
			t.Fatalf("accepted %+v: %+v", bad, r)
		}
	}
	if runs != len(list) {
		t.Fatal("unexpected registry invocation")
	}
}

func TestArtifactCommandDrift(t *testing.T) {
	for _, test := range []struct {
		name string
		read bool
		res  command.Result
	}{
		{"write", false, command.Result{}},
		{"shape", true, command.Result{JSON: map[string]string{"private": "private"}}},
		{"removed", true, command.Result{ExitCode: 1, JSON: &v1.Thread{Id: "s"}}},
		{"size", true, command.Result{JSON: &v1.Thread{Id: "s", Name: strings.Repeat("x", 2<<20)}}},
	} {
		t.Run(test.name, func(t *testing.T) {
			e := newEnv(t, nil)
			if err := e.reg.Register(command.Command{
				Name: "thread.get", Title: "Read", Category: "Test", ReadOnly: test.read,
				Args: []command.ArgSpec{{Name: "id", Type: command.String}},
				Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
					if !test.read {
						t.Fatal("ran a write")
					}
					return test.res, nil
				},
			}); err != nil {
				t.Fatal(err)
			}
			got := e.start().ReadArtifactResource(t.Context(), "thread.get", `{"id":"s"}`)
			if got.Data != nil || !errors.Is(got.Err, plugin.ErrFailedPrecondition) {
				t.Fatalf("got %d bytes and %v", len(got.Data), got.Err)
			}
		})
	}
}
