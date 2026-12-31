package command

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Several threads at once: thread.remove, thread.archive, thread.snooze, thread.unread and
// thread.space.move take --thread more than once, or a comma-separated list (threadsArg). Each
// entry resolves like any thread id (an IDList arg, resolve.go) before anything runs, so a typo
// acts on none; then the backend call runs per thread, past one that fails, and the result
// names the failures and exits 1. There are no label or creator selectors on these destructive
// commands: a caller lists the ids first (thread.list --report, thread.list --json) and passes them.

// hasThreadOrCLI is the availability of a command that a thread's id makes available only
// once Run has it: the GUI needs a thread in view; a CLI caller may name it later, which When
// cannot see, so Run validates instead (like canStartThread).
func hasThreadOrCLI(c Context) bool { return hasThread(c) || c.ActiveView == "" }

// targetThreads are the threads a call of such a command names, at least one. A page names
// one: what may be done to several at once is the window's or the CLI's.
func targetThreads(c Context, a Args) ([]string, error) {
	ids := threadsOf(a)
	switch {
	case len(ids) == 0:
		return nil, InvalidArg("thread", "name at least one thread")
	case len(ids) > 1 && (c.Origin == OriginPage || c.Origin == OriginPlugin):
		return nil, InvalidArg("thread", "a page names one thread")
	}
	return ids, nil
}

// startedByCaller reports whether the thread that calls is above every thread that the call
// names: it started each, or a thread that it started did, and so on up. thread.remove of those
// is its own business (Command.CallersOwn). Who created a thread is set when it starts and never
// after, so no thread can claim one of the user's.
func startedByCaller(b ThreadBackend) func(context.Context, Context, Args) bool {
	return func(ctx context.Context, c Context, a Args) bool {
		ids, err := targetThreads(c, a)
		if c.CallerThreadID == "" || err != nil {
			return false
		}
		return !slices.ContainsFunc(ids, func(id string) bool { return !startedBy(ctx, b, c.CallerThreadID, id) })
	}
}

// maxLineage bounds the walk up from a thread to the one that started it, in case rows point
// in a circle: no thread starts threads that deep.
const maxLineage = 64

// startedBy reports whether thread above started thread id, or a thread above it did. A thread
// on the way that cannot be read, because it was removed, ends the walk, and the call asks.
func startedBy(ctx context.Context, b ThreadBackend, above, id string) bool {
	for range maxLineage {
		t, err := b.Get(ctx, id, false)
		if err != nil || t.GetCreatedBy() == "" {
			return false
		}
		if id = t.GetCreatedBy(); id == above {
			return true
		}
	}
	return false
}

// notSelf refuses a CLI call of thread.remove or thread.archive (verb) whose thread is
// only the context default: inside a thread that is the caller's own thread
// ($CODE_FOUNDRY_THREAD), which an agent rarely means to archive or forget (an empty
// "$CHILD" it meant to pass, or a forgotten --thread). An explicit thread or
// descendants-of, and every GUI call (whose context thread is the one in view), pass.
func notSelf(c Context, a Args, verb string) error {
	if c.ActiveView != "" || a.Given("thread") || a.String("descendants-of") != "" || !a.Has("thread") {
		return nil
	}
	id := a.String("thread")
	return InvalidArg("thread", "not %s the thread this runs in (%s) without --thread; pass --thread %s to mean it", verb, id, id)
}

// notSelfSend refuses a CLI thread.send from inside a thread with no --thread: the context
// default is the sender itself, and a message to itself arrives as if the user typed it
// (no thread note, no reply mark), when the agent meant another thread. An explicit
// --thread <own id> and every GUI call pass.
func notSelfSend(c Context, a Args) error {
	id := a.String("thread")
	if c.ActiveView != "" || a.Given("thread") || id == "" || id != askingThread(c) {
		return nil
	}
	return InvalidArg("thread", "not sending to the thread this runs in (%s) without --thread; name the thread the message is for with --thread", id)
}

