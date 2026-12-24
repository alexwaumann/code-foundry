package main

import (
	"errors"
	"net"
	"os"
	"syscall"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/client"
	"github.com/alexwaumann/code-foundry/internal/paths"
)

// home.Runs says none only when it is certain: no daemon answers and its lock is free. A daemon
// that holds the lock and does not answer (stopped, or busy past the probe) is an error with its
// pid, and so, in a thread, is an endpoint that does not answer.
func TestHomeRuns(t *testing.T) {
	dir := t.TempDir()
	t.Setenv(paths.EnvHome, dir)
	p := paths.New(dir)
	socket := func(string) string { return "" }

	if pid, err := (home{getenv: socket}).Runs(t.Context()); pid != 0 || err != nil {
		t.Fatalf("none: pid %d, err %v", pid, err)
	}

	if err := os.WriteFile(p.Lock(), []byte("4242\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(p.Lock(), os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	var hung *client.HungError
	if pid, err := (home{getenv: socket}).Runs(t.Context()); pid != 0 || !errors.As(err, &hung) || hung.PID != 4242 {
		t.Fatalf("a held lock: pid %d, err %v", pid, err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_UN); err != nil {
		t.Fatal(err)
	}

	// A port that nothing listens on: the thread's daemon does not answer.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	thread := func(k string) string {
		return map[string]string{client.EnvEndpoint: "http://" + addr, client.EnvToken: "tok"}[k]
	}
	if pid, err := (home{getenv: thread}).Runs(t.Context()); pid != 0 || err == nil {
		t.Fatalf("a thread's endpoint that does not answer: pid %d, err %v, want an error", pid, err)
	}
}
