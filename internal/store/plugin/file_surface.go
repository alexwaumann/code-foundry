package plugin

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// maxFilePath is the longest path of a file surface, in bytes (PATH_MAX has the NUL too).
const maxFilePath = 1023

// checkFilePath is a file surface's target: an absolute, clean path. The host makes it so; no
// page or plugin writes one.
func checkFilePath(path string) error {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || path == "/" || len(path) > maxFilePath || strings.ContainsRune(path, 0) || !utf8.ValidString(path) {
		return fmt.Errorf("%w: expected the absolute path of a file, without . or .. or a slash at its end", ErrInvalidArgument)
	}
	return nil
}

// fileSurface is a file surface's context and scope id for path, opened with uctx: the file,
// the registered checkout that holds it (whatever the tab was opened from, so a file of one
// project never says it is another's), and the tab's thread.
//
// All of that is in the scope id. The same file opened from two threads is then two instances,
// and an instance's context never changes: a page that stays up under one instance key keeps
// the thread and the checkout it was told of.
func (m *Manager) fileSurface(path string, uctx command.Context) (string, pluginsdk.UiContext, error) {
	if m.opts.FileRefused != nil && m.opts.FileRefused(path) {
		return "", pluginsdk.UiContext{}, fmt.Errorf("%w: pages may not read this file", ErrFailedPrecondition)
	}
	scope, model := m.filePlace(path, uctx)
	if model.PathInWorktree != "" {
		model.PathInWorktree = gitSpelling(model.WorktreePath, model.PathInWorktree)
	}
	return scope, model, nil
}

// filePlace is fileSurface without its check, and with PathInWorktree spelled as path is.
func (m *Manager) filePlace(path string, uctx command.Context) (string, pluginsdk.UiContext) {
	model := pluginsdk.UiContext{Path: path}
	if t, ok := m.factEnv(uctx).thread(); ok {
		model.ThreadID = t.ID
	}
	if m.opts.Facts != nil {
		model.ProjectID, model.WorktreePath, model.PathInWorktree = m.opts.Facts.Checkout(path)
	}
	b, _ := json.Marshal([3]string{model.ThreadID, model.ProjectID, model.WorktreePath})
	sum := sha256.Sum256(b)
	return fmt.Sprintf("file:%x:%s", sum[:6], path), model
}

// gitSpelling is file, a path in the checkout at dir, as Git lists it: the case that is on
// disk, and NFC, which Git on a Mac takes names for (core.precomposeunicode).
func gitSpelling(dir, file string) string {
	names := strings.Split(fsx.OnDiskPath(filepath.Join(dir, file)), "/")
	return norm.NFC.String(strings.Join(names[len(names)-1-strings.Count(file, "/"):], "/"))
}

// fileMoved reports whether the place of a file surface's file is another one than when the
// instance was made: a project or a worktree was added or removed around it, or its thread
// is gone. What the instance says is then wrong, and no longer changes.
func (h *surfaceHub) fileMoved(in *instance) bool {
	in.mu.Lock()
	path, uctx := in.pctx.Path, in.uctx
	in.mu.Unlock()
	if path == "" {
		return false
	}
	scope, _ := h.m.filePlace(path, uctx)
	return scope != in.scope
}
