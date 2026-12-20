package thread

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestSetTrusted(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		in          string
		wantChanged bool
		wantEntry   map[string]any
	}{
		{"empty object", `{}`, true, map[string]any{"hasTrustDialogAccepted": true}},
		{"null projects", `{"projects":null}`, true, map[string]any{"hasTrustDialogAccepted": true}},
		{"other projects kept", `{"projects":{"/other":{"hasTrustDialogAccepted":false}}}`, true, map[string]any{"hasTrustDialogAccepted": true}},
		{"existing entry merged", `{"projects":{"/w":{"allowedTools":["Bash"],"hasTrustDialogAccepted":false,"lastCost":1.25}}}`, true,
			map[string]any{"allowedTools": []any{"Bash"}, "hasTrustDialogAccepted": true, "lastCost": 1.25}},
		{"already trusted", `{"projects":{"/w":{"hasTrustDialogAccepted":true}}}`, false, map[string]any{"hasTrustDialogAccepted": true}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			out, changed, err := setTrusted([]byte(tt.in), "/w")
			if err != nil {
				t.Fatal(err)
			}
			if changed != tt.wantChanged {
				t.Errorf("changed = %v, want %v", changed, tt.wantChanged)
			}
			var doc struct {
				Projects map[string]map[string]any `json:"projects"`
			}
			if err := json.Unmarshal(out, &doc); err != nil {
				t.Fatalf("output is not JSON: %v\n%s", err, out)
			}
			got, _ := json.Marshal(doc.Projects["/w"])
			want, _ := json.Marshal(tt.wantEntry)
			if string(got) != string(want) {
				t.Errorf("entry = %s, want %s", got, want)
			}
			if strings.Contains(tt.in, "/other") && doc.Projects["/other"] == nil {
				t.Error("other project entry lost")
			}
		})
	}
	if _, _, err := setTrusted([]byte(`not json`), "/w"); err == nil {
		t.Error("setTrusted accepted invalid JSON")
	}
}

func TestSetTrustedPreservesUnrelatedValues(t *testing.T) {
	t.Parallel()
	in := `{"numStartups": 12, "tips": "<b>&amp;</b>", "big": 12345678901234567890, "projects": {}}`
	out, _, err := setTrusted([]byte(in), "/w")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"numStartups": 12`, `"tips": "<b>&amp;</b>"`, `"big": 12345678901234567890`} {
		if !strings.Contains(string(out), want) {
			t.Errorf("output lost %s:\n%s", want, out)
		}
	}
}

func TestTrustWorktreeFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	cfg := filepath.Join(dir, "claude.json")
	if err := os.WriteFile(cfg, []byte(`{"projects":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	wt := filepath.Join(dir, "wt")
	if err := os.Mkdir(wt, 0o755); err != nil {
		t.Fatal(err)
	}
	changed, err := trustWorktree(cfg, wt)
	if err != nil || !changed {
		t.Fatalf("trustWorktree = %v, %v", changed, err)
	}
	if changed, err := trustWorktree(cfg, wt); err != nil || changed {
		t.Fatalf("second trustWorktree = %v, %v; want unchanged", changed, err)
	}
	data, _ := os.ReadFile(cfg)
	if !strings.Contains(string(data), realPath(wt)) {
		t.Errorf("config does not key the real path %s:\n%s", realPath(wt), data)
	}
	if fi, _ := os.Stat(cfg); fi.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, want 0600", fi.Mode().Perm())
	}
	if _, err := os.Stat(cfg + ".lock"); !os.IsNotExist(err) {
		t.Errorf("lock dir left behind: %v", err)
	}
	// A stale lock (older than 10s) is taken over; a fresh one blocks until timeout.
	if err := os.Mkdir(cfg+".lock", 0o700); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Minute)
	if err := os.Chtimes(cfg+".lock", old, old); err != nil {
		t.Fatal(err)
	}
	if _, err := trustWorktree(cfg, filepath.Join(dir, "other")); err != nil {
		t.Errorf("stale lock not taken over: %v", err)
	}
}

