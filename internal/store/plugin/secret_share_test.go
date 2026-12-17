package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

type sharingFixture struct {
	t             *testing.T
	owner, client *actor
	keychain      *ownerKeychain
}

func newSharing(t *testing.T) sharingFixture {
	t.Helper()
	owner, keys := secretActor(t)
	m := owner.m
	m.opts.DataDir = t.TempDir()
	m.entries[owner.name].row.Origin = "github:team/notes"
	client := newActor(m, "tracker")
	m.entries[client.name] = &entry{name: client.name, actor: client, state: StateRunning, row: row{Enabled: true, Origin: "registry:company"}}
	if _, err := owner.secretSet(t.Context(), json.RawMessage(setToken)); err != nil {
		t.Fatal(err)
	}
	return sharingFixture{t: t, owner: owner, client: client, keychain: keys}
}

func (f sharingFixture) request(access pluginsdk.SecretAccess, want pluginsdk.SecretDecision) SecretShare {
	f.t.Helper()
	raw, err := json.Marshal(pluginsdk.SecretAccessParams{Owner: f.owner.name, Key: "token", Access: access})
	if err != nil {
		f.t.Fatal(err)
	}
	r, err := f.client.handle(f.t.Context(), pluginsdk.MethodSecretRequestAccess, raw)
	if err != nil || r.(pluginsdk.SecretAccessResult).Decision != want {
		f.t.Fatalf("request %s: %+v, %v", access, r, err)
	}
	rows, err := f.owner.m.SecretShares(f.t.Context())
	if err != nil {
		f.t.Fatal(err)
	}
	for _, s := range rows {
		if s.Access == access && s.Decision == want && s.Recipient == f.client.name && s.Owner == f.owner.name && s.Key == "token" && s.ID != "" {
			return s
		}
	}
	f.t.Fatalf("missing %s request in %+v", access, rows)
	return SecretShare{}
}

func (f sharingFixture) decide(s SecretShare, allow bool) {
	f.t.Helper()
	if err := f.owner.m.DecideSecretShare(f.t.Context(), s.ID, allow); err != nil {
		f.t.Fatal(err)
	}
}

const sharedRead = `{"owner":"notes","key":"token"}`
const sharedReplace = `{"owner":"notes","key":"token","value":"rotated"}`

func (f sharingFixture) denied(a *actor, method, raw string) {
	f.t.Helper()
	if v, err := a.handle(f.t.Context(), method, json.RawMessage(raw)); pluginsdk.ErrorCode(err) != pluginsdk.CodePermissionDenied || v != nil {
		f.t.Fatalf("wanted permission denial, got %T, %v", v, err)
	}
}

func TestSharedSecretDecisions(t *testing.T) {
	ctx := t.Context()
	f := newSharing(t)
	m := f.owner.m
	f.denied(f.client, pluginsdk.MethodSecretGetShared, sharedRead)
	f.denied(f.client, pluginsdk.MethodSecretReplaceShared, sharedReplace)
	// A write cannot be labelled as a read: the method says which it is, and access is no field of it.
	labelled := `{"owner":"notes","key":"token","access":"read","value":"rotated"}`
	if _, err := f.client.handle(ctx, pluginsdk.MethodSecretReplaceShared, json.RawMessage(labelled)); pluginsdk.ErrorCode(err) != pluginsdk.CodeInvalidParams {
		t.Fatalf("a write labelled as a read: %v", err)
	}
	if rows, err := m.SecretShares(ctx); err != nil || len(rows) != 0 {
		t.Fatalf("access queued a request: %v, %v", rows, err)
	}
	read := f.request(pluginsdk.SecretRead, pluginsdk.SecretPending)
	if again := f.request(pluginsdk.SecretRead, pluginsdk.SecretPending); again.ID != read.ID {
		t.Fatal("duplicate request")
	}
	write := f.request(pluginsdk.SecretReplace, pluginsdk.SecretPending)
	f.decide(read, false)
	f.decide(write, true)
	f.denied(f.client, pluginsdk.MethodSecretGetShared, sharedRead)
	if _, err := f.client.handle(ctx, pluginsdk.MethodSecretReplaceShared, json.RawMessage(sharedReplace)); err != nil || f.keychain.value != "rotated" {
		t.Fatalf("replace: %v", err)
	}
	if err := m.DecideSecretShare(ctx, read.ID, true); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("replayed old review: %v", err)
	}
	f.decide(f.request(pluginsdk.SecretRead, pluginsdk.SecretDenied), true)
	f.decide(f.request(pluginsdk.SecretReplace, pluginsdk.SecretAllowed), false)
	f.denied(f.client, pluginsdk.MethodSecretReplaceShared, sharedReplace)
	v, err := f.client.handle(ctx, pluginsdk.MethodSecretGetShared, json.RawMessage(sharedRead))
	if err != nil || v.(pluginsdk.SecretGetResult).Value != "rotated" {
		t.Fatalf("read: %v", err)
	}
	warning, revision, err := m.sharingNotice(ctx, "notes", "token")
	if err != nil || revision == "" || !strings.Contains(warning, "tracker can read") || strings.Contains(warning, "replace") {
		t.Fatalf("editor: %q, %v", warning, err)
	}
	f.decide(f.request(pluginsdk.SecretRead, pluginsdk.SecretAllowed), false)
	f.denied(f.client, pluginsdk.MethodSecretGetShared, sharedRead)
	f.request(pluginsdk.SecretRead, pluginsdk.SecretDenied)
	file := filepath.Join(m.opts.DataDir, sharesFile)
	b, err := os.ReadFile(file)
	if err != nil || strings.Contains(string(b), "sentinel") || strings.Contains(string(b), "rotated") {
		t.Fatal("unexpected value in permission metadata")
	}
	if info, err := os.Stat(file); err != nil || info.Mode().Perm()&0077 != 0 {
		t.Fatalf("grant file is not private: %v", err)
	}
}

