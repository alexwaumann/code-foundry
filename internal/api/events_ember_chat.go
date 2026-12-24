package api

import (
	"context"

	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
)

// chatKept is what Watch sends of an event to the caller of ctx: for a thread that is not
// Ember, Ember's record without the words of its chat (withheldThread), its pending
// requests without their summaries, and what it posted to the bell without its title and
// body, as thread.get, thread.pending and notification.list give them. The hub
// shares an event among the streams, so a changed one is a copy.
func (h *Events) chatKept(ctx context.Context) func(*v1.Event) *v1.Event {
	c := capability.CallerFromContext(ctx)
	if !c.Agent || h.deps.Thread == nil {
		return func(ev *v1.Event) *v1.Event { return ev }
	}
	return func(ev *v1.Event) *v1.Event {
		chat := emberChat(h.deps.Thread)
		if chat == "" || c.Thread == chat {
			return ev
		}
		return withheldEvent(ev, chat)
	}
}

// withheldEvent is ev with what it says of thread chat's conversation taken out.
func withheldEvent(ev *v1.Event, chat string) *v1.Event {
	switch e := ev.GetEvent().(type) {
	case *v1.Event_ThreadList:
		if t := e.ThreadList.GetUpdated(); t.GetId() == chat {
			w := proto.CloneOf(ev)
			w.GetThreadList().Event = &v1.ThreadListEvent_Updated{Updated: withheldThread(t)}
			return w
		}
		for i, t := range e.ThreadList.GetSnapshot().GetThreads() {
			if t.GetId() == chat {
				w := proto.CloneOf(ev)
				w.GetThreadList().GetSnapshot().Threads[i] = withheldThread(t)
				return w
			}
		}
	case *v1.Event_Thread:
		if p := e.Thread.GetPending(); p.GetThreadId() == chat {
			w := proto.CloneOf(ev)
			withheldPending(w.GetThread().GetPending())
			return w
		}
		for i, p := range e.Thread.GetPendingSnapshot().GetThreads() {
			if p.GetThreadId() == chat {
				w := proto.CloneOf(ev)
				withheldPending(w.GetThread().GetPendingSnapshot().GetThreads()[i])
				return w
			}
		}
	case *v1.Event_Notification:
		for i, n := range e.Notification.GetSnapshot().GetNotifications() {
			if saysOf(n, chat) {
				w := proto.CloneOf(ev)
				for _, n := range w.GetNotification().GetSnapshot().GetNotifications()[i:] {
					if saysOf(n, chat) {
						n.Title, n.Body = "", ""
					}
				}
				return w
			}
		}
	}
	return ev
}

// saysOf reports that the words of notification n are those of thread chat: one it posted
// itself, such as with notification.post --thread.
func saysOf(n *v1.Notification, chat string) bool {
	return n.GetThreadId() == chat && n.GetSource() == notification.SourceCommand
}

// withheldPending takes out of p what the requests ask: whose they are and which tool stays.
func withheldPending(p *v1.ThreadPending) {
	for _, r := range p.GetPending() {
		r.Summary = ""
	}
}
