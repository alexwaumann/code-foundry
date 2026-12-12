// Package plugins embeds the executable and frontend starters used by plugin new.
// Both directories are also runnable examples (make plugins).
package plugins

import "embed"

// Minimal is the minimal example's source, under MinimalRoot: everything a plugin
// repository starts with (no go.mod: the skill has the agent make one).
//
//go:embed examples/minimal/plugin.json examples/minimal/main.go examples/minimal/main_test.go
//go:embed examples/minimal/Makefile examples/minimal/.gitignore examples/minimal/README.md examples/minimal/scripts/registry-entry.go examples/minimal/scripts/release.sh
//go:embed examples/minimal/.github/workflows/release.yml examples/minimal/.github/workflows/ci.yml
var Minimal embed.FS

// MinimalRoot is the minimal example's directory in Minimal.
const MinimalRoot = "examples/minimal"

// Pulse is the frontend-only starter. Its entire public directory is shipped.
//
//go:embed examples/pulse/plugin.json examples/pulse/tsconfig.json examples/pulse/ui
var Pulse embed.FS
