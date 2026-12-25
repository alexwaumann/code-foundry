package scripts

import (
	"os/exec"
	"strings"
	"testing"
)

func TestCheckOldestDaemon(t *testing.T) {
	for _, tt := range []struct {
		oldest, becomes string
		ok              bool
	}{
		{"v0.30.0-tip.450", "v0.30.0-tip.450", true},
		{"v0.30.0-tip.99", "v0.30.0-tip.450", true},
		{"v0.30.0-tip.451", "v0.30.0-tip.450", false},
		// The number starts again after a release, and a stable is newer than its own tips.
		{"v0.30.0-tip.450", "v0.30.0", true},
		{"v0.30.0-tip.450", "v0.31.0-tip.1", true},
		{"v0.30.0", "v0.30.0-tip.450", false},
		{"v1.0.0-tip.1", "v0.31.0-tip.9", false},
		{"", "v0.30.0-tip.450", false}, // the line in update.ts was not found
	} {
		out, err := exec.Command("/bin/bash", "check-oldest-daemon.sh", "--oldest", tt.oldest, "--becomes", tt.becomes).CombinedOutput()
		if (err == nil) != tt.ok {
			t.Errorf("oldest %q in %s: passed = %v, want %v\n%s", tt.oldest, tt.becomes, err == nil, tt.ok, out)
		}
		if tt.oldest == "v0.30.0-tip.451" && !strings.Contains(string(out), "Write v0.30.0-tip.450") {
			t.Errorf("the refusal does not say what to write:\n%s", out)
		}
	}
}
