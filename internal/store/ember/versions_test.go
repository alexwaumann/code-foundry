package ember

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func reviewEnv(t *testing.T) (*env, *projecttest.Fake, thread.Thread) {
	t.Helper()
	p := projecttest.New(nil)
	p.Put(project.Project{ID: "app", Git: true, Worktrees: []project.Worktree{{Path: "/worker", Branch: "feat/app"}}})
	e := newEnv(t, func(e *env) { e.opts.Projects = p })
	w := thread.Thread{ID: "s-worker", ProjectID: "app", WorktreePath: "/worker", Branch: "feat/app",
		CheckoutPaths: map[string]string{"app": "/worker", "other": "/other"},
		Report:        thread.Report{Status: thread.ReportDone, Summary: "Initial report"}}
	e.threads.Put(w)
	return e, p, w
}

func TestSavedReviews(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	e, p, w := reviewEnv(t)
	e.advance(999 * time.Microsecond) // timestamps would round up on the frontend
	list := project.WorktreeCompare{Base: project.ResolvedSource{SHA: "abc", Label: "main"}, TotalFiles: 1,
		Files: []project.CompareChange{{Path: "after.png", OldPath: "before.png", Binary: true, Status: "R"}}}
	image := func(b byte) project.FileVersion {
		return project.FileVersion{Present: true, Binary: true, Contents: []byte{0, b, 255}}
	}
	p.SetCompare(list, project.CompareSides{Old: image(1), New: image(2), Status: "R"})
	first, err := e.s.AddTask(ctx, NewTask{Title: "One", ThreadID: w.ID, State: StateDone})
	if err != nil {
		t.Fatal(err)
	}
	if first.UpdatedAt.Nanosecond()%1e6 != 0 {
		t.Fatal("board timestamp is not a whole millisecond")
	}
	check := func(name string) {
		t.Helper()
		if !slices.Contains(p.Calls, name) {
			t.Fatalf("missing call %q among %v", name, p.Calls)
		}
	}
	check("CompareWorktree app /worker 0: 1: []")
	check("CompareFile app /worker after.png before.png")
	doing, done := StateDoing, StateDone
	title, outcome := "Two", "New text"
	if _, err := e.s.UpdateTask(ctx, first.ID, TaskUpdate{State: &doing, Title: &title}); err != nil {
		t.Fatal(err)
	}
	list.Files = []project.CompareChange{{Path: "notes.md", Status: "A", Added: 1}}
	p.SetCompare(list, project.CompareSides{New: project.FileVersion{Present: true, Contents: []byte("new")}, Status: "A"})
	second, err := e.s.UpdateTask(ctx, first.ID, TaskUpdate{State: &done, Outcome: &outcome})
	if err != nil {
		t.Fatal(err)
	}
	third, err := e.s.UpdateTask(ctx, first.ID, TaskUpdate{State: &done})
	if err != nil || third.UpdatedAt.UnixMilli() <= second.UpdatedAt.UnixMilli() || second.UpdatedAt.UnixMilli() <= first.UpdatedAt.UnixMilli() {
		t.Fatalf("same tick completions: %+v %+v %+v %v", first, second, third, err)
	}
	if err := e.threads.Remove(ctx, w.ID); err != nil {
		t.Fatal(err)
	}
	p.Put(project.Project{ID: "app"})
	e.s.Close()
	again, err := New(ctx, e.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer again.Close()
	versions, err := again.ListVersions(ctx, first.ID)
	if err != nil || len(versions) != 3 {
		t.Fatalf("saved versions: %+v %v", versions, err)
	}
	board, _ := again.Snapshot().Task(first.ID)
	if v := versions[0]; v.Version != 3 || v.Outcome != outcome || v.UpdatedAtMs != board.UpdatedAt.UnixMilli() || v.Title != title {
		t.Fatalf("latest version: %+v, task %+v", v, board)
	}
	if v := versions[2]; v.Version != 1 || v.TaskID != first.ID || v.Outcome != "Initial report" || v.Title != "One" ||
		v.Branch != "feat/app" || !strings.Contains(v.Warning, "primary") || v.UpdatedAtMs != first.UpdatedAt.UnixMilli() {
		t.Fatalf("original version: %+v", v)
	}
	files, err := again.GetVersion(ctx, first.ID, 1)
	if err != nil || files.Base.SHA != "abc" || len(files.Files) != 1 || files.Files[0].OldPath != "before.png" {
		t.Fatalf("original comparison: %+v %v", files, err)
	}
	png, err := again.GetVersionFile(ctx, first.ID, 1, "after.png")
	if err != nil || !png.Old.Binary || !bytes.Equal(png.Old.Contents, image(1).Contents) || !bytes.Equal(png.New.Contents, image(2).Contents) {
		t.Fatalf("image: %+v %v", png, err)
	}
	text, err := again.GetVersionFile(ctx, first.ID, 2, "notes.md")
	if err != nil || string(text.New.Contents) != "new" || text.Old.Present {
		t.Fatalf("text: %+v %v", text, err)
	}
	for _, path := range []string{"before.png", "notes.md", "../after.png", "/worker/after.png", "AFTER.png", ".git/config"} {
		if _, err := again.GetVersionFile(ctx, first.ID, 1, path); !errors.Is(err, ErrNotFound) {
			t.Errorf("%q: %v", path, err)
		}
	}
	if _, err := again.GetVersion(ctx, "another", 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another task: %v", err)
	}
	if _, err := again.GetVersion(ctx, first.ID, 0); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("version zero: %v", err)
	}
	if info, err := os.Stat(filepath.Join(e.dir, versionsFile)); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("private archive: %v %v", info, err)
	}
}