// oneThread is the --json of a command that takes ids, given one thread, which it did.
func oneThread(id string) pageapi.ThreadBatch {
	return pageapi.ThreadBatch{Done: []string{id}, Failed: []pageapi.ThreadFailure{}, Deferred: []string{}}
}

// eachThread runs do for every id, past failures, and reports them: "<verb> 3 threads:
// a, b, c", then "failed on 1 thread:" and one "  <id>: <error>" line each, exit 1.
func eachThread(ctx context.Context, ids []string, verb string, do func(ctx context.Context, id string) error) Result {
	res := pageapi.ThreadBatch{Done: []string{}, Failed: []pageapi.ThreadFailure{}, Deferred: []string{}}
	for _, id := range ids {
		if err := do(ctx, id); err != nil {
			res.Failed = append(res.Failed, pageapi.ThreadFailure{ID: id, Error: err.Error()})
			continue
		}
		res.Done = append(res.Done, id)
	}
	var lines []string
	if len(res.Done) > 0 {
		lines = append(lines, verb+" "+plural(len(res.Done), "thread")+": "+strings.Join(res.Done, ", "))
	}
	if len(res.Failed) == 0 {
		return Result{Message: strings.Join(lines, "\n"), JSON: res}
	}
	lines = append(lines, "failed on "+plural(len(res.Failed), "thread")+":")
	for _, f := range res.Failed {
		lines = append(lines, "  "+f.ID+": "+f.Error)
	}
	return Result{Message: strings.Join(lines, "\n"), JSON: res, ExitCode: 1}
}

// afterCount puts tail after eachThread's first line's count ("moved 2 threads" + " to
// space Two": "moved 2 threads to space Two: a, b"), for a verb whose object follows it.
func afterCount(res Result, verb, tail string) Result {
	out, _ := res.JSON.(pageapi.ThreadBatch)
	if n := len(out.Done); n > 0 && tail != "" {
		head := verb + " " + plural(n, "thread")
		res.Message = head + tail + strings.TrimPrefix(res.Message, head)
	}
	return res
}

// confirmListMax is how many ids a confirmation lists before "and N more".
const confirmListMax = 10

// listSome is items joined by ", ", the first confirmListMax of them and "and N more".
func listSome(items []string) string {
	if len(items) <= confirmListMax {
		return strings.Join(items, ", ")
	}
	return strings.Join(items[:confirmListMax], ", ") + fmt.Sprintf(" and %d more", len(items)-confirmListMax)
}

// removeWhat says what thread.remove deletes (Manager.Remove): the thread's record with its
// conversation (its items cascade) and its terminals.
const removeWhat = "Its conversation and terminals are deleted. This cannot be undone."

// quoted is a name as a question has it: “Fix resize race”.
func quoted(name string) string { return "“" + name + "”" }

