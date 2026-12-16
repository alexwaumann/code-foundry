package pageop

import "testing"

// An address tells nothing that lets somebody in, however odd the password is that was typed.
func TestWithoutLogin(t *testing.T) {
	for text, want := range map[string]string{
		"https://example.com/a.git":                            "https://example.com/a.git",
		"clone https://me:hunter2@example.com/a.git failed":    "clone https://example.com/a.git failed",
		"https://me:hun@ter2@example.com/a.git":                "https://example.com/a.git",
		"https://me:hun/ter2@example.com/a.git":                "…",
		`read "https://example.com/i.json?token=hunter2": 403`: `read "https://example.com/i.json": 403`,
		"https://example.com/i.json#hunter2":                   "https://example.com/i.json",
		"owner/repo@v1":                                        "owner/repo@v1",
	} {
		if got := withoutLogin(text); got != want {
			t.Errorf("%q: %q, want %q", text, got, want)
		}
	}
}
