package thread

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

func changeLines(t *testing.T, parts []undo.Part) []string {
	t.Helper()
	var out []string
	for _, p := range parts {
		c, err := ParseChange(p)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, p.ID+" "+c.Before+">"+c.After)
	}
	return out
}

// The parts of a change, in the order an undo puts them back: the settings, the labels and the
// projects taken out before those added, and the workspace last.
func TestChanges(t *testing.T) {
	t.Parallel()
	before := Thread{ID: "s-1", Name: "Fix login", AutoNamed: true, Model: "claude-opus-5-5[1m]", Effort: "medium", PermissionMode: PermissionAuto,
		Labels: []string{"a", "b"}, ProjectID: "web", ProjectIDs: []string{"api", "web"}, WorkspaceID: "w-1",
		LinkedPullRequests: []LinkedPullRequest{{URL: "u1", Source: LinkBranch}, {URL: "u2"}}}
	after := before
	after.Name, after.AutoNamed = "Login bug", false
	after.Model, after.Effort, after.PermissionMode, after.BudgetUSD = "claude-sonnet-5-5", "high", PermissionSupervised, 2.5
	after.Labels = []string{"b", "c"}
	after.ProjectIDs, after.WorkspaceID = []string{"lib", "web"}, ""
	after.LinkedPullRequests = []LinkedPullRequest{{URL: "u2"}}
	after.Status = StatusBusy // not a setting: no part

	parts := Changes(before, after)
	want := []string{"name Fix login>Login bug", "model claude-opus-5-5[1m]>claude-sonnet-5-5", "effort medium>high", "permission auto>supervised",
		"budget 0>2.5", "label:a in>out", "label:c out>in", "api in>out", "lib out>in", "workspace w-1>"}
	if got := changeLines(t, parts); !slices.Equal(got, want) {
		t.Fatalf("parts\n %q\nwant\n %q", got, want)
	}
	name, _ := ParseChange(parts[0])
	api, _ := ParseChange(parts[7])
	if name.Naming != NamedAuto || len(api.Links) != 1 || api.Links[0].URL != "u1" {
		t.Errorf("the name was given %q, the branch links that went with api %+v", name.Naming, api.Links)
	}
	if len(Changes(before, before)) != 0 {
		t.Error("parts for no change")
	}
}

