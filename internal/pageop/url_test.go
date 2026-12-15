package pageop

import "testing"

func TestWebAddress(t *testing.T) {
	for raw, want := range map[string]string{
		"https://example.org":                      "https://example.org",
		"HTTPS://Example.ORG/A":                    "https://example.org/A",
		"http://localhost:5173/?a=b&c=d#e":         "http://localhost:5173/?a=b&c=d#e",
		"http://127.0.0.1:80/":                     "http://127.0.0.1:80/",
		"http://[::1]:3000/":                       "http://[::1]:3000/",
		"https://my_bucket.example.org/a%20b?x=%2": "https://my_bucket.example.org/a%20b?x=%2",
		"https://exаmple.org:444/":                 "https://xn--exmple-4nf.org:444/", // a Cyrillic а
		"https://exa\u00admple.org/":               "https://example.org/",            // a soft hyphen, which is not seen
		"https://example.org/é ü?q=é ü#é":          "https://example.org/%C3%A9%20%C3%BC?q=%C3%A9%20%C3%BC#%C3%A9",
		"https://example.org/?\u202egro":           "https://example.org/?%E2%80%AEgro",
		"https://example.org/@home?mail=a@b.c":     "https://example.org/@home?mail=a@b.c",
	} {
		if got, err := webAddress(raw); err != nil || got.String() != want {
			t.Errorf("%q is %v %v, want %s", raw, got, err, want)
		}
	}
	for _, raw := range []string{
		"", "example.org", "//example.org", "https:", "https://", "https:///x", "https://:80", "http:example.org", "http:/example.org",
		"file:///etc/passwd", "FILE:///x", "javascript:alert(1)", "java\nscript:alert(1)", "data:text/html,x", "x-man-page://ls", "vscode://file/x",
		"mailto:a@example.org", "codefoundry://x", " https://example.org", "https ://example.org", "https://a@example.org/", "https://a:b@example.org/",
		"https://:@example.org", `https://example.org\@other.org`, `https:\\example.org`, "https://example.org/\x00", "https://example.org/\nx", "https://example.org\t/",
		"https://exa mple.org/", "https://example.org:port/",
	} {
		if got, err := webAddress(raw); err == nil {
			t.Errorf("%q is %s", raw, got)
		}
	}
}
