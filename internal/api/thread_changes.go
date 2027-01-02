package api

import (
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// ChangesToProto is a changes item's payload (thread changes.go).
func ChangesToProto(c *thread.ChangeLines) *v1.ChangesItem {
	out := &v1.ChangesItem{Entries: make([]*v1.Change, 0, len(c.Entries)), Dropped: int32(c.Dropped)}
	for _, e := range c.Entries {
		p := &v1.Change{UndoId: e.UndoID, Command: e.Command, Label: e.Label, Loses: e.Loses, Page: e.Page, Undone: e.Undone, Note: e.Note}
		if !e.MadeAt.IsZero() {
			p.MadeAt = timestamppb.New(e.MadeAt)
		}
		if !e.ExpiresAt.IsZero() {
			p.ExpiresAt = timestamppb.New(e.ExpiresAt)
		}
		out.Entries = append(out.Entries, p)
	}
	return out
}