// How a part stands: one row where it stands as the change left it, one for each way it moved on.
func TestStandsIn(t *testing.T) {
	t.Parallel()
	s := Thread{ID: "s-1", Name: "Login bug", Model: "claude-sonnet-5-5[1m]", Effort: "high", PermissionMode: PermissionSupervised, BudgetUSD: 2.5,
		Labels: []string{"c"}, ProjectID: "web", ProjectIDs: []string{"lib", "web"}, WorkspaceID: "w-2"}
	names := func(id string) string { return map[string]string{"w-2": "platform"}[id] }
	tests := []struct {
		name  string
		s     Thread
		found bool
		c     Change
		want  undo.Where
		why   string
	}{
		{"name as left", s, true, Change{Field: FieldName, Before: "Fix login", After: "Login bug"}, undo.AsLeft, ""},
		{"name as before", s, true, Change{Field: FieldName, Before: "Login bug", After: "Other"}, undo.AsBefore, ""},
		{"name changed since", s, true, Change{Field: FieldName, Before: "Fix login", After: "Other"}, undo.Moved, "it is called Login bug since"},
		{"model as left", s, true, Change{Field: FieldModel, Before: "claude-opus-5-5[1m]", After: "claude-sonnet-5-5[1m]"}, undo.AsLeft, ""},
		{"model changed since", s, true, Change{Field: FieldModel, Before: "a", After: "b"}, undo.Moved, "it uses Sonnet 5.5 since"},
		{"effort changed since", s, true, Change{Field: FieldEffort, Before: "low", After: "medium"}, undo.Moved, "its reasoning is high since"},
		{"permission as left", s, true, Change{Field: FieldPermission, Before: "auto", After: "supervised"}, undo.AsLeft, ""},
		{"permission back since", s, true, Change{Field: FieldPermission, Before: "supervised", After: "accept-edits"}, undo.AsBefore, ""},
		{"permission changed since", s, true, Change{Field: FieldPermission, Before: "auto", After: "accept-edits"}, undo.Moved, "it runs supervised since"},
		{"budget changed since", s, true, Change{Field: FieldBudget, Before: "0", After: "5"}, undo.Moved, "its budget is $2.5 since"},
		{"budget removed since", Thread{ID: "s-1"}, true, Change{Field: FieldBudget, Before: "1", After: "5"}, undo.Moved, "it has no budget since"},
		{"label added, as left", s, true, Change{Field: FieldLabel, Key: "c", Before: Out, After: In}, undo.AsLeft, ""},
		{"label added, taken off since", s, true, Change{Field: FieldLabel, Key: "d", Before: Out, After: In}, undo.AsBefore, ""},
		{"project taken out, as left", s, true, Change{Field: FieldProject, Key: "api", Before: In, After: Out}, undo.AsLeft, ""},
		{"project taken out, back since", s, true, Change{Field: FieldProject, Key: "lib", Before: In, After: Out}, undo.AsBefore, ""},
		{"workspace left, as left", Thread{ID: "s-1"}, true, Change{Field: FieldWorkspace, Before: "w-1", After: ""}, undo.AsLeft, ""},
		{"workspace followed since", s, true, Change{Field: FieldWorkspace, Before: "w-1", After: ""}, undo.Moved, "it follows workspace platform since"},
		{"workspace left since", Thread{ID: "s-1"}, true, Change{Field: FieldWorkspace, Before: "w-1", After: "w-3"}, undo.Moved, "it follows no workspace since"},
		{"thread removed", Thread{}, false, Change{Field: FieldName, Before: "a", After: "b"}, undo.Gone, "the thread was removed since"},
		{"a field of a later version", s, true, Change{Field: "colour"}, undo.Moved, "this version does not know the field colour"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w, why := StandsIn(tt.s, tt.found, tt.c, names)
			if w != tt.want || why != tt.why {
				t.Errorf("= %v %q, want %v %q", w, why, tt.want, tt.why)
			}
		})
	}
}

// undoEnv is memberEnv with a call that records its undo, in an undo store in the same database.
func undoEnv(t *testing.T) (*env, func(command string) (context.Context, *undo.Recorder)) {
	t.Helper()
	e, _, _ := memberEnv(t)
	call := func(command string) (context.Context, *undo.Recorder) {
		r := undo.New(undo.Options{DB: e.m.opts.DB}).Recorder(undo.Plan{Command: command, Principal: undo.User, Class: undo.Exact, Label: command})
		return undo.WithRecorder(e.ctx(), r), r
	}
	return e, call
}

// putBack puts back each part of u as its way back would, as undo.run does, and says what it
// refused: "" for none.
func putBack(t *testing.T, e *env, u *undo.Undo) string {
	t.Helper()
	var refused []string
	for _, p := range u.Parts {
		c, err := ParseChange(p)
		if err != nil {
			t.Fatal(err)
		}
		if w, _ := e.m.Stands(c); w == undo.AsBefore {
			continue
		}
		ctx := Undoing(e.ctx(), c)
		switch c.Field {
		case FieldName:
			_, err = e.m.Rename(ctx, c.Thread, c.Before)
		case FieldLabel:
			if c.Before == In {
				_, err = e.m.Label(ctx, c.Thread, []string{c.Key}, nil, false)
			} else {
				_, err = e.m.Label(ctx, c.Thread, nil, []string{c.Key}, false)
			}
		case FieldWorkspace:
			_, err = e.m.SetWorkspace(ctx, c.Thread, c.Before)
		case FieldProject:
			if c.Before == In {
				_, err = e.m.AddProject(ctx, c.Thread, c.Key)
			} else {
				_, err = e.m.RemoveProject(ctx, c.Thread, c.Key)
			}
		case FieldModel:
			_, err = e.m.SetModel(ctx, c.Thread, c.Before)
		case FieldEffort:
			_, err = e.m.SetEffort(ctx, c.Thread, c.Before)
		default:
			t.Fatalf("no way back for %s here", c.Field)
		}
		if err != nil {
			refused = append(refused, p.ID+": "+err.Error())
		}
	}
	return strings.Join(refused, "; ")
}

