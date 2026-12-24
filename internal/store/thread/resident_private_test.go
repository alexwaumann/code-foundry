package thread

import (
	"path/filepath"
	"strings"
	"testing"
)

// A thread that asks a resident and is woken because the resident's turn ended without an
// answer learns that, and not what the resident told the user instead.
func TestResidentWakeWithoutItsWords(t *testing.T) {
	t.Parallel()
	e := newEnv(t, func(o *Options) { o.WakeBatch = -1 })
	f := e.family()
	r, _, err := e.m.EnsureResident(e.ctx(), "ember", ResidentOptions{Cwd: filepath.Join(e.home, "residents", "ember"), DisplayName: "Ember"})
	if err != nil {
		t.Fatal(err)
	}
	e.send(f.other.ID, r.ID, "Which port?", ReplyWanted)
	items := e.waitItems(f.other.ID, "the wake", func(items []Item) bool { return len(wakes(items)) == 1 })
	w := wakes(items)[0]
	if !strings.Contains(w.Text, "It ended the turn that read your message without answering you") || strings.Contains(w.Text, "It said") ||
		strings.Contains(w.WakeJSON, "last_message") || strings.Contains(w.Text, "Mercury") || strings.Contains(w.WakeJSON, "Mercury") {
		t.Errorf("wake:\n%s\n%s", w.Text, w.WakeJSON)
	}
}
