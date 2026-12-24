package thread

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx/fsxtest"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// file writes a file under the fixture's home.
func (e *env) file(name, text string) string {
	e.t.Helper()
	home, err := filepath.EvalSymlinks(e.home)
	if err != nil {
		e.t.Fatal(err)
	}
	p := filepath.Join(home, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		e.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
		e.t.Fatal(err)
	}
	return p
}

func (e *env) attach(id string, o AttachOptions) Attached {
	e.t.Helper()
	res, err := e.m.AttachArtifact(e.ctx(), id, o)
	if err != nil {
		e.t.Fatal(err)
	}
	return res
}

// cards are the thread's cards as the database has them after a restart.
func (e *env) cards(id string) []Item {
	e.t.Helper()
	e.restart()
	snap, err := e.m.Items(e.ctx(), id)
	if err != nil {
		e.t.Fatal(err)
	}
	return slices.DeleteFunc(snap.Items, func(it Item) bool { return it.Kind != KindHTML })
}

// AttachArtifact puts the card in a running thread's log through its runner and in a stopped
// one's directly; both are there after a restart. A page, a document and images each have one.
func TestAttachArtifactLiveStoppedAndRestart(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	page, doc, one, two := e.file("hello.html", ""), e.file("plan.md", ""), e.file("1.png", ""), e.file("2.png", "")
	s := e.connected(CreateOptions{NoProject: true})
	live := e.attach(s.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{page}, Title: "Hello", Icon: "chart"}})
	if h := live.Item.HTML; live.Item.Kind != KindHTML || h == nil || h.Path != page || h.BaseDir != e.home || h.Title != "Hello" || h.Icon != "chart" ||
		h.Artifact != live.Artifact.ID || h.ArtifactKind != artifact.Page || !live.Linked || live.Reused || live.Earlier != "" {
		t.Fatalf("attached %+v (card %+v)", live, live.Item.HTML)
	}
	document := e.attach(s.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{doc}}})
	if _, err := e.m.AttachArtifact(e.ctx(), s.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{filepath.Join(e.home, "nope.html")}}}); !errors.Is(err, ErrNotFound) || !strings.HasPrefix(err.Error(), "no file at ") {
		t.Fatalf("a missing file: err = %v, want ErrNotFound that says so", err)
	}
	if _, err := e.m.AttachArtifact(e.ctx(), "s-000000000000", AttachOptions{Attachment: artifact.Attachment{Files: []string{page}}}); err == nil {
		t.Fatal("attached to a thread that is not there")
	}
	e.restart()
	stopped := e.attach(s.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{one, two}}})
	if stopped.Item.Ordinal <= document.Item.Ordinal {
		t.Errorf("the stopped thread's card is at %d, not after %d", stopped.Item.Ordinal, document.Item.Ordinal)
	}
	got := e.cards(s.ID)
	if len(got) != 3 || got[0].ID != live.Item.ID || got[1].HTML.ArtifactKind != artifact.Document || got[2].HTML.ArtifactKind != artifact.Images || !slices.Equal(got[2].HTML.Files, []string{one, two}) {
		t.Fatalf("after a restart: %+v", got)
	}
	if a := e.artifacts.Snapshot().Get(live.Artifact.ID); a == nil || !a.LinkedBy(s.ID) {
		t.Errorf("the thread does not link it: %+v", a)
	}
}

// An artifact attached again while its card is in view adds none: that card is changed. With
// Again, or after a message of the user, there is a new one that names the older.
func TestAttachArtifactReusesTheCard(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	page := e.file("p.html", "")
	others := []string{filepath.Join(e.home, "link.html")}
	if err := os.Symlink(page, others[0]); err != nil {
		t.Fatal(err)
	}
	if fsxtest.Insensitive(t, e.home) {
		others = append(others, filepath.Join(e.home, "P.HTML"))
	}
	for _, live := range []bool{true, false} {
		t.Run(fmt.Sprintf("live %t", live), func(t *testing.T) {
			start := e.create
			if live {
				start = e.connected
			}
			s := start(CreateOptions{NoProject: true})
			attach := func(path, title string, again bool) Attached {
				return e.attach(s.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{path}, Title: title}, Again: again})
			}
			first := attach(page, "Tracker", false)
			if first.Reused || first.Earlier != "" {
				t.Fatalf("first: %+v", first)
			}
			if again := attach(page, "", false); !again.Reused || again.Item.ID != first.Item.ID || again.Item.HTML.Title != "Tracker" {
				t.Fatalf("again: %+v; want the first card with its title", again)
			}
			if renamed := attach(page, "PR tracker", false); !renamed.Reused || renamed.Item.ID != first.Item.ID || renamed.Item.HTML.Title != "PR tracker" || renamed.Item.HTML.Path != page {
				t.Fatalf("renamed: %+v", renamed)
			}
			// The same file by another name (a link to it, other capitals).
			for _, other := range others {
				if got := attach(other, "", false); !got.Reused || got.Item.ID != first.Item.ID || got.Artifact.ID != first.Artifact.ID {
					t.Fatalf("%s: %+v; want the first card", other, got)
				}
			}
			extra := attach(page, "", true)
			if extra.Reused || extra.Item.ID == first.Item.ID || extra.Earlier != first.Item.ID || extra.Item.HTML.Title != "PR tracker" {
				t.Fatalf("with Again: %+v; want a new card that names the first", extra)
			}
		})
	}
}