func TestProjectSlug(t *testing.T) {
	t.Parallel()
	tests := map[string]string{
		"/Users/alex/projects/code-foundry": "-Users-alex-projects-code-foundry",
		"/Users/alex/.t3/projects/sat-prep": "-Users-alex--t3-projects-sat-prep",
		"/private/tmp/cf2a_slug test.v2":    "-private-tmp-cf2a-slug-test-v2",
	}
	for in, want := range tests {
		if got := projectSlug(in); got != want {
			t.Errorf("projectSlug(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestLaunchArgv(t *testing.T) {
	t.Parallel()
	// Every spawn speaks stream-json; the prompt is never part of argv.
	argv := func(rest ...string) []string { return append(append([]string{"claude"}, streamArgs...), rest...) }
	tests := []struct {
		name string
		l    launch
		a    spawnArgs
		want []string
		id   string
	}{
		{"new", launch{newID: "N"}, spawnArgs{model: "opus", effort: "high", perm: PermissionDefault},
			argv("--session-id", "N", "--model", "opus", "--effort", "high"), "N"},
		{"new defaults", launch{newID: "N"}, spawnArgs{}, argv("--session-id", "N"), "N"},
		{"resume", launch{resume: "R"}, spawnArgs{model: "opus", effort: "", perm: PermissionDefault}, argv("--resume", "R", "--model", "opus"), "R"},
		{"resume ignores newID", launch{resume: "R", newID: "N"}, spawnArgs{model: "", effort: "low", perm: PermissionDefault},
			argv("--resume", "R", "--effort", "low"), "R"},
		{"fork", launch{resume: "R", fork: true, newID: "N"}, spawnArgs{model: "sonnet", effort: "xhigh", perm: PermissionDefault},
			argv("--resume", "R", "--fork-session", "--session-id", "N", "--model", "sonnet", "--effort", "xhigh"), "N"},
		{"fork from a turn", launch{resume: "R", fork: true, newID: "N", at: "U"}, spawnArgs{},
			argv("--resume", "R", "--fork-session", "--resume-session-at", "U", "--session-id", "N"), "N"},
		{"supervised", launch{newID: "N"}, spawnArgs{perm: PermissionSupervised},
			argv("--session-id", "N", "--permission-mode", "manual"), "N"},
		{"accept edits", launch{newID: "N"}, spawnArgs{perm: PermissionAcceptEdits},
			argv("--session-id", "N", "--permission-mode", "acceptEdits"), "N"},
		{"auto", launch{newID: "N"}, spawnArgs{model: "opus", effort: "high", perm: PermissionAuto},
			argv("--session-id", "N", "--model", "opus", "--effort", "high", "--permission-mode", "auto"), "N"},
		{"resume keeps the mode", launch{resume: "R"}, spawnArgs{perm: PermissionAuto},
			argv("--resume", "R", "--permission-mode", "auto"), "R"},
		{"add dirs", launch{newID: "N"}, spawnArgs{perm: PermissionAuto, addDirs: []string{"/att"}},
			argv("--session-id", "N", "--permission-mode", "auto", "--add-dir", "/att"), "N"},
		{"workspace: add dirs and the prompt line", launch{newID: "N"},
			spawnArgs{perm: PermissionAuto, addDirs: []string{"/att", "/wt/api"}, appendSystemPrompt: "line"},
			argv("--session-id", "N", "--permission-mode", "auto", "--add-dir", "/att", "--add-dir", "/wt/api",
				"--append-system-prompt", "line"), "N"},
		{"workspace on resume", launch{resume: "R"}, spawnArgs{addDirs: []string{"/wt/api"}, appendSystemPrompt: "line"},
			argv("--resume", "R", "--add-dir", "/wt/api", "--append-system-prompt", "line"), "R"},
		{"session grants", launch{resume: "R"}, spawnArgs{allowedTools: []string{"Bash(git push:*)", "Read"}, disallowedTools: []string{"Write"}},
			argv("--resume", "R", "--allowedTools", "Bash(git push:*)", "Read", "--disallowedTools", "Write"), "R"},
		{"unknown mode passes nothing", launch{newID: "N"}, spawnArgs{perm: PermissionMode(9)},
			argv("--session-id", "N"), "N"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.l.argv("claude", tt.a); !slices.Equal(got, tt.want) {
				t.Errorf("argv = %q, want %q", got, tt.want)
			}
			if got := tt.l.claudeID(); got != tt.id {
				t.Errorf("claudeID = %q, want %q", got, tt.id)
			}
		})
	}
}

func TestValidateModelEffort(t *testing.T) {
	t.Parallel()
	tests := []struct {
		model, effort string
		ok            bool
	}{
		{"", "", true},
		{"opus", "high", true},
		{"claude-opus-5-5[1m]", "xhigh", true},
		{"--dangerously-skip-permissions", "", false},
		{"opus fable", "", false},
		{"opus", "extreme", false},
	}
	for _, tt := range tests {
		if err := validateModelEffort(tt.model, tt.effort); (err == nil) != tt.ok {
			t.Errorf("validateModelEffort(%q, %q) = %v, want ok=%v", tt.model, tt.effort, err, tt.ok)
		}
	}
}

func TestSlugify(t *testing.T) {
	t.Parallel()
	tests := map[string]string{
		"pong-reply-request":                 "pong-reply-request",
		"  Fix Login Bug \n":                 "fix-login-bug",
		"`add-dark-mode-toggle`":             "add-dark-mode-toggle",
		"\n\nRefactor the API client layer!": "refactor-the-api-client-layer",
		"one two three four five six seven":  "one-two-three-four-five-six",
		"Add README usage section for tests": "add-readme-usage-section-for-tests",
		"":                                   "",
		"!!!":                                "",
		"Café menu für Jürgen":               "cafe-menu-fur-jurgen",
		"фича":                               "",
	}
	for in, want := range tests {
		if got := slugify(in); got != want {
			t.Errorf("slugify(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestCleanTitle(t *testing.T) {
	t.Parallel()
	long := "Refactor the session manager so that every naming call goes through one helper"
	tests := []struct {
		name, in, want string
	}{
		{"plain title", "Fix the login redirect", "Fix the login redirect"},
		{"trailing newline and spaces", "  Add release channel switcher \n", "Add release channel switcher"},
		{"first non-empty line", "\n\n  \nFix the login redirect\nBecause it loops", "Fix the login redirect"},
		{"double quotes", `"Fix the login redirect"`, "Fix the login redirect"},
		{"curly quotes", "“Fix the login redirect”", "Fix the login redirect"},
		{"single quotes", "'Fix the login redirect'", "Fix the login redirect"},
		{"apostrophe kept", "Fix the user's session", "Fix the user's session"},
		{"backticks", "`Fix the login redirect`", "Fix the login redirect"},
		{"bold", "**Fix the login redirect**", "Fix the login redirect"},
		{"heading", "## Fix the login redirect", "Fix the login redirect"},
		{"list item", "- Fix the login redirect", "Fix the login redirect"},
		{"numbered item", "1. Fix the login redirect", "Fix the login redirect"},
		{"title label", "Title: Fix the login redirect", "Fix the login redirect"},
		{"label and quotes", `Title: "Fix the login redirect."`, "Fix the login redirect"},
		{"trailing period", "Fix the login redirect.", "Fix the login redirect"},
		{"collapsed whitespace", "Fix   the\tlogin  redirect", "Fix the login redirect"},
		{"carriage return", "Fix the login redirect\r\n", "Fix the login redirect"},
		{"kebab slug becomes words", "fix-login-redirect", "Fix login redirect"},
		{"hyphenated word kept", "Add dark-mode toggle", "Add dark-mode toggle"},
		{"single word", "Refactor", "Refactor"},
		{"non-ascii", "Añadir modo oscuro", "Añadir modo oscuro"},
		{"long cut at a word", long, "Refactor the session manager so that every naming call goes"},
		{"long single word cut", strings.Repeat("a", 80), strings.Repeat("a", 60)},
		{"empty", "", ""},
		{"only quotes and markup", "\"\"\n**\n  ", ""},
		{"a tool call", "<invoke_tool>\n<tool_name>Read</tool_name>\n</invoke_tool>", ""},
		{"a tool call block", "\n<function_calls>\n<invoke name=\"Bash\">\n<parameter name=\"command\">ls</parameter>", ""},
		{"a prefixed tool call", "<antml:invoke name=\"Read\">", ""},
		{"a tool call, empty", "<invoke/>\n<invoke>", ""},
		{"a tool call, dashed", "<invoke-tool>", ""},
		{"a tool call, its tool in the tag", "<invoke:Bash>", ""},
		{"a tool call cut short", "<invoke", ""},
		{"a tool's result", "<function_results>\nok\n</function_results>", ""},
		{"a component's name kept", "<Button> focus ring is cut off", "<Button> focus ring is cut off"},
		{"a tag inside kept", "Fix <tool_use> parsing", "Fix <tool_use> parsing"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := cleanTitle(tt.in)
			if got != tt.want {
				t.Errorf("cleanTitle(%q) = %q, want %q", tt.in, got, tt.want)
			}
			if len([]rune(got)) > maxTitleRunes {
				t.Errorf("cleanTitle(%q) is %d runes", tt.in, len([]rune(got)))
			}
		})
	}
}

func TestFirstUserText(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		line string
		want string
		ok   bool
	}{
		{"string content", `{"type":"user","message":{"role":"user","content":"reply with the single word pong"}}`, "reply with the single word pong", true},
		{"text blocks", `{"type":"user","message":{"role":"user","content":[{"type":"text","text":"fix the bug"}]}}`, "fix the bug", true},
		{"tool result", `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"ok"}]}}`, "", false},
		{"meta", `{"type":"user","isMeta":true,"message":{"role":"user","content":"x"}}`, "", false},
		{"sidechain", `{"type":"user","isSidechain":true,"message":{"role":"user","content":"x"}}`, "", false},
		{"slash command", `{"type":"user","message":{"role":"user","content":"<command-name>/model</command-name>"}}`, "", false},
		{"assistant", `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"pong"}]}}`, "", false},
		{"mode line", `{"type":"mode","mode":"normal"}`, "", false},
		{"garbage", `{`, "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := firstUserText([]byte(tt.line))
			if got != tt.want || ok != tt.ok {
				t.Errorf("firstUserText = %q, %v; want %q, %v", got, ok, tt.want, tt.ok)
			}
		})
	}
}

func TestTailerSplitsLinesAcrossReads(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	paths := ClaudePaths{Dir: filepath.Join(dir, "claude")}
	cwd := filepath.Join(dir, "wt")
	if err := os.MkdirAll(cwd, 0o755); err != nil {
		t.Fatal(err)
	}
	tl := newTailer(paths, cwd)
	defer tl.close()
	tl.follow("abc", false)
	if lines, found := tl.poll(); found || len(lines) != 0 {
		t.Fatalf("poll before file exists = %v, %v", lines, found)
	}
	pdir := paths.projectDir(cwd)
	if err := os.MkdirAll(pdir, 0o755); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(filepath.Join(pdir, "abc.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	_, _ = f.WriteString("{\"a\":1}\n{\"b\":")
	lines, found := tl.poll()
	if !found || len(lines) != 1 || string(lines[0]) != `{"a":1}` {
		t.Fatalf("poll = %q, %v", lines, found)
	}
	_, _ = f.WriteString("2}\n\n{\"c\":3}\n")
	lines, found = tl.poll()
	got := []string{}
	for _, l := range lines {
		got = append(got, string(l))
	}
	if found || !slices.Equal(got, []string{`{"b":2}`, `{"c":3}`}) {
		t.Fatalf("poll = %q, %v", got, found)
	}
	// Resuming starts at the end: existing lines are not replayed.
	tl2 := newTailer(paths, cwd)
	defer tl2.close()
	tl2.follow("abc", true)
	if lines, found := tl2.poll(); !found || len(lines) != 0 {
		t.Fatalf("fromEnd poll = %q, %v", lines, found)
	}
	_, _ = f.WriteString("{\"d\":4}\n")
	if lines, _ := tl2.poll(); len(lines) != 1 || string(lines[0]) != `{"d":4}` {
		t.Fatalf("fromEnd poll after append = %q", lines)
	}
}

// set_cwd relocated the transcript (a copy under the new cwd's dir, the old one gone):
// the tailer reads on from the same offset at the new path, without a second discovery.
func TestTailerFollowsARelocatedTranscript(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	paths := ClaudePaths{Dir: filepath.Join(dir, "claude")}
	home, wt := filepath.Join(dir, "home"), filepath.Join(dir, "wt")
	writeAt := func(cwd, text string) string {
		t.Helper()
		pdir := paths.projectDir(cwd)
		if err := os.MkdirAll(pdir, 0o755); err != nil {
			t.Fatal(err)
		}
		p := filepath.Join(pdir, "abc.jsonl")
		f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = f.Close() }()
		if _, err := f.WriteString(text); err != nil {
			t.Fatal(err)
		}
		return p
	}
	old := writeAt(home, "{\"a\":1}\n")
	tl := newTailer(paths, home)
	defer tl.close()
	tl.follow("abc", false)
	if lines, found := tl.poll(); !found || len(lines) != 1 {
		t.Fatalf("first poll = %q, %v", lines, found)
	}
	writeAt(wt, "{\"a\":1}\n")
	if err := os.Remove(old); err != nil {
		t.Fatal(err)
	}
	tl.relocated(wt)
	writeAt(wt, "{\"b\":2}\n")
	lines, found := tl.poll()
	if found || len(lines) != 1 || string(lines[0]) != `{"b":2}` {
		t.Fatalf("poll after the move = %q, %v", lines, found)
	}
	if want := filepath.Join(paths.projectDir(wt), "abc.jsonl"); tl.path != want {
		t.Errorf("path = %s, want %s", tl.path, want)
	}
	// Relocated to where it already is: nothing changes.
	tl.relocated(wt)
	if tl.f == nil || tl.moved {
		t.Error("a relocation to the same path reopened the file")
	}
}

func TestPidSessionID(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	paths := ClaudePaths{Dir: dir}
	if got := pidSessionID(paths, 42); got != "" {
		t.Errorf("missing file = %q", got)
	}
	_ = os.MkdirAll(filepath.Join(dir, "sessions"), 0o755)
	_ = os.WriteFile(paths.pidFile(42), []byte(`{"pid":42,"sessionId":"s1","cwd":"/x"}`), 0o644)
	if got := pidSessionID(paths, 42); got != "s1" {
		t.Errorf("pidSessionID = %q, want s1", got)
	}
	_ = os.WriteFile(paths.pidFile(43), []byte(`{"pid":7,"sessionId":"s1"}`), 0o644)
	if got := pidSessionID(paths, 43); got != "" {
		t.Errorf("mismatched pid = %q", got)
	}
}

// Lines over maxLineBytes are skipped whether they come in one chunk or several; the
// lines around them come whole.
func TestLineSplitter(t *testing.T) {
	t.Parallel()
	big := strings.Repeat("x", maxLineBytes/2+1)
	tests := []struct {
		name   string
		chunks []string
		want   []string
	}{
		{"lines across chunks", []string{"a\nb", "c\n\nd", "\n"}, []string{"a", "bc", "d"}},
		{"blank lines", []string{"a\n \t\n\r\nb\n"}, []string{"a", "b"}},
		{"long in one chunk", []string{"a\n" + big + big + "\nb\n"}, []string{"a", "b"}},
		{"long while buffering", []string{"a\n" + big, big, "y\nb\n"}, []string{"a", "b"}},
		{"long once its end comes", []string{"a\n" + big, big + "\nb\n"}, []string{"a", "b"}},
		{"at the limit", []string{big[:maxLineBytes/2], big[:maxLineBytes/2] + "\n"}, []string{big[:maxLineBytes/2] + big[:maxLineBytes/2]}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var sp lineSplitter
			var lines [][]byte
			for _, c := range tt.chunks {
				lines = sp.split(lines, []byte(c))
			}
			got := make([]string, len(lines))
			for i, l := range lines {
				got[i] = string(l)
			}
			if !slices.Equal(got, tt.want) {
				short := make([]string, len(got))
				for i, g := range got {
					short[i] = g[:min(len(g), 8)] + "… " + strconv.Itoa(len(g))
				}
				t.Errorf("lines %q", short)
			}
		})
	}
}
