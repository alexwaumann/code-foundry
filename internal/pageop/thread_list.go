package pageop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.WatchedJSON(pageapi.ThreadList, threadList{d}) })
}

// threadList is the user's threads, as the command thread.list finds them: without the app's
// own agents, the threads a plugin keeps for itself and those that were removed, unless they
// are asked for. Each comes with its report, and the list with what its threads wait for.
type threadList struct{ Deps }

func (threadList) Normalize(a *pageapi.ThreadFilter) error {
	if a.Limit == nil {
		limit := int32(50)
		a.Limit = &limit
	}
	if *a.Limit < 1 {
		return fmt.Errorf("limit must be a positive integer")
	}
	for _, s := range []*string{&a.Project, &a.Workspace, &a.CreatedBy, &a.DescendantsOf, &a.Plugin} {
		*s = strings.TrimSpace(*s)
	}
	for i := range a.Thread {
		a.Thread[i] = strings.TrimSpace(a.Thread[i])
	}
	if a.Report == "any" {
		a.Report = "" // every thread, as without it
	}
	return nil
}

// selected is the store's options for a.
func selected(a pageapi.ThreadFilter) thread.ListOptions {
	return thread.ListOptions{
		IDs: a.Thread, All: a.All, IncludeArchived: a.Archived == "include", OnlyArchived: a.Archived == "only", Snoozed: a.Snoozed, Pinned: a.Pinned, Needs: a.Needs,
		Status: thread.Status(command.ThreadListStatus(string(a.Status))), State: thread.State(command.ThreadListState(string(a.State))),
		Project: a.Project, Workspace: a.Workspace, Labels: a.Labels, Sidebar: a.Sidebar,
		CreatedBy: a.CreatedBy, DescendantsOf: a.DescendantsOf, IncludeResident: a.Resident == "include", OnlyResident: a.Resident == "only", Limit: int(*a.Limit),
		Owner: command.PluginOwner(a.Plugin),
	}
}

// Read puts the list together from the threads' own JSON (Threads.row), and the removed ones
// after them.
func (p threadList) Read(ctx context.Context, a pageapi.ThreadFilter) (json.RawMessage, error) {
	named, gone, err := p.named(ctx, a.Thread)
	if err != nil {
		return nil, err
	}
	a.Thread = named
	o := selected(a)
	// Whatever the store does not choose by itself is chosen here, among all of them.
	whole := a.Report != "" || a.Removed != "" || a.All || gone
	if whole {
		o.Limit = 0
	}
	var live []thread.Thread
	total := 0
	if a.Removed != "only" {
		s, err := p.Threads.Select(ctx, o)
		if err != nil {
			return nil, storeError(err)
		}
		live, total = s.Threads, s.Total
	}
	if a.Report != "" {
		live = slices.DeleteFunc(live, func(t thread.Thread) bool { return t.Report.Status.String() != string(a.Report) })
	}
	var removed []thread.RemovedThread
	if a.Removed != "" || a.All || gone {
		if removed, err = p.Threads.ListRemoved(ctx, o); err != nil {
			return nil, storeError(err)
		}
		removed = slices.DeleteFunc(removed, func(r thread.RemovedThread) bool {
			return a.Report != "" && r.Report.Status.String() != string(a.Report)
		})
	}
	if whole {
		total = len(live) + len(removed)
		limit := int(*a.Limit)
		live = live[:min(len(live), limit)]
		removed = removed[:min(len(removed), limit-len(live))]
	}
	rows, size := make([]json.RawMessage, 0, len(live)+len(removed)), 0
	for _, t := range live {
		row, err := p.Threads.row(t)
		if err != nil {
			return nil, err
		}
		rows, size = append(rows, row), size+len(row)
	}
	for _, r := range removed {
		row, err := plugin.EncodeResult(publicrecord.Removed(p.Threads.messages.Removed(r)), "thread")
		if err != nil {
			return nil, err
		}
		rows, size = append(rows, row), size+len(row)
	}
	pending, err := p.pending(ctx, live)
	if err != nil {
		return nil, err
	}
	out := &bytes.Buffer{}
	out.Grow(size + 8*len(rows) + len(pending) + 64)
	out.WriteString(`{"items":[`)
	for i, row := range rows {
		if i > 0 {
			out.WriteByte(',')
		}
		out.Write(row)
	}
	fmt.Fprintf(out, `],"more":%t,"total":%d,"depths":[`, total > len(rows), total)
	if a.DescendantsOf != "" {
		for i, t := range live {
			if i > 0 {
				out.WriteByte(',')
			}
			fmt.Fprintf(out, `%d`, t.Depth)
		}
	}
	out.WriteString(`],"pending":`)
	out.Write(pending)
	out.WriteString(`}`)
	return out.Bytes(), nil
}

