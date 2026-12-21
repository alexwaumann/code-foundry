package main

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestFailures(t *testing.T) {
	tests := []struct {
		name      string
		log       string
		wantNames []string
		wantLines []string
	}{
		{
			name: "go tests, subtests and their package",
			log: "=== RUN   TestA\n--- FAIL: TestA (1.20s)\n    --- FAIL: TestA/sub (0.10s)\n" +
				"FAIL\tgithub.com/alexwaumann/code-foundry/internal/store/plugin\t179.9s\nok  \tgithub.com/x/y\t0.1s\n" +
				"--- FAIL: TestB (0.01s)\n--- FAIL: TestA (1.20s)\n",
			wantNames: []string{"TestA", "TestB"},
			wantLines: []string{"--- FAIL: TestA (1.20s)", "    --- FAIL: TestA/sub (0.10s)", "FAIL\tgithub.com/alexwaumann/code-foundry/internal/store/plugin\t179.9s", "--- FAIL: TestB (0.01s)"},
		},
		{
			name:      "vitest with colour codes",
			log:       "\x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m src/a.test.tsx > posts the theme\n",
			wantNames: []string{"src/a.test.tsx > posts the theme"},
		},
		{
			name:      "a package that does not build",
			log:       "# github.com/alexwaumann/code-foundry/internal/x\nx.go:3:1: syntax error\nFAIL\tgithub.com/alexwaumann/code-foundry/internal/x [build failed]\n",
			wantNames: []string{"internal/x"},
		},
		{
			name:      "a lint error names itself before make's line",
			log:       "internal/a/a.go:10:2: this value of err is never used (SA4006)\nmake[1]: *** [go-lint] Error 1\nmake: *** [check-unlocked] Error 2\n",
			wantNames: []string{"internal/a/a.go:10:2: this value of err is never used (SA4006)"},
		},
		{
			name:      "only make's lines",
			log:       "something odd\nmake[1]: *** [frontend-check] Error 1\nmake: *** [check-unlocked] Error 2\n",
			wantNames: []string{"make frontend-check", "make check-unlocked"},
		},
		{
			name:      "a stopped sweep",
			log:       "running\n\nsweep: it ran past the limit of 1h30m0s; the check was stopped\n",
			wantNames: []string{"sweep: it ran past the limit of 1h30m0s; the check was stopped"},
		},
		{name: "nothing failed", log: "ok\n"},
		{
			name:      "the sweep's own last line is not a failure",
			log:       "--- FAIL: TestA (0.1s)\n\nsweep: red after 5m17s\n",
			wantNames: []string{"TestA"},
			wantLines: []string{"--- FAIL: TestA (0.1s)"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			names, lines := failures([]byte(tt.log))
			if strings.Join(names, "|") != strings.Join(tt.wantNames, "|") {
				t.Errorf("names = %q, want %q", names, tt.wantNames)
			}
			if tt.wantLines != nil && strings.Join(lines, "|") != strings.Join(tt.wantLines, "|") {
				t.Errorf("lines = %q, want %q", lines, tt.wantLines)
			}
			for _, l := range lines {
				if strings.Contains(l, "\x1b") {
					t.Errorf("line keeps a colour code: %q", l)
				}
			}
		})
	}
}

func TestDescribe(t *testing.T) {
	tree := "0123456789abcdef0123456789abcdef01234567"
	many := []string{}
	for i := range 30 {
		many = append(many, "TestSomethingLong"+strings.Repeat("x", i%5))
	}
	tests := []struct {
		name  string
		green bool
		names []string
		want  string
	}{
		{name: "green names the whole tree", green: true, want: "tree " + tree},
		{name: "red names what failed", names: []string{"TestA", "TestB"}, want: "TestA, TestB · tree 012345678"},
		{name: "red with no name", want: "red · tree 012345678"},
		{name: "too many: a count of the rest", names: many},
		{name: "one name too long is cut", names: []string{strings.Repeat("y", 200), "TestB"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := describe(tt.green, tree, tt.names)
			if tt.want != "" && got != tt.want {
				t.Errorf("describe = %q, want %q", got, tt.want)
			}
			if n := utf8.RuneCountInString(got); n > 140 {
				t.Errorf("describe is %d characters: %q", n, got)
			}
			if !tt.green && !strings.HasSuffix(got, " · tree 012345678") {
				t.Errorf("describe lacks the tree: %q", got)
			}
			if len(tt.names) > 3 && !strings.Contains(got, " +") {
				t.Errorf("describe lacks a count of the rest: %q", got)
			}
		})
	}
}

