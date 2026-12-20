// Command checkslot runs a command in one of a few slots shared by every worktree on the
// machine: `make check` runs through it, so that at most -slots checks run at once and the
// rest wait their turn, first come first served (docs/notes/parallel-checks.md).
//
//	checkslot -lock <path> -slots <n> -- <command> [args...]
//
// A slot is the kernel's lock (flock) on a file: <path> for the first, <path>.2 and so on
// for the others, so a check that is killed frees its slot. A check made before the slots
// held <path> alone with lockf(1), which is the same lock: it counts as the first slot.
//
// The queue is a folder, <path>.queue, of tickets, each locked by the check that waits on
// it and named by the time it began to wait. The oldest ticket whose check is still alive
// takes the next free slot; a ticket whose lock is free belongs to a check that died, and
// whoever sees it removes it.
//
// It prints a line when it has to wait and another when the command starts, with how long
// it waited. The command's exit status is its own.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	os.Exit(run())
}

func run() int {
	lock := flag.String("lock", "", "the first slot's lock file; the others and the queue are named after it")
	slots := flag.Int("slots", 3, "how many commands may run at once")
	flag.Parse()
	args := flag.Args()
	if *lock == "" || *slots < 1 || len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: checkslot -lock <path> -slots <n> -- <command> [args...]")
		return 2
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	q := queue{lock: *lock, slots: *slots, poll: 500 * time.Millisecond}
	began := time.Now()
	held, err := q.acquire(ctx, func(w wait) {
		fmt.Fprintf(os.Stderr, "make check: %d of %d slots taken, %d waiting ahead of this one; this check waits its turn\n", w.running, *slots, w.ahead)
	})
	stop()
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return 130
		}
		fmt.Fprintln(os.Stderr, "checkslot:", err)
		return 1
	}
	defer held.Close()
	if waited := time.Since(began); waited >= time.Second {
		fmt.Fprintf(os.Stderr, "make check: waited %s for a slot\n", waited.Round(time.Second))
	}

	cmd := exec.Command(args[0], args[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	// A Ctrl-C reaches the command from the terminal itself; a signal sent to this process
	// alone is passed on, and the slot is held until the command has ended.
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	if err := cmd.Start(); err != nil {
		fmt.Fprintln(os.Stderr, "checkslot:", err)
		return 1
	}
	go func() {
		for s := range sigs {
			_ = cmd.Process.Signal(s)
		}
	}()
	err = cmd.Wait()
	signal.Stop(sigs)
	var exit *exec.ExitError
	switch {
	case err == nil:
		return 0
	case errors.As(err, &exit):
		if code := exit.ExitCode(); code >= 0 {
			return code
		}
		return 128 + int(exit.Sys().(syscall.WaitStatus).Signal())
	default:
		fmt.Fprintln(os.Stderr, "checkslot:", err)
		return 1
	}
}
