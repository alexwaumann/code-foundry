// Command checkslot runs a command in one of a few slots shared by every worktree on the
// machine: `make check` runs through it, so that at most -slots checks run at once and the
// rest wait their turn, first come first served.
//
//	checkslot -lock <path> -slots <n> [-cores <n>] -- <command> [args...]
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
// The command is sized when it takes its slot: CHECK_CORES in its environment is the cores
// divided by the slots held at that moment, its own included (18, 9 and 6 on 18 cores), or
// -cores when that is given. A check alone has the whole machine; later ones get less.
//
// The command runs with a temp folder of its own as TMPDIR and GOTMPDIR, removed when it ends
// (tmp.go).
//
// It prints a line when it has to wait, and one when the command starts with how long it
// waited and its share. The command's exit status is its own.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"syscall"
	"time"
)

func main() {
	os.Exit(run())
}

func run() int {
	lock := flag.String("lock", "", "the first slot's lock file; the others and the queue are named after it")
	slots := flag.Int("slots", 1, "how many commands may run at once")
	cores := flag.Int("cores", 0, "CHECK_CORES for the command; 0: the cores divided by the slots held")
	flag.Parse()
	args := flag.Args()
	if *lock == "" || *slots < 1 || *cores < 0 || len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: checkslot -lock <path> -slots <n> [-cores <n>] -- <command> [args...]")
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
	running := q.running()
	n := share(runtime.NumCPU(), running, *cores)
	if waited := time.Since(began); waited >= time.Second {
		fmt.Fprintf(os.Stderr, "make check: waited %s for a slot\n", waited.Round(time.Second))
	}
	fmt.Fprintf(os.Stderr, "make check: %d of %d slots taken; this check runs on %d of %d cores\n", running, *slots, n, runtime.NumCPU())

	tmp := tmpDirs{root: tmpRoot()}
	dir, tmpLock, err := tmp.make(q.number(held))
	if err != nil {
		fmt.Fprintln(os.Stderr, "checkslot:", err)
		return 1
	}
	defer tmp.remove(dir, tmpLock)

	cmd := exec.Command(args[0], args[1:]...)
	cmd.Env = append(os.Environ(), fmt.Sprintf("CHECK_CORES=%d", n), "TMPDIR="+dir, "GOTMPDIR="+dir)
	cmd.ExtraFiles = []*os.File{tmpLock} // the command and what it starts hold the folder's lock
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

// share is a check's cores: set when it is given, otherwise the cores divided by the checks
// running, this one included, and at least one.
func share(cores, running, set int) int {
	if set > 0 {
		return set
	}
	return max(cores/max(running, 1), 1)
}
