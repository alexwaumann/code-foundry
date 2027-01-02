package api

import (
	"context"
	"log/slog"
	"slices"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// UndoLister is the undo store as the events stream reads it: every live undo that by may use.
type UndoLister interface {
	List(ctx context.Context, by string) ([]undo.Undo, error)
}

var _ UndoLister = (*undo.Manager)(nil)

// undoSource is EventService's undo source: every undo the user may still take back, on
// connect and again per change. The window follows it on the stream it always has open rather
// than a watch of undo.list of its own, which stays for pages and the command line.
//
// The store's event names the undo that changed, not the list, so the list is read as the hub
// maps each event: it is then the list as it stands at that moment or later, never older, and
// events applied in order still end at the store's.
type undoSource struct {
	store UndoLister
	bus   *bus.Bus
	log   *slog.Logger
}

func (undoSource) kind() v1.EventSource { return v1.EventSource_EVENT_SOURCE_UNDO }

func (s undoSource) topics() []topic {
	return []topic{busTopic(s.bus, watchBuffer, func(undo.Changed) *v1.Event { return s.event(context.Background()) })}
}

func (s undoSource) snapshot(ctx context.Context) []*v1.Event {
	if ev := s.event(ctx); ev != nil {
		return []*v1.Event{ev}
	}
	return nil
}

// event is every live undo the user may use, the newest first; nil when the store cannot be
// read, so that a client keeps what it has rather than an empty list.
func (s undoSource) event(ctx context.Context) *v1.Event {
	list, err := s.store.List(ctx, undo.User)
	if err != nil {
		if s.log != nil {
			s.log.Warn("undo list not read for the events stream", "err", err)
		}
		return nil
	}
	out := &v1.UndoEvent{Undos: make([]*v1.Undo, 0, len(list))}
	for _, u := range list {
		out.Undos = append(out.Undos, UndoToProto(u))
	}
	return &v1.Event{Event: &v1.Event_Undo{Undo: out}}
}

// agentUndos is ev as the stream of an agent of thread has it: of the undos, its thread's own,
// which it may use, and none for an agent of no thread, as undo.list keeps them (pageop undo.go).
// The event is shared, so a changed one is a copy.
func (h *Events) agentUndos(ctx context.Context, thread string, ev *v1.Event) *v1.Event {
	if ev.GetUndo() == nil {
		return ev
	}
	own := map[string]bool{}
	if thread != "" && h.deps.Undos != nil {
		list, _ := h.deps.Undos.List(ctx, undo.ThreadPrincipal(thread))
		for _, u := range list {
			own[u.ID] = true
		}
	}
	out, _ := proto.Clone(ev).(*v1.Event)
	u := out.GetUndo()
	u.Undos = slices.DeleteFunc(u.Undos, func(x *v1.Undo) bool { return !own[x.GetId()] })
	return out
}

// UndoToProto converts an undo as undo.list has it (command.PublicUndo).
func UndoToProto(u undo.Undo) *v1.Undo {
	p := command.PublicUndo(u)
	out := &v1.Undo{Id: p.UndoID, Label: p.Label, Action: p.Action, Loses: p.Loses, Command: u.Command, Class: string(p.Class)}
	stands, why := command.PublicStanding(u)
	out.Stands, out.Why = string(stands), why
	if !p.ExpiresAt.IsZero() {
		out.ExpiresAt = timestamppb.New(p.ExpiresAt)
	}
	if !u.CreatedAt.IsZero() {
		out.CreatedAt = timestamppb.New(u.CreatedAt)
	}
	return out
}
