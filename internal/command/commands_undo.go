package command

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// undoArg is the undo that undo.run takes back, as an answer's undo gave its id.
var undoArg = ArgSpec{Name: "undo", Type: String, Required: true, Positional: true, Pick: PickUndo, Description: "The undo's id (u-...), as the change's answer gave it, or undo list"}

// RegisterUndo registers undo.run and undo.list over s, and records undos in it; with none,
// nothing is recorded, and undo.run has nothing to take back. codeOf is why a command failed, as
// a page and --json are told (internal/store/plugin CommandErrorCode): undo.run names a way
// back's refusal so.
func RegisterUndo(r *Registry, s UndoStore, codeOf func(error) pageapi.ErrorCode) error {
	if s == nil {
		s = noUndos{}
	}
	r.SetUndos(s)
	return r.RegisterAll(undoRun(r, s, codeOf), undoList(r))
}

// noUndos is the store of a registry that records none.
type noUndos struct{}

func (noUndos) Recorder(undo.Plan) *undo.Recorder { return nil }
func (noUndos) Get(context.Context, string, string) (undo.Undo, error) {
	return undo.Undo{}, undo.ErrNotFound
}
func (noUndos) List(context.Context, string) ([]undo.Undo, error) { return nil, nil }
func (noUndos) Take(context.Context, string, string) (undo.Undo, error) {
	return undo.Undo{}, undo.ErrNotFound
}
func (noUndos) End(context.Context, string, []undo.Part) error { return nil }

// undoList is undo.list: the read of the same name (internal/pageop undo.go).
func undoList(r *Registry) Command {
	return Command{
		Name:         "undo.list",
		JSON:         reflect.TypeFor[pageapi.UndoListResult](),
		NoPalette:    true,
		NoKeybinding: true,
		ReadOnly:     true,
		Title:        "List Undos",
		Description:  "List the changes that you may still take back with undo run, the newest first: your own, and for the user every one.",
		Category:     "Undo",
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			list, err := readOnce[pageapi.UndoListResult](ctx, r, uctx, "undo.list", a, nil)
			if err != nil {
				return Result{}, err
			}
			return Result{Message: formatUndos(list.Items), JSON: list}, nil
		},
	}
}

func formatUndos(items []pageapi.UndoItem) string {
	if len(items) == 0 {
		return "nothing to undo"
	}
	var b strings.Builder
	for _, u := range items {
		fmt.Fprintf(&b, "%s  %s", u.UndoID, u.Label)
		if !u.ExpiresAt.IsZero() {
			fmt.Fprintf(&b, " (until %s)", u.ExpiresAt.Local().Format("15:04"))
		}
		b.WriteString("\n")
	}
	return strings.TrimSuffix(b.String(), "\n")
}

