package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A single test credential. Hooks run after a successful Keychain change,
// before the host has a chance to update its index.
type ownerKeychain struct {
	value                 string
	afterSet, afterDelete func()
}

func (s *ownerKeychain) Get(context.Context, string, string) (string, bool, error) {
	return s.value, s.value != "", nil
}

func (s *ownerKeychain) Set(_ context.Context, _, _, value string) error {
	s.value = value
	if s.afterSet != nil {
		s.afterSet()
	}
	return nil
}

func (s *ownerKeychain) Delete(context.Context, string, string) error {
	s.value = ""
	if s.afterDelete != nil {
		s.afterDelete()
	}
	return nil
}

func secretActor(t *testing.T) (*actor, *ownerKeychain) {
	t.Helper()
	k := &ownerKeychain{}
	m := &Manager{opts: Options{DB: dbtest.Open(t), Now: time.Now, Secrets: k}, entries: map[string]*entry{}}
	a := newActor(m, "notes")
	a.conn = &pluginsdk.Conn{}
	m.entries[a.name] = &entry{name: a.name, actor: a, row: row{Enabled: true}, state: StateStarting}
	return a, k
}

const setToken = `{"key":"token","value":"sentinel"}`
const tokenKey = `{"key":"token"}`

func TestSecretFinishIndexAfterDisconnect(t *testing.T) {
	a, k := secretActor(t)
	set, cancel := context.WithCancel(t.Context())
	defer cancel()
	k.afterSet = cancel
	if _, err := a.secretSet(set, json.RawMessage(setToken)); err != nil {
		t.Fatal(err)
	}
	if list, err := a.m.Secrets(t.Context(), a.name); err != nil || len(list) != 1 || list[0].Key != "token" || k.value != "sentinel" {
		t.Fatalf("after set: index %v, err %v", list, err)
	}
	del, stop := context.WithCancel(t.Context())
	defer stop()
	k.afterDelete = stop
	if _, err := a.secretDelete(del, json.RawMessage(tokenKey)); err != nil {
		t.Fatal(err)
	}
	if list, err := a.m.Secrets(t.Context(), a.name); err != nil || len(list) != 0 || k.value != "" {
		t.Fatalf("after delete: index %v, err %v", list, err)
	}
}

