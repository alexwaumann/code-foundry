//go:build !mcp

package main

import (
	"log/slog"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// addDrive adds nothing: only the build of `make gui-drive` can be driven (drive_darwin.go). The
// app's window comes to the front as it opens.
func addDrive(*application.App, *application.WebviewWindow, *slog.Logger) {}