// named are the threads that refs name, by their ids or the ends of them, as the command line
// takes them: those that are there, and those that were removed, so that gone says that one of
// them is. One that is neither is not found.
func (p threadList) named(ctx context.Context, refs []string) (ids []string, gone bool, err error) {
	if len(refs) == 0 {
		return nil, false, nil
	}
	removed, err := p.Threads.ListRemoved(ctx, thread.ListOptions{All: true})
	if err != nil {
		return nil, false, storeError(err)
	}
	known := make([]string, 0, len(p.Threads.Snapshot().Threads)+len(removed))
	for _, t := range p.Threads.Snapshot().Threads {
		known = append(known, t.ID)
	}
	for _, r := range removed {
		known = append(known, r.ID)
	}
	for _, ref := range refs {
		id, err := command.ResolveID(command.ThreadID, "thread", ref, known)
		if err != nil {
			code := failure(err)
			if errors.Is(err, command.ErrInvalidArgs) {
				code = pageapi.Invalid // the end of several
			}
			return nil, false, &pageapi.Error{Code: code, Err: err}
		}
		if !slices.Contains(known, id) { // a whole id is taken as it is
			return nil, false, &pageapi.Error{Code: pageapi.NotFound, Err: fmt.Errorf("thread %s not found", id)}
		}
		ids = append(ids, id)
		if _, there := p.Threads.Snapshot().Thread(id); !there {
			gone = true
		}
	}
	return ids, gone, nil
}

// pending is what the threads wait for the user to answer, as JSON: from their logs. Those of a
// running thread are in memory, and no other thread waits for anything.
func (p threadList) pending(ctx context.Context, threads []thread.Thread) (json.RawMessage, error) {
	out := []pageapi.PendingRequest{}
	for _, t := range threads {
		if !t.MayAsk() {
			continue
		}
		items, err := p.Threads.PendingItems(ctx, t.ID)
		if err != nil {
			if storeError(err).(*pageapi.Error).Code == pageapi.NotFound {
				continue // removed meanwhile
			}
			return nil, storeError(err)
		}
		for _, it := range items {
			out = append(out, publicrecord.Pending(t.ID, t.Name, it.Summary(), p.Threads.messages.Item(it)))
		}
	}
	slices.SortStableFunc(out, func(a, b pageapi.PendingRequest) int { return a.CreatedAt.Compare(b.CreatedAt) })
	return plugin.EncodeResult(out, "pending")
}

func (p threadList) Changes(a pageapi.ThreadFilter) []plugin.Change {
	changes := []plugin.Change{calm(p.listed(a))}
	if a.Removed != "" || a.All {
		// The removed threads are in it: each removal adds one, and the store forgets one a day
		// later, which nothing says.
		changes = append(changes, plugin.On(p.Bus, func(e thread.Event) bool { _, removed := e.(thread.Removed); return removed }),
			plugin.Every(10*time.Minute))
	}
	return changes
}

