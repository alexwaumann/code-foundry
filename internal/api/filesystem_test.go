package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

func TestFilesystemListDirectories(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range []string{"proj/.git", "proj-wt", "other"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	fake := projecttest.New(nil)
	proj := filepath.Join(root, "proj")
	fake.Put(project.Project{ID: "p", Path: proj, Worktrees: []project.Worktree{
		{ProjectID: "p", Path: proj, IsMain: true},
		{ProjectID: "p", Path: filepath.Join(root, "proj-wt")},
	}})

	route := NewFilesystem(root, fake, testGrants(root)).Route()
	mux := http.NewServeMux()
	mux.Handle(route.Path, route.Handler)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	c := codefoundryv1connect.NewFilesystemServiceClient(srv.Client(), srv.URL)
	ctx := context.Background()

	tests := []struct {
		name, prefix string
		want         []*v1.DirectoryEntry
		completion   string
		code         connect.Code // zero: success
	}{
		{name: "home", prefix: "~/", completion: "~/", want: []*v1.DirectoryEntry{
			{Path: filepath.Join(root, "other"), Name: "other"},
			{Path: proj, Name: "proj", IsGit: true, Registered: true},
			{Path: filepath.Join(root, "proj-wt"), Name: "proj-wt", Registered: true},
		}},
		{name: "prefix", prefix: "~/P", completion: "~/proj", want: []*v1.DirectoryEntry{
			{Path: proj, Name: "proj", IsGit: true, Registered: true},
			{Path: filepath.Join(root, "proj-wt"), Name: "proj-wt", Registered: true},
		}},
		{name: "outside home", prefix: "/", code: connect.CodeInvalidArgument},
		{name: "relative", prefix: "proj", code: connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := c.ListDirectories(ctx, connect.NewRequest(&v1.ListDirectoriesRequest{Prefix: tt.prefix}))
			if tt.code != 0 {
				if connect.CodeOf(err) != tt.code {
					t.Fatalf("err = %v, want code %v", err, tt.code)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			got := res.Msg
			if got.GetCompletion() != tt.completion {
				t.Errorf("completion = %q, want %q", got.GetCompletion(), tt.completion)
			}
			if len(got.GetEntries()) != len(tt.want) {
				t.Fatalf("entries = %v, want %v", got.GetEntries(), tt.want)
			}
			for i, e := range got.GetEntries() {
				w := tt.want[i]
				if e.GetPath() != w.GetPath() || e.GetName() != w.GetName() || e.GetIsGit() != w.GetIsGit() || e.GetRegistered() != w.GetRegistered() {
					t.Errorf("entry %d = %v, want %v", i, e, w)
				}
			}
		})
	}
}

func TestProjectRegisterOutsideHome(t *testing.T) {
	fake, c := newProjectServer(t)
	fake.AllowedRoot = "/Users/me"
	_, err := c.Register(context.Background(), connect.NewRequest(&v1.RegisterProjectRequest{Path: "/opt/proj"}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("Register outside home err = %v, want InvalidArgument", err)
	}
}

func TestReadFileErrorCodes(t *testing.T) {
	tests := []struct {
		name string
		err  error
		want connect.Code
	}{
		{"outside home", fmt.Errorf("%w: /etc/hosts is outside your home directory", fsx.ErrInvalidArgument), connect.CodeInvalidArgument},
		{"macOS privacy", fmt.Errorf("wrapped: %w", fsx.ErrNotPermitted), connect.CodePermissionDenied},
		{"not writable", fmt.Errorf("wrapped: %w", fsx.ErrNotWritable), connect.CodeFailedPrecondition},
		{"disk full", fmt.Errorf("wrapped: %w", fsx.ErrDiskFull), connect.CodeResourceExhausted},
		{"anything else", errors.New("fsx: read /x: input/output error"), connect.CodeInternal},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := connect.CodeOf(fileError(tt.err)); got != tt.want {
				t.Errorf("code = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestViewableFiles(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := &Filesystem{root: root}
	for name, body := range map[string]string{"a.ts": "hello", "b.pdf": "%PDF-1.4\x00", "c.png": "\x00", "movie.mp4": "\x00", "bad.ts": "x\x00", "archive.zip": "PK", "big.pdf": ""} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Truncate(filepath.Join(root, "big.pdf"), fsx.MaxBinaryReadBytes+1); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "secret.txt")
	if err := os.WriteFile(outside, []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "link.txt")); err != nil {
		t.Fatal(err)
	}
	want := []string{"~/a.ts", "~/b.pdf", "~/c.png", "~/movie.mp4"}
	paths := append([]string{}, want...)
	paths = append(paths, root, "~/bad.ts", "~/archive.zip", "~/big.pdf", "~/missing.md", "~/link.txt", outside)
	res, err := h.ViewableFiles(t.Context(), connect.NewRequest(&v1.ViewableFilesRequest{Paths: paths}))
	if err != nil || !slices.Equal(res.Msg.Paths, want) {
		t.Fatalf("got %v, %v", res, err)
	}
	if !slices.Equal(res.Msg.Missing, []string{"~/missing.md"}) {
		t.Fatalf("unexpected inference candidates %v", res.Msg.Missing)
	}
	if _, err := h.ViewableFiles(t.Context(), connect.NewRequest(&v1.ViewableFilesRequest{Paths: make([]string, 65)})); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("oversize batch: %v", err)
	}
}

func BenchmarkViewableFiles(b *testing.B) {
	root, err := filepath.EvalSymlinks(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	_, handler := codefoundryv1connect.NewFilesystemServiceHandler(&Filesystem{root: root})
	server := httptest.NewServer(handler)
	defer server.Close()
	client := codefoundryv1connect.NewFilesystemServiceClient(server.Client(), server.URL)
	var paths []string
	for i := range 64 {
		p := filepath.Join(root, fmt.Sprintf("file%d.ts", i))
		paths = append(paths, p)
		if i%4 != 3 {
			if err := os.WriteFile(p, []byte(strings.Repeat("x", 16384)), 0600); err != nil {
				b.Fatal(err)
			}
		}
	}
	for _, n := range []int{1, 16, 64} {
		b.Run(fmt.Sprintf("batch-%d", n), func(b *testing.B) {
			for b.Loop() {
				res, err := client.ViewableFiles(b.Context(), connect.NewRequest(&v1.ViewableFilesRequest{Paths: paths[:n]}))
				if err != nil || len(res.Msg.Paths) != n-n/4 {
					b.Fatalf("unexpected result %v %v", res, err)
				}
			}
		})
	}
	b.Run("individual-16", func(b *testing.B) {
		for b.Loop() {
			for _, p := range paths[:16] {
				if _, err := client.ViewableFiles(b.Context(), connect.NewRequest(&v1.ViewableFilesRequest{Paths: []string{p}})); err != nil {
					b.Fatal(err)
				}
			}
		}
	})
}

func TestInferFilesRPC(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	projects := projecttest.New(nil)
	var sources []*v1.FileSource
	for _, name := range []string{"main", "other"} {
		dir := filepath.Join(root, name)
		if err := os.Mkdir(dir, 0755); err != nil {
			t.Fatal(err)
		}
		projects.Put(project.Project{ID: name, Path: dir})
		sources = append(sources, &v1.FileSource{ProjectId: name, Path: dir})
	}
	for i := range 51 {
		dir := filepath.Join(sources[1].Path, fmt.Sprintf("dir%02d", i))
		if err := os.Mkdir(dir, 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "thing.ts"), []byte("x"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	_, handler := codefoundryv1connect.NewFilesystemServiceHandler(NewFilesystem(root, projects, testGrants(root)))
	srv := httptest.NewServer(handler)
	defer srv.Close()
	client := codefoundryv1connect.NewFilesystemServiceClient(srv.Client(), srv.URL)
	for _, tc := range []struct {
		choices bool
		offset  uint32
		count   int
		more    bool
	}{{false, 0, 2, false}, {true, 0, 50, true}, {true, 50, 1, false}} {
		res, err := client.InferFiles(t.Context(), connect.NewRequest(&v1.InferFilesRequest{Sources: sources, Paths: []string{"thing.ts"}, Choices: tc.choices, Offset: tc.offset}))
		if err != nil {
			t.Fatal(err)
		}
		row := res.Msg.Results[0]
		if len(row.Matches) != tc.count || row.More != tc.more || row.Matches[0].ProjectId != "other" || row.Matches[0].Checkout != sources[1].Path || row.Matches[0].Path != fmt.Sprintf("dir%02d/thing.ts", tc.offset) {
			t.Fatalf("%+v: %v", tc, row)
		}
	}
	for _, p := range []string{"../thing.ts", "/thing.ts", "~/thing.ts", "x/../thing.ts", ""} {
		if _, err := client.InferFiles(t.Context(), connect.NewRequest(&v1.InferFilesRequest{Sources: sources, Paths: []string{p}})); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("accepted %q: %v", p, err)
		}
	}
}
