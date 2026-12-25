package request

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/internal/textend"
)

// What a thread reads of the terminals (docs/PLUGIN-VIEWS.md section 4). A terminal says which
// thread or checkout it belongs to, but not who typed in it, and the user types in a thread's
// terminals too. So a sandboxed thread reads by itself only the terminal of a command that the
// user allowed it, where everything is that command's output. To read another one it asks, and
// a yes gives it the text once, or lets it read that terminal for the rest of the thread. Every
// way to a terminal's text goes by ReadsFreely: terminal.text asks with ReadAsk, and a watch or a
// page of the thread's is refused what it would have to ask for.

// ReadAction is the action of a request to read a terminal, however the thread came to it, so
// that "allow in this thread" covers every way.
const ReadAction = "terminal.text"

// Read is a terminal whose text a thread gets once.
type Read struct {
	Terminal string `json:"terminal"`
}

// TerminalView is what the user is shown of a terminal that a thread asks to read.
type TerminalView struct {
	// Name is what runs in it, as its tab says: "zsh". Folder is where it is now.
	Name   string `json:"name"`
	Folder string `json:"folder,omitempty"`
	// Command is the command line that runs in it, or the last one that did; "" when none is
	// known.
	Command string `json:"command,omitempty"`
	// Tail are its last lines.
	Tail []string `json:"tail,omitempty"`
}

// The card shows tailLines of a terminal's last lines, each cut at tailLine characters.
const (
	tailLines = 3
	tailLine  = 300
)

func readAsk(id string) Ask { return Ask{Action: ReadAction, Read: &Read{Terminal: id}} }

// ReadsFreely reports whether thread may have the text of terminal t without asking the user:
// its Claude is in no sandbox, and could read it itself; t runs a command that the user allowed
// thread; or the user let thread read t for the rest of the thread. An agent of no thread ("")
// never does, since it cannot ask.
func (s *Store) ReadsFreely(thread string, t terminal.Terminal) bool {
	switch {
	case thread == "":
		return false
	case s.opts.Sandboxed != nil && !s.opts.Sandboxed(thread):
		return true
	case termlabel.IsCommand(t.Labels) && t.Labels[termlabel.Thread] == thread:
		return true
	}
	d := readAsk(t.ID).digest()
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.allowed[thread][d]
}

// ReadAsk is the question before thread reads terminal id: nil when it may read it without
// asking, or when there is no such terminal, which the read then says.
func (s *Store) ReadAsk(ctx context.Context, thread, id string) (*Ask, error) {
	t, err := s.opts.Terminals.Get(ctx, id)
	if errors.Is(err, terminal.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if s.ReadsFreely(thread, t) {
		return nil, nil
	}
	text, err := s.opts.Terminals.ScrollbackText(ctx, id)
	if errors.Is(err, terminal.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read terminal %s: %w", id, err)
	}
	text = strings.TrimRight(text, " \t\r\n")
	view := &TerminalView{Name: terminalName(t), Folder: tildePath(cmp.Or(t.LiveCwd, t.Cwd)), Command: cmp.Or(t.Foreground, t.LastCommand), Tail: tail(text)}
	n := 0
	if text != "" {
		n = strings.Count(text, "\n") + 1
	}
	a := readAsk(id)
	a.Title, a.Summary = "Let this thread read your terminal?", "Read the terminal "+view.Name
	if view.Folder != "" {
		a.Summary += " in " + view.Folder
	}
	a.Note = "It gets the text once: " + lines(n) + ", up to where the terminal is when you allow it."
	a.Allow, a.Deny, a.InThread, a.Terminal = "Allow once", "Deny", true, view
	return &a, nil
}

// read gives r's thread the text of r's terminal as it is now, once.
func (s *Store) read(x *rec, r Request) {
	ctx, cancel := context.WithTimeout(s.ctx, readTimeout)
	defer cancel()
	text, err := s.opts.Terminals.ScrollbackText(ctx, r.Read.Terminal)
	if s.ctx.Err() != nil {
		return
	}
	if errors.Is(err, terminal.ErrNotFound) {
		err = errors.New("the terminal is gone")
	}
	if err != nil {
		s.end(x, called(r, "", fmt.Errorf("it could not be read: %w", err)))
		return
	}
	s.mu.Lock()
	forThread := s.allowed[r.Thread][r.digest()]
	s.mu.Unlock()
	out := textend.Of(text)
	s.end(x, readText(r, out, s.keep(r, text, out), forThread))
}

// terminalName is what the user knows t by: its tab's title, or the program in it.
func terminalName(t terminal.Terminal) string {
	name := cmp.Or(t.Labels[termlabel.Title], t.Labels[termlabel.ActionName])
	if name == "" && len(t.Argv) > 0 {
		name = strings.TrimPrefix(filepath.Base(t.Argv[0]), "-")
	}
	return cmp.Or(name, "terminal")
}

// tail are the last lines of text that have something in them.
func tail(text string) []string {
	var out []string
	for rest := text; rest != "" && len(out) < tailLines; {
		line := rest
		if i := strings.LastIndexByte(rest, '\n'); i >= 0 {
			rest, line = rest[:i], rest[i+1:]
		} else {
			rest = ""
		}
		if line = strings.TrimRight(line, " \t\r"); strings.TrimSpace(line) == "" {
			continue
		}
		if r := []rune(line); len(r) > tailLine {
			line = string(r[:tailLine-1]) + "…"
		}
		out = append([]string{line}, out...)
	}
	return out
}

// tildePath is p with the home folder as "~".
func tildePath(p string) string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" || p == "" {
		return p
	}
	if p == home {
		return "~"
	}
	if rest, ok := strings.CutPrefix(p, strings.TrimSuffix(home, "/")+"/"); ok {
		return "~/" + rest
	}
	return p
}