func TestReviewUnavailable(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		name                     string
		threadID, branch, reason string
	}{
		{"no worker", "", "", "No worker"},
		{"different branch", "s-worker", "other", "recorded branch"},
		{"no resolved base", "s-worker", "", "could not be compared"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := t.Context()
			e, _, _ := reviewEnv(t)
			item, err := e.s.AddTask(ctx, NewTask{Title: "Deliver", ThreadID: tt.threadID})
			if err != nil {
				t.Fatal(err)
			}
			done, outcome := StateDone, "Still done"
			got, err := e.s.UpdateTask(ctx, item.ID, TaskUpdate{State: &done, Outcome: &outcome, Branch: &tt.branch})
			if err != nil || got.State != StateDone {
				t.Fatalf("task: %+v %v", got, err)
			}
			v, err := e.s.ListVersions(ctx, item.ID)
			if err != nil || len(v) != 1 || v[0].Outcome != outcome || !strings.Contains(v[0].Warning, tt.reason) {
				t.Fatalf("versions: %+v %v", v, err)
			}
			if list, err := e.s.GetVersion(ctx, item.ID, 1); err != nil || !strings.Contains(list.Error, tt.reason) || len(list.Files) != 0 {
				t.Fatalf("unavailable comparison: %+v %v", list, err)
			}
		})
	}
}

