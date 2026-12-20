//go:build !mcp

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// addDrive adds nothing: only the build of `make gui-drive` can be driven (drive_darwin.go).
func addDrive(*application.App, *application.WebviewWindow) {}
