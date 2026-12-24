package plugin

import (
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// pageWait is the longest that a value waits for others which the same change concerns. Most
// reads take a few milliseconds, and one that is paced starts within a tenth of a second; a
// git command in a large repository takes longer than that. Much more, and the page would seem
// slow to answer.
const pageWait = 250 * time.Millisecond

// pageFeed is one feed as a page shows it, with all of the watches there that select from it.
type pageFeed struct {
	page    *PageWatches
	feed    *resourceFeed
	watches int
	// shown: the page was given a value. What it has none of cannot be older than the rest.
	// Every change up to given is in what the page has of the feed (resourceFeed.has).
	shown bool
	given uint64
	// need is the last change that the feed is in a group for: the number that its value must
	// have reached.
	need  uint64
	group *pageGroup
	held  map[uint64]PageWatchValue // by watch, until the group lets it go
	// late: the page was told that its value for the group's change is still to come (later).
	late bool
}

// behind: the value that is there may be from before a change, or from the middle of it.
func (f *pageFeed) behind() bool { return f.feed.has < f.need }

// excused reports that nobody waits for the feed, though it is behind. What counts is the read
// that is to bring the change: how long an earlier one took says nothing of it, as a read that
// once waited for a cold disk or a busy git is quick the next time.
func (f *pageFeed) excused(g *pageGroup) bool {
	switch {
	case !f.shown:
		return true
	case f.feed.reading:
		return f.feed.waits || time.Since(f.feed.began) > pageWait
	}
	return f.feed.due.After(g.until)
}

// put gives the page a new value of one of the feed's watches, at once or when its group does.
func (f *pageFeed) put(v PageWatchValue) {
	if f.group == nil {
		f.shown = true
		f.page.tell(v)
		return
	}
	if f.held == nil {
		f.held = make(map[uint64]PageWatchValue)
	}
	f.held[v.ID] = v
}

// leave takes the feed out of its group and gives the page what was held.
func (f *pageFeed) leave() {
	delete(f.group.feeds, f)
	f.group = nil
	for _, v := range f.held {
		f.put(v)
	}
	f.held, f.given = nil, f.feed.has
	f.page.settled()
}

// later tells the page that the value of each of its watches of the feed is still to come for the
// change whose other values it gets now: the rest of its group goes without it. What the page does
// with half of a change can depend on that, as a thread that has left one list may be on its way
// to another, or gone. A value that comes before the page has been told so says it instead.
func (f *pageFeed) later() {
	if f.late {
		return
	}
	f.late = true
	for id, watch := range f.page.watches {
		if watch.of == f {
			f.page.later[id] = struct{}{}
		}
	}
	f.page.wake()
}

// pageGroup is feeds of one page that a change concerns, or several changes that have feeds
// in common or belong to one action (bus.Begin). The page gets nothing of a feed that is in a
// group before
//
//   - the feed itself was read after the change, and
//   - so was every other one that the page shows, or it is excused: it said that it waits for
//     the network, or is known to take longer than pageWait.
//
// After pageWait the group is over, and who is not ready follows when it is. A feed in no group
// waits for nobody. The pool's lock guards all of it.
//
// What a store shows before its event can still run ahead of the rest, if a page reads just then:
// settings and the user's themes by some microseconds, as their hooks run in between; a pull
// request's record, whose events go out when the lists have it too; files and Git's own files,
// which change on the disk before anybody hears of it.
type pageGroup struct {
	page    *PageWatches
	feeds   map[*pageFeed]struct{}
	until   time.Time
	timer   *time.Timer
	actions int        // how many are under way
	into    *pageGroup // the one that it became a part of
	over    bool
}

// group puts feeds into one group for change number n: in g if that is one, and together with
// everything that any of them is in a group with. Caller holds the pool lock.
func (w *PageWatches) group(n uint64, feeds []*pageFeed, g *pageGroup) *pageGroup {
	for _, f := range feeds {
		g = g.with(f.group)
	}
	if g == nil {
		g = &pageGroup{page: w, feeds: make(map[*pageFeed]struct{}, len(feeds)), until: time.Now().Add(pageWait)}
		g.timer = time.AfterFunc(pageWait, g.late)
	}
	for _, f := range feeds {
		f.group, f.need, f.late = g, max(f.need, n), false
		g.feeds[f] = struct{}{}
	}
	return g
}

// with makes one group of two, either of which may be none. It ends when the first of them
// would have, so that no value waits longer than pageWait.
func (g *pageGroup) with(o *pageGroup) *pageGroup {
	switch {
	case g == nil || g == o:
		return o
	case o == nil:
		return g
	case o.until.Before(g.until):
		g, o = o, g
	}
	for f := range o.feeds {
		f.group = g
		g.feeds[f] = struct{}{}
	}
	g.actions += o.actions
	o.into = g
	o.end()
	return g
}

// now is the group that g has become a part of, or g.
func (g *pageGroup) now() *pageGroup {
	for g != nil && g.into != nil {
		g = g.into
	}
	return g
}

// check gives the page what is ready, if nothing has to be waited for. It is called when that
// may have come true.
func (g *pageGroup) check() {
	if g.over || g.actions > 0 {
		return
	}
	for f := range g.feeds {
		if f.behind() && !f.excused(g) {
			return
		}
	}
	left := false
	for f := range g.feeds {
		if !f.behind() {
			f.leave()
			left = true
		}
	}
	if len(g.feeds) == 0 {
		g.end()
		return
	}
	if left {
		for f := range g.feeds {
			f.later()
		}
	}
}

// late is the end of pageWait.
func (g *pageGroup) late() {
	g.page.pool.mu.Lock()
	defer g.page.pool.mu.Unlock()
	if g.over {
		return
	}
	for f := range g.feeds {
		behind := f.behind()
		f.leave()
		if behind {
			f.later()
		}
	}
	g.end()
}

func (g *pageGroup) end() {
	g.over = true
	g.feeds = nil
	g.timer.Stop()
}

// outdate marks everything that the change c concerns, and has each page show it together. An
// action whose group on a page is over has kept that page waiting for long enough. Caller holds
// the pool lock.
func (p *resourcePool) outdate(c bus.Change, of []*follower, actions []map[*PageWatches]*pageGroup) {
	p.changes++
	h := &heard{number: p.changes, at: time.Now(), change: c, feeds: make(map[*resourceFeed]struct{}, len(of))}
	for _, f := range of {
		if f.feed.ctx.Err() == nil {
			h.feeds[f.feed] = struct{}{}
			f.feed.outdate(f.listening, h.at)
		}
	}
	p.youngest(h.at)
	p.recent = append(p.recent, h)
	pages := make(map[*PageWatches][]*pageFeed)
	for f := range h.feeds {
		for w, shown := range f.pages {
			pages[w] = append(pages[w], shown)
		}
	}
	for w, feeds := range pages {
		var g *pageGroup
		part := false
		for _, groups := range actions {
			if in := groups[w].now(); in == nil || !in.over {
				g, part = g.with(in), true
			}
		}
		if len(feeds) < 2 && !part {
			continue
		}
		g = w.group(h.number, feeds, g)
		for _, groups := range actions {
			if groups[w] == nil {
				groups[w] = g
				g.actions++
			}
		}
	}
}

// actionEnded is for the groups of an action whose changes have all been heard. What they
// concern has to be read once more if the last of them came after its read. Caller holds the
// pool lock.
func (p *resourcePool) actionEnded(groups map[*PageWatches]*pageGroup) {
	for _, g := range groups {
		if g = g.now(); g.over {
			continue
		}
		g.actions--
		for f := range g.feeds {
			f.need = max(f.need, f.feed.changed)
		}
		g.check()
	}
}

// joinRecent puts a feed that has just joined the page together with the others that one of the
// last changes concerns, if any of them does not show that change yet. Caller holds the pool
// lock.
func (f *pageFeed) joinRecent() {
	for _, h := range f.page.pool.youngest(time.Now()) {
		if _, ours := h.feeds[f.feed]; !ours {
			continue
		}
		feeds, behind := []*pageFeed(nil), false
		for o := range h.feeds {
			if shown := o.pages[f.page]; shown != nil {
				feeds = append(feeds, shown)
				behind = behind || o.has < h.number
			}
		}
		if len(feeds) > 1 && behind {
			f.page.group(h.number, feeds, nil)
		}
	}
}