func TestSecretIndexFailure(t *testing.T) {
	a, k := secretActor(t)
	ctx := t.Context()
	if _, err := a.m.opts.DB.ExecContext(ctx, `CREATE TRIGGER fail_record BEFORE INSERT ON plugin_secrets BEGIN SELECT RAISE(ABORT,'index unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := a.secretSet(ctx, json.RawMessage(setToken)); pluginsdk.ErrorCode(err) != pluginsdk.CodeInternal || k.value != "" {
		t.Fatalf("unindexed value left in Keychain or error missing: %v", err)
	}
	if _, err := a.m.opts.DB.ExecContext(ctx, `DROP TRIGGER fail_record`); err != nil {
		t.Fatal(err)
	}
	if _, err := a.secretSet(ctx, json.RawMessage(setToken)); err != nil {
		t.Fatal(err)
	}
	if _, err := a.m.opts.DB.ExecContext(ctx, `CREATE TRIGGER fail_update BEFORE UPDATE ON plugin_secrets BEGIN SELECT RAISE(ABORT,'index unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := a.secretSet(ctx, json.RawMessage(`{"key":"token","value":"updated"}`)); pluginsdk.ErrorCode(err) != pluginsdk.CodeInternal || k.value != "updated" {
		t.Fatalf("failed timestamp update removed the registered credential or error missing: %v", err)
	}
}

// A waiter announces when it has reached the select on a busy owner.
type secretWait struct {
	context.Context
	once    sync.Once
	waiting chan struct{}
}

func (w *secretWait) Done() <-chan struct{} {
	w.once.Do(func() { close(w.waiting) })
	return w.Context.Done()
}

func (w *secretWait) queued(t *testing.T) {
	t.Helper()
	select {
	case <-w.waiting:
	case <-time.After(3 * time.Second):
		t.Fatal("operation did not wait for the owner")
	}
}

func TestSecretQueuedCallsRecheckInstallation(t *testing.T) {
	a, k := secretActor(t)
	m := a.m
	ctx := t.Context()
	release, err := m.secretOwners.acquire(ctx, a.name)
	if err != nil {
		t.Fatal(err)
	}
	old := &secretWait{Context: ctx, waiting: make(chan struct{})}
	form := &secretWait{Context: ctx, waiting: make(chan struct{})}
	remove := &secretWait{Context: ctx, waiting: make(chan struct{})}
	setDone, formDone, removeDone := make(chan error, 1), make(chan error, 1), make(chan error, 1)
	go func() { _, err := a.secretSet(old, json.RawMessage(setToken)); setDone <- err }()
	go func() { formDone <- m.storeSecret(form, a.conn, a.name, "token", "form") }()
	go func() { removeDone <- m.DeleteSecret(remove, a.name, "token") }()
	old.queued(t)
	form.queued(t)
	remove.queued(t)
	next := newActor(m, a.name)
	next.conn = &pluginsdk.Conn{}
	m.mu.Lock()
	m.entries[a.name].actor = next
	m.entries[a.name].row.Origin = "github:another/repository"
	m.entries[a.name].state = StateRunning
	m.mu.Unlock()
	release()
	if err := <-setDone; pluginsdk.ErrorCode(err) != pluginsdk.CodeUnavailable {
		t.Fatalf("retired set: %v", err)
	}
	if err := <-removeDone; !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("deletion queued for old source: %v", err)
	}
	if err := <-formDone; !errors.Is(err, ErrFailedPrecondition) || k.value != "" {
		t.Fatalf("retired form: %v", err)
	}
	if _, err := next.secretSet(ctx, json.RawMessage(setToken)); err != nil {
		t.Fatal(err)
	}
	for method, fn := range map[string]func(context.Context, json.RawMessage) (any, error){"get": a.secretGet, "list": a.secretList, "delete": a.secretDelete} {
		if _, err := fn(ctx, json.RawMessage(tokenKey)); pluginsdk.ErrorCode(err) != pluginsdk.CodeUnavailable {
			t.Errorf("retired %s: %v", method, err)
		}
	}
	if k.value != "sentinel" {
		t.Fatal("retired backend changed replacement's credential")
	}
}

func TestSecretPurgeWaitsForWrite(t *testing.T) {
	a, k := secretActor(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	entered, resume := make(chan struct{}), make(chan struct{})
	k.afterSet = func() {
		close(entered)
		select {
		case <-resume:
		case <-ctx.Done():
		}
	}
	written := make(chan error, 1)
	go func() { _, err := a.secretSet(ctx, json.RawMessage(setToken)); written <- err }()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	a.requestStop()
	purge := &secretWait{Context: ctx, waiting: make(chan struct{})}
	purged := make(chan error, 1)
	go func() { _, err := a.m.purgeSecrets(purge, a.name); purged <- err }()
	purge.queued(t)
	if _, err := a.m.Secrets(ctx, "other"); err != nil {
		t.Fatalf("other plugin blocked: %v", err)
	}
	stopCtx, stop := context.WithCancel(ctx)
	defer stop()
	read := &secretWait{Context: stopCtx, waiting: make(chan struct{})}
	canceled := make(chan error, 1)
	go func() { _, err := a.m.Secrets(read, a.name); canceled <- err }()
	read.queued(t)
	stop()
	if err := <-canceled; !errors.Is(err, context.Canceled) {
		t.Fatalf("queued read: %v", err)
	}
	close(resume)
	if err := <-written; err != nil {
		t.Fatal(err)
	}
	if err := <-purged; err != nil {
		t.Fatal(err)
	}
	if list, err := a.m.Secrets(ctx, a.name); err != nil || len(list) != 0 || k.value != "" || len(a.m.secretOwners.busy) != 0 {
		t.Fatalf("after purge: index %v, err %v", list, err)
	}
}

func TestKeychainDeleteDoesNotEchoDiagnostics(t *testing.T) {
	security := filepath.Join(t.TempDir(), "security")
	if err := os.WriteFile(security, []byte("#!/bin/sh\necho sensitive >&2\nexit 1\n"), 0700); err != nil {
		t.Fatal(err)
	}
	k := Keychain{Security: security}
	if err := k.Delete(t.Context(), "notes", "token"); err == nil || strings.Contains(err.Error(), "sensitive") {
		t.Fatalf("delete error: %v", err)
	}
}
