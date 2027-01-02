package daemon

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	refusal "github.com/alexwaumann/code-foundry/internal/refuse" // auth.go has a refuse of its own
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// removalFakes are the stores a removal drives, as far as it uses them.
type removalFakes struct {
	projects   []project.Project
	actions    []action.Action
	running    int
	workspaces []workspace.Workspace
	unregErr   error
	cleaned    []string
	log        []string
	// finish is FinishRemoved's verdict on one worktree, given its hold: removed, or why not;
	// nil: nothing is finished.
	finish func(path string, hold func(string) string) (bool, string)
	// restoreErr is Restore's refusal; nil: it registers the project again.
	restoreErr error
	// repo is what RepositoryOf says of every project; changed, when set, is RegistrationChecked's
	// reason for another repository at the folder.
	repo    project.Repository
	changed string
	// locatedAt, when set, is where a locate that finished since the project was read put it:
	// UnregisterAt refuses any other folder as changed, as the store does ("" is wherever it is).
	locatedAt string
}

func (f *removalFakes) Snapshot() *project.Snapshot { return &project.Snapshot{Projects: f.projects} }
func (f *removalFakes) UnregisterAt(_ context.Context, id, path string) error {
	if f.unregErr != nil {
		return f.unregErr
	}
	if f.locatedAt != "" && path != "" && path != f.locatedAt {
		return refusal.Changed("%w: project %s was located at %s since it was read at %s; remove it again", project.ErrFailedPrecondition, id, f.locatedAt, path)
	}
	f.projects = slices.DeleteFunc(f.projects, func(p project.Project) bool { return p.ID == id })
	f.log = append(f.log, "unregister")
	return nil
}
func (f *removalFakes) RegistrationStands(r project.Registration) (undo.Where, string) {
	if slices.ContainsFunc(f.projects, func(p project.Project) bool { return p.ID == r.ID }) {
		return undo.AsBefore, ""
	}
	return undo.AsLeft, ""
}
func (f *removalFakes) RegistrationChecked(_ context.Context, r project.Registration) (undo.Where, string) {
	if w, why := f.RegistrationStands(r); w != undo.AsLeft || f.changed == "" {
		return w, why
	}
	return undo.Moved, f.changed
}
func (f *removalFakes) RepositoryOf(id string) (project.Repository, bool) {
	return f.repo, slices.ContainsFunc(f.projects, func(p project.Project) bool { return p.ID == id })
}
func (f *removalFakes) Restore(_ context.Context, r project.Registration) (project.Project, error) {
	if f.restoreErr != nil {
		return project.Project{}, f.restoreErr
	}
	p := project.Project{ID: r.ID, Name: r.Name, Path: r.Path}
	if !slices.ContainsFunc(f.projects, func(q project.Project) bool { return q.ID == r.ID }) {
		f.projects = append(f.projects, p)
	}
	return p, nil
}
func (f *removalFakes) FinishRemoved(_ context.Context, r project.Registration, hold func(string) string, _ func(context.Context, project.Worktree)) []project.RemovedWorktree {
	var out []project.RemovedWorktree
	for _, path := range r.Worktrees {
		if f.finish != nil {
			removed, why := f.finish(path, hold)
			out = append(out, project.RemovedWorktree{Path: path, Removed: removed, Reason: why})
		}
	}
	return out
}

type removalActionFakes struct{ *removalFakes }

func (f removalActionFakes) Snapshot() *action.Snapshot { return &action.Snapshot{Actions: f.actions} }
func (f removalActionFakes) ProjectActions(pid string) []action.Action {
	return slices.DeleteFunc(slices.Clone(f.actions), func(a action.Action) bool { return a.ProjectID != pid })
}
func (f removalActionFakes) Running(string) int { return f.running }
func (f removalActionFakes) ProjectRemoved(_ context.Context, pid string) {
	f.actions = slices.DeleteFunc(f.actions, func(a action.Action) bool { return a.ProjectID == pid })
	f.running = 0
	f.log = append(f.log, "actions")
}
func (f removalActionFakes) ActionStands(a action.Action) (undo.Where, string) {
	if slices.ContainsFunc(f.actions, func(x action.Action) bool { return x.ID == a.ID }) {
		return undo.AsBefore, ""
	}
	return undo.AsLeft, ""
}
func (f removalActionFakes) Restore(_ context.Context, a action.Action) (action.Action, error) {
	if !slices.ContainsFunc(f.actions, func(x action.Action) bool { return x.ID == a.ID }) {
		f.actions = append(f.actions, a)
	}
	return a, nil
}

