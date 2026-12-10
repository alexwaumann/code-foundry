package daemon

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db"
	core "github.com/alexwaumann/code-foundry/internal/layout"
	layoutstore "github.com/alexwaumann/code-foundry/internal/store/layout"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
)

// noticeRecorder is a defaultNoticeStore that records the posts, failing while fail is set.
type noticeRecorder struct {
	posts []notification.Post
	fail  bool
}

func (r *noticeRecorder) Post(_ context.Context, p notification.Post) (notification.PostResult, error) {
	if r.fail {
		return notification.PostResult{}, errors.New("store closed")
	}
	r.posts = append(r.posts, p)
	return notification.PostResult{Outcome: notification.OutcomePosted}, nil
}

// One daemon start as openStores runs the step: the settings store opened, the step run
// before the database is, then the database (and so the home exists from now on), then the
// notices once the notification store is up.
func startHome(t *testing.T, home string, notes *noticeRecorder, settingsFile *string) *settings.Store {
	t.Helper()
	path := filepath.Join(home, settings.FileName)
	if settingsFile != nil {
		if err := os.WriteFile(path, []byte(*settingsFile), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	log := slog.New(slog.DiscardHandler)
	st, err := settings.Open(context.Background(), settings.Options{Path: path, Log: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	dbPath := filepath.Join(home, "db.sqlite")
	keepOldDefaults(context.Background(), log, st, dbPath)
	conn, err := db.Open(context.Background(), dbPath)
	if err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()
	postDefaultNotices(context.Background(), log, st, notes)
	return st
}

// The step at the daemon's start: a new home takes Panes and is told nothing; a home from
// before (it has a database) whose settings do not set the key keeps Tabs and is told once,
// ever; a home whose settings set it is left alone.
func TestDefaultChangeAtStart(t *testing.T) {
	str := func(s string) *string { return &s }
	type start struct {
		file      *string // write the settings file before the start; nil leaves it
		failPost  bool
		want      string
		wantPosts int // posts so far
	}
	tests := []struct {
		name     string
		existing bool // the home has a database from an older daemon
		starts   []start
	}{
		{name: "a new home", starts: []start{
			{want: settings.ThreadsOpenAsPanes},
			{want: settings.ThreadsOpenAsPanes},
		}},
		{name: "an existing home, key unset", existing: true, starts: []start{
			{file: str("[appearance]\nfont_size = 15\n"), want: settings.ThreadsOpenAsTabs, wantPosts: 1},
			{want: settings.ThreadsOpenAsTabs, wantPosts: 1},
		}},
		{name: "an existing home, key set to tabs", existing: true, starts: []start{
			{file: str("[layout]\nthreads_open_as = \"tabs\"\n"), want: settings.ThreadsOpenAsTabs},
		}},
		{name: "an existing home, key set to panes", existing: true, starts: []start{
			{file: str("[layout]\nthreads_open_as = \"panes\"\n"), want: settings.ThreadsOpenAsPanes},
		}},
		{name: "an existing home, key set to single", existing: true, starts: []start{
			{file: str("[layout]\nthreads_open_as = \"single\"\n"), want: settings.ThreadsOpenAsSingle},
		}},
		{name: "the post fails: owed again at the next start", existing: true, starts: []start{
			{file: str(""), failPost: true, want: settings.ThreadsOpenAsTabs},
			{want: settings.ThreadsOpenAsTabs, wantPosts: 1},
			{want: settings.ThreadsOpenAsTabs, wantPosts: 1},
		}},
		{name: "the user switches to panes before the notice is posted: none", existing: true, starts: []start{
			{file: str(""), failPost: true, want: settings.ThreadsOpenAsTabs},
			{file: str("[layout]\nthreads_open_as = \"panes\"\n"), want: settings.ThreadsOpenAsPanes},
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			home := t.TempDir()
			if tt.existing {
				conn, err := db.Open(context.Background(), filepath.Join(home, "db.sqlite"))
				if err != nil {
					t.Fatal(err)
				}
				_ = conn.Close()
			}
			notes := &noticeRecorder{}
			for i, s := range tt.starts {
				notes.fail = s.failPost
				st := startHome(t, home, notes, s.file)
				if got := st.Settings().Layout.ThreadsOpenAs; got != s.want {
					t.Errorf("start %d: threads_open_as = %q, want %q", i, got, s.want)
				}
				if len(notes.posts) != s.wantPosts {
					t.Errorf("start %d: %d posts, want %d", i, len(notes.posts), s.wantPosts)
				}
				_ = st.Close()
			}
		})
	}
}

// On a home from before, the layout stored under Tabs loads as it was: the step runs before
// the layout store, so nothing converts it to Panes.
func TestDefaultChangeLeavesTheLayout(t *testing.T) {
	home := t.TempDir()
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	dbPath := filepath.Join(home, "db.sqlite")
	openLayout := func(st *settings.Store) (*layoutstore.Manager, func()) {
		conn, err := db.Open(ctx, dbPath)
		if err != nil {
			t.Fatal(err)
		}
		l, err := layoutstore.New(ctx, layoutstore.Options{DB: conn, Log: log,
			ThreadsOpenAs: func() string { return st.Settings().Layout.ThreadsOpenAs }})
		if err != nil {
			t.Fatal(err)
		}
		return l, func() { _ = l.Close(ctx); _ = conn.Close() }
	}
	// An older daemon: Tabs (written by hand here, as its default was), two thread tabs in one pane.
	path := filepath.Join(home, settings.FileName)
	if err := os.WriteFile(path, []byte("[layout]\nthreads_open_as = \"tabs\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	old, err := settings.Open(ctx, settings.Options{Path: path, Log: log})
	if err != nil {
		t.Fatal(err)
	}
	l, done := openLayout(old)
	for _, th := range []string{"a", "b"} {
		if _, err := l.Apply(ctx, &core.OpenThread{Thread: th, Focus: true}, layoutstore.ApplyOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	done()
	_ = old.Close()
	// Its settings never set the key: that is what an older daemon's file looks like.
	if err := os.WriteFile(path, []byte("[appearance]\nfont_size = 15\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	st := startHome(t, home, &noticeRecorder{}, nil)
	l, done = openLayout(st)
	defer done()
	p := core.Panes(l.Snapshot().State.Spaces[0].Root)
	if len(p) != 1 || len(p[0].Tabs) != 2 {
		t.Errorf("after the start: %d panes, first with %d tabs; want one pane with both threads", len(p), len(p[0].Tabs))
	}
}
