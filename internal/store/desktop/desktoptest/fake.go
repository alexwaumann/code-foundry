// Package desktoptest provides an in-memory desktop.Store for tests of code that opens
// things in other apps.
package desktoptest

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/desktop"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/operation/operationtest"
)

// Fake is an in-memory desktop.Store: it opens nothing, and every launch finishes at once
// (operationtest.Fake).
type Fake struct {
	*operationtest.Fake
	// Apps is what EditorApps returns.
	Apps []desktop.EditorApp
	// Icons maps a bundle id to the PNG AppIcons returns for it; other ids are absent.
	Icons map[string][]byte
}

var _ desktop.Store = (*Fake)(nil)

// New returns a fake recording its launches in j.
func New(j *operation.Journal) *Fake { return &Fake{Fake: operationtest.New(j)} }

// OpenEditor implements desktop.Launcher. It records "OpenEditor <dir>", plus
// " <file>:<line>" with a file and " app=<bundle id>" with an app.
func (f *Fake) OpenEditor(_ context.Context, o desktop.OpenOptions) (operation.Op, error) {
	call := "OpenEditor " + o.Dir
	if o.File != "" {
		call += fmt.Sprintf(" %s:%d", o.File, o.Line)
	}
	if o.App != "" {
		call += " app=" + o.App
	}
	return f.Do(operation.KindOpenEditor, o.Dir, call)
}

// Reveal implements desktop.Launcher. It records "Reveal <dir>", plus " <file>" with a
// file.
func (f *Fake) Reveal(_ context.Context, o desktop.OpenOptions) (operation.Op, error) {
	call := "Reveal " + o.Dir
	if o.File != "" {
		call += " " + o.File
	}
	return f.Do(operation.KindReveal, o.Dir, call)
}

// OpenURL implements desktop.Launcher.
func (f *Fake) OpenURL(_ context.Context, url string) (operation.Op, error) {
	return f.Do(operation.KindOpenURL, "", "OpenURL "+url)
}

// EditorApps implements desktop.Store: Apps. It records "EditorApps" (" refresh").
func (f *Fake) EditorApps(_ context.Context, refresh bool) []desktop.EditorApp {
	call := "EditorApps"
	if refresh {
		call += " refresh"
	}
	f.Record(call)
	return slices.Clone(f.Apps)
}

// AppIcons implements desktop.Store: the requested ids Icons has. It records
// "AppIcons <id>,<id>".
func (f *Fake) AppIcons(_ context.Context, bundleIDs []string) map[string][]byte {
	f.Record("AppIcons " + strings.Join(bundleIDs, ","))
	out := map[string][]byte{}
	for _, id := range bundleIDs {
		if png, ok := f.Icons[id]; ok {
			out[id] = png
		}
	}
	return out
}