func TestMergedAndFixes(t *testing.T) {
	subjects := "Merge pull request #12 from o/fix/main-red-abcdef012\nfix(x): a\nMerge pull request #13 from o/feat/thing\nMerge pull request #14 from o/fix/main-red-123456789\n"
	merged := mergedPRs(subjects)
	if want := "- #12 (`fix/main-red-abcdef012`)|- #13 (`feat/thing`)|- #14 (`fix/main-red-123456789`)"; strings.Join(merged, "|") != want {
		t.Fatalf("merged = %q", merged)
	}
	tests := []struct {
		branch string
		want   int
	}{{"main", 2}, {"local-sweep/test", 0}}
	for _, tt := range tests {
		c := defaults()
		c.Branch = tt.branch
		if got := countFixes(c, merged); got != tt.want {
			t.Errorf("countFixes(%s) = %d, want %d", tt.branch, got, tt.want)
		}
	}
	c := defaults()
	c.Branch = "local-sweep/test"
	if got := countFixes(c, mergedPRs("Merge pull request #2 from o/local-sweep/test-fix-abc\n")); got != 1 {
		t.Errorf("a scratch branch's fix is not counted: %d", got)
	}
}

func TestRedBodyPublishesNoHome(t *testing.T) {
	home, _ := os.UserHomeDir()
	c := defaults()
	r := &result{SHA: "0123456789", Tree: "abcdefabcdef", Took: "3m", Log: filepath.Join(home, "Library/Logs/x.log"),
		Failing: []string{"TestA"}, Since: "fedcba9876", Merged: []string{"- #1 (`a`)"}}
	body := redBody(c, r, []string{"--- FAIL: TestA " + filepath.Join(home, "repo/a_test.go")})
	if strings.Contains(body, home+"/") {
		t.Errorf("the body names the home folder:\n%s", body)
	}
	for _, want := range []string{"`~/Library/Logs/x.log`", "Failing: TestA", "Merged since the last green sweep (fedcba987):\n\n- #1 (`a`)", "Sweep coordinator: main"} {
		if !strings.Contains(body, want) {
			t.Errorf("the body lacks %q:\n%s", want, body)
		}
	}
}

func TestMessage(t *testing.T) {
	c := defaults()
	c.State = "/s"
	red := &result{SHA: "0123456789abc", Tree: "t", Took: "3m", Log: "/l.log", Issue: "https://i/1", Failing: []string{"TestA"},
		Since: "fedcba9876", Merged: []string{"- #1 (`fix/main-red-x`)", "- #2 (`b`)"}, Fixes: 1}
	tests := []struct {
		name   string
		r      *result
		want   []string
		absent []string
	}{
		{
			name: "red",
			r:    red,
			want: []string{"Red sweep of `main` at 0123456789abc", "git show 0123456789abc:scripts/sweep/coordinator.md", "scripts/sweep/reviewer.md",
				"fix branches start `fix/main-red-`", "Issue: https://i/1", "Log: /l.log", "Failing: TestA",
				"  - #1 (`fix/main-red-x`)\n  - #2 (`b`)", "Fixes merged since the last green sweep: 1 of at most 2."},
			absent: []string{"That is the limit"},
		},
		{
			name: "red at the limit",
			r:    func() *result { r := *red; r.Fixes = 2; return &r }(),
			want: []string{"2 of at most 2. That is the limit: start no other fix"},
		},
		{
			name:   "green",
			r:      &result{SHA: "0123456789abc", Tree: "t", Took: "3m", Log: "/l.log", Green: true},
			want:   []string{"Green sweep of `main` at 0123456789abc: the red stretch is over", "the tip release of this commit has started"},
			absent: []string{"Failing", "Fixes merged"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := message(c, tt.r)
			for _, w := range tt.want {
				if !strings.Contains(got, w) {
					t.Errorf("message lacks %q:\n%s", w, got)
				}
			}
			for _, w := range tt.absent {
				if strings.Contains(got, w) {
					t.Errorf("message has %q:\n%s", w, got)
				}
			}
		})
	}
}

