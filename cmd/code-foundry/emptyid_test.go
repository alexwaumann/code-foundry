package main

import (
	"bytes"
	"context"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// testCLIRefusesEmptyIDs: an explicitly empty id never falls back to the thread the
// CLI runs in: `--thread "$CHILD"` with CHILD unset archived, removed or interrupted the
// caller itself. TestCLIAgainstDaemon runs it on its daemon (one daemon start per test
// binary is slow enough under load).
func testCLIRefusesEmptyIDs(t *testing.T, c *client.Client) {
	tests := []struct {
		name       string
		args       []string
		wantErr    error
		wantStderr string
	}{
		{"empty --thread", []string{"thread", "archive", "--thread", ""}, exits(2),
			"code-foundry thread.archive: --thread is empty; leave it out to mean the active one; in a thread, your own"},
		{"blank --thread", []string{"thread", "interrupt", "--thread", "  "}, exits(2), "--thread is empty"},
		{"an empty list", []string{"thread", "remove", "--thread=", "--yes"}, exits(2), "--thread is empty"},
		{"an empty positional id", []string{"thread", "read", ""}, exits(2), "--thread is empty"},
		{"a list of only commas", []string{"thread", "archive", "--thread", ",", "--yes"}, exits(2), "thread holds no thread ids"},
		{"--created-by= still opts out", []string{"thread", "new", "--created-by=", "--context-thread="}, exits(2), "a worktree, project, or workspace is required"},
		{"no --thread at all is not the caller's own thread", []string{"thread", "archive", "--yes"}, exits(2),
			"not archiving the thread this runs in (s-000000000001) without --thread"},
		{"thread send with no --thread is not to the caller itself", []string{"thread", "send", "--reply", "none", "hi"}, exits(2),
			"not sending to the thread this runs in (s-000000000001) without --thread"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			cl := &cli{
				stdout: &stdout, stderr: &stderr,
				connect: func(context.Context) (*client.Client, error) { return c, nil },
				getwd:   func() (string, error) { return "/work", nil },
				getenv:  func(k string) string { return map[string]string{paths.EnvThread: "s-000000000001"}[k] },
			}
			err := cl.dispatch(context.Background(), tt.args)
			if !ended(err, tt.wantErr) || !strings.Contains(stderr.String(), tt.wantStderr) {
				t.Fatalf("err = %v, stderr %q; want %v and %q", err, stderr.String(), tt.wantErr, tt.wantStderr)
			}
		})
	}
}
