package daemon

import (
	"context"
	"log/slog"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/presence"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// The user looking refreshes what they look at (project look.go): a thread's worktree when
// they see the thread, which is opening it while a window is key, or a window becoming key
// with it open (the thread store's seen hook), and, when a window becomes key, the checkouts
// that pages show. Presence is the daemon's, not a window's: going from one window of the app
// to another is no look, and coming back looks at what every window shows, as nothing tells
// which window a thread's view is in.

// projectLooks is the part of the project store a look drives. *project.Git implements it.
type projectLooks interface {
	Look(path string)
	LookShown()
}

// startProjectLook looks at a thread's worktree when the user sees the thread, and at what
// pages show when presence becomes attended. The returned func stops it.
func startProjectLook(ctx context.Context, log *slog.Logger, threads seenHooks, snap func() *thread.Snapshot, pres *presence.Tracker, projects projectLooks) func() {
	ctx, cancel := context.WithCancel(ctx)
	seen := make(chan string, 256)
	unhook := threads.AddSeenHook(func(id string) {
		// Called with the thread store's lock held: hand the id on, never wait.
		select {
		case seen <- id:
		default:
			log.Debug("a thread's look dropped: too many at once", "thread", id)
		}
	})
	rose := make(chan struct{}, 1)
	unsubscribe := func() {}
	if pres != nil {
		unsubscribe = pres.Subscribe(func(from, to presence.State) {
			if to.Attended && !from.Attended {
				select {
				case rose <- struct{}{}:
				default:
				}
			}
		})
	}
	var wg sync.WaitGroup
	wg.Go(func() {
		for {
			select {
			case <-ctx.Done():
				return
			case id := <-seen:
				if s := snap(); s != nil {
					if th, ok := s.Thread(id); ok && th.WorktreePath != "" {
						projects.Look(th.WorktreePath)
					}
				}
			case <-rose:
				projects.LookShown()
			}
		}
	})
	return func() {
		unhook()
		unsubscribe()
		cancel()
		wg.Wait()
	}
}
