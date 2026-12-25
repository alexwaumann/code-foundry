package fsx

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// A write is decided on the folder it opened and made in it. A folder on the way that becomes
// a link before it is open is checked where the link leads; once it is open, the write lands
// in the folder that was checked, wherever that is by then.
func TestWriteKeepsTheFolderItChecked(t *testing.T) {
	type moment int
	const (
		beforeOpen moment = iota
		onceOpen
	)
	tests := []struct {
		name     string
		at       moment
		existing bool // a file is there to replace
		force    bool
	}{
		{name: "before it is open, a new file", at: beforeOpen},
		{name: "before it is open, replacing", at: beforeOpen, existing: true},
		{name: "before it is open, forced", at: beforeOpen, existing: true, force: true},
		{name: "once it is open, a new file", at: onceOpen},
		{name: "once it is open, replacing", at: onceOpen, existing: true},
		{name: "once it is open, forced", at: onceOpen, existing: true, force: true},
	}
	for _, anywhere := range []bool{true, false} {
		for _, tt := range tests {
			name := tt.name
			if anywhere {
				name = "anywhere, " + name
			}
			t.Run(name, func(t *testing.T) {
				h := newWriteHome(t)
				own := h.at(".code-foundry")
				if err := os.MkdirAll(own, 0o700); err != nil {
					t.Fatal(err)
				}
				decoy := h.file(filepath.Join(own, "a.txt"), "secret", 0o600)
				ours := func(p string) bool { return Within(own, p) }
				h.w.Own, h.w.Protected = ours, ours
				sub := h.at("proj/sub")
				if err := os.MkdirAll(sub, 0o755); err != nil {
					t.Fatal(err)
				}
				p := filepath.Join(sub, "a.txt")
				req := WriteRequest{Path: p, Create: true}
				if tt.existing {
					h.file(p, "old", 0o644)
					req = h.saw(p)
					if tt.force {
						req = WriteRequest{Path: p, Force: true}
					}
				}
				req.Contents, req.Anywhere = []byte(newContents), anywhere
				moved := sub + "-moved"
				swap := func() {
					if err := os.Rename(sub, moved); err != nil {
						t.Fatal(err)
					}
					h.link(own, sub)
				}
				if tt.at == beforeOpen {
					h.w.resolved = swap
				} else {
					h.w.staged = swap
				}
				got, err := h.w.Write(req)
				if tt.at == beforeOpen {
					if !errors.Is(err, ErrInvalidArgument) {
						t.Fatalf("write: %+v, %v; want Code Foundry's own data refused", got, err)
					}
				} else {
					if err != nil || got.Conflict {
						t.Fatalf("write: %+v, %v", got, err)
					}
					if s := h.contents(filepath.Join(moved, "a.txt")); s != newContents {
						t.Errorf("the folder that was checked holds %q", s)
					}
				}
				if s := h.contents(decoy); s != "secret" {
					t.Errorf("Code Foundry's own file holds %q", s)
				}
				entries, err := os.ReadDir(own)
				if err != nil {
					t.Fatal(err)
				}
				if len(entries) != 1 {
					t.Errorf("Code Foundry's own folder holds %d files", len(entries))
				}
				if left := h.temps(); len(left) != 0 {
					t.Errorf("temp files left: %v", left)
				}
			})
		}
	}
}