type removalWorkspaceFakes struct{ *removalFakes }

func (f removalWorkspaceFakes) Snapshot() *workspace.Snapshot {
	return &workspace.Snapshot{Workspaces: f.workspaces}
}
func (f removalWorkspaceFakes) MembershipParts(pid string) []undo.Part {
	var out []undo.Part
	for _, w := range f.workspaces {
		if w.Member(pid) {
			out = append(out, undo.Part{ID: workspace.FieldMember + ":" + w.ID, Data: []byte(`{"workspace":"` + w.ID + `","project":"` + pid + `","field":"member"}`)})
		}
		if w.DefaultPrimary == pid {
			out = append(out, undo.Part{ID: workspace.FieldPrimary + ":" + w.ID, Data: []byte(`{"workspace":"` + w.ID + `","field":"primary","before":"` + pid + `"}`)})
		}
	}
	return out
}
func (f removalWorkspaceFakes) MembershipStands(workspace.Change) (undo.Where, string) {
	return undo.AsLeft, ""
}
func (f removalWorkspaceFakes) RestoreMembership(_ context.Context, c workspace.Change) (workspace.Workspace, error) {
	for i, w := range f.workspaces {
		if w.ID == c.Workspace {
			switch {
			case c.Field == workspace.FieldMember && !w.Member(c.Project):
				f.workspaces[i].Members = append(f.workspaces[i].Members, c.Project)
			case c.Field == workspace.FieldPrimary:
				f.workspaces[i].DefaultPrimary = c.Before
			}
			f.log = append(f.log, "restore "+c.Field+" "+c.Workspace)
			return f.workspaces[i], nil
		}
	}
	return workspace.Workspace{}, workspace.ErrNotFound
}
func (f removalWorkspaceFakes) ProjectRemoved(_ context.Context, pid string) error {
	for i := range f.workspaces {
		workspace.DropMember(&f.workspaces[i], pid)
	}
	f.log = append(f.log, "workspaces")
	return nil
}

func newRemovalFakes(secret string) (*removalFakes, *projectRemoval) {
	f := &removalFakes{
		projects:   []project.Project{{ID: "p1", Name: "app", Path: "/src/app"}},
		actions:    []action.Action{{ID: "a1", ProjectID: "p1", Name: "Deploy", Command: secret}},
		workspaces: []workspace.Workspace{{ID: "w1", Name: "Shop", Members: []string{"p1", "p2"}}},
	}
	r := &projectRemoval{
		log: slog.New(slog.NewTextHandler(io.Discard, nil)), projects: f, actions: removalActionFakes{f}, workspaces: removalWorkspaceFakes{f},
		cleanNow: func(_ context.Context, id string) { f.cleaned = append(f.cleaned, id) },
	}
	return f, r
}

// recording is ctx for a call of project.remove that records its undo; vouched when its question
// went because of the undo.
func recording(t *testing.T, vouched bool) (context.Context, *undo.Recorder) {
	t.Helper()
	m := undo.New(undo.Options{DB: dbtest.Open(t)})
	rec := m.Recorder(undo.Plan{Command: "project.remove", Principal: undo.User, Class: undo.Exact, Label: "Removed project “app”"})
	if vouched {
		rec.Vouch()
	}
	return undo.WithRecorder(context.Background(), rec), rec
}