// fakeRunner answers commands by their first words and records every call.
type fakeRunner struct {
	answers map[string]fakeAnswer
	calls   []string
	stdins  []string
}

type fakeAnswer struct {
	out string
	err error
}

func (f *fakeRunner) out(_ context.Context, _, stdin, name string, args ...string) (string, error) {
	call := strings.Join(append([]string{name}, args...), " ")
	f.calls = append(f.calls, call)
	f.stdins = append(f.stdins, stdin)
	best := ""
	for k := range f.answers {
		if strings.HasPrefix(call, k) && len(k) > len(best) {
			best = k
		}
	}
	if best == "" {
		return "", nil
	}
	a := f.answers[best]
	return a.out, a.err
}

func (f *fakeRunner) check(context.Context, string, []string, io.Writer, time.Duration) (bool, error) {
	return true, nil
}

func (f *fakeRunner) called(prefix string) bool {
	for _, c := range f.calls {
		if strings.HasPrefix(c, prefix) {
			return true
		}
	}
	return false
}

func TestTell(t *testing.T) {
	gone := fakeAnswer{err: errors.New("t3 thread show: exit status 1: Thread c1 is no longer available.")}
	tests := []struct {
		name      string
		st        state
		answers   map[string]fakeAnswer
		wantSent  bool // t3 thread send to c1
		wantStart bool // t3 thread start
		wantNote  bool // a comment that the coordinator was remade
		wantTold  bool
		wantRed   bool
	}{
		{
			name:      "the first red sweep makes the coordinator",
			st:        state{Last: &result{SHA: "a"}, Red: true},
			answers:   map[string]fakeAnswer{"t3 thread start": {out: `{"threadId":"c2","link":"l"}`}},
			wantStart: true, wantTold: true, wantRed: true,
		},
		{
			name:     "a red sweep is sent to the coordinator",
			st:       state{Last: &result{SHA: "a"}, Red: true, Coordinator: &thread{ID: "c1"}},
			answers:  map[string]fakeAnswer{"t3 thread show c1": {out: `{"thread":{"archived":false}}`}},
			wantSent: true, wantTold: true, wantRed: true,
		},
		{
			name: "a sweep already told of is not sent again",
			st:   state{Last: &result{SHA: "a"}, Red: true, Told: "a", Coordinator: &thread{ID: "c1"}},
			// Told stays as it was.
			wantTold: true, wantRed: true,
		},
		{
			name:     "the green sweep after red is sent, and ends the stretch",
			st:       state{Last: &result{SHA: "b", Green: true}, Red: true, Told: "a", Coordinator: &thread{ID: "c1"}},
			answers:  map[string]fakeAnswer{"t3 thread show c1": {out: `{"thread":{"archived":false}}`}},
			wantSent: true, wantTold: true,
		},
		{
			name:     "a green sweep with no red before is not sent",
			st:       state{Last: &result{SHA: "b", Green: true}, Coordinator: &thread{ID: "c1"}},
			wantTold: true,
		},
		{
			name:      "a deleted coordinator is made again, and the issue says so",
			st:        state{Last: &result{SHA: "a"}, Red: true, Coordinator: &thread{ID: "c1"}},
			answers:   map[string]fakeAnswer{"t3 thread show c1": gone, "t3 thread start": {out: `{"threadId":"c2"}`}, "gh issue list": {out: "7 https://i/7"}},
			wantStart: true, wantNote: true, wantTold: true, wantRed: true,
		},
		{
			name:      "an archived coordinator is made again",
			st:        state{Last: &result{SHA: "a"}, Red: true, Coordinator: &thread{ID: "c1"}},
			answers:   map[string]fakeAnswer{"t3 thread show c1": {out: `{"thread":{"archived":true}}`}, "t3 thread start": {out: "started c0ffee00-0000-4000-8000-000000000000"}, "gh issue list": {out: "7 https://i/7"}},
			wantStart: true, wantNote: true, wantTold: true, wantRed: true,
		},
		{
			name:    "T3 Code not running: nothing is told, the next tick tries again",
			st:      state{Last: &result{SHA: "a"}, Red: true, Coordinator: &thread{ID: "c1"}},
			answers: map[string]fakeAnswer{"t3 thread show c1": {err: errors.New("connection refused")}},
			wantRed: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := defaults()
			c.State, c.Project = t.TempDir(), "/p"
			f := &fakeRunner{answers: tt.answers}
			s := &sweeper{cfg: c, x: f, out: io.Discard}
			st := tt.st
			told := st.Told
			_ = s.tell(context.Background(), &st)
			if got := f.called("t3 thread send c1 -"); got != tt.wantSent {
				t.Errorf("sent = %v, want %v (calls %q)", got, tt.wantSent, f.calls)
			}
			if got := f.called("t3 thread start /p - --title Sweep coordinator: main --worktree origin/main --branch sweep/coordinator-code-foundry-main --json"); got != tt.wantStart {
				t.Errorf("started = %v, want %v (calls %q)", got, tt.wantStart, f.calls)
			}
			if got := f.called("gh issue comment 7"); got != tt.wantNote {
				t.Errorf("noted = %v, want %v (calls %q)", got, tt.wantNote, f.calls)
			}
			wantTold := told
			if tt.wantTold {
				wantTold = st.Last.SHA
			}
			if st.Told != wantTold {
				t.Errorf("told = %q, want %q", st.Told, wantTold)
			}
			if st.Red != tt.wantRed {
				t.Errorf("red = %v, want %v", st.Red, tt.wantRed)
			}
			if tt.wantStart {
				if st.Coordinator == nil || st.Coordinator.ID == "c1" {
					t.Fatalf("coordinator = %+v, want the new one", st.Coordinator)
				}
				b, err := os.ReadFile(filepath.Join(c.State, "coordinator"))
				if err != nil || strings.TrimSpace(string(b)) != st.Coordinator.ID {
					t.Errorf("the coordinator file holds %q (%v), want %q", b, err, st.Coordinator.ID)
				}
			}
		})
	}
}

