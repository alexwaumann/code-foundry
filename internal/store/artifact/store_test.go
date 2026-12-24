package artifact

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
)

// env is a store on a real database, with threads that a test makes and removes. By default
// there are s-lead, s-worker (made by s-lead), s-sub (made by s-worker) and s-other.
type env struct {
	*Store
	t        *testing.T
	db       *sql.DB
	root     string
	versions string
	threads  map[string]string // id → created by
	projects map[string][]string
	// working are the threads in a turn; began is when each one's latest turn began.
	working map[string]bool
	began   map[string]time.Time
	gone    []string // FolderRemoved
	now     time.Time
	events  *bus.Subscription[Changed]
}

func setup(t *testing.T) *env {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, db: dbtest.Open(t), root: root, versions: filepath.Join(t.TempDir(), "versions"), threads: map[string]string{},
		projects: map[string][]string{}, working: map[string]bool{}, began: map[string]time.Time{}, now: time.UnixMilli(1_000_000)}
	t.Cleanup(func() { _ = removeTree(e.versions) }) // read-only folders
	b := bus.New()
	e.events = bus.Subscribe[Changed](b, 100)
	for _, th := range [][2]string{{"s-lead", ""}, {"s-worker", "s-lead"}, {"s-sub", "s-worker"}, {"s-other", ""}} {
		e.thread(th[0], th[1])
	}
	e.open(b)
	return e
}

func (e *env) thread(id, by string) {
	e.t.Helper()
	if _, err := e.db.Exec(`INSERT INTO threads (id, project_id, worktree_path, created_at, state) VALUES (?, '', '/web', 1, 4)`, id); err != nil {
		e.t.Fatal(err)
	}
	e.threads[id] = by
}

// newThread makes a thread by the thread by, with an id as the thread store makes them, for a test
// of what is in its folder: only a folder named so is a thread's. The default threads have short
// ids, to read.
func (e *env) newThread(by string) string {
	e.t.Helper()
	id := "s-" + strings.TrimPrefix(newID(), "a-")
	e.thread(id, by)
	return id
}

// remove is what the thread store does with a thread that is removed.
func (e *env) remove(id string) {
	e.t.Helper()
	if _, err := e.db.Exec(`DELETE FROM threads WHERE id = ?`, id); err != nil {
		e.t.Fatal(err)
	}
	delete(e.threads, id)
	e.ThreadRemoved(id)
}

func (e *env) open(b *bus.Bus) {
	e.t.Helper()
	s, err := New(context.Background(), Options{DB: e.db, Root: e.root, Versions: e.versions, Bus: b,
		Thread: func(id string) (Thread, bool) {
			by, ok := e.threads[id]
			return Thread{CreatedBy: by, ProjectIDs: e.projects[id], InTurn: e.working[id], TurnStartedAt: e.began[id]}, ok
		},
		FolderRemoved: func(id string) { e.gone = append(e.gone, id) },
		Now:           func() time.Time { e.now = e.now.Add(time.Second); return e.now }})
	if err != nil {
		e.t.Fatal(err)
	}
	e.Store = s
}

// reopen is a restart: what the store says after it has to be what it said before.
func (e *env) reopen() {
	e.t.Helper()
	before := e.Snapshot().Artifacts
	e.open(bus.New())
	after := e.Snapshot().Artifacts
	if len(before) != len(after) {
		e.t.Fatalf("%d artifacts after a restart, %d before", len(after), len(before))
	}
	for i := range before {
		a, b := *before[i], *after[i]
		if a.ID != b.ID || a.Title() != b.Title() || !slices.Equal(a.Files, b.Files) || !a.UpdatedAt.Equal(b.UpdatedAt) || links(&a) != links(&b) || !slices.Equal(a.ProjectIDs, b.ProjectIDs) {
			e.t.Errorf("after a restart %+v, before %+v", b, a)
		}
	}
}

func (e *env) file(name, text string) string {
	e.t.Helper()
	p := filepath.Join(e.root, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		e.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
		e.t.Fatal(err)
	}
	return p
}

