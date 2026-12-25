package api

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Ember's chat is what the user and Ember say to each other. A command that another thread, a
// page or a plugin runs gets none of it here: thread read and thread fork refuse it, as does an
// attachment of it; thread search leaves it out (thread.SearchQuery.Without), the prompts it
// lists too. thread.list and thread.wait give Ember's record without
// the words (withheldThread), and thread.wait the answer that is meant for the thread that
// waits instead of Ember's last message (saidTo). The event stream does the same for a thread
// (events_ember_chat.go), and a wake about Ember too (the thread store's resident_private.go).
// Their reads do the same (internal/pageop ember_chat_kept.go). The window's own calls are no
// command's, and threads cannot make them (capability.AllowThread). What Ember sends a worker
// is in the worker's conversation, and sending Ember a message works as before.

// keptFromChat is Ember's thread, and whether the command of ctx is run by neither the user nor
// Ember.
func (h *Thread) keptFromChat(ctx context.Context) (chat string, kept bool) {
	by := askerOf(ctx)
	if !by.Agent && !by.Outside {
		return "", false
	}
	if chat = emberChat(h.store); chat == "" {
		return "", false
	}
	return chat, !by.Agent || by.Thread != chat
}

// askerOf is who makes the call of ctx: the command's asker, else the caller its token names (a
// thread's own calls of the few RPCs threads may make).
func askerOf(ctx context.Context) command.Asker {
	by, ok := command.AskerFrom(ctx)
	if !ok {
		c := capability.CallerFromContext(ctx)
		by = command.Asker{Agent: c.Agent, Thread: c.Thread}
	}
	return by
}

// emberChat is the id of Ember's thread, "" while there is none.
func emberChat(store thread.Store) string {
	snap := store.Snapshot()
	if snap == nil {
		return ""
	}
	i := slices.IndexFunc(snap.Threads, func(t thread.Thread) bool {
		return t.Kind == thread.KindResident && t.ResidentName == ember.Name
	})
	if i < 0 {
		return ""
	}
	return snap.Threads[i].ID
}

// keepChat refuses the command of ctx the conversation of thread id if it is Ember's.
func (h *Thread) keepChat(ctx context.Context, id string) error {
	if chat, kept := h.keptFromChat(ctx); kept && id == chat {
		return connect.NewError(connect.CodePermissionDenied, fmt.Errorf("thread %s is Ember's chat, which is for the user and Ember alone: send Ember a message instead", id))
	}
	return nil
}

// chatRecord is p, a thread's record for the command of ctx: Ember's without what its
// conversation says (withheldThread), when the command may not have it.
func (h *Thread) chatRecord(ctx context.Context, p *v1.Thread) *v1.Thread {
	if chat, kept := h.keptFromChat(ctx); kept && p.GetId() == chat {
		return withheldThread(p)
	}
	return p
}

// recordFor is t's record for the command of ctx (chatRecord).
func (h *Thread) recordFor(ctx context.Context, t thread.Thread) *v1.Thread {
	return h.chatRecord(ctx, threadToProto(t))
}

// withheldThread is a copy of Ember's record p with its name, status and numbers, and
// without the words of the conversation: what it asks the user (its status reason keeps only
// "question" or "permission"), what its running tool works on (the tool's name stays), its
// report, its subagents' descriptions and its shells' commands. The event stream sends this
// to a thread, as thread.list does.
func withheldThread(p *v1.Thread) *v1.Thread {
	w := proto.CloneOf(p)
	w.StatusReason, _, _ = strings.Cut(w.StatusReason, ":")
	w.BusyTool, _, _ = strings.Cut(w.BusyTool, " ")
	w.ReportStatus, w.ReportSummary, w.ReportData, w.ReportAt, w.ReportStale = v1.ThreadReportStatus_THREAD_REPORT_STATUS_UNSPECIFIED, "", "", nil, false
	w.Pending = nil
	for _, r := range w.AgentRuns {
		r.Description = ""
	}
	for _, s := range w.BackgroundShells {
		s.Description, s.Command = "", ""
	}
	return w
}

// saidTo is what thread.wait on t gives thread by as t's last message: Ember's reply that is
// meant for by, when the command of ctx may not read Ember's chat; else t's last message
// (lastSaid).
func (h *Thread) saidTo(ctx context.Context, t thread.Thread, by string) string {
	if chat, kept := h.keptFromChat(ctx); kept && t.ID == chat {
		return h.replyFrom(ctx, chat, by)
	}
	return h.lastSaid(ctx, t)
}

// replyFrom is the answer that thread to gave by to by's latest message to it: the message
// that came into by's own timeline (SentMessage.ReplyItemID). "" while none came, for a
// message that wanted none, and for a caller that is no thread.
func (h *Thread) replyFrom(ctx context.Context, to, by string) string {
	if by == "" {
		return ""
	}
	items, err := h.store.Items(ctx, by)
	if err != nil {
		return ""
	}
	for i := len(items.Items) - 1; i >= 0; i-- {
		s := items.Items[i].Sent
		if s == nil || s.ToThreadID != to {
			continue
		}
		if s.ReplyItemID == "" {
			return ""
		}
		for _, it := range items.Items[i+1:] {
			if it.ID == s.ReplyItemID {
				return it.Text
			}
		}
		return ""
	}
	return ""
}

// keepChatAttachment refuses the command of ctx an attachment that Ember's chat has. A
// thread's own tools can still list the folder; the app's reads do not hand it over.
func (h *Thread) keepChatAttachment(ctx context.Context, path string) error {
	chat, kept := h.keptFromChat(ctx)
	if !kept {
		return nil
	}
	items, err := h.store.Items(ctx, chat)
	if err != nil {
		return nil // no chat to keep
	}
	base := filepath.Base(path)
	for _, it := range items.Items {
		if slices.ContainsFunc(it.Attachments, func(a string) bool { return filepath.Base(a) == base }) {
			return connect.NewError(connect.CodePermissionDenied, fmt.Errorf("attachment %s is in Ember's chat, which is for the user and Ember alone", base))
		}
	}
	return nil
}
