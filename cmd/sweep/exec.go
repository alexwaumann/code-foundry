package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

// runner runs the tools the sweep drives (git, gh, t3, make); tests fake it.
type runner interface {
	// out runs name in dir with stdin and returns its trimmed standard output; an error
	// carries the standard error.
	out(ctx context.Context, dir, stdin string, name string, args ...string) (string, error)
	// check runs `make check` in dir with env added, its output into log, stopped with its
	// whole process group after limit. It reports whether it passed.
	check(ctx context.Context, dir string, env []string, log io.Writer, limit time.Duration) (bool, error)
}

type execRunner struct{}

// ghEnv keeps gh quiet and machine-readable.
var ghEnv = []string{"GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1", "GH_SPINNER_DISABLED=1", "NO_COLOR=1", "GH_PAGER="}

func (execRunner) out(ctx context.Context, dir, stdin, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), ghEnv...)
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := cmd.Run(); err != nil {
		return strings.TrimSpace(out.String()), fmt.Errorf("%s %s: %w: %s", name, strings.Join(args, " "), err, strings.TrimSpace(errb.String()))
	}
	return strings.TrimSpace(out.String()), nil
}

func (execRunner) check(ctx context.Context, dir string, env []string, log io.Writer, limit time.Duration) (bool, error) {
	cmd := exec.Command("make", "check")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdout, cmd.Stderr = log, log
	// Its own process group, so that a time limit or a signal stops every process the
	// check started, not only make.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		return false, err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	timer := time.NewTimer(limit)
	defer timer.Stop()
	kill := func(why string) error {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		select {
		case <-done:
		case <-time.After(30 * time.Second):
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			<-done
		}
		fmt.Fprintf(log, "\nsweep: %s; the check was stopped\n", why)
		return nil
	}
	select {
	case err := <-done:
		if err != nil {
			if _, ok := err.(*exec.ExitError); ok {
				return false, nil
			}
			return false, err
		}
		return true, nil
	case <-timer.C:
		return false, kill(fmt.Sprintf("it ran past the limit of %s", limit))
	case <-ctx.Done():
		_ = kill("the sweep was stopped")
		return false, ctx.Err()
	}
}
