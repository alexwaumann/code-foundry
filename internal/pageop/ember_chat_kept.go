package pageop

import (
	"bytes"
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Ember's chat is what the user and Ember say to each other, as its memory and requests are
// (emberPrivate): for Ember, the window and the user's own terminal. Another thread, a page or
// a plugin does not read it in thread.read or thread.agents, nor an attachment of it with
// file.read, and does not find it with thread.search, its sent prompts (role user) too
// (plugin.CallerGuard).
// Ember's name, status and numbers stay in thread.list, without the words: what it asks (its
// requests are not in the list's pending), what its tool works on, its report and its shells'
// commands (ThreadMessages.Withheld). What Ember sends a worker is in the worker's own
// conversation, which this leaves alone.

var (
	_ plugin.CallerGuard[pageapi.ThreadReadArgs, json.RawMessage]                         = threadRead{}
	_ plugin.CallerGuard[pageapi.ThreadSearchArgs, pageapi.ThreadSearchResult]            = threadSearch{}
	_ plugin.CallerGuard[pageapi.ThreadFilter, json.RawMessage]                           = threadList{}
	_ plugin.CallerGuard[pageapi.OnThread, pageapi.ThreadAgentList]                       = threadAgents{}
	_ plugin.CallerGuard[pageapi.ThreadSubscriptionsArgs, pageapi.ThreadSubscriptionList] = threadSubscriptions{}
	_ plugin.CallerGuard[pageapi.FileReadArgs, pageapi.FilePart]                          = fileRead{}
	_ plugin.CallerGuard[pageapi.RequestListArgs, pageapi.RequestListResult]              = requestList{}
	_ plugin.CallerGuard[pageapi.NotificationListArgs, pageapi.Notifications]             = notificationList{}
)

// Keep leaves the title and body out of what Ember posted to the bell (notification.post --thread), which are
// its words: that it asked stays.
func (n notificationList) Keep(by command.Asker, _ pageapi.NotificationListArgs) (func(pageapi.Notifications) pageapi.Notifications, error) {
	if !n.keptFromChat(by) {
		return nil, nil
	}
	return func(l pageapi.Notifications) pageapi.Notifications {
		chat := n.emberThread()
		l.Items = withheldNotes(l.Items, chat)
		if l.Closed != nil {
			closed := *l.Closed
			closed.Items = withheldNotes(closed.Items, chat)
			l.Closed = &closed
		}
		return l
	}, nil
}

// withheldNotes is l without the words of what thread chat posted itself.
func withheldNotes(l []pageapi.Notification, chat string) []pageapi.Notification {
	l = slices.Clone(l)
	for i, x := range l {
		if chat != "" && x.ThreadID == chat && x.Source == notification.SourceCommand {
			l[i].Title, l[i].Body = "", ""
		}
	}
	return l
}

// Keep gives Ember's row without its words (withheldRow), and leaves its requests out of pending.
func (p threadList) Keep(by command.Asker, _ pageapi.ThreadFilter) (func(json.RawMessage) json.RawMessage, error) {
	if !p.keptFromChat(by) {
		return nil, nil
	}
	return func(list json.RawMessage) json.RawMessage {
		chat := p.emberThread()
		if chat == "" || !bytes.Contains(list, []byte(`"id":"`+chat+`"`)) {
			return list
		}
		var l struct {
			Items   []json.RawMessage        `json:"items"`
			More    bool                     `json:"more"`
			Total   int                      `json:"total"`
			Depths  []int32                  `json:"depths"`
			Pending []pageapi.PendingRequest `json:"pending"`
		}
		if json.Unmarshal(list, &l) != nil {
			return list
		}
		for i, row := range l.Items {
			var t struct {
				ID string `json:"id"`
			}
			if json.Unmarshal(row, &t) == nil && t.ID == chat {
				l.Items[i] = p.withheldRow(chat)
			}
		}
		l.Pending = slices.DeleteFunc(l.Pending, func(r pageapi.PendingRequest) bool { return r.ThreadID == chat })
		out, err := json.Marshal(l)
		if err != nil {
			return list
		}
		return out
	}, nil
}

// withheldRow is Ember's row for who may not read its chat: its name, status and numbers.
func (d Deps) withheldRow(chat string) json.RawMessage {
	gone := json.RawMessage(`{"id":` + strconv.Quote(chat) + `,"projectIds":[],"checkouts":[],"linkedPullRequests":[],"labels":[]}`)
	t, ok := d.Threads.Snapshot().Thread(chat)
	if !ok || d.Threads.messages.Withheld == nil {
		return gone
	}
	raw, err := plugin.EncodeResult(ThreadSummary(d.Threads.messages.Withheld(d.Threads.messages.Thread(t))), "thread")
	if err != nil {
		return gone
	}
	return raw
}

func (p threadAgents) Keep(by command.Asker, a pageapi.OnThread) (func(pageapi.ThreadAgentList) pageapi.ThreadAgentList, error) {
	return nil, p.keepChat(by, string(a.Thread))
}

// Keep leaves out the notes of Ember's subscriptions, which are its words, and what a
// subscription to Ember says of its status beyond its kind.
func (p threadSubscriptions) Keep(by command.Asker, _ pageapi.ThreadSubscriptionsArgs) (func(pageapi.ThreadSubscriptionList) pageapi.ThreadSubscriptionList, error) {
	if !p.keptFromChat(by) {
		return nil, nil
	}
	return func(l pageapi.ThreadSubscriptionList) pageapi.ThreadSubscriptionList {
		chat := p.emberThread()
		if chat == "" {
			return l
		}
		l.Items = slices.Clone(l.Items)
		for i, s := range l.Items {
			if s.SubscriberID == chat {
				l.Items[i].Note = ""
			}
			if s.Target.ThreadID == chat {
				l.Items[i].TargetStatus, _, _ = strings.Cut(s.TargetStatus, ":")
			}
		}
		return l
	}, nil
}

// Keep refuses an attachment of Ember's chat: the thread service knows which they are. A file
// elsewhere of the same name, which attachments' random names make unlikely, is refused too.
func (p fileRead) Keep(by command.Asker, a pageapi.FileReadArgs) (func(pageapi.FilePart) pageapi.FilePart, error) {
	chat := p.emberThread()
	if chat == "" || !p.keptFromChat(by) {
		return nil, nil
	}
	res, err := p.Thread.ListItems(context.Background(), connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: chat}))
	if err != nil {
		return nil, nil // no chat to keep
	}
	base := filepath.Base(a.Path)
	for _, it := range res.Msg.GetSnapshot().GetItems() {
		if slices.ContainsFunc(it.GetUserMessage().GetAttachments(), func(f string) bool { return filepath.Base(f) == base }) {
			return nil, pageapi.Errorf(pageapi.Invalid, "attachment %s is in Ember's chat, which is for the user and Ember alone", base)
		}
	}
	return nil, nil
}

