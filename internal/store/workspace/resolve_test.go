package workspace

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

func TestWithin(t *testing.T) {
	tmp := t.TempDir()
	for _, tt := range []struct {
		name, path, root string
		want             bool
	}{
		{"the root itself", "/src/web", "/src/web", true},
		{"inside", "/src/web/a/b", "/src/web", true},
		{"a sibling with the root as prefix", "/src/website", "/src/web", false},
		{"outside", "/src/api", "/src/web", false},
		{"under /", "/src/web", "/", true},
		{"the root in another case", "/src/web/a", "/SRC/Web", true},
		{"the path in another case", "/Src/WEB/a", "/src/web", true},
		{"uncleaned", "/src/web/../web/./a", "/src/web/", true},
		{"through a symlink", filepath.Join(tmp, "a"), realPath(tmp), true},
		{"empty path", "", "/src/web", false},
		{"empty root", "/src/web", "", false},
	} {
		if got := Within(tt.path, tt.root); got != tt.want {
			t.Errorf("%s: Within(%q, %q) = %v, want %v", tt.name, tt.path, tt.root, got, tt.want)
		}
	}
}

// A project is found by a path inside it typed in another case, as APFS finds the folder.
func TestResolveProjectByPathInAnotherCase(t *testing.T) {
	pf := projecttest.New(nil)
	pf.Put(project.Project{ID: "r-web", Name: "web", Path: "/Users/me/code/web"})
	pf.Put(project.Project{ID: "r-sub", Name: "sub", Path: "/Users/me/code/web/sub"})
	for _, tt := range []struct{ ref, want string }{
		{"/Users/me/Code/Web/src", "r-web"},
		{"/users/me/code/WEB/Sub/x", "r-sub"},
	} {
		got, err := ResolveProject(pf.Snapshot(), tt.ref)
		if err != nil || got.ID != tt.want {
			t.Errorf("ResolveProject(%q) = %q, %v; want %q", tt.ref, got.ID, err, tt.want)
		}
	}
}

// A slug folds accented Latin letters instead of dropping them, and stays ASCII.
func TestSlug(t *testing.T) {
	long := strings.Repeat("é", 70)
	tests := []struct{ name, in, want string }{
		{"plain", "Add Filter!", "add-filter"},
		{"accent", "café menu", "cafe-menu"},
		{"sharp s", "Größe", "grosse"},
		{"letters with no mark", "Ærø", "aero"},
		{"several", "naïve façade", "naive-facade"},
		{"decomposed input", "cafe\u0301 menu", "cafe-menu"},
		{"polish l", "Łódź", "lodz"},
		{"no ascii form", "фича", ""},
		{"no ascii form and a digit", "фича-2", "2"},
		{"cap after folding", long, strings.Repeat("e", 60)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Slug(tt.in); got != tt.want {
				t.Errorf("Slug(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestFold(t *testing.T) {
	tests := []struct{ in, want string }{
		{"café", "cafe"},
		{"CAFÉ", "CAFE"},
		{"Straße", "Strasse"},
		{"Œuvre", "OEuvre"},
		{"Þór", "THor"},
		{"ıi", "ii"},
		{"фича", "фича"},
		{"日本", "日本"},
		{"plain-ascii 12", "plain-ascii 12"},
	}
	for _, tt := range tests {
		if got := Fold(tt.in); got != tt.want {
			t.Errorf("Fold(%q) = %q, want %q", tt.in, got, tt.want)
		}
	}
}
