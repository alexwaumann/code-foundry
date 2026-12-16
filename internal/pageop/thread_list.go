package pageop

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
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
// own agents and the threads a plugin keeps for itself, unless they are asked for.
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
	return nil
}

// selected is the store's options for a.
func selected(a pageapi.ThreadFilter) thread.ListOptions {
	return thread.ListOptions{
		IDs: a.IDs, IncludeArchived: a.Archived, OnlyArchived: a.OnlyArchived, Snoozed: a.Snoozed, Pinned: a.Pinned,
		Status: thread.Status(command.ThreadListStatus(string(a.Status))), State: thread.State(command.ThreadListState(string(a.State))),
		Project: a.Project, Workspace: a.Workspace, Labels: labels(a.Label), Sidebar: a.Sidebar,
		CreatedBy: a.CreatedBy, DescendantsOf: a.DescendantsOf, IncludeResident: a.Resident, Limit: int(*a.Limit),
		Owner: command.PluginOwner(a.Plugin),
	}
}

// Read puts the list together from the threads' own JSON (Threads.row).
func (p threadList) Read(ctx context.Context, a pageapi.ThreadFilter) (json.RawMessage, error) {
	s, err := p.Threads.Select(ctx, selected(a))
	if err != nil {
		return nil, storeError(err)
	}
	rows, size := make([]json.RawMessage, len(s.Threads)), 0
	for i, t := range s.Threads {
		if rows[i], err = p.Threads.row(t); err != nil {
			return nil, err
		}
		size += len(rows[i])
	}
	out := &bytes.Buffer{}
	out.Grow(size + 8*len(rows) + 64)
	out.WriteString(`{"threads":[`)
	for i, row := range rows {
		if i > 0 {
			out.WriteByte(',')
		}
		out.Write(row)
	}
	fmt.Fprintf(out, `],"total":%d`, s.Total)
	if a.DescendantsOf != "" && len(s.Threads) > 0 {
		for i, t := range s.Threads {
			fmt.Fprintf(out, `%s%d`, map[bool]string{true: `,"depths":[`, false: `,`}[i == 0], t.Depth)
		}
		out.WriteByte(']')
	}
	out.WriteByte('}')
	return out.Bytes(), nil
}

func (p threadList) Changes(a pageapi.ThreadFilter) []plugin.Change {
	return []plugin.Change{plugin.Paced(often, p.listed(a))}
}

// listed is a change when a thread that is in a's list changes or leaves it, or one comes. So
// what one thread does costs nothing in the lists that do not have it.
func (p threadList) listed(a pageapi.ThreadFilter) plugin.Change {
	return func(ctx context.Context, changed func()) error {
		threads := bus.Subscribe[thread.Event](p.Bus, bus.DefaultBuffer)
		// What a name in the arguments stands for, which can change. No more is asked of them.
		var projects *bus.Subscription[project.Event]
		var workspaces *bus.Subscription[workspace.Event]
		var named <-chan project.Event
		var spaces <-chan workspace.Event
		if a.Project != "" {
			projects = bus.Subscribe[project.Event](p.Bus, bus.DefaultBuffer)
			named = projects.C()
		}
		if a.Workspace != "" {
			workspaces = bus.Subscribe[workspace.Event](p.Bus, bus.DefaultBuffer)
			spaces = workspaces.C()
		}
		in := p.members(ctx, a)
		go func() {
			defer threads.Close()
			if projects != nil {
				defer projects.Close()
			}
			if workspaces != nil {
				defer workspaces.Close()
			}
			for {
				ours := true
				select {
				case <-ctx.Done():
					return
				case e := <-threads.C():
					if threads.Missed() {
						in = p.members(ctx, a)
					} else {
						plugin.Guard(ctx, func() { ours = in.concerns(e) })
						if ours && in.again(e) {
							in = p.members(ctx, a)
						}
					}
				case <-named:
					in = p.members(ctx, a)
				case <-spaces:
					in = p.members(ctx, a)
				}
				if ours {
					changed()
				}
			}
		}()
		return nil
	}
}

// members are the threads that a list has, those over its limit too.
type members struct {
	threads *Threads
	options thread.ListOptions
	ids     map[string]bool
	tree    map[string]bool // with DescendantsOf: the threads of that tree, in the list or not
	unknown bool            // the list cannot be read, so anything may change it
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
	o := selected(a)
	o.Limit = 0
	m := members{threads: p.Threads}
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
		if m.options.Sidebar {
			is = is && t.InSidebar(func(id string) bool { _, ok := m.threads.Snapshot().Thread(id); return ok })
		}
		if is {
			m.ids[t.ID] = true
		} else {
			delete(m.ids, t.ID)
		}
		return was || is || m.unknown
	case thread.Removed:
		// Those that a removed thread made come into the sidebar.
		return m.ids[e.ID] || m.options.Sidebar || m.unknown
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
	for _, t := range list {
		out.Threads = append(out.Threads, ThreadSummary(t))
	}
	out.Total = int32(len(list))
	return out
}

func labels(list string) []string {
	var out []string
	for l := range strings.SplitSeq(list, ",") {
		if l = strings.TrimSpace(l); l != "" {
			out = append(out, l)
		}
	}
	return out
}
