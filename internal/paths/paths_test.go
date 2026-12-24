package paths

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestDefaultIgnoresTheOverride(t *testing.T) {
	t.Setenv(EnvHome, "")
	want, err := Resolve()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(EnvHome, "/tmp/cf-home")
	got, err := Default()
	if err != nil {
		t.Fatal(err)
	}
	if got.Home() != want.Home() {
		t.Errorf("Default() = %q, want %q", got.Home(), want.Home())
	}
}

func TestResolve(t *testing.T) {
	userHome, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name string
		env  string
		want string
	}{
		{"default", "", filepath.Join(userHome, ".code-foundry")},
		{"override", "/tmp/cf-home", "/tmp/cf-home"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv(EnvHome, tt.env)
			p, err := Resolve()
			if err != nil {
				t.Fatal(err)
			}
			if p.Home() != tt.want {
				t.Fatalf("Home() = %q, want %q", p.Home(), tt.want)
			}
		})
	}
}

func TestEnsure(t *testing.T) {
	tests := []struct {
		name    string
		home    string
		wantErr string
	}{
		{"ok", filepath.Join(t.TempDir(), "h"), ""},
		{"empty", "", "empty home"},
		{"socket too long", "/" + strings.Repeat("x", 120), "socket path"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := New(tt.home)
			err := p.Ensure()
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("Ensure() err = %v, want containing %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			for _, dir := range []string{p.Home(), p.Logs()} {
				fi, err := os.Stat(dir)
				if err != nil {
					t.Fatal(err)
				}
				if perm := fi.Mode().Perm(); perm != 0o700 {
					t.Errorf("%s perm = %o, want 700", dir, perm)
				}
			}
		})
	}
}

// Every entry of the home that Paths names is one that a sandboxed thread writes in or one that
// it does not (ThreadWrites, ThreadKept): a new one that is in neither would be open to its file
// tools without anybody having said so.
func TestEveryEntryIsWrittenOrKept(t *testing.T) {
	p := New("/h")
	var listed []string
	for _, e := range append(p.ThreadWrites(), p.ThreadKept()...) {
		listed = append(listed, strings.TrimPrefix(e, "/h/"))
	}
	v := reflect.ValueOf(p)
	for i := range v.NumMethod() {
		m, name := v.Method(i), v.Type().Method(i).Name
		if m.Type().NumIn() != 0 || m.Type().NumOut() != 1 || m.Type().Out(0).Kind() != reflect.String {
			continue
		}
		path := m.Call(nil)[0].String()
		if path == p.Home() {
			continue
		}
		top, _, _ := strings.Cut(strings.TrimPrefix(path, "/h/"), "/")
		if !slices.ContainsFunc(listed, func(e string) bool { ok, _ := filepath.Match(e, top); return ok }) {
			t.Errorf("Paths.%s (%s) is in neither ThreadWrites nor ThreadKept: say whether a sandboxed thread writes there", name, path)
		}
	}
}