// undoRun is undo.run: it takes a change back, part by part, each with the call of a verb that
// its command names (Undo.Back), made as the caller of undo.run, so that it can do no more and
// is asked no less than that caller would be. Its own question is the first that one of those
// calls would ask, and its yes answers them.
func undoRun(r *Registry, s UndoStore, codeOf func(error) pageapi.ErrorCode) Command {
	// plan is the calls that would put back what u took, for the question: the parts that still
	// stand as the change left it.
	question := func(ctx context.Context, uctx Context, a Args) *ConfirmError {
		u, err := s.Get(ctx, a.String("undo"), uctx.principal())
		switch {
		case undo.IsGone(err):
			return nil // Run says why
		case err != nil:
			// A question that cannot be worked out is asked: the run says why it is refused.
			return &ConfirmError{Message: "Undo the change?", Detail: "The undo could not be read: " + err.Error()}
		}
		c, ok := r.Get(u.Command)
		if !ok || c.Undo == nil {
			return nil
		}
		for _, p := range u.Parts {
			if w, _ := c.Undo.Stands(ctx, p); w != undo.AsLeft {
				continue
			}
			call, err := c.Undo.Back(ctx, p)
			if err != nil {
				continue
			}
			switch ce, err := r.wouldAsk(ctx, uctx.asker(), call.Command, call.Args, wayBack(p)); {
			case ce != nil:
				return ce
			case err != nil:
				// A question that cannot be worked out is asked: the run says why it is refused.
				return &ConfirmError{Message: "Undo the change?", Detail: "Putting back " + p.ID + " may be refused: " + err.Error()}
			}
		}
		return nil
	}
	return Command{
		Name: "undo.run",
		JSON: reflect.TypeFor[pageapi.UndoRan](),
		// What its ways back change: a project's name and files, a workspace, a branch, a thread, a
		// theme, settings, a removed project with its actions and worktrees; thread.read: what shows
		// an undo in a thread says undone, or what the run left (a theme card, a line of changes).
		// The longest is a branch made again on origin (git.branch.restore).
		Page: &PageAction{Changes: []string{"action.list", "action.output", "action.runs", "dictation.vocabulary.list", "diff.file", "diff.get",
			"git.branch.list", "layout.get", "pr.get", "project.list", "settings.get", "theme.list", "thread.list", "thread.read", "undo.list",
			"workspace.list", "worktree.list"},
			Takes: project.OriginRestoreTimeout},
		Title: "Undo",
		Description: "Take a change back, as its answer's undo offered: each thing it touched is put back where it still stands as the change left it, " +
			"and left as it is where something else changed it since. An undo is used once. The way back asks what its verbs would ask you.",
		Category: "Undo",
		// The palette offers it as "Undo…" while there is a change to take back (PickUndo).
		NoKeybinding: true,
		Args:         []ArgSpec{undoArg},
		// The question is one of the ways back: undo.run asks it where that call would, and its yes
		// answers them, so a thread's or a page's is asked as their own call of the verb would be.
		Confirm:       "Undo the change?",
		ConfirmLabel:  "Undo",
		SpeaksForUser: true,
		ConfirmIf:     func(ctx context.Context, uctx Context, a Args) bool { return question(ctx, uctx, a) != nil },
		DynamicConfirm: func(ctx context.Context, uctx Context, a Args) (string, string) {
			if ce := question(ctx, uctx, a); ce != nil {
				return ce.Message, ce.Detail
			}
			return "", ""
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			id := strings.TrimSpace(a.String("undo"))
			u, err := s.Take(ctx, id, uctx.principal())
			if err != nil {
				return Result{}, undoGone(id, err, time.Now())
			}
			ran, left, warnings, err := runWaysBack(ctx, r, uctx, u, codeOf)
			if endErr := s.End(context.WithoutCancel(ctx), u.ID, left); endErr != nil {
				r.log.Warn("undo not ended", "undo", u.ID, "err", endErr)
			}
			if err != nil {
				return Result{}, err
			}
			r.noteUndo(ctx, u, ran)
			res := Result{Message: undoMessage(u, ran), JSON: ran, Warnings: warnings}
			if len(ran.Refused) > 0 {
				res.ExitCode = 1
			}
			return res, nil
		},
	}
}

// runWayBack puts back each part of u that still stands as the change left it, as the caller of
// undo.run. left are the parts refused for a reason that may pass, which the undo keeps for
// another run (ran.Kept names them), and for an undo without an expiry those that moved on; the
// rest of a refusal is final. err is a question that the
// first way back asks after all (the state moved between undo.run's question and its run), with
// nothing done: the undo keeps every part.
func runWayBack(ctx context.Context, r *Registry, uctx Context, u undo.Undo, codeOf func(error) pageapi.ErrorCode) (ran pageapi.UndoRan, left []undo.Part, err error) {
	ran, left, _, err = runWaysBack(ctx, r, uctx, u, codeOf)
	return ran, left, err
}