func (e *env) attach(thread string, a Attachment) *Artifact {
	e.t.Helper()
	got, _, err := e.Attach(context.Background(), thread, Attached, a)
	if err != nil {
		e.t.Fatal(err)
	}
	return got
}

// links are the links in a few words: "s-1:attach s-2:child(s-1) s-3:edit,off".
func links(a *Artifact) string {
	var out []string
	for _, l := range a.Links {
		s := l.ThreadID + ":" + string(l.Source)
		if l.ViaThreadID != "" {
			s += "(" + l.ViaThreadID + ")"
		}
		if l.Off {
			s += ",off"
		}
		out = append(out, s)
	}
	slices.Sort(out)
	return strings.Join(out, " ")
}

func (e *env) links(id string) string {
	e.t.Helper()
	a, err := e.Get(id)
	if err != nil {
		return "gone"
	}
	return links(a)
}

func TestKinds(t *testing.T) {
	e := setup(t)
	for _, tt := range []struct {
		name, file, text string
		kind             Kind
		title            string
	}{
		{"a page has its title", "a.html", "<title>\n Q3 &amp; plan </title>", Page, "Q3 & plan"},
		{"or its name", "b.htm", "<p>hi", Page, "b.htm"},
		{"a document has its heading", "c.md", "text\n\n# The plan #\n", Document, "The plan"},
		{"or the title at its top", "d.md", "---\ntitle: \"Notes\"\n---\n# Else\n", Document, "Notes"},
		{"an image has its name", "e.png", "x", Images, "e.png"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			a := e.attach("s-other", Attachment{Files: []string{e.file(tt.file, tt.text)}})
			if a.Kind != tt.kind || a.Title() != tt.title {
				t.Errorf("%s %q, want %s %q", a.Kind, a.Title(), tt.kind, tt.title)
			}
		})
	}
	two := e.attach("s-other", Attachment{Files: []string{e.file("1.png", ""), e.file("2.jpg", "")}, Title: "Before and after"})
	if two.Kind != Images || len(two.Files) != 2 || two.Title() != "Before and after" {
		t.Errorf("two images are %+v", two)
	}
	for name, files := range map[string][]string{
		"any other file":       {e.file("main.go", "")},
		"two pages":            {e.file("p1.html", ""), e.file("p2.html", "")},
		"a page and an image":  {e.file("p1.html", ""), e.file("1.png", "")},
		"a relative path":      {"a.html"},
		"a folder":             {filepath.Dir(e.file("dir.md/x", ""))},
		"no file":              nil,
		"a file that is not":   {filepath.Join(e.root, "gone.html")},
		"a thread that is not": {e.file("p3.html", "")},
	} {
		thread := "s-other"
		if name == "a thread that is not" {
			thread = "s-gone"
		}
		if _, _, err := e.Attach(context.Background(), thread, Attached, Attachment{Files: files}); err == nil {
			t.Errorf("%s was attached", name)
		}
	}
	e.reopen()
}

// The same file is the same artifact by any of its names, and so are the same images.
func TestSameArtifact(t *testing.T) {
	e := setup(t)
	page := e.file("s-other/Report.html", "<title>One</title>")
	first := e.attach("s-other", Attachment{Files: []string{page}, Description: "Q3", Icon: "Chart"})
	link := filepath.Join(e.root, "link.html")
	if err := os.Symlink(page, link); err != nil {
		t.Fatal(err)
	}
	e.file("s-other/Report.html", "<title>Two</title>")
	again := e.attach("s-worker", Attachment{Files: []string{link}})
	if again.ID != first.ID || again.Title() != "Two" || again.Description != "Q3" || again.Icon != "chart" {
		t.Errorf("attached again: %+v, first %+v", again, first)
	}
	if got := e.Find(link); len(got) != 1 || got[0].ID != first.ID {
		t.Errorf("found by a link: %v", got)
	}

	one, two, three := e.file("1.png", ""), e.file("2.png", ""), e.file("3.png", "")
	set := e.attach("s-other", Attachment{Files: []string{one, two}})
	if got := e.attach("s-other", Attachment{Files: []string{two, one}}); got.ID != set.ID || got.Files[0] != two {
		t.Errorf("the same images in another order are %+v", got)
	}
	if got := e.attach("s-other", Attachment{Files: []string{one}}); got.ID == set.ID {
		t.Error("one of the images is the same artifact as both")
	}
	if got := e.attach("s-other", Attachment{ID: set.ID, Files: []string{three}}); got.ID != set.ID || !slices.Equal(got.Files, []string{three}) {
		t.Errorf("new images for the same artifact: %+v", got)
	}

	// A page that moved keeps its record by its id, and only by that.
	moved := e.file("s-other/new.html", "<title>Moved</title>")
	if got := e.attach("s-other", Attachment{ID: first.ID, Files: []string{moved}}); got.ID != first.ID || got.File() != moved || got.CreatedAt != first.CreatedAt {
		t.Errorf("a moved page: %+v", got)
	}
	for name, a := range map[string]Attachment{
		"an unknown id":              {ID: "a-0", Files: []string{moved}},
		"an id of another kind":      {ID: set.ID, Files: []string{moved}},
		"a file of another artifact": {ID: e.attach("s-other", Attachment{Files: []string{page}}).ID, Files: []string{moved}},
	} {
		if _, _, err := e.Attach(context.Background(), "s-other", Attached, a); err == nil {
			t.Errorf("%s was taken", name)
		}
	}
	e.reopen()
}

