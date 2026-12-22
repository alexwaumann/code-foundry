package ember

import (
	"cmp"
	"maps"
	"slices"
	"time"
)

// Board is the part of the task board that is shown: the tasks with something open, and of those
// that are closed the ones of certain days. A task and its pieces are always shown together.
type Board struct {
	// Tasks are in the board's order.
	Tasks []Task
	// Total is how many tasks there are, also those left out.
	Total int
	// Today: the closed ones are today's, since no days were asked for.
	Today bool
	// done are the closed ones by id that the days asked for brought, not an open task they
	// are a piece of.
	done map[string]bool
}

// SelectBoard picks from tasks those that the board shows at now, in now's zone. f.From and f.To
// are the days that a closed task was closed on, today without either. At most f.Limit closed
// tasks are in it (0 for all), those closed last; the pieces of one do not count.
func SelectBoard(tasks []Task, f Search, now time.Time) Board {
	out := Board{Total: len(tasks), Today: f.From == "" && f.To == "", done: map[string]bool{}}
	if out.Today {
		f.From = now.Format(time.DateOnly)
	}
	root := func(t Task) string { return cmp.Or(t.ParentID, t.ID) }
	open, closed := map[string]bool{}, map[string]time.Time{}
	for _, t := range tasks {
		if t.State.Open() {
			open[root(t)] = true
			continue
		}
		at := closedAt(t)
		if day := at.In(now.Location()).Format(time.DateOnly); day < f.From || f.To != "" && day > f.To {
			continue
		}
		out.done[t.ID] = true
		if last, ok := closed[root(t)]; !ok || at.After(last) {
			closed[root(t)] = at
		}
	}
	// The tasks with nothing open, those closed last first.
	last := slices.Sorted(maps.Keys(closed))
	last = slices.DeleteFunc(last, func(id string) bool { return open[id] })
	slices.SortStableFunc(last, func(a, b string) int { return closed[b].Compare(closed[a]) })
	if f.Limit > 0 && len(last) > f.Limit {
		last = last[:f.Limit]
	}
	whole := map[string]bool{}
	for _, id := range last {
		whole[id] = true
	}
	for _, t := range tasks {
		if id := root(t); open[id] || whole[id] {
			out.Tasks = append(out.Tasks, t)
			out.done[t.ID] = out.done[t.ID] || whole[id]
		}
	}
	return out
}

// closedAt is when a closed task was closed.
func closedAt(t Task) time.Time {
	if t.State == StateDone {
		return t.DoneAt
	}
	return t.UpdatedAt // a cancelled one has no time of its own
}
