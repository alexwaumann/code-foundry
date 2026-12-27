package plugin

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// shownPage is one page of a plugin that runs, open in a window, with no process behind it.
type shownPage struct {
	t      *testing.T
	m      *Manager
	in     *instance
	pkg    *frontendPackage
	window *watcher
}

func newShownPage(t *testing.T) *shownPage {
	t.Helper()
	m, e, in, pkg := pageHub(t)
	e.state, e.actor.frontend = StateRunning, pkg
	p := &shownPage{t: t, m: m, in: in, pkg: pkg}
	for p.window = range in.watchers {
	}
	in.openFrontend(pkg)
	if in.frontend == nil {
		t.Fatal("the page did not open")
	}
	return p
}

func (p *shownPage) report(errs ...PageError) error {
	return p.m.ReportPageErrors(p.in.key, p.in.page.id(), p.in.version, errs)
}

// seen is what a reader that asks now is told.
func (p *shownPage) seen() []PageError {
	for _, u := range p.in.pull(&watcher{headless: true, wake: make(chan struct{}, 1)}) {
		if u.State != nil {
			return u.State.PageErrors
		}
	}
	p.t.Fatal("no state")
	return nil
}

func (p *shownPage) log() []string {
	lines, err := p.m.Logs("p", 0)
	if err != nil {
		p.t.Fatal(err)
	}
	var out []string
	for _, l := range lines {
		out = append(out, l.Text)
	}
	return out
}

func TestReportPageErrors(t *testing.T) {
	p := newShownPage(t)
	p.in.pull(p.window) // what the window was told on opening
	failed := PageError{Message: "ReferenceError: nope (ui/app.js:3:5)", Failed: true, Count: 1}
	later := PageError{Message: "Unhandled rejection: gone", Count: 1}
	if err := p.report(failed); err != nil {
		t.Fatal(err)
	}
	if got := p.seen(); !slices.Equal(got, []PageError{failed}) {
		t.Errorf("state has %+v", got)
	}
	if got := p.in.pull(p.window); len(got) != 1 || got[0].State == nil || len(got[0].State.PageErrors) != 1 {
		t.Errorf("a watcher was told %+v, want the state with the error", got)
	}
	// The app sends the whole list again: what is known is counted, not logged twice.
	failed.Count = 4
	for range 2 {
		if err := p.report(failed, later); err != nil {
			t.Fatal(err)
		}
	}
	if got := p.seen(); !slices.Equal(got, []PageError{failed, later}) {
		t.Errorf("state has %+v", got)
	}
	want := []string{"page p/s/global failed: ReferenceError: nope (ui/app.js:3:5)", "page p/s/global Unhandled rejection: gone"}
	if got := p.log(); len(got) != 2 || !strings.HasSuffix(got[0], want[0]) || !strings.HasSuffix(got[1], want[1]) {
		t.Errorf("log %q, want %q", got, want)
	}
	// An empty report is a document that was opened again.
	if err := p.report(); err != nil || p.seen() != nil {
		t.Errorf("after a reload: %v, %+v", err, p.seen())
	}
}

func TestReportPageErrorsBounds(t *testing.T) {
	p := newShownPage(t)
	for i := range 40 {
		var errs []PageError
		for j := range 10 {
			errs = append(errs, PageError{Message: fmt.Sprintf("error %d %s", i*10+j, strings.Repeat("é", maxPageErrorText))})
		}
		if err := p.report(errs...); err != nil {
			t.Fatal(err)
		}
	}
	got := p.seen()
	if len(got) != maxPageErrors || !strings.HasPrefix(got[0].Message, "error 394 ") || got[0].Count != 1 {
		t.Errorf("%d errors, the first %.20q; want the last %d", len(got), got[0].Message, maxPageErrors)
	}
	for _, e := range got {
		if n := len(e.Message); n > maxPageErrorText+len("…") {
			t.Errorf("a message of %d bytes", n)
		}
	}
	if n := len(p.log()); n != maxPageErrorLines {
		t.Errorf("%d log lines, want %d", n, maxPageErrorLines)
	}
}

// An error belongs to the document it came from: the report of another one is refused, and
// what is known goes when that document does.
func TestPageErrorsBelongToTheirDocument(t *testing.T) {
	boom := PageError{Message: "boom", Failed: true, Count: 1}
	p := newShownPage(t)
	id, version := p.in.page.id(), p.in.version
	for _, tt := range []struct {
		name, instance, binding string
		version                 uint64
	}{
		{"another instance", "p/other/global", id, version},
		{"another binding", p.in.key, "page-other", version},
		{"no binding", p.in.key, "", version},
		{"an earlier version", p.in.key, id, version - 1},
	} {
		if err := p.m.ReportPageErrors(tt.instance, tt.binding, tt.version, []PageError{boom}); !errors.As(err, new(staleVersionError)) {
			t.Errorf("%s: %v, want a stale version", tt.name, err)
		}
	}
	if got, log := p.seen(), p.log(); got != nil || len(log) != 0 {
		t.Errorf("refused reports left %+v and log %q", got, log)
	}

	for _, tt := range []struct {
		name string
		do   func(p *shownPage)
	}{
		{"the plugin starts again", func(p *shownPage) {
			next := *p.pkg
			next.pageSession = "next run"
			p.in.openFrontend(&next)
		}},
		{"the last window closes", func(p *shownPage) {
			cli := &watcher{headless: true, wake: make(chan struct{}, 1)}
			p.in.watchers[cli] = struct{}{}
			p.m.surf.release(p.in, p.window)
			if err := p.report(boom); !errors.As(err, new(staleVersionError)) {
				p.t.Errorf("a report with no window open: %v", err)
			}
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := newShownPage(t)
			if err := p.report(boom); err != nil || len(p.seen()) != 1 {
				t.Fatalf("report: %v, %+v", err, p.seen())
			}
			tt.do(p)
			if got := p.seen(); got != nil {
				t.Errorf("still has %+v", got)
			}
		})
	}
}

func TestPlainLine(t *testing.T) {
	for _, tt := range []struct {
		name, in string
		n        int
		want     string
	}{
		{"plain", "TypeError: x is not a function", 100, "TypeError: x is not a function"},
		{"lines and tabs", "one\r\n\ttwo\u2028three", 100, "one two three"},
		{"escape sequences", "a\x1b[31mred\x07\u009b0m", 100, "a [31mred 0m"},
		{"direction marks", "safe\u202egpj.exe\u2066", 100, "safe gpj.exe"},
		{"not UTF-8", "a\xffb", 100, "ab"},
		{"nothing to show", " \x00\u200b\n", 100, ""},
		{"cut between characters", "ééééééééé", 9, "éééé…"},
	} {
		if got := plainLine(tt.in, tt.n); got != tt.want {
			t.Errorf("%s: %q, want %q", tt.name, got, tt.want)
		}
	}
}

// A call that met another run of its page, as for a moment after a restart, may go again: a page
// tries it again, and the window keeps what it handed in (stores/fileEdit.ts).
func TestStaleVersionIsUnavailable(t *testing.T) {
	if got := ReadErrorCode(fmt.Errorf("file.edit: %w", staleVersionError{})); got != pageapi.Unavailable {
		t.Fatalf("code %s, want %s", got, pageapi.Unavailable)
	}
}