// Taking a project out of a thread that follows a workspace records the project and the
// workspace with the change, in one undo; putting them back brings the project back on its
// checkout and the thread follows the workspace again. The undo survives a restart.
func TestUndoProjectRemoval(t *testing.T) {
	t.Parallel()
	e, call := undoEnv(t)
	s := e.create(CreateOptions{ProjectID: "r1", ProjectIDs: []string{"r1", "r2"}, WorkspaceID: "w-plat"})
	if err := e.m.Close(e.ctx(), s.ID); err != nil {
		t.Fatal(err)
	}
	checkout := s.CheckoutPaths["r2"]
	ctx, rec := call("thread.project.remove")
	if _, err := e.m.RemoveProject(ctx, s.ID, "api"); err != nil {
		t.Fatal(err)
	}
	u, _ := rec.Made(ctx)
	if u == nil {
		t.Fatal("no undo")
	}
	if got, want := changeLines(t, u.Parts), []string{"r2 in>out", "workspace w-plat>"}; !slices.Equal(got, want) {
		t.Fatalf("parts %q, want %q", got, want)
	}
	ws := e.m.opts.Workspaces
	e.restart(func(o *Options) { o.Workspaces = ws })
	if list, _ := undo.New(undo.Options{DB: e.m.opts.DB}).List(e.ctx(), undo.User); len(list) != 1 {
		t.Fatalf("after a restart undos %+v", list)
	}
	if why := putBack(t, e, u); why != "" {
		t.Fatalf("refused: %s", why)
	}
	got, _ := e.m.Get(e.ctx(), s.ID)
	if !slices.Equal(got.ProjectIDs, []string{"r1", "r2"}) || got.CheckoutPaths["r2"] != checkout || got.WorkspaceID != "w-plat" {
		t.Errorf("put back %+v, want api on %s and workspace w-plat", got, checkout)
	}
	if list, _ := undo.New(undo.Options{DB: e.m.opts.DB}).List(e.ctx(), undo.User); len(list) != 1 {
		t.Errorf("undos %+v: a way back records none", list)
	}
}