// A removal records its registration first, then its actions and its places, holds the worktrees
// back while its undo lasts, and lets go of the project in the other stores as it always did.
func TestProjectRemovalRecordsAndHolds(t *testing.T) {
	f, r := newRemovalFakes("echo hi")
	ctx, rec := recording(t, true)
	if err := r.Remove(ctx, "p1"); err != nil {
		t.Fatal(err)
	}
	u, warning := rec.Made(context.Background())
	if u == nil || warning != "" {
		t.Fatalf("undo %+v, warning %q", u, warning)
	}
	var ids []string
	for _, p := range u.Parts {
		ids = append(ids, p.ID)
	}
	if !slices.Equal(ids, []string{"project:p1", "action:a1", "member:w1"}) {
		t.Errorf("parts %v", ids)
	}
	if len(f.cleaned) != 0 {
		t.Errorf("cleaned %v at once: the undo holds the worktrees", f.cleaned)
	}
	if !slices.Equal(f.log, []string{"unregister", "actions", "workspaces"}) {
		t.Errorf("did %v", f.log)
	}

	// With no undo, the worktrees go at once, as they always did.
	f, r = newRemovalFakes("echo hi")
	if err := r.Remove(context.Background(), "p1"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(f.cleaned, []string{"p1"}) {
		t.Errorf("cleaned %v without an undo", f.cleaned)
	}
}

// When nothing asked because nothing ran, a run or a terminal started since the plan is not
// stopped unasked: the removal refuses, and nothing changes. Asked, it goes on.
func TestProjectRemovalRefusesARunStartedSince(t *testing.T) {
	f, r := newRemovalFakes("echo hi")
	f.running = 1
	ctx, rec := recording(t, true)
	err := r.Remove(ctx, "p1")
	if !errors.Is(err, project.ErrFailedPrecondition) || !errors.Is(err, refusal.ErrChanged) || !strings.Contains(err.Error(), "started since") {
		t.Fatalf("Remove = %v, want changed since", err)
	}
	if len(f.log) != 0 || len(f.projects) != 1 {
		t.Errorf("did %v", f.log)
	}
	if u, _ := rec.Made(context.Background()); u != nil {
		t.Errorf("an undo of a refused removal: %+v", u)
	}

	ctx, _ = recording(t, false) // asked: the user saw it
	if err := r.Remove(ctx, "p1"); err != nil {
		t.Fatal(err)
	}

	// A terminal of the project, which the shell reaper closes once it goes, is the same; a free
	// one and one that exited are not the project's to lose.
	f, r = newRemovalFakes("echo hi")
	r.terminals = func() []terminal.Terminal {
		return []terminal.Terminal{
			{ID: "t1", State: terminal.StateRunning, Labels: map[string]string{termlabel.Kind: termlabel.KindShell, termlabel.Project: "p1"}},
			{ID: "t2", State: terminal.StateExited, Labels: map[string]string{termlabel.Kind: termlabel.KindShell, termlabel.Project: "p1"}},
			{ID: "t3", State: terminal.StateRunning, Labels: map[string]string{termlabel.Kind: termlabel.KindShell, termlabel.Project: "p2"}},
		}
	}
	if plan, err := r.Plan(context.Background(), "p1"); err != nil || plan.Terminals != 1 || plan.Running != 0 {
		t.Errorf("plan %+v, %v", plan, err)
	}
	ctx, _ = recording(t, true)
	if err := r.Remove(ctx, "p1"); err == nil || len(f.log) != 0 {
		t.Errorf("Remove with a terminal opened since = %v, did %v", err, f.log)
	}
}

// Too large to record: the plan fails, so the call asks and goes on with no undo; the removal
// itself still works. The plan never quotes a part.
func TestProjectRemovalTooLarge(t *testing.T) {
	big := "TOKEN=" + strings.Repeat("x", undo.MaxParts)
	f, r := newRemovalFakes(big)
	_, err := r.Plan(context.Background(), "p1")
	if !errors.Is(err, errTooLarge) || strings.Contains(err.Error(), "TOKEN") {
		t.Fatalf("Plan = %v", err)
	}
	if err := r.Remove(context.Background(), "p1"); err != nil || len(f.projects) != 0 || !slices.Equal(f.cleaned, []string{"p1"}) {
		t.Errorf("Remove = %v, projects %v, cleaned %v", err, f.projects, f.cleaned)
	}
}

// A removal that fails to unregister keeps everything and leaves no undo.
func TestProjectRemovalThatFails(t *testing.T) {
	f, r := newRemovalFakes("echo hi")
	f.unregErr = errors.New("disk full")
	ctx, rec := recording(t, true)
	if err := r.Remove(ctx, "p1"); err == nil {
		t.Fatal("no error")
	}
	if u, _ := rec.Made(context.Background()); u != nil || len(f.actions) != 1 {
		t.Errorf("undo %+v, actions %v", u, f.actions)
	}
}

// A crash between the unregister and the drops: the project is gone, its action and its place
// are still there and about to go. They stand as the removal leaves them, so that the start
// (undo.Manager.Settle) keeps them in the undo.
func TestProjectRemovalStandsAfterACrash(t *testing.T) {
	f, r := newRemovalFakes("echo hi")
	parts := r.parts(f.projects[0])
	f.projects = nil // unregistered; the drops did not run
	for _, p := range parts {
		if got, why := r.Stands(context.Background(), p); got != undo.AsLeft {
			t.Errorf("%s stands %v (%s)", p.ID, got, why)
		}
	}
	// Before the unregister: nothing happened, and the start lets the undo go.
	f, r = newRemovalFakes("echo hi")
	if got, _ := r.Stands(context.Background(), r.parts(f.projects[0])[0]); got != undo.AsBefore {
		t.Errorf("registration stands %v before the act", got)
	}
}

// While the project's own part is refused as something that may pass (its folder is not there
// now), its actions and places are too, so that the undo keeps them all for another try; once the
// project is back, each comes back with it.
func TestProjectRemovalWaitsForItsProject(t *testing.T) {
	f, r := newRemovalFakes("echo hi")
	f.workspaces[0].DefaultPrimary = "p1" // a default that moves with it: a part of its own
	ctx, rec := recording(t, true)
	if err := r.Remove(ctx, "p1"); err != nil {
		t.Fatal(err)
	}
	u, _ := rec.Made(context.Background())
	f.restoreErr = refusal.Passing("%w: project app: its folder is not at /src/app now", project.ErrFailedPrecondition)
	for _, p := range u.Parts {
		if err := r.Restore(context.Background(), p); !errors.Is(err, refusal.ErrPassing) {
			t.Errorf("%s while its folder is not there: %v, want a refusal that may pass", p.ID, err)
		}
	}
	if len(f.actions) != 0 || f.workspaces[0].Member("p1") {
		t.Fatalf("put back without its project: actions %v, workspace %v", f.actions, f.workspaces[0].Members)
	}

	f.restoreErr = nil // its folder is back
	for _, p := range u.Parts {
		if err := r.Restore(context.Background(), p); err != nil {
			t.Errorf("%s once its folder is back: %v", p.ID, err)
		}
	}
	if _, ok := f.Snapshot().Project("p1"); !ok || len(f.actions) != 1 || !f.workspaces[0].Member("p1") || f.workspaces[0].DefaultPrimary != "p1" {
		t.Errorf("not all back: projects %v, actions %v, workspace %+v", f.projects, f.actions, f.workspaces[0])
	}
}

// The removal records the project's repository without a login in its origin, and its undo asks
// the checked verdict of the project's folder: another repository there is its place taken, so
// that the undo's end does not run for it.
func TestProjectRemovalRecordsItsRepository(t *testing.T) {
	f, r := newRemovalFakes("echo hi")
	f.repo = project.Repository{Git: true, OriginURL: "https://ann:tok-secret@example.com/acme/app.git", Head: "0123456789012345678901234567890123456789"}
	ctx, rec := recording(t, true)
	if err := r.Remove(ctx, "p1"); err != nil {
		t.Fatal(err)
	}
	u, _ := rec.Made(context.Background())
	reg, err := project.ParseRegistration(u.Parts[0])
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(u.Parts[0].Data), "tok-secret") || reg.OriginURL != "https://example.com/acme/app.git" || !reg.Git || reg.Head != f.repo.Head {
		t.Errorf("recorded %s; want the repository, its origin without the login", u.Parts[0].Data)
	}
	if w, why := r.Stands(context.Background(), u.Parts[0]); w != undo.AsLeft {
		t.Errorf("Stands = %v (%s); want as the removal left it", w, why)
	}
	f.changed = "another repository is at /src/app now, not the project's"
	if w, why := r.Stands(context.Background(), u.Parts[0]); w != undo.Moved || why != f.changed {
		t.Errorf("Stands = %v (%s); want its place taken", w, why)
	}
}
