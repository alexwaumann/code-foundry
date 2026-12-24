package threadtest

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// SetSearch makes Search answer res.
func (f *Fake) SetSearch(res thread.SearchResult) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.search = &res
}

// Search records "Search <query>" and the scope it asks for (" children", " subagents",
// " owned", or " only-children" and so on, " projects=<ids>", " limit=<n>", " per=<n>",
// " without=<ids>", each when set) and returns SetSearch's result (an empty one when unset)
// without the threads of q.Without, counted as the store counts; an empty query is
// ErrInvalidArgument, like the store.
func (f *Fake) Search(_ context.Context, q thread.SearchQuery) (thread.SearchResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	call := "Search " + q.Query
	for _, flag := range []struct {
		scope thread.SearchScope
		name  string
	}{{q.Children, "children"}, {q.Subagents, "subagents"}, {q.Owned, "owned"}} {
		switch flag.scope {
		case thread.SearchInclude:
			call += " " + flag.name
		case thread.SearchOnly:
			call += " only-" + flag.name
		}
	}
	if q.Owner != "" {
		call += " owner=" + q.Owner
	}
	if len(q.ProjectIDs) > 0 {
		call += " projects=" + strings.Join(q.ProjectIDs, ",")
	}
	if q.Limit > 0 {
		call += fmt.Sprintf(" limit=%d", q.Limit)
	}
	if q.PerThread > 0 {
		call += fmt.Sprintf(" per=%d", q.PerThread)
	}
	if len(q.Without) > 0 {
		call += " without=" + strings.Join(q.Without, ",")
	}
	f.calls = append(f.calls, call)
	if strings.TrimSpace(q.Query) == "" {
		return thread.SearchResult{}, fmt.Errorf("%w: a query is required", thread.ErrInvalidArgument)
	}
	if f.search == nil {
		return thread.SearchResult{Threads: []thread.ThreadNameMatch{}, Groups: []thread.SearchGroup{}}, nil
	}
	res := *f.search
	if len(q.Without) == 0 {
		return res, nil
	}
	res.Threads = slices.DeleteFunc(slices.Clone(res.Threads), func(n thread.ThreadNameMatch) bool {
		if !slices.Contains(q.Without, n.Thread.ID) {
			return false
		}
		res.TotalNames--
		return true
	})
	res.Groups = slices.DeleteFunc(slices.Clone(res.Groups), func(g thread.SearchGroup) bool {
		if !slices.Contains(q.Without, g.Thread.ID) {
			return false
		}
		res.TotalThreads--
		res.TotalHits -= g.TotalHits
		return true
	})
	return res, nil
}
