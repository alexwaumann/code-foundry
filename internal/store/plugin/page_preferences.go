package plugin

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

const maxPagePreferences = 8 << 10

// A binding survives model updates and hiding the tab. Replacing the plugin
// invalidates the session, even when it sends an identical document. Only the
// stable part, scoped to the install origin, is used on disk.
type pageBinding struct{ session, key string }

func bindPage(session, instance, tab, page string) pageBinding {
	b, _ := json.Marshal([3]string{instance, tab, page})
	return pageBinding{session, fmt.Sprintf("%x", sha256.Sum256(b))}
}

func (p pageBinding) id() string { return p.session + p.key }

type savedPreferences struct {
	Version uint32          `json:"version"`
	State   json.RawMessage `json:"state"`
}

// PagePreferences implements Surfaces. The shell supplies a binding, never a
// storage path or a context. Serialize the read/modify/write with purge and
// source takeover. No surface or registry lock is held during disk I/O.
func (m *Manager) PagePreferences(instance, id string, state *string) (string, error) {
	if state != nil && (len(*state) > maxPagePreferences || !json.Valid([]byte(*state))) {
		return "", fmt.Errorf("%w: expected at most 8 KiB of JSON preferences", ErrInvalidArgument)
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	in := m.surf.lookup(instance)
	if in == nil || id == "" {
		return "", staleVersionError{}
	}
	in.mu.Lock()
	page, live := in.page, !in.hostRendered && in.state.Phase == PhaseLive
	in.mu.Unlock()
	if !live || page.id() != id {
		return "", staleVersionError{}
	}
	m.mu.Lock()
	e := m.entries[in.plugin]
	if m.closed || e == nil || e.actor == nil || e.state != StateRunning || e.actor.pageSession != page.session {
		m.mu.Unlock()
		return "", staleVersionError{}
	}
	origin, manifest := e.row.Origin, e.manifest
	m.mu.Unlock()
	spec, ok := surfaceSpec(Plugin{Manifest: manifest}, in.surfaceID)
	if !ok {
		return "", staleVersionError{}
	}
	dir := filepath.Join(m.opts.DataDir, in.plugin, ".cf-view")
	key := fmt.Sprintf("%x", sha256.Sum256([]byte(origin+"\x00"+page.key)))
	var value *string
	if state == nil {
		all, err := pagestorage.Read(dir, m.log, "plugin", in.plugin)
		if err != nil || all[key] == nil {
			return "", err
		}
		var saved savedPreferences
		if json.Unmarshal(all[key], &saved) == nil && saved.Version == spec.PreferenceVersion && len(saved.State) > 0 {
			return string(saved.State), nil
		}
		// Drop incompatible records so downgrading cannot resurrect old data.
	} else if strings.TrimSpace(*state) != "null" {
		b, err := json.Marshal(savedPreferences{spec.PreferenceVersion, json.RawMessage(*state)})
		if err != nil {
			return "", err
		}
		s := string(b)
		value = &s
	}
	_, err := pagestorage.Set(dir, key, value, "plugin", m.log, "plugin", in.plugin)
	if errors.Is(err, pagestorage.ErrInvalid) {
		return "", fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	return "", err
}
