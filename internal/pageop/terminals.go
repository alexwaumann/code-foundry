package pageop

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"slices"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.TerminalList, terminalList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.TerminalText, terminalText{d}) })
}

// The bus has a terminal's updates and its removal as two topics, whose order nobody promises:
// an update can come after the removal. So nothing here takes a terminal from an event. Each
// one only says to ask the store again, which no longer has it.

// terminalList is every terminal, or one, or those of a thread or of a plugin. A plugin page's
// own shell by its key is the plugin store's to answer (companion.go): that reaches no provider.
type terminalList struct{ Deps }

func (terminalList) Normalize(a *pageapi.TerminalListArgs) error {
	if a.Key != "" {
		return pageapi.Errorf(pageapi.Invalid, "key names a plugin page's own shell: only that page reads it, and once, not followed")
	}
	return nil
}

func (p terminalList) Read(ctx context.Context, a pageapi.TerminalListArgs) (pageapi.TerminalListResult, error) {
	out := pageapi.TerminalListResult{Items: []pageapi.Terminal{}}
	if a.Terminal != "" {
		t, err := p.Terminals.Get(ctx, a.Terminal)
		if err != nil {
			return out, terminalError(err)
		}
		if listed(t, a) {
			out.Items = append(out.Items, pageTerminal(t))
		}
		return out, nil
	}
	for _, t := range p.Terminals.List(ctx) {
		if listed(t, a) {
			out.Items = append(out.Items, pageTerminal(t))
		}
	}
	return out, nil
}

// listed is whether t is among what a asks for.
func listed(t terminal.Terminal, a pageapi.TerminalListArgs) bool {
	return (a.Plugin == "" || t.Labels[termlabel.Plugin] == a.Plugin) && (a.Thread == "" || t.Labels[termlabel.Thread] == a.Thread)
}

func (p terminalList) Changes(a pageapi.TerminalListArgs) []plugin.Change {
	if a.Terminal != "" {
		return []plugin.Change{calm(
			plugin.On(p.Bus, func(e terminal.TerminalUpdated) bool { return e.Terminal.ID == a.Terminal }),
			p.terminalGone(a.Terminal),
		)}
	}
	// A program can write a new title all the time.
	return []plugin.Change{calm(
		plugin.On[terminal.TerminalUpdated](p.Bus, nil),
		plugin.On[terminal.TerminalRemoved](p.Bus, nil),
	)}
}

// onTerminalFact is a change when what fact says of a terminal is no longer what it was, or a
// terminal comes or goes. A program writes its title all the time, so a read that shows little
// of a terminal listens with this.
func (d Deps) onTerminalFact(fact func(terminal.Terminal) string) plugin.Change {
	var known map[string]string
	look := func() {
		known = map[string]string{}
		for _, t := range d.Terminals.List(context.Background()) {
			known[t.ID] = fact(t)
		}
	}
	return plugin.Tracked(look,
		plugin.On(d.Bus, func(e terminal.TerminalUpdated) bool {
			was, there := known[e.Terminal.ID]
			is := fact(e.Terminal)
			known[e.Terminal.ID] = is
			return !there || is != was
		}),
		plugin.On(d.Bus, func(e terminal.TerminalRemoved) bool {
			_, there := known[e.ID]
			delete(known, e.ID)
			return there
		}),
	)
}

func (d Deps) terminalGone(id string) plugin.Change {
	return plugin.On(d.Bus, func(e terminal.TerminalRemoved) bool { return e.ID == id })
}

// pageTerminal is what a page gets of a terminal. The command that runs in it and the last one
// stay here, since their arguments can hold a secret.
func pageTerminal(t terminal.Terminal) pageapi.Terminal {
	l := t.Labels
	out := pageapi.Terminal{
		ID: t.ID, Title: t.Title, Name: cmp.Or(l[termlabel.Title], l[termlabel.ActionName]), Argv: orEmpty(t.Argv), Cwd: t.Cwd, LiveCwd: t.LiveCwd,
		Cols: int(t.Cols), Rows: int(t.Rows), State: "running", StartedAt: utc(t.StartedAt), AltScreen: t.AltScreen, Busy: t.Foreground != "",
		Kind: pageapi.TerminalKind(l[termlabel.Kind]), ThreadID: l[termlabel.Thread], ProjectID: l[termlabel.Project], WorktreePath: l[termlabel.Worktree],
		ActionID: l[termlabel.Action], ActionRunID: l[termlabel.ActionRun], Plugin: l[termlabel.Plugin], Skill: l[termlabel.Skill],
		Quick: termlabel.IsQuick(l), Replaces: l[termlabel.Replaces], Labels: []pageapi.TerminalLabel{},
	}
	if !slices.Contains(out.Kind.Values(), string(out.Kind)) {
		out.Kind = pageapi.TerminalOther
	}
	if t.State == terminal.StateExited {
		out.State, out.ExitCode, out.EndedAt = "exited", &t.ExitCode, utc(t.ExitedAt)
	}
	for _, name := range slices.Sorted(maps.Keys(l)) {
		out.Labels = append(out.Labels, pageapi.TerminalLabel{Name: name, Value: l[name]})
	}
	return out
}

