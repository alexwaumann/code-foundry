package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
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
	// whole process group after limit, not counting its wait for a check slot. It reports
	// whether it passed.
	check(ctx context.Context, dir string, env []string, log *os.File, limit time.Duration) (bool, error)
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

func (execRunner) check(ctx context.Context, dir string, env []string, log *os.File, limit time.Duration) (bool, error) {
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
	began := time.Now()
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
	for {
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
			said, err := os.ReadFile(log.Name())
			if err != nil {
				return false, errors.Join(err, kill("its log cannot be read"))
			}
			if left := timeLeft(string(said), time.Since(began), limit); left > 0 {
				timer.Reset(left)
				continue
			}
			return false, kill(fmt.Sprintf("it ran past the limit of %s", limit))
		case <-ctx.Done():
			_ = kill("the sweep was stopped")
			return false, ctx.Err()
		}
	}
}

// slotWait is how long a check says that it waited for its slot (cmd/checkslot).
var slotWait = regexp.MustCompile(`(?m)^make check: waited (\S+) for a slot$`)

// timeLeft is how much of limit a check has left that began ran ago and has said this much. Its
// wait for a slot does not count: how long that is depends on the checks before it, and says
// nothing about main.
func timeLeft(said string, ran, limit time.Duration) time.Duration {
	if strings.Contains(said, "; this check waits its turn\n") && !strings.Contains(said, "; this check runs on ") {
		return limit
	}
	if m := slotWait.FindStringSubmatch(said); m != nil {
		if waited, err := time.ParseDuration(m[1]); err == nil {
			ran -= waited
		}
	}
	return limit - ran
}
