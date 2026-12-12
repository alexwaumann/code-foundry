// Command pluginui checks a package against the current page contract.
// Run pluginui check [dir] or pluginui migrate [dir] in a source checkout.
// The tool never builds, starts, installs or grants access to the plugin.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pack"
)

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "pluginui:", err)
		os.Exit(1)
	}
}

func run(args []string, out io.Writer) error {
	if len(args) < 1 || len(args) > 2 || args[0] != "check" && args[0] != "migrate" {
		return fmt.Errorf("usage: pluginui check|migrate [directory]")
	}
	dir := "."
	if len(args) == 2 {
		dir = args[1]
	}
	path := filepath.Join(dir, pluginsdk.ManifestFile)
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > 1<<20 {
		return fmt.Errorf("%s must be a regular file of at most 1 MiB", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	m, warnings, err := pluginsdk.LoadManifest(data)
	if err != nil {
		return err
	}
	for _, w := range warnings {
		fmt.Fprintln(out, "warning:", w)
	}
	if len(m.Surfaces) == 0 {
		fmt.Fprintln(out, "Backend only. No UI version is needed.")
		return nil
	}
	if m.LegacyUI() && !m.FrontendOnly() {
		for _, s := range m.Surfaces {
			fmt.Fprintf(out, "%s: ", s.ID)
			if s.Entry == "" {
				fmt.Fprintf(out, "create ui/%s.html and declare its entry. ", s.ID)
			}
			fmt.Fprintln(out, "Publish data and named operations with Host.UpdatePage. Render with cfView.subscribe and invoke with cfView.act.")
		}
		return fmt.Errorf("migrate every surface before setting uiVersion to %d. The executable and manifest were left unchanged", pluginsdk.UIVersion)
	}
	if _, err := pack.ReadFrontend(dir, m); err != nil {
		return err
	}
	if !m.LegacyUI() {
		fmt.Fprintf(out, "%s: UI %d manifest and packaged assets passed.\n", m.Name, m.UIVersion)
		if !m.FrontendOnly() {
			fmt.Fprintln(out, "Run plugin dev and plugin surface --model to verify the backend publishes UI 2 updates.")
		}
		return nil
	}
	if args[0] == "check" {
		return fmt.Errorf("%s: legacy frontend. Run pluginui migrate to set uiVersion to %d", m.Name, pluginsdk.UIVersion)
	}
	// Preserve extension fields and exact numbers. Validate before replacing
	// the manifest, even when migrating an already packaged frontend.
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	fields["uiVersion"] = json.RawMessage(fmt.Sprint(pluginsdk.UIVersion))
	next, err := json.MarshalIndent(fields, "", "  ")
	if err != nil {
		return err
	}
	if _, _, err := pluginsdk.LoadManifest(next); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".pluginui-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = f.Chmod(info.Mode().Perm()); err == nil {
		_, err = f.Write(append(next, '\n'))
	}
	if closeErr := f.Close(); err != nil {
		return err
	} else if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(f.Name(), path); err != nil {
		return err
	}
	fmt.Fprintf(out, "%s: migrated the frontend to UI %d. Review the manifest diff and run plugin dev.\n", m.Name, pluginsdk.UIVersion)
	return nil
}
