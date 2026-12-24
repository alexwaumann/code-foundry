package appwindow

import (
	"slices"
	"testing"
)

func TestBinary(t *testing.T) {
	tests := []struct {
		name    string
		exe     string
		present []string
		want    string // "" = error
	}{
		{
			name:    "installed CLI starts its sibling",
			exe:     "/Users/a/.code-foundry/app/code-foundry",
			present: []string{"/Users/a/.code-foundry/app/Code Foundry"},
			want:    "/Users/a/.code-foundry/app/Code Foundry",
		},
		{
			name:    "sibling wins over a dev build",
			exe:     "/src/cf/bin/code-foundry",
			present: []string{"/src/cf/bin/Code Foundry", "/src/cf/gui/bin/Code Foundry"},
			want:    "/src/cf/bin/Code Foundry",
		},
		{
			name:    "repo CLI starts the dev build",
			exe:     "/src/cf/bin/code-foundry",
			present: []string{"/src/cf/gui/bin/Code Foundry"},
			want:    "/src/cf/gui/bin/Code Foundry",
		},
		{
			name:    "an installed app elsewhere is not searched for",
			exe:     "/usr/local/bin/code-foundry",
			present: []string{"/Users/a/.code-foundry/app/Code Foundry", "/Users/a/Applications/CodeFoundry.app"},
		},
		{
			name:    "a GUI from before the rename is not started",
			exe:     "/Users/a/.code-foundry/app/code-foundry",
			present: []string{"/Users/a/.code-foundry/app/CodeFoundry"},
		},
		{name: "nothing built", exe: "/src/cf/bin/code-foundry"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := Binary(tt.exe, func(p string) bool { return slices.Contains(tt.present, p) })
			if tt.want == "" {
				if err == nil {
					t.Fatalf("want error, got %s", got)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Fatalf("got  %s\nwant %s", got, tt.want)
			}
		})
	}
}

// The window is the user's: started from a thread's command, it takes none of the thread's
// environment, which would make its calls the thread's.
func TestEnv(t *testing.T) {
	got := Env([]string{
		"HOME=/Users/a", "CODE_FOUNDRY_HOME=/h", "CODE_FOUNDRY_THREAD=s-1", "CODE_FOUNDRY_TOKEN=tok",
		"CODE_FOUNDRY_ENDPOINT=http://127.0.0.1:1", "CODE_FOUNDRY_PAGES=/h/artifacts/s-1", "CODE_FOUNDRY_BIN=/old",
		"CODE_FOUNDRY_THREADS=kept",
	}, "/h/app/code-foundry")
	want := []string{"HOME=/Users/a", "CODE_FOUNDRY_HOME=/h", "CODE_FOUNDRY_THREADS=kept", "CODE_FOUNDRY_BIN=/h/app/code-foundry"}
	if !slices.Equal(got, want) {
		t.Errorf("Env =\n%q\nwant\n%q", got, want)
	}
}
