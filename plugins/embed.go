// Package plugins embeds the plugin starters and the read-only bundled catalog.
// The template sources also run directly as examples.
package plugins

import "embed"

// Minimal is the minimal example's source, under MinimalRoot: everything a plugin
// repository starts with (no go.mod: the skill has the agent make one).
//
//go:embed examples/minimal/ui
//go:embed examples/minimal/plugin.json examples/minimal/main.go examples/minimal/main_test.go
//go:embed examples/minimal/Makefile examples/minimal/.gitignore examples/minimal/README.md examples/minimal/scripts/registry-entry.go examples/minimal/scripts/release.sh
//go:embed examples/minimal/.github/workflows/release.yml examples/minimal/.github/workflows/ci.yml
var Minimal embed.FS

// MinimalRoot is the minimal example's directory in Minimal.
const MinimalRoot = "examples/minimal"

// Frontend includes only the starter sources, never installed dependencies.
//
//go:embed examples/pulse/plugin.json examples/pulse/tsconfig.json examples/pulse/ui examples/pulse/README.md
//go:embed examples/checklist/plugin.json examples/checklist/tsconfig.json examples/checklist/ui examples/checklist/README.md
var Frontend embed.FS

// Bundled contains the sources that ship with the app. Each subdirectory
// of bundled/ is an independent, frontend-only package.
//
//go:embed bundled
var Bundled embed.FS
