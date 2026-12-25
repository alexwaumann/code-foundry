package scripts

import (
	"os/exec"
	"strings"
	"testing"
)

func TestCheckOldestDaemon(t *testing.T) {
	for _, tt := range []struct {
		oldest, becomes string
		changed         bool // the branch changes the number
		ok              bool
	}{
		{"v0.30.0-tip.450", "v0.30.0-tip.450", false, true},
		{"v0.30.0-tip.99", "v0.30.0-tip.450", false, true},
		{"v0.30.0-tip.451", "v0.30.0-tip.450", false, false},
		// The number starts again after a release, and a stable is newer than its own tips.
		{"v0.30.0-tip.450", "v0.30.0", false, true},
		{"v0.30.0-tip.450", "v0.31.0-tip.1", false, true},
		{"v0.30.0", "v0.30.0-tip.450", false, false},
		{"v1.0.0-tip.1", "v0.31.0-tip.9", false, false},
		{"", "v0.30.0-tip.450", false, false}, // the line in update.ts was not found
		// A branch that changes it needs its own daemon: the number is what it becomes, after a
		// rebase too.
		{"v0.30.0-tip.450", "v0.30.0-tip.450", true, true},
		{"v0.30.0-tip.449", "v0.30.0-tip.450", true, false},
		{"v0.30.0-tip.451", "v0.30.0-tip.450", true, false},
	} {
		args := []string{"check-oldest-daemon.sh", "--oldest", tt.oldest, "--becomes", tt.becomes}
		if tt.changed {
			args = append(args, "--changed")
		}
		out, err := exec.Command("/bin/bash", args...).CombinedOutput()
		if (err == nil) != tt.ok {
			t.Errorf("oldest %q in %s, changed %v: passed = %v, want %v\n%s", tt.oldest, tt.becomes, tt.changed, err == nil, tt.ok, out)
		}
		if (tt.oldest == "v0.30.0-tip.451" || tt.oldest == "v0.30.0-tip.449") && !strings.Contains(string(out), "Write v0.30.0-tip.450") {
			t.Errorf("the refusal does not say what to write:\n%s", out)
		}
	}
}