func (r requestList) Keep(by command.Asker, a pageapi.RequestListArgs) (func(pageapi.RequestListResult) pageapi.RequestListResult, error) {
	if err := r.keepChat(by, a.Thread); err != nil || !r.keptFromChat(by) {
		return nil, err
	}
	return func(l pageapi.RequestListResult) pageapi.RequestListResult {
		chat := r.emberThread()
		l.Items = slices.DeleteFunc(slices.Clone(l.Items), func(q pageapi.UserRequest) bool { return q.ThreadID == chat })
		return l
	}, nil
}

// Keep refuses Ember's chat in each form of the read: a page of it and one item whole.
func (p threadRead) Keep(by command.Asker, a pageapi.ThreadReadArgs) (func(json.RawMessage) json.RawMessage, error) {
	return nil, p.keepChat(by, string(a.Thread))
}

// Keep leaves Ember's chat out: its name, its hits and what the user sent it (role user).
func (p threadSearch) Keep(by command.Asker, _ pageapi.ThreadSearchArgs) (func(pageapi.ThreadSearchResult) pageapi.ThreadSearchResult, error) {
	if !p.keptFromChat(by) {
		return nil, nil
	}
	return func(r pageapi.ThreadSearchResult) pageapi.ThreadSearchResult {
		chat := p.emberThread()
		if chat == "" {
			return r
		}
		if r.Prompts != nil {
			sent := *r.Prompts
			sent.Items = slices.DeleteFunc(slices.Clone(sent.Items), func(s pageapi.SentPrompt) bool { return s.ThreadID == chat })
			r.Prompts = &sent
		}
		names := slices.Clone(r.Threads.Items)
		r.Threads.Items = slices.DeleteFunc(names, func(m pageapi.ThreadNameMatch) bool { return m.ThreadID == chat })
		r.Threads.Total -= int32(len(names) - len(r.Threads.Items))
		groups := r.Groups.Items
		r.Groups.Items = make([]pageapi.ThreadHits, 0, len(groups))
		for _, g := range groups {
			if g.ThreadID == chat {
				r.Groups.Total--
				r.Groups.HitCount -= g.Total
				continue
			}
			r.Groups.Items = append(r.Groups.Items, g)
		}
		return r
	}, nil
}

// keepChat refuses by the conversation of thread id if it is Ember's and by may not have it.
func (d Deps) keepChat(by command.Asker, id string) error {
	if id == "" || id != d.emberThread() || !d.keptFromChat(by) {
		return nil
	}
	return pageapi.Errorf(pageapi.Invalid, "thread %s is Ember's chat, which is for the user and Ember alone: send Ember a message instead", id)
}

// keptFromChat: by is neither the user nor Ember. A page and a plugin are Outside.
func (d Deps) keptFromChat(by command.Asker) bool {
	switch {
	case !by.Agent && !by.Outside:
		return false
	case by.Agent && by.Thread != "" && by.Thread == d.emberThread():
		return false
	}
	return true
}

// emberThread is Ember's resident thread, "" while there is none. It is the one thread of its
// name, also while Ember is off.
func (d Deps) emberThread() string {
	if d.Threads == nil {
		return ""
	}
	for _, t := range d.Threads.Snapshot().Threads {
		if t.Kind == thread.KindResident && t.ResidentName == ember.Name {
			return t.ID
		}
	}
	return ""
}
