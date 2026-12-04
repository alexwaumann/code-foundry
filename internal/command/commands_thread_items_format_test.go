package command_test

import (
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// A user message another thread sent is labelled with that thread, not "you"; the
// user's own, a self-send and a wake keep their labels.
func TestFormatThreadItemsSender(t *testing.T) {
	msg := func(u *v1.UserMessageItem) *v1.ThreadItem {
		return &v1.ThreadItem{Ordinal: 1, Payload: &v1.ThreadItem_UserMessage{UserMessage: u}}
	}
	tests := []struct {
		name string
		item *v1.ThreadItem
		want string
	}{
		{"the user's", msg(&v1.UserMessageItem{Text: "hi"}), "#1 you: hi"},
		{"another thread's", msg(&v1.UserMessageItem{Text: "hi", SentByThreadId: "s-a"}), "#1 thread s-a: hi"},
		{"another thread's, queued", msg(&v1.UserMessageItem{Text: "hi", SentByThreadId: "s-a", Queued: true}), "#1 thread s-a: hi (queued)"},
		{"sent by the thread itself", msg(&v1.UserMessageItem{Text: "/compact", SentByThreadId: "s-b"}), "#1 you: /compact"},
		{"a wake", msg(&v1.UserMessageItem{Text: "x", SentByThreadId: "s-a", Origin: v1.MessageOrigin_MESSAGE_ORIGIN_WAKE, WakeTitle: "Thread s-a is idle."}),
			"#1 wake: Thread s-a is idle."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := command.FormatThreadItems(&v1.ThreadItemsSnapshot{ThreadId: "s-b", Items: []*v1.ThreadItem{tt.item}}, false)
			if got != tt.want {
				t.Errorf("FormatThreadItems = %q, want %q", got, tt.want)
			}
		})
	}
}