func TestSharedSecretIsolation(t *testing.T) {
	f := newSharing(t)
	m := f.owner.m
	ctx := t.Context()
	read := f.request(pluginsdk.SecretRead, pluginsdk.SecretPending)
	f.decide(read, true)
	granted := f.request(pluginsdk.SecretRead, pluginsdk.SecretAllowed)
	for _, tc := range []struct {
		name   string
		change func(owner, to *entry)
	}{
		{"owner source", func(o, _ *entry) { o.row.Origin = "github:other/notes" }},
		{"recipient source", func(_, r *entry) { r.row.Origin = "path:/new" }},
		{"retargeted dev link", func(_, r *entry) { r.dev = true; r.dir = "/elsewhere" }},
		{"disabled owner", func(o, _ *entry) { o.row.Enabled = false }},
		{"disabled recipient", func(_, r *entry) { r.row.Enabled = false }},
		{"retired caller", func(_, r *entry) { r.actor = newActor(m, r.name) }},
		{"frontend only", func(_, r *entry) { r.manifest.Surfaces = []pluginsdk.SurfaceSpec{{Entry: "ui/main.html"}} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			o, r := *m.entries["notes"], *m.entries["tracker"]
			tc.change(m.entries["notes"], m.entries["tracker"])
			defer func() { m.entries["notes"], m.entries["tracker"] = &o, &r }()
			f.denied(f.client, pluginsdk.MethodSecretGetShared, sharedRead)
		})
	}
	f.denied(f.client, pluginsdk.MethodSecretGetShared, `{"owner":"notes","key":"unrelated"}`)
	for _, raw := range []string{`{"owner":"tracker","key":"token","access":"read"}`, `{"owner":"notes","key":"../x","access":"read"}`, `{"owner":"notes","key":"token","access":"delete"}`} {
		if _, err := f.client.handle(ctx, pluginsdk.MethodSecretRequestAccess, json.RawMessage(raw)); pluginsdk.ErrorCode(err) != pluginsdk.CodeInvalidParams {
			t.Errorf("accepted invalid request: %v", err)
		}
	}
	if _, err := f.owner.secretDelete(ctx, json.RawMessage(tokenKey)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.owner.secretSet(ctx, json.RawMessage(setToken)); err != nil {
		t.Fatal(err)
	}
	if err := m.DecideSecretShare(ctx, granted.ID, true); !errors.Is(err, ErrFailedPrecondition) {
		t.Fatalf("revived review after delete: %v", err)
	}
	f.denied(f.client, pluginsdk.MethodSecretGetShared, sharedRead)
	f.request(pluginsdk.SecretRead, pluginsdk.SecretPending)
	if _, err := m.purgeSecrets(ctx, f.client.name); err != nil {
		t.Fatal(err)
	}
	if rows, err := m.SecretShares(ctx); err != nil || len(rows) != 0 {
		t.Fatal("recipient purge left grants")
	}
}

func TestSharedSecretRevocationSerializes(t *testing.T) {
	f := newSharing(t)
	m := f.owner.m
	f.decide(f.request(pluginsdk.SecretReplace, pluginsdk.SecretPending), true)
	allowed := f.request(pluginsdk.SecretReplace, pluginsdk.SecretAllowed)
	started, resume := make(chan struct{}), make(chan struct{})
	f.keychain.afterSet = func() { close(started); <-resume }
	ctx := t.Context()
	writeDone, revokeDone := make(chan error, 1), make(chan error, 1)
	go func() {
		_, err := f.client.handle(ctx, pluginsdk.MethodSecretReplaceShared, json.RawMessage(sharedReplace))
		writeDone <- err
	}()
	select {
	case <-started:
	case err := <-writeDone:
		t.Fatalf("write did not reach Keychain: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	wait := &secretWait{Context: ctx, waiting: make(chan struct{})}
	go func() { revokeDone <- m.DecideSecretShare(wait, allowed.ID, false) }()
	wait.queued(t)
	close(resume)
	if err := <-writeDone; err != nil {
		t.Fatal(err)
	}
	if err := <-revokeDone; err != nil {
		t.Fatal(err)
	}
	f.denied(f.client, pluginsdk.MethodSecretReplaceShared, sharedReplace)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := m.secretOwners.pair(cancelled, "notes", "tracker"); !errors.Is(err, context.Canceled) || len(m.secretOwners.busy) != 0 {
		t.Fatal("cancelled operation leaked locks")
	}
}

func TestSharedSecretRefusesUnreadableRecord(t *testing.T) {
	f := newSharing(t)
	f.decide(f.request(pluginsdk.SecretRead, pluginsdk.SecretPending), true)
	if err := os.WriteFile(filepath.Join(f.owner.m.opts.DataDir, sharesFile), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if v, err := f.client.handle(t.Context(), pluginsdk.MethodSecretGetShared, json.RawMessage(sharedRead)); v != nil || pluginsdk.ErrorCode(err) != pluginsdk.CodeUnavailable {
		t.Fatal("read succeeded with damaged grants")
	}
}
