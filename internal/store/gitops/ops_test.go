package gitops

import (
	"context"
	"path/filepath"
	"sync"

	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

// fakeRunner answers selected git subcommands with canned results and runs every other git
// command for real.
type fakeRunner struct {
	reply map[string]operation.Result
	block map[string]chan struct{}

	mu    sync.Mutex
	calls []operation.Cmd
}

// runnerKey is the git subcommand ("fetch"), or the binary's base name.
func runnerKey(c operation.Cmd) string {
	if base := filepath.Base(c.Name); base != "git" || len(c.Args) == 0 {
		return base
	}
	return c.Args[0]
}

func (f *fakeRunner) Run(ctx context.Context, c operation.Cmd) operation.Result {
	k := runnerKey(c)
	f.mu.Lock()
	f.calls = append(f.calls, c)
	ch := f.block[k]
	res, canned := f.reply[k]
	f.mu.Unlock()
	if ch != nil {
		select {
		case <-ch:
		case <-ctx.Done():
			return operation.Result{ExitCode: -1, Err: ctx.Err()}
		}
	}
	if canned {
		if res.Err != nil && res.ExitCode == 0 {
			res.ExitCode = 1
		}
		return res
	}
	if filepath.Base(c.Name) == "git" {
		return operation.ExecRunner{}.Run(ctx, c)
	}
	return operation.Result{}
}

func (f *fakeRunner) called(key string) []operation.Cmd {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []operation.Cmd
	for _, c := range f.calls {
		if runnerKey(c) == key {
			out = append(out, c)
		}
	}
	return out
}