// runWaysBack is runWayBack with what the ways back warned of, such as a thread's worktree that
// was deleted since (warnings).
func runWaysBack(ctx context.Context, r *Registry, uctx Context, u undo.Undo, codeOf func(error) pageapi.ErrorCode) (ran pageapi.UndoRan, left []undo.Part, warnings []string, err error) {
	ran = pageapi.UndoRan{UndoID: u.ID, Done: []string{}, Refused: []pageapi.UndoRefusal{}, Kept: []string{}}
	c, ok := r.Get(u.Command)
	if !ok || c.Undo == nil {
		for _, p := range u.Parts {
			ran.Refused = append(ran.Refused, pageapi.UndoRefusal{Part: p.ID, Code: pageapi.Failed, Error: "this version cannot take back " + u.Command})
		}
		return ran, nil, nil, nil
	}
	for _, p := range u.Parts {
		refuse := func(code pageapi.ErrorCode, why string) {
			ran.Refused = append(ran.Refused, pageapi.UndoRefusal{Part: p.ID, Code: code, Error: why})
			// One that lasts as long as what it puts back keeps a part that moved on: it may stand
			// as the change left it again, as a theme slot put back on the theme does.
			if passes(code) || (u.ExpiresAt.IsZero() && code == pageapi.Changed) {
				ran.Kept = append(ran.Kept, p.ID)
				left = append(left, p)
			}
		}
		switch w, why := c.Undo.Stands(ctx, p); w {
		case undo.AsBefore:
			ran.Done = append(ran.Done, p.ID)
			continue
		case undo.Moved:
			refuse(pageapi.Changed, why)
			continue
		case undo.Gone:
			refuse(pageapi.NotFound, why)
			continue
		}
		call, err := c.Undo.Back(ctx, p)
		if err != nil {
			refuse(pageapi.Failed, err.Error())
			continue
		}
		res, err := r.Invoke(ctx, uctx.asker(), call.Command, call.Args, answerIn(ctx).passOn(), wayBack(p))
		var ce *ConfirmError
		switch {
		case err == nil:
			ran.Done = append(ran.Done, p.ID)
			warnings = append(warnings, res.Warnings...)
		case errors.As(err, &ce) && len(ran.Done) == 0 && len(ran.Refused) == 0:
			return ran, u.Parts, nil, err
		case errors.Is(err, undo.ErrMoved):
			// Changed under the store's lock since Stands looked: as before is done, else it stays.
			if w, why := c.Undo.Stands(ctx, p); w == undo.AsBefore {
				ran.Done = append(ran.Done, p.ID)
			} else {
				refuse(pageapi.Changed, cmp.Or(why, err.Error()))
			}
		case errors.Is(err, ErrNeedsConfirmation):
			// A question after some parts were put back: the undo keeps this one for another run,
			// which asks it first.
			refuse(pageapi.ConfirmationRequired, err.Error())
		default:
			refuse(codeOf(err), err.Error())
		}
	}
	return ran, left, warnings, nil
}

// passes reports whether a way back refused with code may get through in a moment, as the code
// itself says (pageapi.ErrorCode.Retried), or once the user answers: the undo keeps a part refused
// so. not-applicable and the rest get the same no again.
func passes(code pageapi.ErrorCode) bool {
	return code.Retried() || code == pageapi.Declined || code == pageapi.ConfirmationRequired
}

// undoGone is why the undo id cannot be taken back: one that was used or ran out says so, and
// one that the caller may not use is the same as one that never was.
func undoGone(id string, err error, now time.Time) error {
	var (
		gone error
		out  *undo.ExpiredError
	)
	switch {
	case errors.Is(err, undo.ErrUsed):
		gone = pageapi.Errorf(pageapi.NotFound, "the undo %s was used already", id)
	case errors.As(err, &out):
		gone = pageapi.Errorf(pageapi.NotFound, "the undo %s ran out at %s", id, clockTime(out.At, now))
	case errors.Is(err, undo.ErrExpired):
		gone = pageapi.Errorf(pageapi.NotFound, "the undo %s ran out", id)
	case errors.Is(err, undo.ErrNotFound):
		gone = pageapi.Errorf(pageapi.NotFound, "no undo %s that you may use (undo list has yours)", id)
	default:
		return err
	}
	return connect.NewError(connect.CodeNotFound, gone)
}

// clockTime is t as the user reads a time of today, with the day for another (an undo that ended
// is kept a day).
func clockTime(t, now time.Time) string {
	t = t.In(now.Location())
	if y, m, d := t.Date(); y == now.Year() && m == now.Month() && d == now.Day() {
		return t.Format("15:04")
	}
	return t.Format("Jan 2 15:04")
}

// undoMessage says what undo.run did.
func undoMessage(u undo.Undo, ran pageapi.UndoRan) string {
	if len(ran.Refused) == 0 {
		return "undid: " + u.Label
	}
	var why []string
	for _, f := range ran.Refused {
		why = append(why, f.Part+": "+f.Error)
	}
	msg := fmt.Sprintf("put back %d of %d of %s; left as it is: %s", len(ran.Done), len(ran.Done)+len(ran.Refused), u.Label, strings.Join(why, "; "))
	if len(ran.Done) == 0 {
		msg = "nothing put back of " + u.Label + ": " + strings.Join(why, "; ")
	}
	if len(ran.Kept) > 0 {
		msg += fmt.Sprintf(" (the undo keeps %s: code-foundry undo run %s tries again)", strings.Join(ran.Kept, ", "), u.ID)
	}
	return msg
}

// UndoLine is the line that the command line prints on stderr for an answer's undo, so that a
// person or a thread can take the change back later.
func UndoLine(u *pageapi.Undo, now time.Time) string {
	if u == nil {
		return ""
	}
	line := "undo: code-foundry undo run " + u.UndoID
	if !u.ExpiresAt.IsZero() {
		line += " (until " + u.ExpiresAt.In(now.Location()).Format("15:04") + ")"
	}
	return line
}
