package plugin

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A plugin is made for one version of everything between it and Code Foundry
// (pluginsdk.ProtocolVersion), and may need a Code Foundry of at least some release
// (minhost.go). One that this Code Foundry does not run is not installed and not offered as an
// update. One that is installed already, because Code Foundry itself was updated or went back,
// is StateIncompatible: it keeps its place, the user's consent and switch, its data, secrets,
// tabs and threads, and is not started, so the version that does run finds everything.

// UpdateNeed is what has to be updated before a plugin runs.
type UpdateNeed string

const (
	// NeedsPluginUpdate: the plugin was made for an older Code Foundry.
	NeedsPluginUpdate UpdateNeed = "plugin"
	// NeedsAppUpdate: the plugin was made for a newer Code Foundry.
	NeedsAppUpdate UpdateNeed = "app"
)

// ProtocolError is a version of a plugin that was made for another protocol.
type ProtocolError struct {
	Name, Version string
	// Protocol is its manifest's; 0 when that has none.
	Protocol int
}

func (e *ProtocolError) Error() string {
	if e.need() == NeedsAppUpdate {
		return fmt.Sprintf("%s was made for a newer Code Foundry: update Code Foundry to use it", e.what())
	}
	return fmt.Sprintf("%s was made for an older Code Foundry and needs an update", e.what())
}

func (e *ProtocolError) what() string {
	if e.Version == "" {
		return e.Name
	}
	return e.Name + " " + e.Version
}

func (e *ProtocolError) need() UpdateNeed {
	if e.Protocol > pluginsdk.ProtocolVersion {
		return NeedsAppUpdate
	}
	return NeedsPluginUpdate
}

// forAuthor is the error with what its author has to change.
func (e *ProtocolError) forAuthor() string {
	has := fmt.Sprintf("is for protocol %d", e.Protocol)
	if e.Protocol == 0 {
		has = "has no protocol"
	}
	return fmt.Sprintf("%v (its %s %s, and this Code Foundry runs protocol %d)", e, pluginsdk.ManifestFile, has, pluginsdk.ProtocolVersion)
}

// forAuthor is err for somebody who works on the plugin.
func forAuthor(err error) string {
	if p := (*ProtocolError)(nil); errors.As(err, &p) {
		return p.forAuthor()
	}
	return err.Error()
}

// updateNeed is what err says has to be updated, "" when err is about something else.
func updateNeed(err error) UpdateNeed {
	if p := (*ProtocolError)(nil); errors.As(err, &p) {
		return p.need()
	}
	if h := (*NeedsHostError)(nil); errors.As(err, &h) {
		return NeedsAppUpdate
	}
	return ""
}

// compatible is nil when this Code Foundry runs the version of a plugin that was made for
// protocol and needs at least the release minHost, else why not.
func (m *Manager) compatible(name, version string, protocol int, minHost string) error {
	if err := m.needsHost(name, version, minHost); err != nil && protocol >= pluginsdk.ProtocolVersion {
		return err
	}
	if protocol != pluginsdk.ProtocolVersion {
		return &ProtocolError{Name: name, Version: version, Protocol: protocol}
	}
	return nil
}

// readManifest reads dir/plugin.json and checks it. With an error that has an updateNeed the
// manifest is what could be read of a plugin which another Code Foundry runs.
func (m *Manager) readManifest(dir string) (pluginsdk.Manifest, []string, error) {
	data, err := manifestData(dir)
	if err != nil {
		return pluginsdk.Manifest{}, nil, err
	}
	if mf, ok := m.foreignManifest(data); ok {
		return mf, nil, m.compatible(cmp.Or(mf.DisplayNameOr(), filepath.Base(dir)), mf.Version, mf.Protocol, mf.MinHostVersion)
	}
	mf, warnings, err := pluginsdk.LoadManifest(data)
	if err != nil {
		return mf, warnings, err
	}
	return mf, warnings, m.compatible(mf.DisplayNameOr(), mf.Version, mf.Protocol, mf.MinHostVersion)
}

// foreignManifest reads a manifest that was made for another Code Foundry: for another protocol,
// from before manifests had to name one, or for a newer release than this one (its
// minHostVersion). It is read before the manifest is checked, because what this Code Foundry does
// not know in it, such as a scope that a later release has, is no mistake of the author's: what to
// say of the plugin is what it needs. Its fields may have other shapes than today's: those are
// left out, and nothing about the rest is checked.
func (m *Manager) foreignManifest(data []byte) (pluginsdk.Manifest, bool) {
	var made struct {
		Protocol       int    `json:"protocol"`
		MinHostVersion string `json:"minHostVersion"`
	}
	if err := json.Unmarshal(data, &made); err != nil || made.Protocol == pluginsdk.ProtocolVersion && m.hostRuns(made.MinHostVersion) {
		return pluginsdk.Manifest{}, false
	}
	var mf pluginsdk.Manifest
	if err := json.Unmarshal(data, &mf); err != nil && !errors.As(err, new(*json.UnmarshalTypeError)) {
		return pluginsdk.Manifest{}, false
	}
	return mf, true
}
