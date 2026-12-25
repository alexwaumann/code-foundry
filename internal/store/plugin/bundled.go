package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pagelib"
	"github.com/alexwaumann/code-foundry/internal/pluginscaffold"
	"github.com/alexwaumann/code-foundry/internal/store/plugin/registry"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/pack"
)

// KindBundled identifies a package distributed with the app.
const KindBundled InstallKind = "bundled"

// A removal survives even a purge and a later app upgrade. Only the
// decision to omit this name lives in plugin_installs, never app files.
const removedBundle InstallKind = "bundled-removed"
const bundleSource = "Code Foundry"

type bundle struct {
	source   fs.FS
	manifest pluginsdk.Manifest
	warnings []string
	files    map[string]pack.Asset
}

func (b *bundle) record() *InstallRecord {
	return &InstallRecord{Kind: KindBundled, Source: bundleSource, Version: b.manifest.Version}
}

func loadBundles(root fs.FS, log *slog.Logger) map[string]*bundle {
	if root == nil {
		return nil
	}
	dirs, err := fs.ReadDir(root, "bundled")
	if err != nil {
		log.Warn("plugin: bundled catalog", "err", err)
		return nil
	}
	out := make(map[string]*bundle)
	for _, dir := range dirs {
		if !dir.IsDir() {
			continue
		}
		b, err := readBundle(root, dir.Name())
		if err != nil {
			log.Warn("plugin: invalid bundled package", "name", dir.Name(), "err", err)
			continue
		}
		out[dir.Name()] = b
	}
	return out
}

func readBundle(root fs.FS, name string) (*bundle, error) {
	source, err := fs.Sub(root, "bundled/"+name)
	if err != nil {
		return nil, err
	}
	data, err := fs.ReadFile(source, pluginsdk.ManifestFile)
	if err != nil {
		return nil, err
	}
	if len(data) > maxManifestBytes {
		return nil, fmt.Errorf("manifest exceeds %d bytes", maxManifestBytes)
	}
	mf, warnings, err := pluginsdk.LoadManifest(data)
	if err != nil {
		return nil, err
	}
	if mf.Name != name || !frontendOnly(mf) {
		return nil, fmt.Errorf("expected a package without an executable named %q", name)
	}
	files, err := pack.ReadEmbeddedFrontend(source, mf)
	if err != nil {
		return nil, err
	}
	return &bundle{source: source, manifest: mf, warnings: warnings, files: files}, nil
}

// includeBundles adds virtual packages to normal discovery. Existing user
// installations keep their identity. A manually dropped folder must never
// start with the bundled package's consent, even if a later app omits it.
func (m *Manager) includeBundles(pkgs map[string]found, rows map[string]row) {
	origin := originOf(KindBundled, bundleSource)
	for name, f := range pkgs {
		if rows[name].Origin == origin {
			f.err = fmt.Errorf("a local folder conflicts with bundled plugin %s. Move the folder or install it under a different name", name)
			pkgs[name] = f
		}
	}
	for name, b := range m.bundles {
		if m.isBuiltIn(name) {
			m.includeBuiltIn(pkgs, rows, name, b)
			continue
		}
		if _, ok := pkgs[name]; ok {
			continue
		}
		if _, ok := m.inst.record(name); ok {
			continue
		}
		if _, err := os.Lstat(filepath.Join(m.opts.Dir, name)); !os.IsNotExist(err) {
			continue
		}
		if r, ok := rows[name]; ok && r.Origin != origin {
			continue
		}
		r := rows[name]
		r.Origin = origin
		rows[name] = r
		f := found{bundle: b, manifest: b.manifest, warnings: b.warnings}
		readSkills(&f)
		pkgs[name] = f
	}
}

// includeBuiltIn adds the package of a built-in view whatever else has its name: a removal or a
// choice to turn it off from before it was built in, or a folder in the plugins directory, which
// stays there unused and is named in the built-in's issues.
func (m *Manager) includeBuiltIn(pkgs map[string]found, rows map[string]row, name string, b *bundle) {
	f := found{bundle: b, manifest: b.manifest, warnings: slices.Clone(b.warnings)}
	if other, ok := pkgs[name]; ok && other.link != "" {
		f.warnings = append(f.warnings, fmt.Sprintf("%s is not used: %s comes with Code Foundry. Give that plugin another name to use it", other.link, name))
	}
	readSkills(&f)
	pkgs[name] = f
	r := rows[name]
	r.Origin = originOf(KindBundled, bundleSource)
	rows[name] = r
}

