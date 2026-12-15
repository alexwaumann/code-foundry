package thread

import (
	"strings"
	"testing"
)

// Only a thread the user started may write the app memory (memory.add refuses a created
// one), so only its prompt sends a standing preference there; a created thread's puts
// it in the last message its creator gets (child-thread-memory-prompt.md).
func TestUserThreadPrompt(t *testing.T) {
	t.Parallel()
	const add = "code-foundry memory add"
	for _, p := range []string{ThreadPrompt, ReplyPrompt, CreatedThreadPrompt} {
		if strings.Contains(p, add) {
			t.Errorf("a prompt a created thread gets names %q: %q", add, p)
		}
	}
	if want := "How you act everywhere (always, never, keep answers short): code-foundry memory add <their words> at once, without asking."; UserThreadPrompt != want {
		t.Errorf("UserThreadPrompt = %q", UserThreadPrompt)
	}
	if !strings.Contains(CreatedThreadPrompt, "A standing preference you hear goes in that message too.") {
		t.Errorf("CreatedThreadPrompt does not say where a preference goes: %q", CreatedThreadPrompt)
	}
	if strings.ContainsAny(UserThreadPrompt, "\n$`") {
		t.Errorf("UserThreadPrompt is one static line: %q", UserThreadPrompt)
	}
	mem := []string{"Always open PRs as drafts"}
	for _, tt := range []struct {
		name    string
		s       Thread
		wantAdd bool
	}{
		{"a user's thread", Thread{}, true},
		{"a created thread", Thread{CreatedBy: "s-1"}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := systemPrompt(tt.s, "", mem)
			if strings.Contains(got, add) != tt.wantAdd {
				t.Errorf("names %q: %v, want %v: %q", add, !tt.wantAdd, tt.wantAdd, got)
			}
			if strings.Contains(got, UserThreadPrompt) != tt.wantAdd || strings.Contains(got, CreatedThreadPrompt) == tt.wantAdd {
				t.Errorf("prompt = %q", got)
			}
			// The shared part is the same bytes for both: only the thread's own part varies.
			if !strings.HasPrefix(got, ThreadPrompt+"\n\n"+MemoryHeading) {
				t.Errorf("prompt does not start with ThreadPrompt and the memory: %q", got)
			}
		})
	}
	// The memory's heading names the commands, but sends no new entry there itself: a
	// created thread reads it too.
	if strings.Contains(MemoryHeading, "goes here") {
		t.Errorf("MemoryHeading sends a new preference to the memory: %q", MemoryHeading)
	}
}

// A resident reads existing shared preferences but decides where to save its own.
func TestResidentMemoryPrompt(t *testing.T) {
	t.Parallel()
	s := Thread{Kind: KindResident, ResidentName: "ember", SystemPromptAppend: "Private resident rules"}
	got := systemPrompt(s, "", []string{"Prefer small changes"})
	for _, fragment := range []string{UserThreadPrompt, CreatedThreadPrompt, ReplyPrompt, "memory add", "your memory files", "memory show"} {
		if strings.Contains(got, fragment) {
			t.Errorf("resident got %q", fragment)
		}
	}
	if !strings.Contains(got, "- Prefer small changes") || !strings.HasSuffix(got, s.SystemPromptAppend) {
		t.Errorf("resident prompt = %q", got)
	}
}
