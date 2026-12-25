package main

import "testing"

func TestSaveStart(t *testing.T) {
	dirs := map[string]bool{"/": true, "/Users/me": true, "/Users/me/src": true, "/private/tmp": true}
	isDir := func(p string) bool { return dirs[p] }
	tests := []struct{ folder, want string }{
		{"/Users/me/src", "/Users/me/src"},
		{"/Users/me/src/new/deeper", "/Users/me/src"},
		{"/private/tmp/", "/private/tmp"},
		{"/nowhere/at/all", "/"},
		{"", "/Users/me"},
		{".", "/Users/me"},
		{"relative/path", "/Users/me"},
	}
	for _, tt := range tests {
		if got := saveStart(tt.folder, "/Users/me", isDir); got != tt.want {
			t.Errorf("saveStart(%q) = %q, want %q", tt.folder, got, tt.want)
		}
	}
}