// The same choice of source serves Browse and Install. An existing external
// installation can still update from its registry.
func (m *Manager) bundledSource(snap *Snapshot, name string) *bundle {
	b := m.bundles[name]
	if b == nil {
		return nil
	}
	if p, ok := snap.Plugin(name); ok {
		if p.Installed != nil && p.Installed.Kind == KindBundled {
			return b
		}
		return nil
	}
	if rec, ok := m.inst.record(name); ok && rec.Kind == removedBundle {
		return b
	}
	return nil
}

func (m *Manager) browseBundles(snap *Snapshot, out *BrowseResult) {
	for _, name := range slices.Sorted(maps.Keys(m.bundles)) {
		b := m.bundledSource(snap, name)
		if b == nil {
			continue
		}
		mf := b.manifest
		e := BrowseEntry{Entry: registry.Entry{Name: name, DisplayName: mf.DisplayName, Description: mf.Description,
			Version: mf.Version, Protocol: mf.Protocol, MinHostVersion: mf.MinHostVersion,
			Registry: bundleSource},
			Bundled: true, Relation: RelationNotInstalled, Host: m.HostVersion(), NeedsUpdate: updateNeed(m.needsHost(name, mf.Version, mf.MinHostVersion)), NeedsHost: m.needsHostVersion(mf.MinHostVersion)}
		if p, ok := snap.Plugin(name); ok {
			e.Installed = &p
			e.Relation = RelationInstalled
		}
		out.Entries = append(out.Entries, e)
	}
}

func (m *Manager) restoreBundle(ctx context.Context, req InstallRequest, ref parsedRef, b *bundle) (InstallResult, error) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if m.isClosed() {
		return InstallResult{}, ErrClosed
	}
	name, version := ref.target, b.manifest.Version
	if ref.version != "" && ref.version != version {
		return InstallResult{}, fmt.Errorf("%w: this app includes %s %s", ErrNotFound, name, version)
	}
	if err := m.needsHost(name, version, b.manifest.MinHostVersion); err != nil {
		return InstallResult{}, err
	}
	res := InstallResult{Kind: KindBundled, Source: bundleSource, Version: version, Warnings: b.warnings}
	if rec, ok := m.inst.record(name); ok && rec.Kind == removedBundle {
		if err := deleteInstallRow(ctx, m.opts.DB, name); err != nil {
			return InstallResult{}, err
		}
		m.inst.setRecord(name, nil)
		res.Changed = true
		defer func() {
			if e, ok := m.entry(name); !ok || e.bundle != b {
				m.inst.setRecord(name, &rec)
				if err := saveInstallRow(context.WithoutCancel(ctx), m.opts.DB, name, rec); err != nil {
					m.log.Warn("plugin: restoring removal preference", "name", name, "err", err)
				}
			}
		}()
	}
	if err := m.reloadLocked(ctx); err != nil {
		return InstallResult{}, err
	}
	if e, ok := m.entry(name); !ok || e.bundle != b {
		return InstallResult{}, fmt.Errorf("%w: %s conflicts with a local installation", ErrFailedPrecondition, name)
	}
	return m.finishLocked(ctx, req, res, name)
}

