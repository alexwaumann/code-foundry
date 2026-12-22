package plugin

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

const maxPagePreferences = 8 << 10

// A binding survives model updates and hiding the tab. Replacing the plugin
// invalidates the session, even when it sends an identical document. Only the
// stable part, scoped to the install origin, is used on disk.
type pageBinding struct{ session, key string }

func bindPage(session, instance, page string) pageBinding {
	b, _ := json.Marshal([3]string{instance, "", page}) // saved preferences are found by this
	return pageBinding{session, fmt.Sprintf("%x", sha256.Sum256(b))}
}

func (p pageBinding) id() string { return p.session + p.key }

// sharedKey is the key of what a surface's pages share. It is made of a pair, and a page's own
// of a triple: they never meet.
func sharedKey(surface string) string {
	b, _ := json.Marshal([2]string{"surface", surface})
	return fmt.Sprintf("%x", sha256.Sum256(b))
}

type savedPreferences struct {
	Version uint32          `json:"version"`
	State   json.RawMessage `json:"state"`
}

// preferenceFile is where the mounted page of an instance may keep values: its plugin's file,
// the install it belongs to, and the surface as the running manifest declares it.
type preferenceFile struct {
	plugin, dir, origin string
	spec                pluginsdk.SurfaceSpec
	surfaces            []pluginsdk.SurfaceSpec
	page                pageBinding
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
	f, err := m.preferenceFile(instance, id)
	if err != nil {
		return "", err
	}
	if state == nil {
		saved, err := m.readPreferences(f, f.page.key)
		return string(saved), err
	}
	return "", m.writePreferences(f, f.page.key, json.RawMessage(strings.TrimSpace(*state)))
}

// SharedPreferences implements Surfaces. One record holds what all pages of a surface share,
// whatever their target, so a change names only the members it sets: two pages that each change
// another one both keep theirs.
func (m *Manager) SharedPreferences(instance, id string, patch *string) (string, error) {
	var members map[string]json.RawMessage
	if patch != nil && (json.Unmarshal([]byte(*patch), &members) != nil || members == nil) {
		return "", fmt.Errorf("%w: expected a JSON object of shared preferences", ErrInvalidArgument)
	}
	m.opMu.Lock()
	defer m.opMu.Unlock()
	f, err := m.preferenceFile(instance, id)
	if err != nil {
		return "", err
	}
	key := sharedKey(f.spec.ID)
	saved, err := m.readPreferences(f, key)
	if err != nil || patch == nil {
		return string(saved), err
	}
	all := map[string]json.RawMessage{}
	if len(saved) > 0 {
		_ = json.Unmarshal(saved, &all)
	}
	for name, value := range members {
		if string(value) == "null" {
			delete(all, name)
		} else {
			all[name] = value
		}
	}
	next := json.RawMessage("null")
	if len(all) > 0 {
		if next, err = asWritten(all); err != nil {
			return "", err
		}
	}
	size := len(next)
	for name := range all {
		// Go escapes these two in a name, six bytes for the three they take in JavaScript.
		size -= 3 * (strings.Count(name, "\u2028") + strings.Count(name, "\u2029"))
	}
	if size > maxPagePreferences {
		return "", fmt.Errorf("%w: a surface shares at most 8 KiB of JSON preferences", ErrInvalidArgument)
	}
	return "", m.writePreferences(f, key, next)
}

// asWritten is v as JavaScript writes it: "<" stays one byte. The window and the page check
// the same limits, on what JSON.stringify gives them.
func asWritten(v any) (json.RawMessage, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	err := enc.Encode(v)
	return bytes.TrimSpace(b.Bytes()), err
}

// preferenceFile resolves the binding of a page that is mounted now. opMu held.
func (m *Manager) preferenceFile(instance, id string) (preferenceFile, error) {
	in := m.surf.lookup(instance)
	if in == nil || id == "" {
		return preferenceFile{}, staleVersionError{}
	}
	in.mu.Lock()
	page, live := in.page, in.state.Phase == PhaseLive
	in.mu.Unlock()
	if !live || page.id() != id {
		return preferenceFile{}, staleVersionError{}
	}
	m.mu.Lock()
	e := m.entries[in.plugin]
	if m.closed || e == nil || e.actor == nil || e.state != StateRunning || e.actor.pageSession != page.session {
		m.mu.Unlock()
		return preferenceFile{}, staleVersionError{}
	}
	origin, manifest := e.row.Origin, e.manifest
	m.mu.Unlock()
	spec, ok := surfaceSpec(Plugin{Manifest: manifest}, in.surfaceID)
	if !ok {
		return preferenceFile{}, staleVersionError{}
	}
	return preferenceFile{plugin: in.plugin, dir: filepath.Join(m.opts.DataDir, in.plugin, ".cf-view"), origin: origin, spec: spec, surfaces: manifest.Surfaces, page: page}, nil
}

func (f preferenceFile) record(key string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(f.origin+"\x00"+key)))
}

// mayGo reports whether a record may make room for another: only what a page keeps for one of
// many targets. What a surface's pages share stays, and so does the own record of a global
// surface's page, which has the one target.
func (f preferenceFile) mayGo() func(record string, value json.RawMessage) bool {
	kept := map[string]bool{}
	for _, s := range f.surfaces {
		kept[f.record(sharedKey(s.ID))] = true
		if s.Scope == pluginsdk.ScopeGlobal {
			kept[f.record(bindPage("", InstanceKey(f.plugin, s.ID, "global"), s.Entry).key)] = true
		}
	}
	return func(record string, value json.RawMessage) bool {
		var saved savedPreferences
		return !kept[record] && json.Unmarshal(value, &saved) == nil && len(saved.State) > 0
	}
}

// readPreferences is a record's value, empty when nothing readable is saved.
func (m *Manager) readPreferences(f preferenceFile, key string) (json.RawMessage, error) {
	all, err := pagestorage.Read(f.dir, m.log, "plugin", f.plugin)
	if err != nil || all[f.record(key)] == nil {
		return nil, err
	}
	var saved savedPreferences
	if json.Unmarshal(all[f.record(key)], &saved) == nil && saved.Version == f.spec.PreferenceVersion && len(saved.State) > 0 {
		return saved.State, nil
	}
	// Drop incompatible records so downgrading cannot resurrect old data.
	return nil, m.writePreferences(f, key, json.RawMessage("null"))
}

// ErrPreferencesFull is for what does not fit in a plugin's preference file.
var ErrPreferencesFull = pagestorage.ErrFull

// writePreferences replaces a record, or removes it for JSON null. When the file is full, the
// records of single targets that were written longest ago go. ErrPreferencesFull when that is
// not enough.
func (m *Manager) writePreferences(f preferenceFile, key string, state json.RawMessage) error {
	var value *string
	if string(state) != "null" {
		b, err := asWritten(savedPreferences{f.spec.PreferenceVersion, state})
		if err != nil {
			return err
		}
		s := string(b)
		value = &s
	}
	err := pagestorage.SetLatest(f.dir, f.record(key), value, f.mayGo(), "plugin", m.log, "plugin", f.plugin)
	if errors.Is(err, pagestorage.ErrInvalid) {
		return fmt.Errorf("%w: %w", ErrInvalidArgument, err)
	}
	return err
}
