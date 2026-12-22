package plugin

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// The Keychain and the ownership index are two stores. A read, mutation
// or purge must finish with both before another operation for the same
// name starts, even across a change of installation. Never take opMu here.
// An uninstall can hold it while waiting for a backend to stop.
type secretOwners struct {
	mu   sync.Mutex
	busy map[string]chan struct{}
}

func (o *secretOwners) acquire(ctx context.Context, name string) (func(), error) {
	if !registry.InstalledName(name) {
		return nil, fmt.Errorf("%w: %q is not a plugin name", ErrInvalidArgument, name)
	}
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		o.mu.Lock()
		done := o.busy[name]
		if done == nil {
			if o.busy == nil {
				o.busy = make(map[string]chan struct{})
			}
			done = make(chan struct{})
			o.busy[name] = done
			o.mu.Unlock()
			return func() {
				o.mu.Lock()
				delete(o.busy, name)
				close(done)
				o.mu.Unlock()
			}, nil
		}
		o.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-done:
		}
	}
}

// A user can delete secrets even while the plugin is disabled. If a
// different source takes the name while the deletion waits, ask again.
func (m *Manager) secretOrigin(name string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if e := m.entries[name]; e != nil {
		return e.row.Origin
	}
	return ""
}

// A backend can call secret/* during initialization. Bind access to the
// actual actor after waiting, so a retired process cannot use its successor's
// namespace even if both plugins have the same name.
func (a *actor) ownSecrets(ctx context.Context) (func(), error) {
	release, err := a.m.secretOwners.acquire(ctx, a.name)
	if err != nil {
		return nil, pluginsdk.NewError(pluginsdk.CodeUnavailable, "secret storage unavailable")
	}
	a.m.mu.Lock()
	e := a.m.entries[a.name]
	live := !a.m.closed && e != nil && e.actor == a && e.row.Enabled && !a.stopping() &&
		(e.state == StateStarting || e.state == StateRunning)
	a.m.mu.Unlock()
	if !live {
		release()
		return nil, pluginsdk.NewError(pluginsdk.CodeUnavailable, "plugin is no longer running")
	}
	return release, nil
}

// The caller holds the owner's slot. Only recorded keys are readable. A
// stale item after a database reset or a failed cleanup grants no access.
func (m *Manager) readSecretLocked(ctx context.Context, name, key string) (string, bool, error) {
	recorded, err := hasSecret(ctx, m.opts.DB, name, key)
	if err != nil || !recorded {
		return "", false, err
	}
	value, ok, err := m.opts.Secrets.Get(ctx, name, key)
	if err != nil || !ok {
		return "", false, err
	}
	return value, true, nil
}

// Once a Keychain mutation succeeds, finish its index change even if the
// caller went away. A new key that cannot be indexed can be removed safely.
// Never delete a previously recorded credential on an index update error.
func (m *Manager) writeSecretLocked(ctx context.Context, name, key, value string) error {
	recorded, err := hasSecret(ctx, m.opts.DB, name, key)
	if err != nil {
		return err
	}
	// A replacement from any writer (the plugin's Go backend too)
	// must never inherit a destination, even if the next index write fails.
	if err := m.forgetService(ctx, name, key); err != nil {
		return err
	}
	if err := m.opts.Secrets.Set(ctx, name, key, value); err != nil {
		return err
	}
	finish, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	err = putSecret(finish, m.opts.DB, name, key, m.opts.Now())
	if err != nil && !recorded {
		cleanup, stop := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer stop()
		return errors.Join(err, m.opts.Secrets.Delete(cleanup, name, key))
	}
	if err == nil {
		m.secretsChanged(name)
	}
	return err
}

// Never read the value to delete it. Also clear an unrecorded Keychain item.
func (m *Manager) deleteSecretLocked(ctx context.Context, name, key string) (bool, error) {
	if err := m.forgetService(ctx, name, key); err != nil {
		return false, err
	}
	if err := m.opts.Secrets.Delete(ctx, name, key); err != nil {
		return false, err
	}
	finish, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	dropped, err := dropSecret(finish, m.opts.DB, name, key)
	if dropped {
		m.secretsChanged(name)
	}
	return dropped, err
}

func (m *Manager) purgeSecrets(ctx context.Context, name string) (int, error) {
	release, err := m.secretOwners.acquire(ctx, name)
	if err != nil {
		return 0, err
	}
	defer release()
	secrets, err := listSecrets(ctx, m.opts.DB, name)
	if err != nil {
		return 0, err
	}
	for _, s := range secrets {
		if _, err := m.deleteSecretLocked(ctx, name, s.Key); err != nil {
			return 0, fmt.Errorf("plugin: purge secret %s: %w", s.Key, err)
		}
	}
	return len(secrets), nil
}

// secretsChanged refreshes the open Settings panels (a plugin's secrets) without publishing
// the names of keys on the general event stream.
func (m *Manager) secretsChanged(name string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p, ok := m.Snapshot().Plugin(name); ok {
		bus.Publish[Event](m.opts.Bus, Changed{Plugin: p})
	}
}