// maxTerminalRows are the most that a read gives.
const maxTerminalRows = 5000

// terminalText is what a terminal shows. It reads the emulator that the daemon has of every
// terminal and attaches to nothing, so it never counts as somebody who looks.
type terminalText struct{ Deps }

func (terminalText) Normalize(a *pageapi.TerminalTextArgs) error {
	a.Rows = min(a.Rows, maxTerminalRows)
	return wantID(a.Terminal, "a terminal's")
}

// MaxTerminalChars is the most text that a read of a terminal gives, in characters: what a
// thread reads whole. Fewer rows are given when theirs are longer, and before reads the others.
const MaxTerminalChars = 4000

func (p terminalText) Read(ctx context.Context, a pageapi.TerminalTextArgs) (pageapi.TerminalRows, error) {
	o := terminal.TextOptions{Rows: a.Rows, Before: a.Before, Unwrap: a.Unwrap}
	t, err := p.Terminals.Text(ctx, a.Terminal, o)
	// Fewer rows, as many as about fit, until they do: two or three reads, not a search.
	for n := t.End - t.Start; err == nil && n > 1 && utf8.RuneCountInString(t.Text) > MaxTerminalChars; {
		o.Rows = max(1, min(n-1, n*MaxTerminalChars*9/10/utf8.RuneCountInString(t.Text)))
		if t, err = p.Terminals.Text(ctx, a.Terminal, o); err != nil || t.End-t.Start >= n {
			break
		}
		n = t.End - t.Start
	}
	if err != nil {
		return pageapi.TerminalRows{}, terminalError(err)
	}
	// One row that is longer still keeps its end, where a line's message is.
	if n := utf8.RuneCountInString(t.Text); n > MaxTerminalChars {
		cut := t.Text
		for range n - MaxTerminalChars + 1 {
			_, size := utf8.DecodeRuneInString(cut)
			cut = cut[size:]
		}
		t.Text = "…" + cut
	}
	return pageapi.TerminalRows{Text: t.Text, Start: t.Start, End: t.End, Before: t.Start, Total: t.Total}, nil
}

// CheckReaders keeps a sandboxed thread, and a page of one, from a terminal that is not its own
// command's, unless the user let it read that one (request/reads.go). The thread asks with
// terminal.text; a watch and a page cannot ask.
func (p terminalText) CheckReaders(threads []string, a pageapi.TerminalTextArgs) error {
	if p.Requests == nil {
		return pageapi.Errorf(pageapi.Unavailable, "a thread's read of a terminal cannot be checked now")
	}
	t, err := p.Terminals.Get(context.Background(), a.Terminal)
	if err != nil {
		return terminalError(err)
	}
	for _, thread := range threads {
		if !p.Requests.ReadsFreely(thread, t) {
			return pageapi.Errorf(pageapi.Invalid, "terminal %s is not one that thread %s may read by itself: the user's terminals hold what they typed and saw. "+
				"Ask with `code-foundry terminal text %s --reason …`: the user can let the thread read it once, or for the rest of the thread, "+
				"which lets a watch and the thread's pages read it too", a.Terminal, cmp.Or(thread, "(none)"), a.Terminal)
		}
	}
	return nil
}

func (p terminalText) Changes(a pageapi.TerminalTextArgs) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e terminal.TextChanged) bool { return e.ID == a.Terminal }),
		p.terminalGone(a.Terminal),
	}
}

// terminalError is an error of the terminal store with the code a page gets.
func terminalError(err error) error {
	code := pageapi.Failed
	switch {
	case errors.Is(err, terminal.ErrNotFound):
		code = pageapi.NotFound
	case errors.Is(err, terminal.ErrClosed):
		code = pageapi.Unavailable
	case errors.Is(err, context.DeadlineExceeded):
		code = pageapi.Timeout
	}
	return &pageapi.Error{Code: code, Err: err}
}
