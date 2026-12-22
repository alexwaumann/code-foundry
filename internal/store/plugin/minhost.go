package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// A plugin version may need a newer Code Foundry than this one: its manifest's
// minHostVersion, or its protocol (incompatible.go). update.AtLeast is the rule for the first
// (a dev build runs anything; a tip counts as its base version). Such a version is never
// installed (registry entries are refused before the download, releases after reading
// the downloaded manifest, before anything is put in place), never offered as an update
// (Plugin.HeldUpdate instead of Plugin.Update) and, already on disk, never started.

// HostVersion is this Code Foundry's version without a leading v, for messages.
func (m *Manager) HostVersion() string { return strings.TrimPrefix(m.opts.HostVersion, "v") }

// hostRuns reports whether this Code Foundry runs a plugin version needing minimum.
func (m *Manager) hostRuns(minimum string) bool { return update.AtLeast(m.opts.HostVersion, minimum) }

// HeldUpdate is an update offer this Code Foundry (Host, no leading v) is too old for.
type HeldUpdate struct {
	UpdateOffer
	Host string
	// NeedsHost is the oldest Code Foundry that runs it, "" when only its protocol says that
	// it needs a newer one.
	NeedsHost string
}

// needsHostVersion is minimum, the minHostVersion of a version that needs a newer Code
// Foundry, unless this one satisfies it and is too old for another reason.
func (m *Manager) needsHostVersion(minimum string) string {
	if m.hostRuns(minimum) {
		return ""
	}
	return minimum
}

// NeedsHostError is a plugin version this Code Foundry is too old for.
type NeedsHostError struct {
	Name, Version string
	// MinHost is the version's minHostVersion; Host this Code Foundry's version.
	MinHost, Host string
}

func (e *NeedsHostError) Error() string {
	return fmt.Sprintf("%s %s needs Code Foundry %s or newer; this is %s", e.Name, e.Version, e.MinHost, e.Host)
}

// needsHost is the error for name at version needing minimum, nil when this Code Foundry runs it.
func (m *Manager) needsHost(name, version, minimum string) error {
	if m.hostRuns(minimum) {
		return nil
	}
	return &NeedsHostError{Name: name, Version: version, MinHost: minimum, Host: m.HostVersion()}
}

// releaseNeeds reads the protocol and the minHostVersion of repo's release tag: it downloads this
// platform's tarball into a staging folder (removed after), checks its hash, and reads plugin.json out of it. A release has no index entry
// to say it, so the update check of a plugin installed from a GitHub release asks this
// once per new version (checkReleases keeps the answer).
func (m *Manager) releaseNeeds(ctx context.Context, repo, tag string) (protocol int, minHost string, err error) {
	staging, err := m.stagingRoot()
	if err != nil {
		return 0, "", err
	}
	work, err := os.MkdirTemp(staging, "check-")
	if err != nil {
		return 0, "", fmt.Errorf("plugin: staging: %w", err)
	}
	defer func() { _ = os.RemoveAll(work) }()
	f := m.opts.Registry.Fetcher()
	rel, err := f.ResolveRelease(ctx, repo, tag, registry.Platform(), work)
	if err != nil {
		return 0, "", err
	}
	tarball := filepath.Join(work, rel.AssetName)
	if err := f.Download(ctx, rel.Asset.URL, tarball, nil); err != nil {
		return 0, "", err
	}
	if err := registry.Verify(tarball, rel.Asset.SHA256); err != nil {
		return 0, "", err
	}
	data, err := registry.ReadManifest(tarball)
	if err != nil {
		return 0, "", err
	}
	mf, foreign := m.foreignManifest(data)
	if !foreign {
		// Its two versions are all that is wanted: the rest may not be valid for this app.
		if err := json.Unmarshal(data, &mf); err != nil {
			return 0, "", fmt.Errorf("%s: %w", pluginsdk.ManifestFile, err)
		}
	}
	return mf.Protocol, mf.MinHostVersion, nil
}
