package main

import "testing"

func TestFilesStart(t *testing.T) {
	dirs := map[string]bool{"/Users/me": true, "/Users/me/src/app": true, "/opt/repo": true}
	isDir := func(p string) bool { return dirs[p] }
	tests := []struct{ start, want string }{
		{"", "/Users/me"},
		{"relative/dir", "/Users/me"},
		{"~/src/app", "/Users/me"},
		{"/Users/me/src/app", "/Users/me/src/app"},
		{"/Users/me/src/app/", "/Users/me/src/app"},
		{"/Users/me/src/x/../app", "/Users/me/src/app"},
		{"/Users/me/src/gone", "/Users/me"},
		{"/opt/repo", "/opt/repo"},
	}
	for _, tt := range tests {
		if got := filesStart(tt.start, "/Users/me", isDir); got != tt.want {
			t.Errorf("filesStart(%q) = %q, want %q", tt.start, got, tt.want)
		}
	}
}
