package plugin

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/pagestorage"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// SecretShare is a host review. Plugins see only their own decision.
// Each operation has its own grant, even when both target the same key.
type SecretShare struct {
	ID, Owner, Key, Recipient string
	Access                    pluginsdk.SecretAccess
	Decision                  pluginsdk.SecretDecision
}

type savedShare struct {
	SecretShare
	OwnerOrigin, RecipientOrigin string
}

const sharesFile = ".credential-shares.json"

func (m *Manager) readShares() ([]savedShare, error) {
	if m.opts.DataDir == "" {
		return nil, nil
	}
	b, err := os.ReadFile(filepath.Join(m.opts.DataDir, sharesFile))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var rows []savedShare
	if json.Unmarshal(b, &rows) != nil || rows == nil {
		return nil, errors.New("plugin: invalid credential sharing record")
	}
	return rows, nil
}

// Keep the host's record outside every plugin's data directory. Hold shareMu
// only for metadata. Never do Keychain I/O or wait on an actor under it.
func (m *Manager) saveShares(rows []savedShare) error {
	b, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	return pagestorage.WriteAtomic(filepath.Join(m.opts.DataDir, sharesFile), b)
}

func (m *Manager) SecretShares(ctx context.Context) ([]SecretShare, error) {
	m.shareMu.Lock()
	defer m.shareMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	rows, err := m.readShares()
	if err != nil {
		return nil, err
	}
	out := make([]SecretShare, 0, len(rows))
	for _, row := range rows {
		out = append(out, row.SecretShare)
	}
	return out, nil
}

// Invalidate open Settings panels without publishing the names of keys,
// requests or decisions on the general event stream.
func (m *Manager) sharesChanged(name string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p, ok := m.Snapshot().Plugin(name); ok {
		bus.Publish[Event](m.opts.Bus, Changed{Plugin: p})
	}
}

// Always lock the two installations in name order. A revoke or uninstall
// waits for accepted operations, and queued calls must check the grant anew.
func (o *secretOwners) pair(ctx context.Context, x, y string) (func(), error) {
	if x == y || !registry.ValidName(x) || !registry.ValidName(y) {
		return nil, ErrInvalidArgument
	}
	first, err := o.acquire(ctx, min(x, y))
	if err != nil {
		return nil, err
	}
	second, err := o.acquire(ctx, max(x, y))
	if err != nil {
		first()
		return nil, err
	}
	return func() { second(); first() }, nil
}

// Both parties must be enabled. An explicit grant cannot stand in for
// consent to run a backend with permissions.secrets. During initialization
// the recipient may already be asking for its saved decision.
func (m *Manager) shareOrigins(owner, recipient string, caller *actor) (string, string, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	from, to := m.entries[owner], m.entries[recipient]
	live := func(e *entry) bool {
		return e != nil && e.row.Enabled && e.row.Origin != "" && e.loadErr == "" &&
			(e.state == StateRunning || e.state == StateStarting) && e.actor != nil && !e.actor.stopping() &&
			(!e.dev || e.row.Origin == originOf(KindPath, e.dir))
	}
	if m.closed || !live(from) || !live(to) ||
		(caller != nil && to.actor != caller) || !to.actor.permissions().Secrets || to.manifest.FrontendOnly() {
		return "", "", false
	}
	return from.row.Origin, to.row.Origin, true
}

func (m *Manager) DecideSecretShare(ctx context.Context, id string, allow bool) error {
	if id == "" {
		return ErrInvalidArgument
	}
	shares, err := m.SecretShares(ctx)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(shares, func(row SecretShare) bool { return row.ID == id })
	if i < 0 {
		return ErrFailedPrecondition
	}
	s := shares[i]
	release, err := m.secretOwners.pair(ctx, s.Owner, s.Recipient)
	if err != nil {
		return err
	}
	defer release()
	var from, to string
	if allow {
		var live bool
		from, to, live = m.shareOrigins(s.Owner, s.Recipient, nil)
		if !live {
			return fmt.Errorf("%w: enable both plugins to allow access", ErrFailedPrecondition)
		}
		exists, err := hasSecret(ctx, m.opts.DB, s.Owner, s.Key)
		if err != nil {
			return err
		}
		if !exists {
			return ErrFailedPrecondition
		}
	}
	if err := m.decideShare(ctx, id, allow, from, to); err != nil {
		return err
	}
	m.sharesChanged(s.Owner)
	return nil
}

func (m *Manager) decideShare(ctx context.Context, id string, allow bool, from, to string) error {
	m.shareMu.Lock()
	defer m.shareMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	rows, err := m.readShares()
	if err != nil {
		return err
	}
	for i, r := range rows {
		if r.ID != id {
			continue
		}
		decision := pluginsdk.SecretDenied
		if allow {
			if r.OwnerOrigin != from || r.RecipientOrigin != to {
				return ErrFailedPrecondition
			}
			decision = pluginsdk.SecretAllowed
		}
		rows[i].Decision = decision
		rows[i].ID = rand.Text()
		return m.saveShares(rows)
	}
	return ErrFailedPrecondition
}

// Caller holds the installation's slot. Key deletion invalidates every
// outstanding review before any attempt to remove the Keychain item.
// Uninstall and source takeover forget both incoming and outgoing grants.
func (m *Manager) forgetShares(name, key string) error {
	m.shareMu.Lock()
	rows, err := m.readShares()
	if err != nil {
		m.shareMu.Unlock()
		return err
	}
	n := len(rows)
	rows = slices.DeleteFunc(rows, func(r savedShare) bool {
		if key == "" {
			return r.Owner == name || r.Recipient == name
		}
		return r.Owner == name && r.Key == key
	})
	if len(rows) != n {
		err = m.saveShares(rows)
	}
	m.shareMu.Unlock()
	if err == nil && len(rows) != n {
		m.sharesChanged(name)
	}
	return err
}

// Include grants in the native replacement warning. An editor opened
// before a change of access must be reviewed again on submission.
func (m *Manager) sharingNotice(ctx context.Context, name, key string) (string, string, error) {
	shares, err := m.SecretShares(ctx)
	if err != nil {
		return "", "", err
	}
	// A count alone cannot distinguish grants to different recipients.
	var read, replace, ids []string
	for _, s := range shares {
		if s.Owner != name || s.Key != key || s.Decision != pluginsdk.SecretAllowed {
			continue
		}
		ids = append(ids, s.ID)
		switch s.Access {
		case pluginsdk.SecretRead:
			read = append(read, s.Recipient)
		case pluginsdk.SecretReplace:
			replace = append(replace, s.Recipient)
		}
	}
	var lines []string
	for _, group := range []struct {
		verb  string
		names []string
	}{{"read", read}, {"replace", replace}} {
		if n := len(group.names); n > 0 {
			if n > 2 {
				lines = append(lines, fmt.Sprintf("%d other plugin backends can %s this value.", n, group.verb))
			} else {
				lines = append(lines, strings.Join(group.names, " and ")+" can "+group.verb+" this value.")
			}
		}
	}
	if len(lines) == 0 {
		return "", "", nil
	}
	lines = append(lines, "Review access in Settings → Plugins.")
	revision := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(ids, "/"))))
	return strings.Join(lines, " "), revision, nil
}