func TestLinks(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	page := e.file("s-sub/p.html", "")
	a := e.attach("s-sub", Attachment{Files: []string{page}})
	want := func(step, want string) {
		t.Helper()
		if got := e.links(a.ID); got != want {
			t.Errorf("%s: %s, want %s", step, got, want)
		}
	}
	want("it goes up to the threads above", "s-lead:child(s-worker) s-sub:attach s-worker:child(s-sub)")

	off := func(thread string) {
		t.Helper()
		if _, changed, err := e.Link(ctx, a.ID, thread, Manual, false); err != nil || !changed {
			t.Fatalf("take it off %s: changed %v, %v", thread, changed, err)
		}
	}
	off("s-sub")
	want("taken off one thread", "s-lead:child(s-worker) s-sub:attach,off s-worker:child(s-sub)")
	if _, changed, err := e.Link(ctx, a.ID, "s-sub", Manual, false); err != nil || changed {
		t.Errorf("taken off again: changed %v, %v", changed, err)
	}
	if _, linked, err := e.Attach(ctx, "s-sub", Attached, Attachment{Files: []string{page}}); err != nil || linked {
		t.Errorf("another attach put it back: %v, %v", linked, err)
	}
	e.Opened(ctx, "s-sub", page, Opened)
	want("neither attaching nor opening puts it back", "s-lead:child(s-worker) s-sub:attach,off s-worker:child(s-sub)")

	off("s-lead")
	e.Edited("s-sub", page)
	want("an edit does, and leaves the lead's as the user wants it", "s-lead:child(s-worker),off s-sub:edit s-worker:child(s-sub)")
	e.Opened(ctx, "s-lead", page, ByUser)
	want("so does the user", "s-lead:user s-sub:edit s-worker:child(s-sub)")

	// Every thread that links it is above nobody: s-other joins alone.
	if _, _, err := e.Link(ctx, a.ID, "s-other", Manual, true); err != nil {
		t.Fatal(err)
	}
	want("by hand", "s-lead:user s-other:manual s-sub:edit s-worker:child(s-sub)")
	e.reopen()

	e.Edited("s-other", e.file("s-other/no-artifact.html", ""))
	if n := len(e.Snapshot().Artifacts); n != 1 {
		t.Errorf("an edit made an artifact: %d", n)
	}
	for _, id := range []string{"a-0", a.ID} {
		if _, _, err := e.Link(ctx, id, "s-gone", Manual, true); !errors.Is(err, ErrNotFound) {
			t.Errorf("linked %s to a thread that is gone: %v", id, err)
		}
	}
}