// removeConfirm is thread.remove's question and the text under it: of the one thread, or of
// several given ids, each named (threadNameOrID; an id the daemon does not list stays an id);
// "" without a target (Run says what is missing). When one of them has worktrees Code
// Foundry made (madeWorktree), it says the daemon removes the clean ones. It counts the hidden
// child threads below the removed ones, which go too (removedAlong), and how many of them are
// still working, and names the pages, documents and images that are deleted (deletedWith, nil
// for none).
//
// whole names every thread and file, for a card, which lists only some of them otherwise.
func removeConfirm(ctx context.Context, b ThreadBackend, deletedWith func([]string) []string, a Args, whole bool) (question, detail string) {
	ids := threadsOf(a)
	if len(ids) == 0 {
		return "", ""
	}
	byID := map[string]*v1.Thread{}
	if res, err := b.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{All: true}})); err == nil {
		for _, s := range res.Msg.GetThreads() {
			byID[s.GetId()] = s
		}
	}
	// A name in quotes, an id as it is.
	nameOf := func(id string) string {
		if s, ok := byID[id]; ok && s.GetName() != "" {
			return quoted(s.GetName())
		}
		return id
	}
	list := listSome
	if whole {
		list = func(items []string) string { return strings.Join(items, ", ") }
	}
	names := make([]string, len(ids))
	made := false
	for i, id := range ids {
		names[i] = nameOf(id)
		if s, ok := byID[id]; ok {
			made = made || madeWorktree(s)
		}
	}
	along, working := removedAlong(ctx, b, ids)
	var ask string
	switch {
	case len(ids) == 1 && len(along) == 0:
		question, ask = "Remove "+names[0]+"?", removeWhat
	case len(ids) == 1:
		question = fmt.Sprintf("Remove %s and %s below it?", names[0], threadsCount(len(along)))
	default:
		question, ask = fmt.Sprintf("Remove %d threads?", len(ids)), list(names)+". "
		if len(along) > 0 {
			question = fmt.Sprintf("Remove %d threads and %s below them?", len(ids), threadsCount(len(along)))
		}
	}
	if len(ids) > 1 || len(along) > 0 {
		ask += "Their conversations and terminals are deleted. This cannot be undone."
		if whole && len(along) > 0 {
			alongNames := make([]string, len(along))
			for i, id := range along {
				alongNames[i] = nameOf(id)
			}
			ask += " Below: " + list(alongNames) + "."
		}
		if working > 0 {
			ask += " " + ofThemWorking(working)
		}
	}
	if made {
		ask += " Clean worktrees that Code Foundry made are removed; the branches stay."
	}
	if deletedWith != nil {
		if clause := deletedFilesText(deletedWith(slices.Concat(ids, along)), list); clause != "" {
			ask += " " + clause
		}
	}
	if len(along) > 0 {
		ask += "\n\nTo keep one, fork it first."
	}
	return question, ask
}

// threadsCount is "1 thread", "8 threads".
func threadsCount(n int) string {
	if n == 1 {
		return "1 thread"
	}
	return fmt.Sprintf("%d threads", n)
}

// ofThemWorking says how many of the threads that go are still working.
func ofThemWorking(working int) string {
	if working == 1 {
		return "1 of them is still working."
	}
	return fmt.Sprintf("%d of them are still working.", working)
}

// removeLabel is thread.remove's button: "Remove thread", or "Remove 9 threads" for all that go.
func removeLabel(ctx context.Context, b ThreadBackend, a Args) string {
	ids := threadsOf(a)
	along, _ := removedAlong(ctx, b, ids)
	if n := len(ids) + len(along); n > 1 {
		return fmt.Sprintf("Remove %d threads", n)
	}
	return "Remove thread"
}

// deletedFilesText names files that go with removed threads, and that what a page saved goes too.
func deletedFilesText(files []string, list func([]string) string) string {
	if len(files) == 0 {
		return ""
	}
	names, pages, what := make([]string, len(files)), false, ""
	for i, f := range files {
		names[i] = filepath.Base(f)
		kind := "image"
		switch k, _ := artifact.KindOf([]string{f}); k {
		case artifact.Page:
			kind, pages = "page", true
		case artifact.Document:
			kind = "document"
		}
		if i > 0 && kind != what {
			kind = "file"
		}
		what = kind
	}
	if len(names) == 1 {
		text := "The " + what + " " + names[0] + " is deleted too"
		if pages {
			text += ", with anything saved in it"
		}
		return text + "."
	}
	text := fmt.Sprintf("%d %ss are deleted too", len(names), what)
	if pages {
		text += ", with anything saved in them"
	}
	return text + ": " + list(names) + "."
}

// madeWorktree reports whether s is a worktree-mode thread (created_worktree on a
// branch): its worktree-mode worktrees are Code Foundry's, and the daemon removes the
// clean ones after the removal. A thread in place or in a folder has none.
func madeWorktree(s *v1.Thread) bool {
	return s.GetCreatedWorktree() && s.GetBranch() != ""
}

