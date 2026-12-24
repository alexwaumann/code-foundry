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
	// More: closed tasks past the limit are left out, Next the last one that is in, which a
	// TaskQuery's After goes on from.
	More bool
	Next string
	// done are the closed ones by id that the days asked for brought, not an open task they
	// are a piece of.
	done map[string]bool
}

// SelectBoard picks from tasks those that the board shows at now, in now's zone. f.From and f.To
// are the days that a closed task was closed on, today without either. At most f.Limit closed
// tasks are in it (0 for all), those closed last; the pieces of one do not count.
func SelectBoard(tasks []Task, f Search, now time.Time) Board {
	return SelectTasks(tasks, TaskQuery{From: f.From, To: f.To, Limit: f.Limit}, now)
}

// TaskQuery chooses among the closed tasks of the board (ember.task.list): the open ones are
// always there.
type TaskQuery struct {
	// All: those closed on any day. Otherwise From and To are the first and the last day, as
	// YYYY-MM-DD in now's zone, and today without either.
	All      bool
	From, To string
	// After is a closed task that a page ended with (Board.Next): those closed before it follow.
	After string
	// Limit is at most how many closed tasks, those closed last; 0 for all. The pieces of one do
	// not count.
	Limit int
}

// SelectTasks is SelectBoard for q.
func SelectTasks(tasks []Task, q TaskQuery, now time.Time) Board {
	f := Search{From: q.From, To: q.To, Limit: q.Limit}
	out := Board{Total: len(tasks), Today: !q.All && f.From == "" && f.To == "", done: map[string]bool{}}
	switch {
	case q.All:
		f.From, f.To = "", ""
	case out.Today:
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
	if q.After != "" {
		if i := slices.Index(last, q.After); i >= 0 {
			last = last[i+1:]
		}
	}
	if f.Limit > 0 && len(last) > f.Limit {
		last = last[:f.Limit]
		out.More, out.Next = true, last[len(last)-1]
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