// listed is a change when a thread that is in a's list changes or leaves it, or one comes, or
// what one of its threads waits for changes. So what one thread does costs nothing in the lists
// that do not have it.
func (p threadList) listed(a pageapi.ThreadFilter) plugin.Change {
	var in members
	look := func() { in = p.members(context.Background(), a) }
	changes := []plugin.Change{plugin.On(p.Bus, func(e thread.Event) bool {
		ours := in.concerns(e)
		if ours && in.again(e) {
			look()
		}
		return ours
	}), plugin.On(p.Bus, func(e thread.ThreadEvent) bool {
		_, asks := e.(thread.PendingChanged)
		return asks && (in.ids[e.Thread()] || in.unknown)
	})}
	// What a name in the arguments stands for, which can change. No more is asked of them.
	if a.Project != "" {
		changes = append(changes, plugin.On(p.Bus, func(project.Event) bool { look(); return true }))
	}
	if a.Workspace != "" {
		changes = append(changes, plugin.On(p.Bus, func(workspace.Event) bool { look(); return true }))
	}
	return plugin.Tracked(look, changes...)
}

// live are the threads there are that refs name, by their ids or the ends of them, as named
// takes them but without the removed ones, which nothing changes. A ref that names none stays as
// it is, and so names none.
func (p threadList) live(refs []string) []string {
	if len(refs) == 0 {
		return refs
	}
	threads := p.Threads.Snapshot().Threads
	known := make([]string, 0, len(threads))
	for _, t := range threads {
		known = append(known, t.ID)
	}
	ids := make([]string, 0, len(refs))
	for _, ref := range refs {
		if id, err := command.ResolveID(command.ThreadID, "thread", ref, known); err == nil {
			ref = id
		}
		ids = append(ids, ref)
	}
	return ids
}

// members are the threads that a list has, those over its limit too.
type members struct {
	threads *Threads
	options thread.ListOptions
	ids     map[string]bool
	tree    map[string]bool // with DescendantsOf: the threads of that tree, in the list or not
	unknown bool            // the list cannot be read, so anything may change it
	removed bool            // the list has only removed threads, which no event of this changes
}

func (p threadList) members(ctx context.Context, a pageapi.ThreadFilter) members {
	all := func(o thread.ListOptions) (map[string]bool, thread.ListOptions, error) {
		s, err := p.Threads.Select(ctx, o)
		ids := make(map[string]bool, len(s.Threads))
		for _, t := range s.Threads {
			ids[t.ID] = true
		}
		return ids, s.Options, err
	}
	m := members{threads: p.Threads, ids: map[string]bool{}}
	if a.Removed == "only" {
		m.removed = true // a removal says that the list changed (Changes), and nothing else does
		return m
	}
	a.Thread = p.live(a.Thread)
	o := selected(a)
	o.Limit = 0
	var err error
	m.ids, m.options, err = all(o)
	if a.DescendantsOf != "" && err == nil {
		m.tree, _, err = all(thread.ListOptions{All: true, DescendantsOf: a.DescendantsOf})
		m.tree[a.DescendantsOf] = true // also once it is removed
	}
	m.unknown = err != nil
	return m
}

// concerns reports that e changes the list.
func (m members) concerns(e thread.Event) bool {
	if m.removed {
		return false
	}
	switch e := e.(type) {
	case thread.Updated:
		t := e.Thread
		was, is := m.ids[t.ID], m.options.Matches(t)
		if m.tree != nil {
			if m.tree[t.CreatedBy] {
				m.tree[t.ID] = true
			}
			is = is && m.tree[t.ID]
		}
		if want := m.options.Sidebar; want != nil {
			is = is && *want == t.InSidebar(func(id string) bool { _, ok := m.threads.Snapshot().Thread(id); return ok })
		}
		if is {
			m.ids[t.ID] = true
		} else {
			delete(m.ids, t.ID)
		}
		return was || is || m.unknown
	case thread.Removed:
		// Those that a removed thread made come into the sidebar.
		return m.ids[e.ID] || m.options.Sidebar != nil || m.unknown
	}
	return false
}

// again reports that after e the members are to be read again, since it can change whether
// threads are in the list that it says nothing of.
func (m members) again(e thread.Event) bool {
	_, removed := e.(thread.Removed)
	return removed || m.unknown
}

// ThreadListResult is what a page gets of several threads from an event.
func ThreadListResult(list []*v1.Thread) (out pageapi.ThreadListResult) {
	out.Items, out.Depths = []pageapi.ThreadSummary{}, []int32{}
	for _, t := range list {
		out.Items = append(out.Items, ThreadSummary(t))
	}
	out.Total = int32(len(list))
	return out
}