func TestReviewLimits(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	e, p, w := reviewEnv(t)
	list := project.WorktreeCompare{Base: project.ResolvedSource{SHA: "abc"}, TotalFiles: captureFiles + 2, Truncated: true}
	for i := range captureFiles + 1 {
		list.Files = append(list.Files, project.CompareChange{Path: fmt.Sprintf("%d.md", i)})
	}
	list.Files = append(list.Files, project.CompareChange{Path: "zz.PNG", Binary: true})
	p.SetCompare(list, project.CompareSides{Status: "A", New: project.FileVersion{Present: true, Contents: []byte("tiny")}})
	got, err := e.s.AddTask(ctx, NewTask{State: StateDone, Title: "Large", ThreadID: w.ID})
	if err != nil {
		t.Fatal(err)
	}
	v, err := e.s.ListVersions(ctx, got.ID)
	if err != nil || len(v) != 1 || !strings.Contains(v[0].Warning, "omitted") || !strings.Contains(v[0].Warning, "incomplete") {
		t.Fatalf("limits: %+v %v", v, err)
	}
	if _, err := e.s.GetVersionFile(ctx, got.ID, 1, "zz.PNG"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.GetVersionFile(ctx, got.ID, 1, fmt.Sprintf("%d.md", captureFiles)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("past file limit: %v", err)
	}
	db, err := e.s.archive(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := pruneVersions(ctx, tx, got.ID, 1); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	v, err = e.s.ListVersions(ctx, got.ID)
	if err != nil || len(v) != 1 || v[0].Warning != expired {
		t.Fatalf("expiry: %+v %v", v, err)
	}
	if _, err := e.s.GetVersion(ctx, got.ID, 1); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("expired list: %v", err)
	}
	if _, err := e.s.GetVersionFile(ctx, got.ID, 1, "zz.PNG"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired file: %v", err)
	}
	for i := range versionsPerTask {
		title := fmt.Sprintf("Edit %d", i)
		if _, err := e.s.UpdateTask(ctx, got.ID, TaskUpdate{Title: &title}); err != nil {
			t.Fatal(err)
		}
	}
	v, err = e.s.ListVersions(ctx, got.ID)
	if err != nil || len(v) != versionsPerTask || v[0].Version != versionsPerTask+1 || v[len(v)-1].Version != 2 || !strings.Contains(v[0].Warning, "without a new completion") {
		t.Fatalf("bounded summaries: %+v %v", v, err)
	}
}

func TestReviewLegacyAndArchiveFailure(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	e := newEnv(t)
	e.s.Close()
	legacy := Task{ID: "t-a1234567", State: StateDone, Title: "Legacy", UpdatedAt: e.clock(), CreatedAt: e.clock(), DoneAt: e.clock()}
	if err := saveTask(ctx, e.opts.DB, legacy); err != nil {
		t.Fatal(err)
	}
	s, err := New(ctx, e.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if got, err := s.ListVersions(ctx, legacy.ID); err != nil || len(got) != 0 {
		t.Fatalf("legacy: %+v %v", got, err)
	}
	if err := os.MkdirAll(e.dir, 0o700); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(e.dir, "unrelated")
	if err := os.Symlink(other, filepath.Join(e.dir, versionsFile)); err != nil {
		t.Fatal(err)
	}
	done := StateDone
	if got, err := s.UpdateTask(ctx, legacy.ID, TaskUpdate{State: &done}); err != nil || got.State != StateDone {
		t.Fatalf("done: %+v %v", got, err)
	}
	if _, err := s.ListVersions(ctx, legacy.ID); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("write failure: %v", err)
	}
	if _, err := os.Stat(other); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("followed archive symlink: %v", err)
	}
}

func TestReviewContentBudget(t *testing.T) {
	t.Parallel()
	e, p, w := reviewEnv(t)
	list := project.WorktreeCompare{Base: project.ResolvedSource{SHA: "abc"}, Files: []project.CompareChange{{Path: "data.bin", Binary: true}}}
	for i := range 6 {
		list.Files = append(list.Files, project.CompareChange{Path: fmt.Sprintf("%d.webp", i), Binary: true})
	}
	list.TotalFiles = len(list.Files)
	side := project.FileVersion{Present: true, Binary: true, Contents: make([]byte, project.FileDiffMax)}
	p.SetCompare(list, project.CompareSides{Old: side, New: side, Status: "M"})
	task, err := e.s.AddTask(t.Context(), NewTask{Title: "Screenshots", ThreadID: w.ID, State: StateDone})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		path string
		full bool
	}{
		{"data.bin", false}, {"3.webp", true}, {"4.webp", false},
	} {
		d, err := e.s.GetVersionFile(t.Context(), task.ID, 1, tc.path)
		if tc.full && (err != nil || len(d.New.Contents) != project.FileDiffMax) || !tc.full && !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: %d bytes, %v", tc.path, len(d.New.Contents), err)
		}
	}
	side.Truncated = true
	p.SetCompare(list, project.CompareSides{New: side, Status: "A"})
	done := StateDone
	if _, err := e.s.UpdateTask(t.Context(), task.ID, TaskUpdate{State: &done}); err != nil {
		t.Fatal(err)
	}
	d, err := e.s.GetVersionFile(t.Context(), task.ID, 2, "0.webp")
	if err != nil || !d.New.Truncated || len(d.New.Contents) > 0 {
		t.Fatalf("truncated image: %d bytes, %v", len(d.New.Contents), err)
	}
}