// CopyBundled writes an independent source tree and links it as a disabled
// dev plugin. It cannot replace another identity or reuse its saved state.
func (m *Manager) CopyBundled(ctx context.Context, name, as, parent string) (Plugin, error) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if m.isClosed() {
		return Plugin{}, ErrClosed
	}
	e, ok := m.entry(name)
	if !ok || e.bundle == nil {
		return Plugin{}, fmt.Errorf("%w: no installed bundled plugin %q", ErrNotFound, name)
	}
	if as == "" {
		as = "my-" + name
	}
	if !registry.ValidName(as) {
		return Plugin{}, fmt.Errorf("%w: invalid plugin name %q", ErrInvalidArgument, as)
	}
	rows, err := loadRows(ctx, m.opts.DB)
	if err != nil {
		return Plugin{}, err
	}
	_, hasRow := rows[as]
	_, recorded := m.inst.record(as)
	_, statErr := os.Lstat(filepath.Join(m.opts.Dir, as))
	_, dataErr := os.Lstat(filepath.Join(m.opts.DataDir, as))
	secrets, err := listSecrets(ctx, m.opts.DB, as)
	if err != nil {
		return Plugin{}, err
	}
	if m.bundles[as] != nil || hasRow || recorded || !os.IsNotExist(statErr) || !os.IsNotExist(dataErr) || len(secrets) > 0 || m.ownedThreads(as) > 0 {
		return Plugin{}, fmt.Errorf("%w: plugin name %q is already in use or has saved data. Choose a different plugin ID", ErrFailedPrecondition, as)
	}
	if parent == "" {
		parent = m.opts.Home
	}
	real, err := filepath.EvalSymlinks(parent)
	if err != nil || !filepath.IsAbs(real) || (m.opts.Home != "" && !fsx.Within(m.opts.Home, real)) {
		return Plugin{}, fmt.Errorf("%w: choose an existing folder inside your home directory", ErrInvalidArgument)
	}
	dir := filepath.Join(real, pluginscaffold.DirPrefix+as)
	if err := m.refuseInsidePlugins(dir); err != nil {
		return Plugin{}, err
	}
	if m.opts.WriteRefused != nil && m.opts.WriteRefused(dir) {
		return Plugin{}, fmt.Errorf("%w: %s is in Code Foundry's own folder: choose a folder of your own", ErrInvalidArgument, dir)
	}
	manifest, err := e.bundle.copyManifest(as)
	if err != nil {
		return Plugin{}, err
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		if os.IsExist(err) {
			return Plugin{}, fmt.Errorf("%w: %s already exists. Choose another plugin ID or parent folder", ErrFailedPrecondition, dir)
		}
		return Plugin{}, fmt.Errorf("%w: could not create %s. Check the parent folder and its write permissions", ErrFailedPrecondition, dir)
	}
	if err := m.writeCopy(dir, e.bundle.source, manifest); err != nil {
		return Plugin{}, err
	}
	result, err := m.installLinkLocked(ctx, dir, InstallRequest{Ref: dir})
	if err != nil {
		return Plugin{}, fmt.Errorf("created %s but could not link it: %w", dir, err)
	}
	return result.Plugin, nil
}

// writeCopy writes the copy of source into dir, which CopyBundled made, with manifest as
// its plugin.json. A thread may have chosen the parent and can write there, so the folder
// is written through as it was opened: a link put in it leads nowhere out of it, and what
// is opened is asked about again (WriteRefused) and has to be what dir names now.
func (m *Manager) writeCopy(dir string, source fs.FS, manifest []byte) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fmt.Errorf("copy to %s: %w", dir, err)
	}
	defer func() { _ = root.Close() }()
	held, err := root.Stat(".")
	named, nerr := os.Stat(dir)
	if err != nil || nerr != nil || !os.SameFile(held, named) || m.opts.WriteRefused != nil && m.opts.WriteRefused(dir) {
		return fmt.Errorf("%w: %s changed while it was made, or is in Code Foundry's own folder: choose a folder of your own", ErrInvalidArgument, dir)
	}
	files := map[string][]byte{pluginsdk.ManifestFile: manifest}
	// Give TypeScript authors the same declarations and dependencies as
	// plugin new. Keep any package-specific build instructions intact.
	if _, err := fs.Stat(source, "tsconfig.json"); err == nil {
		types, deps, err := pagelib.PluginTypes()
		if err != nil {
			return err
		}
		for file, data := range map[string][]byte{"sdk.d.ts": types, "package.json": deps} {
			if _, err := fs.Stat(source, file); errors.Is(err, fs.ErrNotExist) {
				files[file] = data
			}
		}
	}
	err = fs.WalkDir(source, ".", func(p string, d fs.DirEntry, err error) error {
		switch {
		case err != nil:
			return err
		case d.IsDir():
			return root.MkdirAll(p, 0o700)
		case p == pluginsdk.ManifestFile:
			return nil
		}
		data, err := fs.ReadFile(source, p)
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		return root.WriteFile(p, data, 0o600|info.Mode()&0o100) // as os.CopyFS keeps the owner's execute bit
	})
	if err != nil {
		return fmt.Errorf("copy to %s: %w", dir, err)
	}
	for file, data := range files {
		if err := root.WriteFile(file, data, 0o600); err != nil {
			return fmt.Errorf("copy to %s: %w", dir, err)
		}
	}
	return nil
}

// Preserve author-supplied metadata when rewriting the package identity.
func (b *bundle) copyManifest(as string) ([]byte, error) {
	data, err := fs.ReadFile(b.source, pluginsdk.ManifestFile)
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	const maxDisplayName = 60 // as LoadManifest has it
	display := []rune("My " + displayName(b.manifest))
	fields["name"], _ = json.Marshal(as)
	fields["displayName"], _ = json.Marshal(string(display[:min(len(display), maxDisplayName)]))
	data, err = json.MarshalIndent(fields, "", "  ")
	if err != nil {
		return nil, err
	}
	if _, _, err := pluginsdk.LoadManifest(data); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidArgument, err)
	}
	return append(data, '\n'), nil
}