// A call that writes several times (thread.edit's fields) has one undo; a way back whose field
// moved on since is refused under the store's lock, and the field is left as it is.
func TestUndoSeveralFieldsAndMovedOn(t *testing.T) {
	t.Parallel()
	e, call := undoEnv(t)
	s := e.create(CreateOptions{ProjectID: "r1", Name: "First", Labels: []string{"old"}, Effort: "medium"})
	if err := e.m.Close(e.ctx(), s.ID); err != nil {
		t.Fatal(err)
	}
	ctx, rec := call("thread.edit")
	if _, err := e.m.Label(ctx, s.ID, []string{"new"}, []string{"old"}, false); err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.SetEffort(ctx, s.ID, "high"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.Rename(ctx, s.ID, "Second"); err != nil {
		t.Fatal(err)
	}
	u, _ := rec.Made(ctx)
	if got, want := changeLines(t, u.Parts), []string{"label:old in>out", "label:new out>in", "effort " + s.Effort + ">high", "name First>Second"}; !slices.Equal(got, want) {
		t.Fatalf("parts %q, want %q", got, want)
	}
	// Someone renames it again meanwhile: the name stays; the rest goes back.
	if _, err := e.m.Rename(e.ctx(), s.ID, "Third"); err != nil {
		t.Fatal(err)
	}
	why := putBack(t, e, u)
	if !strings.Contains(why, "name: ") || !strings.Contains(why, "it is called Third since") || strings.Count(why, ";") != 0 {
		t.Errorf("refused %q, want the name alone", why)
	}
	got, _ := e.m.Get(e.ctx(), s.ID)
	if got.Name != "Third" || !slices.Equal(got.Labels, []string{"old"}) || got.Effort != s.Effort {
		t.Errorf("put back %+v", got)
	}
	// Refused with undo.ErrMoved, which undo.run tells apart.
	c, _ := ParseChange(u.Parts[3])
	if _, err := e.m.Rename(Undoing(e.ctx(), c), s.ID, "First"); !errors.Is(err, undo.ErrMoved) {
		t.Errorf("a way back over a later rename: %v, want ErrMoved", err)
	}
}

// Undoing a rename gives the name back as it was given: one the namer gave is the namer's again.
func TestUndoRenameGivesBackAutomaticNaming(t *testing.T) {
	t.Parallel()
	e, call := undoEnv(t)
	s := e.create(CreateOptions{ProjectID: "r1", Name: "Fix login"})
	e.m.update(s.ID, true, func(rec *record) { rec.s.AutoNamed = true })
	ctx, rec := call("thread.rename")
	if _, err := e.m.Rename(ctx, s.ID, "Mine"); err != nil {
		t.Fatal(err)
	}
	u, _ := rec.Made(ctx)
	if why := putBack(t, e, u); why != "" {
		t.Fatal(why)
	}
	if got, _ := e.m.Get(e.ctx(), s.ID); got.Name != "Fix login" || !got.AutoNamed {
		t.Errorf("put back %q auto %t, want the namer's name", got.Name, got.AutoNamed)
	}
}

// Undoing a rename of a thread that still had its provisional name leaves the namer free to
// name it, as before the rename, wherever the namer was when the rename came.
func TestUndoRenameOfAProvisionalNameNamesIt(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		// before runs before the rename, after between the rename and its way back; release
		// lets a held namer answer.
		before, after func(e *env, id string, release func())
		// later: the runner hands the namer the first message only after the way back.
		later bool
		calls int // namer calls in all
	}{
		{name: "the runner had not handed it the message yet", calls: 1, later: true},
		{name: "the rename came before the runner's call", calls: 1,
			after: func(e *env, id string, _ func()) { e.m.startNaming(id, "tidy docs") }},
		{name: "its answer came while renamed", calls: 2,
			before: func(e *env, id string, _ func()) { e.m.startNaming(id, "tidy docs") },
			after: func(e *env, id string, release func()) {
				release()
				e.waitFor(id, "the answer ignored", func(Thread) bool {
					e.m.mu.Lock()
					defer e.m.mu.Unlock()
					return !e.m.recs[id].namerRunning
				})
			}},
		{name: "a call still out", calls: 1,
			before: func(e *env, id string, _ func()) { e.m.startNaming(id, "tidy docs") }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e, call := undoEnv(t)
			held := make(chan struct{})
			release := sync.OnceFunc(func() { close(held) })
			e.mu.Lock()
			e.namer = func(msg string) (string, error) {
				<-held
				return "named-" + strings.Fields(msg)[0], nil
			}
			e.mu.Unlock()
			s := e.create(CreateOptions{ProjectID: "r1"})
			e.m.update(s.ID, true, func(rec *record) { rec.s.Name, rec.s.NameProvisional = "Tidy the docs", true })
			if tt.before != nil {
				tt.before(e, s.ID, release)
			}
			ctx, rec := call("thread.rename")
			if _, err := e.m.Rename(ctx, s.ID, "Mine"); err != nil {
				t.Fatal(err)
			}
			if tt.after != nil {
				tt.after(e, s.ID, release)
			}
			u, _ := rec.Made(ctx)
			if why := putBack(t, e, u); why != "" {
				t.Fatal(why)
			}
			if got, _ := e.m.Get(e.ctx(), s.ID); got.Name != "Tidy the docs" || !got.NameProvisional {
				t.Fatalf("put back %q provisional %t, want the provisional name", got.Name, got.NameProvisional)
			}
			if tt.later {
				e.m.startNaming(s.ID, "tidy docs")
			}
			release()
			e.waitFor(s.ID, "the namer's name", func(s Thread) bool { return s.Name == "named-tidy" && !s.NameProvisional })
			e.mu.Lock()
			defer e.mu.Unlock()
			if len(e.named) != tt.calls {
				t.Errorf("namer called %d times (%q), want %d", len(e.named), e.named, tt.calls)
			}
		})
	}
}
