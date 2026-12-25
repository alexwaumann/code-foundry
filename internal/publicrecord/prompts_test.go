package publicrecord_test

import (
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// Prompts are cut in a list of 200, and whole with full, composerText too, as many as fit in
// one answer: more says that there are others.
func TestPrompts(t *testing.T) {
	long := strings.Repeat("x", publicrecord.MaxToolText+1)
	prompts := []*v1.SentPrompt{{ItemId: "i-1", Text: long, ComposerText: long}, {ItemId: "i-2", Text: "short", ComposerText: "short"}}
	cut := publicrecord.Prompts(prompts, 2, false)
	if got := cut.Items[0]; !got.Truncated || got.ComposerText != "" || len(got.Text) > publicrecord.MaxToolText || cut.More {
		t.Errorf("cut: %+v, more %t", got, cut.More)
	}
	whole := publicrecord.Prompts(prompts, 2, true)
	if got := whole.Items[0]; got.Truncated || got.Text != long || got.ComposerText != long || len(whole.Items) != 2 || whole.More {
		t.Errorf("whole: %d items, more %t, first truncated %t", len(whole.Items), whole.More, got.Truncated)
	}
	huge := strings.Repeat("y", publicrecord.MaxFullPrompts)
	big := []*v1.SentPrompt{{ItemId: "i-1", Text: huge}, {ItemId: "i-2", Text: "next"}}
	if got := publicrecord.Prompts(big, 2, true); len(got.Items) != 1 || got.Items[0].Text != huge || !got.More {
		t.Errorf("over what an answer holds: %d items, more %t; want the first whole and more", len(got.Items), got.More)
	}
}
