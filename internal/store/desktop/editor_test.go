package desktop

import (
	"errors"
	"os/exec"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/operation"
)

func fakeEditorEnv(env map[string]string, onPath []string, apps []EditorApp) editorEnv {
	return editorEnv{
		getenv: func(k string) string { return env[k] },
		lookPath: func(name string) (string, error) {
			if slices.Contains(onPath, name) {
				return "/bin/" + name, nil
			}
			return "", exec.ErrNotFound
		},
		apps: func() []EditorApp { return apps },
	}
}

func TestResolveEditor(t *testing.T) {
	const wt = "/w/my repo"
	tests := []struct {
		name       string
		configured string
		env        map[string]string
		onPath     []string
		apps       []EditorApp
		want       []string
		wantErr    error
	}{
		{"configured, path appended", "code -n", nil, []string{"code"}, nil, []string{"/bin/code", "-n", wt}, nil},
		{"configured with placeholder", "open -a 'Zed Preview' {path}", nil, nil, nil, []string{"open", "-a", "Zed Preview", wt}, nil},
		{"configured absolute", "/opt/x/ed --flag", nil, []string{"ed"}, nil, []string{"/opt/x/ed", "--flag", wt}, nil},
		{"configured not found stays a name", "subl", nil, nil, nil, []string{"subl", wt}, nil},
		{"configured bad quoting", "code 'oops", nil, nil, nil, nil, operation.ErrInvalidArgument},
		{"VISUAL gui editor", "", map[string]string{"VISUAL": "zed --wait", "EDITOR": "vim"}, []string{"zed", "code"}, nil, []string{"/bin/zed", "--wait", wt}, nil},
		{"EDITOR terminal editor ignored", "", map[string]string{"EDITOR": "vim"}, []string{"vim", "code"}, nil, []string{"/bin/code", wt}, nil},
		{"cursor preferred over code", "", nil, []string{"code", "cursor"}, nil, []string{"/bin/cursor", wt}, nil},
		{"editor app fallback", "", nil, nil, []EditorApp{
			{Name: "VS Code", BundleID: "com.microsoft.VSCode", Path: "/Users/me/Applications/Visual Studio Code.app"},
			{Name: "Zed", BundleID: "dev.zed.Zed", Path: "/Applications/Zed.app"},
		}, []string{"/usr/bin/open", "-a", "/Users/me/Applications/Visual Studio Code.app", wt}, nil},
		{"CLI before an editor app", "", nil, []string{"zed"}, []EditorApp{{Name: "VS Code", BundleID: "com.microsoft.VSCode", Path: "/Applications/Visual Studio Code.app"}},
			[]string{"/bin/zed", wt}, nil},
		{"nothing", "", map[string]string{"EDITOR": "nano"}, nil, nil, nil, errNoEditor},
		{"blank setting means detect", "   ", nil, []string{"zed"}, nil, []string{"/bin/zed", wt}, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := resolveEditor(tt.configured, wt, fakeEditorEnv(tt.env, tt.onPath, tt.apps))
			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("err = %v, want %v", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(got, tt.want) {
				t.Errorf("argv = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestSplitWords(t *testing.T) {
	tests := []struct {
		in   string
		want []string
		err  bool
	}{
		{"code", []string{"code"}, false},
		{"  code   -n  ", []string{"code", "-n"}, false},
		{`open -a "Visual Studio Code"`, []string{"open", "-a", "Visual Studio Code"}, false},
		{`a\ b 'c d' "e \"f\""`, []string{"a b", "c d", `e "f"`}, false},
		{`x''y`, []string{"xy"}, false},
		{"", nil, false},
		{`"open`, nil, true},
		{`'open`, nil, true},
	}
	for _, tt := range tests {
		got, err := splitWords(tt.in)
		if (err != nil) != tt.err {
			t.Errorf("splitWords(%q) err = %v, want err %v", tt.in, err, tt.err)
			continue
		}
		if !slices.Equal(got, tt.want) {
			t.Errorf("splitWords(%q) = %q, want %q", tt.in, got, tt.want)
		}
	}
}

func TestEditorArgs(t *testing.T) {
	const f = "/w/a.go"
	tests := []struct {
		name     string
		template []string
		line     int
		want     []string
	}{
		{"code at line", []string{"/opt/bin/code", PathPlaceholder}, 12, []string{"/opt/bin/code", "-g", f + ":12"}},
		{"cursor with flags", []string{"cursor", "-r", PathPlaceholder}, 3, []string{"cursor", "-r", "-g", f + ":3"}},
		{"windsurf no line", []string{"windsurf", PathPlaceholder}, 0, []string{"windsurf", f}},
		{"zed", []string{"/usr/local/bin/zed", PathPlaceholder}, 5, []string{"/usr/local/bin/zed", f + ":5"}},
		{"subl", []string{"subl", PathPlaceholder}, 5, []string{"subl", f + ":5"}},
		{"open -a", []string{"/usr/bin/open", "-a", "Visual Studio Code", PathPlaceholder}, 5, []string{"/usr/bin/open", "-a", "Visual Studio Code", f}},
		{"unknown editor", []string{"idea", PathPlaceholder}, 5, []string{"idea", f}},
		{"placeholder inside an arg", []string{"code", "--file=" + PathPlaceholder}, 2, []string{"code", "--file=" + f + ":2"}},
	}
	for _, tt := range tests {
		if got := editorArgs(tt.template, f, tt.line); !slices.Equal(got, tt.want) {
			t.Errorf("%s: got %q, want %q", tt.name, got, tt.want)
		}
	}
	// resolveEditor with the placeholder as the path is the template editorArgs fills.
	got, err := resolveEditor("code -n", PathPlaceholder, fakeEditorEnv(nil, []string{"code"}, nil))
	if err != nil || !slices.Equal(editorArgs(got, f, 4), []string{"/bin/code", "-n", "-g", f + ":4"}) {
		t.Errorf("configured template = %q, %v", got, err)
	}
}

func TestEditorName(t *testing.T) {
	tests := []struct {
		argv []string
		want string
	}{
		{[]string{"/opt/bin/zed", "/w"}, "zed"},
		{[]string{"open", "-a", "Visual Studio Code", "/w"}, "Visual Studio Code"},
		{[]string{"/usr/bin/open", "-a", "/Users/me/Applications/Visual Studio Code.app", "/w"}, "Visual Studio Code"},
	}
	for _, tt := range tests {
		if got := editorName(tt.argv); got != tt.want {
			t.Errorf("editorName(%q) = %q, want %q", tt.argv, got, tt.want)
		}
	}
}