// What lies in a thread's folder of artifacts was written there to be seen, so opening it makes it
// one. Opening any other file only links what already is one.
func TestOpened(t *testing.T) {
	e := setup(t)
	other := e.newThread("")
	for name, want := range map[string]string{
		other + "/new.html":       "s-lead:user",
		other + "/notes.md":       "s-lead:user",
		other + "/data.json":      "",
		other + "/a.png":          "",
		"beside.html":             "",
		"welcome/index.html":      "",
		"checkout/s-1/index.html": "",
		"s-curve/index.html":      "", // somebody's folder
	} {
		path := e.file(name, "")
		e.Opened(t.Context(), "s-lead", path, ByUser)
		var got string
		if found := e.Find(path); len(found) > 0 {
			got = links(found[0])
		}
		if got != want {
			t.Errorf("%s: %q, want %q", name, got, want)
		}
	}
	e.Opened(t.Context(), "", e.file(other+"/late.html", ""), ByUser)
	e.Opened(t.Context(), "s-gone", e.file(other+"/later.html", ""), ByUser)
	if n := len(e.Snapshot().Artifacts); n != 2 {
		t.Errorf("%d artifacts, want the 2 that a thread links", n)
	}
}

// An artifact goes with the last thread that links it, and a thread's folder once neither the
// thread nor an artifact in it is left.
func TestRemovedThreads(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	lead := e.newThread("")
	worker := e.newThread(lead)
	page := e.file(worker+"/p.html", "")
	beside := e.file(worker+"/p.css", "")
	a := e.attach(worker, Attachment{Files: []string{page}})
	mine := e.attach(worker, Attachment{Files: []string{e.file(worker+"/q.md", "")}})
	if _, _, err := e.Link(ctx, mine.ID, lead, Manual, false); err != nil {
		t.Fatal(err)
	}
	elsewhere := e.file("checkout/r.html", "")
	c := e.attach(worker, Attachment{Files: []string{elsewhere}})
	e.file(worker+"/part.png", "") // of the page, and no artifact
	shot := e.attach(worker, Attachment{Files: []string{e.file(worker+"/shot.png", "")}})
	exists := func(p string) bool { _, err := os.Stat(p); return err == nil }
	deleted := func(threads ...string) string {
		var names []string
		for _, f := range e.DeletedWith(threads) {
			names = append(names, filepath.Base(f))
		}
		return strings.Join(names, " ")
	}

	if got := deleted(worker); got != "" {
		t.Errorf("without the worker, the lead still has them, and yet these go: %s", got)
	}
	if got := deleted(worker, lead); got != "p.html q.md shot.png" {
		t.Errorf("without both go %q", got)
	}
	e.remove(worker)
	if got := e.links(a.ID); got != lead+":child("+worker+")" {
		t.Errorf("after the worker is gone: %s", got)
	}
	if got := e.links(mine.ID); got != lead+":child("+worker+"),off" {
		t.Errorf("one that the lead took off: %s", got)
	}
	if !exists(page) || !exists(beside) || len(e.gone) > 0 {
		t.Errorf("the folder of a removed thread went with an artifact in it: %v", e.gone)
	}
	e.reopen()
	if got := deleted(lead); got != "p.html q.md shot.png" {
		t.Errorf("with the lead go %q", got)
	}
	e.remove(lead)
	for _, id := range []string{a.ID, mine.ID, c.ID, shot.ID} {
		if got := e.links(id); got != "gone" {
			t.Errorf("no thread links %s and it is still there: %s", id, got)
		}
	}
	if exists(filepath.Dir(page)) || !slices.Equal(e.gone, []string{worker}) {
		t.Errorf("the folder is still there, or nobody was told: %v", e.gone)
	}
	if !exists(elsewhere) {
		t.Error("a file outside the artifacts folder was deleted")
	}
	e.reopen()
}