func TestPlist(t *testing.T) {
	c := defaults()
	c.Project, c.Path = "/p & q", "/usr/bin:/bin"
	if err := c.resolve(); err != nil {
		t.Fatal(err)
	}
	p := plist(c)
	for _, want := range []string{
		"<string>dev.code-foundry.sweep.code-foundry-main</string>",
		"<string>tick</string>",
		"<string>/p &amp; q</string>",
		"<key>StartInterval</key>\n\t<integer>120</integer>",
		"<key>RunAtLoad</key>\n\t<true/>",
		"<string>/usr/bin:/bin</string>",
		"<string>-release=true</string>",
		"code-foundry/sweep/code-foundry-main/launchd.log</string>",
	} {
		if !strings.Contains(p, want) {
			t.Errorf("plist lacks %q:\n%s", want, p)
		}
	}
	// What the agent runs parses as the same target.
	args := c.args()
	again := defaults()
	fs := newFlagSet(again)
	if err := fs.Parse(args); err != nil {
		t.Fatal(err)
	}
	if err := again.resolve(); err != nil {
		t.Fatal(err)
	}
	if again.target() != c.target() || again.Project != c.Project || again.State != c.State || again.Limit != c.Limit || again.Gap != c.Gap {
		t.Errorf("the agent's flags give %+v, want %+v", again, c)
	}
}
