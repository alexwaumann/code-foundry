package procscan

import (
	"context"
	"slices"
	"syscall"
	"time"
)

// Stopping what a daemon that died left running (docs/notes/r2-orphans.md). A wrong kill is
// worse than an orphan, so a process is only ever reached from a Root, which names one process
// by its pid and the kernel's start time, to the microsecond, and which must be an orphan.

// Reach is how far from a Root to stop: what the daemon's own clean stop of such a process ends.
type Reach string

const (
	// ReachGroup is the root's process group.
	ReachGroup Reach = "group"
	// ReachTree is the root's group and every descendant with its group (treeGroups): Claude,
	// which ends the commands it started, each in a group of its own, when it is told to stop.
	ReachTree Reach = "tree"
	// ReachTerminal is a shell's group and the job in the foreground of its terminal.
	ReachTerminal Reach = "terminal"
)

// Root is a process a daemon started, which leads its process group.
type Root struct {
	PID   int
	Start time.Time
	Reach Reach
}

// is reports whether p is the process r names, left behind by its parent.
func (r Root) is(p Proc) bool {
	return p.PID == r.PID && p.Start.Equal(r.Start) && p.PGID == p.PID && p.PPID == 1 && !p.Zombie
}

// orphanPoll is how often StopOrphans looks whether they are gone: one sysctl.
const orphanPoll = 20 * time.Millisecond

// StopOrphans sends SIGTERM to what is left of roots, SIGKILL after grace to what still runs,
// and returns once all of it is gone, or killWait after the SIGKILL. A root that is not
// running, is another process by now or still has its parent is passed over. stopped is what
// ran at the SIGTERM, left what still runs at the end.
func StopOrphans(ctx context.Context, roots []Root, grace, killWait time.Duration) (stopped, left []Proc, err error) {
	procs, err := List()
	if err != nil {
		return nil, nil, err
	}
	self := syscall.Getpgrp()
	var orphans []*orphan
	for _, r := range roots {
		if o := findOrphan(procs, r, self); o != nil {
			orphans = append(orphans, o)
		}
	}
	look := func() []Proc {
		var live []Proc
		for _, o := range orphans {
			live = append(live, o.follow(procs, self)...)
		}
		return live
	}
	signal := func(sig syscall.Signal) {
		for _, o := range orphans {
			for _, g := range o.groups {
				_ = syscall.Kill(-g, sig)
			}
		}
	}
	if stopped = look(); len(stopped) == 0 {
		return nil, nil, nil
	}
	signal(syscall.SIGTERM)
	start := time.Now()
	tick := time.NewTicker(orphanPoll)
	defer tick.Stop()
	for left = stopped; ; {
		select {
		case <-tick.C:
		case <-ctx.Done():
			return stopped, left, ctx.Err()
		}
		if procs, err = List(); err != nil {
			return stopped, left, err
		}
		if left = look(); len(left) == 0 {
			return stopped, nil, nil
		}
		switch waited := time.Since(start); {
		case waited >= grace+killWait:
			return stopped, left, nil
		case waited >= grace:
			signal(syscall.SIGKILL) // each time: one may have forked meanwhile
		}
	}
}

// orphan is what is stopped for one root.
type orphan struct {
	tree   bool
	groups []int
	// members are the processes seen in groups. A group's id is only its own while a process
	// that was in it lives, so follow drops a group without one.
	members map[procID]bool
}

type procID struct {
	pid   int
	start int64
}

func idOf(p Proc) procID { return procID{p.PID, p.Start.UnixMicro()} }

// findOrphan returns what to stop for r, nil when r's process is not there (Root.is).
func findOrphan(procs []Proc, r Root, self int) *orphan {
	i := slices.IndexFunc(procs, r.is)
	if i < 0 || r.PID <= 1 || r.PID == self {
		return nil
	}
	o := &orphan{tree: r.Reach == ReachTree, groups: []int{r.PID}, members: map[procID]bool{}}
	tree := treeGroups(procs, o.groups, self)[r.PID]
	switch fg := procs[i].Foreground; {
	case o.tree:
		o.groups = tree
	case r.Reach == ReachTerminal && fg != r.PID && slices.Contains(tree, fg):
		// Only a job the shell itself started: the number alone could be another's by now.
		o.groups = append(o.groups, fg)
	}
	for _, p := range procs {
		if slices.Contains(o.groups, p.PGID) {
			o.members[idOf(p)] = true
		}
	}
	return o
}

// follow returns what of o still runs in procs, and keeps o.groups to the groups it runs in:
// with what the members started since.
func (o *orphan) follow(procs []Proc, self int) []Proc {
	var groups []int
	for _, p := range procs {
		if !o.members[idOf(p)] || p.Zombie || p.PGID <= 1 || p.PGID == self || slices.Contains(groups, p.PGID) {
			continue
		}
		if o.tree || slices.Contains(o.groups, p.PGID) {
			groups = append(groups, p.PGID)
		}
	}
	if o.tree {
		for _, gs := range treeGroups(procs, groups, self) {
			groups = append(groups, gs...)
		}
		slices.Sort(groups)
		groups = slices.Compact(groups)
	}
	o.groups = groups
	var live []Proc
	for _, p := range procs {
		if !p.Zombie && slices.Contains(groups, p.PGID) {
			o.members[idOf(p)] = true
			live = append(live, p)
		}
	}
	return live
}
