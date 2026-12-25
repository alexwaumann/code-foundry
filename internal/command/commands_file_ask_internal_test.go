package command

import "testing"

// The thread hears the path as the user sees it in the tab: in its checkout when the tab has a
// project, else from home.
func TestSavedMessage(t *testing.T) {
	t.Setenv("HOME", "/Users/me")
	tests := []struct {
		name, path, project, base, want string
	}{
		{"a project's file by its path in the checkout", "/w/config/.env", "repo", "/w", "I saved config/.env. Continue without reading its values."},
		{"a file outside the checkout under home", "/Users/me/.aws/credentials", "repo", "/w", "I saved ~/.aws/credentials. Continue without reading its values."},
		{"a thread without a project", "/Users/me/.aws/credentials", "", "/Users/me", "I saved ~/.aws/credentials. Continue without reading its values."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := savedMessage(fileAsk{path: tt.path, project: tt.project, base: tt.base}); got != tt.want {
				t.Errorf("savedMessage = %q, want %q", got, tt.want)
			}
		})
	}
}