// An artifact is in the projects of the threads that link it, and stays in the last ones once
// nobody does.
func TestProjects(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	e.projects["s-lead"], e.projects["s-worker"], e.projects["s-other"] = []string{"p1"}, []string{"p2", "p1"}, []string{"p3"}
	id := e.attach("s-worker", Attachment{Files: []string{e.file("a.html", "")}}).ID
	check := func(when string, want ...string) {
		t.Helper()
		if a, err := e.Get(id); err != nil || !slices.Equal(a.ProjectIDs, want) {
			t.Errorf("%s: %v (%v), want %v", when, a.ProjectIDs, err, want)
		}
		e.reopen()
	}
	check("a worker and its lead", "p1", "p2")
	if _, _, err := e.Link(ctx, id, "s-other", Manual, true); err != nil {
		t.Fatal(err)
	}
	check("another thread", "p1", "p2", "p3")
	e.projects["s-other"] = []string{"p4"}
	e.ThreadProjects("s-other")
	check("the thread moved", "p1", "p2", "p4")
	e.remove("s-worker")
	check("the worker is gone", "p1", "p4")
	for _, th := range []string{"s-lead", "s-other"} {
		if _, _, err := e.Link(ctx, id, th, Manual, false); err != nil {
			t.Fatal(err)
		}
	}
	check("the last one took it off", "p4")
}

// What was left by a daemon that stopped half way goes at the next start, and nothing else does:
// a folder that a person or an agent made stays, whatever it is called.
func TestStartCleansUp(t *testing.T) {
	e := setup(t)
	live := e.file(e.newThread("")+"/x.html", "")
	stays := []string{e.file("welcome.html", ""), e.file("mine/x.html", ""), live, e.file("s-curve/x.html", ""),
		e.file("a-b-testing/results.html", ""), e.file("s-lead/x.html", ""),
		// Named as an artifact's own folder: one goes with its record, never by its name.
		e.file("a-0123456789ab/x.html", "")}
	left := e.file("s-"+strings.TrimPrefix(newID(), "a-")+"/x.html", "")
	sub := e.newThread("s-worker")
	a := e.attach(sub, Attachment{Files: []string{e.file(sub+"/x.html", "")}})
	for _, id := range []string{sub, "s-worker", "s-lead"} {
		if _, err := e.db.Exec(`DELETE FROM threads WHERE id = ?`, id); err != nil {
			t.Fatal(err)
		}
		delete(e.threads, id)
	}
	e.open(bus.New())
	if got := e.links(a.ID); got != "gone" {
		t.Errorf("it is linked by nobody: %s", got)
	}
	for _, p := range stays {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("%s is gone", p)
		}
	}
	for _, p := range []string{filepath.Dir(left), filepath.Join(e.root, sub)} {
		if _, err := os.Stat(p); err == nil {
			t.Errorf("%s is still there", p)
		}
	}
}

func TestDescribe(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	a := e.attach("s-other", Attachment{Files: []string{e.file("a.html", "<title>File</title>")}, Title: "Given", Description: "d", Icon: "x"})
	empty, title := "", "  New\ntitle "
	got, err := e.Describe(ctx, a.ID, Texts{Title: &title, Icon: &empty})
	if err != nil || got.Title() != "New title" || got.Description != "d" || got.Icon != "" {
		t.Errorf("%+v, %v", got, err)
	}
	if got, err = e.Describe(ctx, a.ID, Texts{Title: &empty}); err != nil || got.Title() != "File" {
		t.Errorf("without a title it goes by its file's: %+v, %v", got, err)
	}
	long := strings.Repeat("x", MaxDescription+1)
	if _, err := e.Describe(ctx, a.ID, Texts{Description: &long}); !errors.Is(err, ErrInvalidArgument) {
		t.Errorf("a long description: %v", err)
	}
	if _, err := e.Describe(ctx, "a-0", Texts{}); !errors.Is(err, ErrNotFound) {
		t.Errorf("an unknown artifact: %v", err)
	}
	e.reopen()
}

// Each change is one event, sent when the snapshot has it, and nothing is sent for no change.
func TestEvents(t *testing.T) {
	ctx := context.Background()
	e := setup(t)
	drain := func() (n int) {
		for {
			select {
			case <-e.events.C():
				n++
			default:
				return n
			}
		}
	}
	a := e.attach("s-sub", Attachment{Files: []string{e.file("a.html", "")}})
	if n := drain(); n != 1 {
		t.Errorf("an attach with links up the chain is %d events", n)
	}
	e.Opened(ctx, "s-sub", a.File(), Opened)
	if _, err := e.Describe(ctx, a.ID, Texts{}); err != nil {
		t.Fatal(err)
	}
	if n := drain(); n != 0 {
		t.Errorf("nothing changed, and there were %d events", n)
	}
}