// The files of images that are attached again under their id take the place of the old ones, on
// the card too.
func TestAttachImagesAgain(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.create(CreateOptions{NoProject: true})
	first := e.attach(s.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{e.file("1.png", ""), e.file("2.png", "")}}})
	three := e.file("3.png", "")
	again := e.attach(s.ID, AttachOptions{Attachment: artifact.Attachment{ID: first.Artifact.ID, Files: []string{three}}})
	if !again.Reused || again.Item.ID != first.Item.ID || !slices.Equal(again.Item.HTML.Files, []string{three}) || again.Item.HTML.Path != three {
		t.Errorf("attached again: %+v, card %+v", again, again.Item.HTML)
	}
}

// A card from before artifacts had records is its page's, and keeps its thumbnail until it gets
// an icon.
func TestAttachOverAnOldCard(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.create(CreateOptions{NoProject: true})
	page := e.file("report.html", "")
	old, err := e.m.verbItem(e.ctx(), s.ID, func(Thread) (Item, error) {
		return Item{Kind: KindHTML, HTML: &HTMLPage{Path: page, Title: "Health", Thumbnail: "png"}}, nil
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	attach := func(icon string) Attached {
		return e.attach(s.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{page}, Icon: icon, Title: "Health"}})
	}
	if got := attach(""); !got.Reused || got.Item.ID != old.ID || got.Item.HTML.Thumbnail != "png" || got.Item.HTML.Artifact != got.Artifact.ID {
		t.Fatalf("attached: %+v, card %+v", got, got.Item.HTML)
	}
	if got := attach("activity"); got.Item.HTML.Icon != "activity" || got.Item.HTML.Thumbnail != "" {
		t.Errorf("with an icon: %+v", got.Item.HTML)
	}
}

// What a thread's Claude writes with an edit tool links the thread to the artifact it is, once
// the call succeeded.
func TestEditLinksTheArtifact(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	doc, plain := e.file("plan.md", "# Plan"), e.file("notes.md", "")
	maker, other := e.create(CreateOptions{NoProject: true}), e.create(CreateOptions{NoProject: true})
	a := e.attach(maker.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{doc}}}).Artifact
	linked := func() bool { return e.artifacts.Snapshot().Get(a.ID).LinkedBy(other.ID) }
	e.m.fileWritten(other.ID, doc, true)
	if linked() {
		t.Error("a transcript's replay of an edit linked it")
	}
	e.m.fileWritten(other.ID, plain, false)
	e.m.fileWritten(other.ID, doc, false)
	if !linked() {
		t.Error("the edit did not link it")
	}
	if n := len(e.artifacts.Snapshot().Artifacts); n != 1 {
		t.Errorf("%d artifacts: a file that was only written became one", n)
	}
	if err := e.m.Remove(e.ctx(), maker.ID); err != nil {
		t.Fatal(err)
	}
	if got := e.artifacts.Snapshot().Get(a.ID); got == nil || got.LinkedBy(maker.ID) {
		t.Errorf("after the maker is gone: %+v", got)
	}
	if err := e.m.Remove(e.ctx(), other.ID); err != nil {
		t.Fatal(err)
	}
	if e.artifacts.Snapshot().Get(a.ID) != nil {
		t.Error("it is still there without a thread that links it")
	}
}

// An artifact is in the projects that its thread works in, also once the thread gets another.
func TestArtifactFollowsTheThreadsProjects(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	other := t.TempDir()
	e.projects.Put(project.Project{ID: "r2", Path: other, Name: "other", Git: true, Worktrees: []project.Worktree{{ProjectID: "r2", Path: other, IsMain: true}}})
	s := e.create(CreateOptions{ProjectID: "r1"})
	id := e.attach(s.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{e.file("p.html", "")}}}).Artifact.ID
	projects := func() []string { return e.artifacts.Snapshot().Get(id).ProjectIDs }
	if got := projects(); !slices.Equal(got, []string{"r1"}) {
		t.Fatalf("projects = %v", got)
	}
	if _, err := e.m.AddProject(e.ctx(), s.ID, "r2"); err != nil {
		t.Fatal(err)
	}
	if got := projects(); !slices.Equal(got, []string{"r1", "r2"}) {
		t.Errorf("after one was added: %v", got)
	}
	if _, err := e.m.RemoveProject(e.ctx(), s.ID, "r2"); err != nil {
		t.Fatal(err)
	}
	if got := projects(); !slices.Equal(got, []string{"r1"}) {
		t.Errorf("after it was removed: %v", got)
	}
}

