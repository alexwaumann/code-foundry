package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// completionHome is a home directory with a git project "proj" (skills, a command, an
// ignored file), a project without git "plain", user skills, and a directory outside.
func completionHome(t *testing.T) (root, outside string, c codefoundryv1connect.FilesystemServiceClient) {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root, outside = filepath.Join(base, "home"), filepath.Join(base, "outside")
	files := map[string]string{
		"proj/.gitignore":                          "*.log\n",
		"proj/README.md":                           "x\n",
		"proj/src/index.ts":                        "x\n",
		"proj/debug.log":                           "x\n",
		"proj/.claude/skills/demo/SKILL.md":        "---\ndescription: A demo skill.\n---\n",
		"proj/.claude/commands/fix.md":             "Fix the bug.\n",
		"plain/notes.md":                           "x\n",
		"plain/.claude/skills/plainskill/SKILL.md": "---\ndescription: Plain.\n---\n",
		".claude/skills/commit/SKILL.md":           "---\ndescription: Commit.\n---\n",
		".claude/commands/user-cmd.md":             "User command.\n",
		".claude/commands/nested/skip.md":          "Not listed for the user.\n",
		"app/.claude/skills/hello/SKILL.md":        "---\ndescription: A plugin's.\n---\n",
		"app/.claude/skills/demo/SKILL.md":         "---\ndescription: Named like the project's.\n---\n",
		"app/.claude/skills/lead/SKILL.md":         "---\ndescription: Claude's alone.\nuser-invocable: false\n---\n",
		"../outside/x.md":                          "x\n",
	}
	for p, s := range files {
		full := filepath.Join(root, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	proj := filepath.Join(root, "proj")
	for _, args := range [][]string{
		{"init", "-q"},
		{"add", "."},
		{"-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init"},
	} {
		cmd := exec.Command("git", append([]string{"-C", proj}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}

	fake := &projectList{}
	fake.Put(project.Project{ID: "p", Name: "proj", Path: proj, Git: true, Worktrees: []project.Worktree{{ProjectID: "p", Path: proj, IsMain: true}}})
	plain := filepath.Join(root, "plain")
	fake.Put(project.Project{ID: "n", Name: "plain", Path: plain, Worktrees: []project.Worktree{{ProjectID: "n", Path: plain, IsMain: true}}})

	route := NewFilesystem(root, fake, testGrants(root)).WithAppSkills(filepath.Join(root, "app")).Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return root, outside, codefoundryv1connect.NewFilesystemServiceClient(srv.Client(), srv.URL)
}

func TestFilesystemListSkills(t *testing.T) {
	root, outside, c := completionHome(t)
	// A checkout with a skill that cannot be read.
	locked := filepath.Join(root, "locked")
	if err := os.MkdirAll(filepath.Join(locked, ".claude", "skills", "hidden"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(locked, ".claude", "skills", "hidden", "SKILL.md"), []byte("---\ndescription: Hidden.\n---\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(locked, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(locked, 0o755) })
	type item struct {
		name, desc   string
		scope        v1.SkillScope
		project, rel string
	}
	P, U, A := v1.SkillScope_SKILL_SCOPE_PROJECT, v1.SkillScope_SKILL_SCOPE_USER, v1.SkillScope_SKILL_SCOPE_APP
	tests := []struct {
		name string
		req  *v1.ListSkillsRequest
		want []item
		code connect.Code
	}{
		{name: "project main worktree", req: &v1.ListSkillsRequest{Sources: []*v1.SkillSource{{ProjectId: "p"}}}, want: []item{
			{"demo", "A demo skill.", P, "p", "proj/.claude/skills/demo/SKILL.md"},
			{"fix", "Fix the bug.", P, "p", "proj/.claude/commands/fix.md"},
		}},
		{name: "sources in request order, user last", req: &v1.ListSkillsRequest{
			Sources:     []*v1.SkillSource{{ProjectId: "n"}, {ProjectId: "p", Path: filepath.Join(root, "proj")}},
			IncludeUser: true,
		}, want: []item{
			{"plainskill", "Plain.", P, "n", "plain/.claude/skills/plainskill/SKILL.md"},
			{"demo", "A demo skill.", P, "p", "proj/.claude/skills/demo/SKILL.md"},
			{"fix", "Fix the bug.", P, "p", "proj/.claude/commands/fix.md"},
			{"commit", "Commit.", U, "", ".claude/skills/commit/SKILL.md"},
			{"user-cmd", "User command.", U, "", ".claude/commands/user-cmd.md"},
		}},
		{name: "user only", req: &v1.ListSkillsRequest{IncludeUser: true}, want: []item{
			{"commit", "Commit.", U, "", ".claude/skills/commit/SKILL.md"},
			{"user-cmd", "User command.", U, "", ".claude/commands/user-cmd.md"},
		}},
		{name: "the app's and the plugins' last, but one whose name the project's has and one only Claude loads", req: &v1.ListSkillsRequest{
			Sources: []*v1.SkillSource{{ProjectId: "p"}}, IncludeApp: true,
		}, want: []item{
			{"demo", "A demo skill.", P, "p", "proj/.claude/skills/demo/SKILL.md"},
			{"fix", "Fix the bug.", P, "p", "proj/.claude/commands/fix.md"},
			{"hello", "A plugin's.", A, "", "app/.claude/skills/hello/SKILL.md"},
		}},
		{name: "the app's without a project", req: &v1.ListSkillsRequest{IncludeApp: true}, want: []item{
			{"demo", "Named like the project's.", A, "", "app/.claude/skills/demo/SKILL.md"},
			{"hello", "A plugin's.", A, "", "app/.claude/skills/hello/SKILL.md"},
		}},
		{name: "unknown project is skipped", req: &v1.ListSkillsRequest{Sources: []*v1.SkillSource{{ProjectId: "zz"}}}},
		{name: "bad sources are skipped, the good one and the user's listed", req: &v1.ListSkillsRequest{
			Sources: []*v1.SkillSource{
				{ProjectId: "p", Path: filepath.Join(root, "gone")}, // a removed worktree
				{ProjectId: "zz"}, // a removed project
				{ProjectId: "p", Path: filepath.Join(root, "locked")}, // unreadable
				{ProjectId: "p"},
			},
			IncludeUser: true,
		}, want: []item{
			{"demo", "A demo skill.", P, "p", "proj/.claude/skills/demo/SKILL.md"},
			{"fix", "Fix the bug.", P, "p", "proj/.claude/commands/fix.md"},
			{"commit", "Commit.", U, "", ".claude/skills/commit/SKILL.md"},
			{"user-cmd", "User command.", U, "", ".claude/commands/user-cmd.md"},
		}},
		{name: "missing project id", req: &v1.ListSkillsRequest{Sources: []*v1.SkillSource{{Path: root}}}, code: connect.CodeInvalidArgument},
		{name: "outside home", req: &v1.ListSkillsRequest{Sources: []*v1.SkillSource{{ProjectId: "p", Path: outside}}}, code: connect.CodeInvalidArgument},
		{name: "relative path", req: &v1.ListSkillsRequest{Sources: []*v1.SkillSource{{ProjectId: "p", Path: "proj"}}}, code: connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := c.ListSkills(context.Background(), connect.NewRequest(tt.req))
			if tt.code != 0 {
				if connect.CodeOf(err) != tt.code {
					t.Fatalf("err = %v, want code %v", err, tt.code)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			var got []item
			for _, s := range res.Msg.GetSkills() {
				rel, _ := filepath.Rel(root, s.GetPath())
				got = append(got, item{s.GetName(), s.GetDescription(), s.GetScope(), s.GetProjectId(), rel})
			}
			if !slices.Equal(got, tt.want) {
				t.Fatalf("skills = %v\nwant %v", got, tt.want)
			}
		})
	}
}

func TestFilesystemSearchFiles(t *testing.T) {
	root, outside, c := completionHome(t)
	// A link under home to a directory outside it, and one to a checkout inside.
	for link, target := range map[string]string{"escape": outside, "projlink": filepath.Join(root, "proj")} {
		if err := os.Symlink(target, filepath.Join(root, link)); err != nil {
			t.Fatal(err)
		}
	}
	tests := []struct {
		name          string
		req           *v1.SearchFilesRequest
		want          []string // "/" suffix for directories
		wantTruncated bool
		code          connect.Code
	}{
		{name: "git: tracked files", req: &v1.SearchFilesRequest{ProjectId: "p", Query: "index"}, want: []string{"src/index.ts"}},
		{name: "git: directories", req: &v1.SearchFilesRequest{ProjectId: "p", Query: "src"}, want: []string{"src/", "src/index.ts"}},
		{name: "git: ignored files excluded", req: &v1.SearchFilesRequest{ProjectId: "p", Query: "debug"}},
		{name: "git: empty query, limited", req: &v1.SearchFilesRequest{ProjectId: "p", Limit: 2},
			want: []string{".claude/", ".gitignore"}, wantTruncated: true},
		{name: "explicit path", req: &v1.SearchFilesRequest{ProjectId: "p", Path: filepath.Join(root, "proj"), Query: "readme"},
			want: []string{"README.md"}},
		{name: "no git: walk skips dot-directories", req: &v1.SearchFilesRequest{ProjectId: "n", Query: "md"},
			want: []string{"notes.md"}},
		{name: "unknown project", req: &v1.SearchFilesRequest{ProjectId: "zz"}, code: connect.CodeNotFound},
		{name: "missing project id", req: &v1.SearchFilesRequest{Query: "x"}, code: connect.CodeInvalidArgument},
		{name: "outside home", req: &v1.SearchFilesRequest{ProjectId: "p", Path: outside}, code: connect.CodeInvalidArgument},
		{name: "symlink under home to outside", req: &v1.SearchFilesRequest{ProjectId: "p", Path: filepath.Join(root, "escape")}, code: connect.CodeInvalidArgument},
		{name: "dot-dot out of home", req: &v1.SearchFilesRequest{ProjectId: "p", Path: root + "/proj/../../outside"}, code: connect.CodeInvalidArgument},
		{name: "symlink to a checkout under home", req: &v1.SearchFilesRequest{ProjectId: "p", Path: filepath.Join(root, "projlink"), Query: "readme"},
			want: []string{"README.md"}},
		{name: "missing checkout", req: &v1.SearchFilesRequest{ProjectId: "p", Path: filepath.Join(root, "gone")}, code: connect.CodeNotFound},
		{name: "a file is not a checkout", req: &v1.SearchFilesRequest{ProjectId: "p", Path: filepath.Join(root, "proj", "README.md")}, code: connect.CodeInvalidArgument},
		{name: "negative limit", req: &v1.SearchFilesRequest{ProjectId: "p", Limit: -1}, code: connect.CodeInvalidArgument},
		{name: "eight words", req: &v1.SearchFilesRequest{ProjectId: "p", Query: "i n d e x t s s"}, want: []string{"src/index.ts"}},
		{name: "nine words", req: &v1.SearchFilesRequest{ProjectId: "p", Query: "i n d e x t s s s"}, code: connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := c.SearchFiles(context.Background(), connect.NewRequest(tt.req))
			if tt.code != 0 {
				if connect.CodeOf(err) != tt.code {
					t.Fatalf("err = %v, want code %v", err, tt.code)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			var got []string
			for _, m := range res.Msg.GetMatches() {
				p := m.GetPath()
				if m.GetIsDir() {
					p += "/"
				}
				got = append(got, p)
			}
			if !slices.Equal(got, tt.want) {
				t.Fatalf("matches = %q, want %q", got, tt.want)
			}
			if res.Msg.GetTruncated() != tt.wantTruncated {
				t.Fatalf("truncated = %v, want %v", res.Msg.GetTruncated(), tt.wantTruncated)
			}
		})
	}
}

func TestFilesystemSearchFilesSources(t *testing.T) {
	root, outside, c := completionHome(t)
	proj, plain := filepath.Join(root, "proj"), filepath.Join(root, "plain")
	if err := os.WriteFile(filepath.Join(plain, "README.md"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(proj, filepath.Join(root, "projlink")); err != nil {
		t.Fatal(err)
	}
	p := &v1.FileSource{ProjectId: "p"}
	n := &v1.FileSource{ProjectId: "n"}
	type match struct {
		project, checkout, path string // "/" suffix for directories
		pathPos, projectPos     []int32
	}
	tests := []struct {
		name          string
		req           *v1.SearchFilesRequest
		want          []match
		wantTruncated bool
		code          connect.Code
	}{
		{name: "one checkout: project and checkout filled", req: &v1.SearchFilesRequest{ProjectId: "p", Query: "index"},
			want: []match{{"p", proj, "src/index.ts", []int32{4, 5, 6, 7, 8}, nil}}},
		{name: "one list across sources, ties to the first", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{n, p}, Query: "readme"},
			want: []match{{"n", plain, "README.md", []int32{0, 1, 2, 3, 4, 5}, nil}, {"p", proj, "README.md", []int32{0, 1, 2, 3, 4, 5}, nil}}},
		{name: "the other order", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{p, n}, Query: "readme"},
			want: []match{{"p", proj, "README.md", nil, nil}, {"n", plain, "README.md", nil, nil}}},
		{name: "a project word narrows to that project", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{p, n}, Query: "plain readme"},
			want: []match{{"n", plain, "README.md", []int32{0, 1, 2, 3, 4, 5}, []int32{0, 1, 2, 3, 4}}}},
		{name: "a trailing project word", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{p, n}, Query: "index pr"},
			want: []match{{"p", proj, "src/index.ts", []int32{4, 5, 6, 7, 8}, []int32{0, 1}}}},
		{name: "one source: a space is part of the query", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{n}, Query: "plain readme"}},
		{name: "directories", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{p, n}, Query: "src"},
			want: []match{{"p", proj, "src/", nil, nil}, {"p", proj, "src/index.ts", nil, nil}}},
		{name: "files only", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{p, n}, Query: "src", FilesOnly: true},
			want: []match{{"p", proj, "src/index.ts", []int32{0, 1, 2}, nil}}},
		{name: "the limit spans sources", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{n, p}, Query: "readme", Limit: 1},
			want: []match{{"n", plain, "README.md", nil, nil}}, wantTruncated: true},
		{name: "checkout as named; the same checkout twice is searched once",
			req:  &v1.SearchFilesRequest{Sources: []*v1.FileSource{{ProjectId: "p", Path: filepath.Join(root, "projlink") + "/"}, p}, Query: "readme"},
			want: []match{{"p", filepath.Join(root, "projlink"), "README.md", nil, nil}}},
		{name: "sources and project_id", req: &v1.SearchFilesRequest{ProjectId: "p", Sources: []*v1.FileSource{p}}, code: connect.CodeInvalidArgument},
		{name: "sources and path", req: &v1.SearchFilesRequest{Path: proj, Sources: []*v1.FileSource{p}}, code: connect.CodeInvalidArgument},
		{name: "a source without a project", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{p, {Path: proj}}}, code: connect.CodeInvalidArgument},
		{name: "an unknown project", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{p, {ProjectId: "zz"}}}, code: connect.CodeNotFound},
		{name: "a source outside home", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{p, {ProjectId: "n", Path: outside}}}, code: connect.CodeInvalidArgument},
		{name: "a missing checkout", req: &v1.SearchFilesRequest{Sources: []*v1.FileSource{p, {ProjectId: "p", Path: filepath.Join(root, "gone")}}}, code: connect.CodeNotFound},
		{name: "too many sources", req: &v1.SearchFilesRequest{Sources: slices.Repeat([]*v1.FileSource{p}, 17)}, code: connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := c.SearchFiles(context.Background(), connect.NewRequest(tt.req))
			if tt.code != 0 {
				if connect.CodeOf(err) != tt.code {
					t.Fatalf("err = %v, want code %v", err, tt.code)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			ms := res.Msg.GetMatches()
			if len(ms) != len(tt.want) {
				t.Fatalf("matches = %v, want %d", ms, len(tt.want))
			}
			for i, m := range ms {
				w := tt.want[i]
				path := m.GetPath()
				if m.GetIsDir() {
					path += "/"
				}
				if m.GetProjectId() != w.project || m.GetCheckout() != w.checkout || path != w.path {
					t.Fatalf("match %d = %s %s %s, want %s %s %s", i, m.GetProjectId(), m.GetCheckout(), path, w.project, w.checkout, w.path)
				}
				if w.pathPos != nil && (!slices.Equal(m.GetPathPositions(), w.pathPos) || !slices.Equal(m.GetProjectPositions(), w.projectPos)) {
					t.Fatalf("match %d positions = %v / %v, want %v / %v", i, m.GetPathPositions(), m.GetProjectPositions(), w.pathPos, w.projectPos)
				}
			}
			if res.Msg.GetTruncated() != tt.wantTruncated {
				t.Fatalf("truncated = %v, want %v", res.Msg.GetTruncated(), tt.wantTruncated)
			}
		})
	}
}
