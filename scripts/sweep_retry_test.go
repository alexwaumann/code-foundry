package scripts

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// retryGh stands in for gh: it appends each call's arguments to $FAKE_DIR/calls and
// answers the reads from the environment (already filtered: the script's --jq is not run).
const retryGh = `#!/bin/bash
printf '%s\n' "$*" >>"$FAKE_DIR/calls"
case "$1 $2" in
"api "*/jobs\?*) printf '%s' "$FAKE_JOBS" ;;
"api "*/runs\?*) printf '%s' "$FAKE_NEWEST" ;;
esac
`

func TestSweepRetry(t *testing.T) {
	script, err := filepath.Abs("sweep-retry.sh")
	if err != nil {
		t.Fatal(err)
	}
	const rerun = "run rerun 99 --repo o/r --failed"
	tests := []struct {
		name    string
		jobs    string // "<steps> <name>" per red job
		newest  string
		attempt string
		rerun   bool
		wantOut string
	}{
		{name: "a job that never got a runner is re-run", jobs: "0 go-lint\n", newest: "99\n", attempt: "1", rerun: true, wantOut: "go-lint never got a runner: re-running them (attempt 2 of 3"},
		{name: "two such jobs are re-run together", jobs: "0 go-test\n0 go-lint\n", newest: "99\n", attempt: "2", rerun: true, wantOut: "go-test go-lint never got a runner"},
		{name: "no red job", jobs: "", newest: "99\n", attempt: "1", wantOut: "no red job"},
		{name: "a job that ran is a real failure", jobs: "7 go-test\n", newest: "99\n", attempt: "1", wantOut: "go-test ran and failed"},
		{name: "one real failure beside a job with no runner", jobs: "0 go-lint\n7 go-test\n", newest: "99\n", attempt: "1", wantOut: "go-test ran and failed"},
		{name: "the last attempt gives up", jobs: "0 go-lint\n", newest: "99\n", attempt: "3", wantOut: "giving up"},
		{name: "a newer sweep covers it", jobs: "0 go-lint\n", newest: "100\n", attempt: "1", wantOut: "sweep 100 is newer"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, "gh"), []byte(retryGh), 0o755); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command("/bin/bash", script)
			cmd.Env = []string{
				"PATH=" + dir + ":/usr/bin:/bin",
				"FAKE_DIR=" + dir, "FAKE_JOBS=" + tt.jobs, "FAKE_NEWEST=" + tt.newest,
				"GITHUB_REPOSITORY=o/r", "RUN_ID=99", "RUN_ATTEMPT=" + tt.attempt, "GH_TOKEN=token",
			}
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("sweep-retry.sh: %v\n%s", err, out)
			}
			if !strings.Contains(string(out), tt.wantOut) {
				t.Errorf("output lacks %q:\n%s", tt.wantOut, out)
			}
			calls, _ := os.ReadFile(filepath.Join(dir, "calls"))
			if got := strings.Contains(string(calls), rerun+"\n"); got != tt.rerun {
				t.Errorf("re-run = %v, want %v; calls:\n%s", got, tt.rerun, calls)
			}
		})
	}
}