// TestPageOutsideATurnEndsNoTurn: a page attached to a connected thread at its prompt (from
// a terminal or a child, artifact.attach --thread) is no turn of its own: however the
// process ends afterwards, no "Interrupted" turn end follows it, and the log ends with
// the page.
func TestPageOutsideATurnEndsNoTurn(t *testing.T) {
	t.Parallel()
	type end func(e *env, s Thread)
	exit := func(e *env, s Thread) { e.exit(s.ID, 0) }
	closeIt := func(e *env, s Thread) {
		if err := e.m.Close(context.Background(), s.ID); err != nil {
			e.t.Fatal(err)
		}
	}
	archive := func(e *env, s Thread) {
		if _, err := e.m.Archive(context.Background(), s.ID, true); err != nil {
			e.t.Fatal(err)
		}
	}
	restart := func(e *env, _ Thread) { e.restart() }
	tests := []struct {
		name  string
		setup statusSetup
		end   end
		turns int // turn ends from results
	}{
		{"idle, then exit", idleSetup, exit, 0},
		{"idle, then close", idleSetup, closeIt, 0},
		{"idle, then archive", idleSetup, archive, 0},
		{"idle, then daemon restart", idleSetup, restart, 0},
		{"after a turn, then exit", finishedSetup, exit, 1},
		{"after a turn, then daemon restart", finishedSetup, restart, 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e, s := tt.setup.start(t)
			it := e.attach(s.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{e.file("page.html", "")}}}).Item
			tt.end(e, s)
			e.waitFor(s.ID, "disconnected", func(s Thread) bool { return s.State == StateDisconnected })
			items, err := loadItems(context.Background(), e.m.opts.DB, s.ID)
			if err != nil {
				t.Fatal(err)
			}
			results := 0
			for _, x := range items {
				if x.Kind == KindTurnEnd && isSynthTurn(x.Turn) {
					t.Fatalf("a turn end of the daemon's after the page:\n%s", describeItems(items))
				}
				if x.Kind == KindTurnEnd {
					results++
				}
			}
			if results != tt.turns || len(items) == 0 || items[len(items)-1].ID != it.ID {
				t.Errorf("want %d result turn ends and the page last:\n%s", tt.turns, describeItems(items))
			}
		})
	}
}

// shownCard: the card of an artifact shown since the last message the user sent (a queued
// one does not count), by the artifact's id, or for a card from before there were any by its file,
// whether its path is relative or not.
func TestShownCard(t *testing.T) {
	t.Parallel()
	page := func(id, path, base string) Item {
		return Item{ID: id, Kind: KindHTML, HTML: &HTMLPage{Path: path, BaseDir: base}}
	}
	card := func(id, artifactID, path string) Item {
		return Item{ID: id, Kind: KindHTML, HTML: &HTMLPage{Path: path, Artifact: artifactID}}
	}
	user := func(id string, queued bool) Item { return Item{ID: id, Kind: KindUserMessage, Queued: queued} }
	text := Item{ID: "a-1", Kind: KindAssistantText}
	tests := []struct {
		name     string
		items    []Item
		anywhere bool
		want     string // the item id, "" for none
	}{
		{"same turn, relative path", []Item{user("u-1", false), page("html-1", "pages/p.html", "/h/w"), text}, false, "html-1"},
		{"same turn, absolute path", []Item{user("u-1", false), page("html-1", "/h/w/pages/p.html", "/elsewhere")}, false, "html-1"},
		{"the newest of two", []Item{page("html-1", "pages/p.html", "/h/w"), page("html-2", "pages/p.html", "/h/w")}, false, "html-2"},
		{"no user message at all", []Item{page("html-1", "pages/p.html", "/h/w")}, false, "html-1"},
		{"a user message since", []Item{page("html-1", "pages/p.html", "/h/w"), user("u-2", false), text}, false, ""},
		{"a queued message since does not count", []Item{page("html-1", "pages/p.html", "/h/w"), user("u-2", true)}, false, "html-1"},
		{"another page", []Item{user("u-1", false), page("html-1", "pages/q.html", "/h/w")}, false, ""},
		{"same name, other folder", []Item{page("html-1", "p.html", "/h/w")}, false, ""},
		{"by its id", []Item{card("html-1", "a-1", "/moved/p.html"), card("html-2", "a-2", "/h/w/pages/p.html")}, false, "html-1"},
		{"a visual", []Item{{ID: "html-1", Kind: KindHTML, HTML: &HTMLPage{Markup: "x"}}}, false, ""},
		{"anywhere: a user message since", []Item{page("html-1", "pages/p.html", "/h/w"), user("u-2", false), text}, true, "html-1"},
		{"anywhere: never shown", []Item{user("u-1", false), page("html-1", "pages/q.html", "/h/w")}, true, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			log := newThreadLog("s", bus.New(), time.Now, tt.items)
			got, ok := log.shownCard("a-1", []string{"/h/w/pages/p.html"}, tt.anywhere)
			if ok != (tt.want != "") || got.ID != tt.want {
				t.Errorf("shownCard = %q, %t; want %q", got.ID, ok, tt.want)
			}
		})
	}
}