// removedAlong are the hidden threads below ids that removing them takes along
// (ThreadFilter.archive_cascade_of, the archive cascade's list: removing cascades the
// same way), each once and not among ids, and how many of those are mid-turn
// (hiddenWorking). An id the daemon does not know has none (Run reports it).
func removedAlong(ctx context.Context, b ThreadBackend, ids []string) (hidden []string, working int) {
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		seen[id] = true
	}
	for _, id := range ids {
		res, err := b.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{ArchiveCascadeOf: id, IncludeArchived: true}}))
		if err != nil {
			continue
		}
		for _, s := range res.Msg.GetThreads() {
			if seen[s.GetId()] {
				continue
			}
			seen[s.GetId()] = true
			hidden = append(hidden, s.GetId())
			if midTurn(s) != "" {
				working++
			}
		}
	}
	return hidden, working
}

// removeThreads is thread.remove given ids.
func removeThreads(ctx context.Context, b ThreadBackend, ids []string) Result {
	return eachThread(ctx, ids, "removed", func(ctx context.Context, id string) error {
		err := b.Remove(ctx, id)
		return err
	})
}

// archiveThreads is thread.archive given ids: it archives each (archived=false
// unarchives each); unlike one id it does not toggle, since a list may mix both. The
// thread this runs in, among them mid-turn, is archived when its turn ends: it counts as
// done and a line, and --json's deferred, say so.
func archiveThreads(ctx context.Context, b ThreadBackend, c Context, ids []string, a Args) Result {
	archived := archiveTarget(a)
	verb := "archived"
	if !archived {
		verb = "unarchived"
	}
	var later []string
	res := eachThread(ctx, ids, verb, func(ctx context.Context, id string) error {
		r, err := b.Archive(ctx, id, archived, askingThread(c))
		if err == nil && r.Deferred {
			later = append(later, id)
		}
		return err
	})
	if len(later) > 0 {
		out, _ := res.JSON.(pageapi.ThreadBatch)
		out.Deferred = later
		res.JSON = out
		res.Message += "\n" + strings.Join(later, ", ") + ": " + whenTurnEnds
	}
	return res
}

// archiveManyConfirm is thread.archive's confirmation given ids, or "" when it needs
// none: unarchiving, or no thread among them mid-turn or running background work
// (archiveInterrupts, the rule for one thread). It reads them in one list; a thread
// not in it needs none (Run reports it).
func archiveManyConfirm(ctx context.Context, b ThreadBackend, c Context, ids []string, a Args) string {
	if a.Has("archived") && !a.Bool("archived") {
		return ""
	}
	res, err := b.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{All: true}}))
	if err != nil {
		return ""
	}
	byID := make(map[string]*v1.Thread, len(res.Msg.GetThreads()))
	for _, s := range res.Msg.GetThreads() {
		byID[s.GetId()] = s
	}
	if len(ids) == 1 {
		if s, ok := byID[ids[0]]; ok {
			return archiveOneConfirm(ctx, b, c, s)
		}
		return ""
	}
	var busy []string
	for _, id := range ids {
		s, ok := byID[id]
		if !ok {
			continue
		}
		if why, _ := archiveInterrupts(s); why != "" && !waitsForTurn(c, s) {
			busy = append(busy, threadNameOrID(s)+" ("+why+")")
		}
	}
	var msg string
	switch len(busy) {
	case 0:
	case 1:
		msg = fmt.Sprintf("Archive %d threads? 1 of them is busy: %s. Archiving ends its turn or stops its background work.", len(ids), busy[0])
	default:
		msg = fmt.Sprintf("Archive %d threads? %d of them are busy: %s. Archiving ends their turns and stops their background work.",
			len(ids), len(busy), listSome(busy))
	}
	if kids := hiddenWorking(ctx, b, ids); len(kids) > 0 {
		if msg == "" {
			msg = fmt.Sprintf("Archive %d threads?", len(ids))
		}
		msg += " " + hiddenWorkingText(len(kids))
	}
	return msg
}

// threadNameOrID is s's name, else its id.
func threadNameOrID(s *v1.Thread) string {
	if s.GetName() != "" {
		return s.GetName()
	}
	return s.GetId()
}
