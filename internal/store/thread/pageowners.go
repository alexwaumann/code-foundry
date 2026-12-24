package thread

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"time"
)

// Pages' owners: the daemon keeps which thread owns each HTML page file, so the GUI gives a
// page its thread's bridge without the thread's log. This store says when a thread shows a
// page (AttachArtifact: artifact.attach) or its Claude writes or edits one (a Write, Edit or
// MultiEdit call that succeeded, the thread's own or a subagent's); the page store
// (internal/store/page) keeps it, latest wins. A page written any other way (a Bash
// redirect, a script) is not seen here: it is owned once it is shown.
//
// A page its Claude creates is also trusted (createdPage). Nothing else here grants trust:
// not a show, not an edit, not a transcript's replay.

// PageRecorder records thread id as the owner of the page at path, how ("shown",
// "written"); internal/store/page.Store. A path it refuses (not an HTML file under home,
// a guarded one) is not recorded and its error only logged.
type PageRecorder interface {
	Record(ctx context.Context, id, path, how string) error
	// RecordCreation trusts the page at path, which a live thread created, unless the user
	// stopped trusting it.
	RecordCreation(ctx context.Context, path string) error
}

// How a thread came to own a page (page.Shown, page.Written).
const (
	pageShown   = "shown"
	pageWritten = "written"
)

// pageRecordTimeout bounds one record: a SQLite write and a symlink resolution.
const pageRecordTimeout = 5 * time.Second

// SetPageRecorder sets where the threads' pages are recorded; nil records nothing.
func (m *Manager) SetPageRecorder(r PageRecorder) {
	if r == nil {
		m.pageRecorder.Store(nil)
		return
	}
	m.pageRecorder.Store(&r)
}

// recordPage records thread id as path's owner, how; a refusal is logged at debug (a
// thread writes many files that are no pages anyone opens).
func (m *Manager) recordPage(id, path, how string) {
	r := m.pageRecorder.Load()
	if r == nil || path == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), pageRecordTimeout)
	defer cancel()
	if err := (*r).Record(ctx, id, path, how); err != nil {
		m.log.Debug("a page's owner not recorded", "thread", id, "path", path, "how", how, "err", err)
	}
}

// recordCreation trusts the page at path, which thread id's Claude created.
func (m *Manager) recordCreation(id, path string) {
	r := m.pageRecorder.Load()
	if r == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), pageRecordTimeout)
	defer cancel()
	if err := (*r).RecordCreation(ctx, path); err != nil {
		m.log.Debug("a created page not trusted", "thread", id, "path", path, "err", err)
	}
}

// createdPage is the HTML file a finished Write call created, by its structured result (as
// it came, before the log shortens it): never by the tool's name, which an overwrite of
// someone else's file shares.
func createdPage(t *ToolCall, result []byte) string {
	path := writtenPage(t)
	if path == "" || t.Name != "Write" {
		return ""
	}
	var out struct {
		Type, FilePath string
		OriginalFile   *string
	}
	if json.Unmarshal(result, &out) != nil || out.Type != "create" || out.OriginalFile != nil || filepath.Clean(out.FilePath) != path {
		return ""
	}
	return path
}

// writtenFile is the file a finished tool call wrote, "" for any other call: a Write, Edit or
// MultiEdit of an absolute path.
func writtenFile(t *ToolCall) string {
	if t == nil || t.IsError || t.Status != ToolDone {
		return ""
	}
	return editToolPath(t.Name, []byte(t.InputJSON))
}

// writtenPage is writtenFile for an HTML file, "" for any other.
func writtenPage(t *ToolCall) string {
	if path := writtenFile(t); isPage(path) {
		return path
	}
	return ""
}

func isPage(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".html", ".htm":
		return true
	}
	return false
}

func editToolPath(name string, input []byte) string {
	switch name {
	case "Write", "Edit", "MultiEdit":
	default:
		return ""
	}
	var in struct {
		FilePath string `json:"file_path"`
	}
	if json.Unmarshal(input, &in) != nil || !filepath.IsAbs(in.FilePath) {
		return ""
	}
	return filepath.Clean(in.FilePath)
}
