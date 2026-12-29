package project

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func (f compareFixture) log(t *testing.T, base, head DiffSource, skip int) CommitLog {
	t.Helper()
	l, err := f.h.store.Log(t.Context(), LogRequest{Skip: skip, CompareCommitsRequest: CompareCommitsRequest{ProjectID: f.id, Path: f.path, Base: base, Head: head}})
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func (f compareFixture) detail(t *testing.T, sha string) CommitDetail {
	t.Helper()
	c, err := f.h.store.Commit(t.Context(), CompareCommitRequest{ProjectID: f.id, Path: f.path, SHA: sha})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// The pages of a long list are git's own list, each once, with the same total and sides.
func TestLogPages(t *testing.T) {
	const commits = 2*CompareCommitsMax + 3
	f := newCompareFixture(t)
	var in strings.Builder
	for i := range commits {
		from := ""
		if i == 0 {
			from = "from refs/heads/feat/x^0\n"
		}
		fmt.Fprintf(&in, "commit refs/heads/long\ncommitter T <t@example.com> %d +0000\ndata <<E\nc%d\nE\n%s\n", 2_000_000_000+i/7, i, from)
	}
	gitStdin(t, f.path, in.String(), "fast-import", "--quiet")
	want := strings.Fields(git(t, f.path, "rev-list", "origin/main..long"))
	head := git(t, f.path, "rev-parse", "long")

	for _, warm := range []string{"cold", "from the cache"} {
		var got []string
		for pages := 0; len(got) < len(want); pages++ {
			l := f.log(t, DiffSource{Kind: SourceMergeBase}, sourceRef("long"), len(got))
			if l.Total != len(want) || l.Head.SHA != head || l.Base.SHA != git(t, f.path, "merge-base", "origin/main", "HEAD") || l.BaseRef != "origin/main" {
				t.Errorf("%s, page %d: total %d, %+v to %+v on %q", warm, pages, l.Total, l.Base, l.Head, l.BaseRef)
			}
			if len(l.Commits) == 0 || len(l.Commits) > CompareCommitsMax {
				t.Fatalf("%s, page %d has %d commits", warm, pages, len(l.Commits))
			}
			for _, c := range l.Commits {
				got = append(got, c.SHA)
			}
		}
		if !slices.Equal(got, want) {
			t.Errorf("%s: %d commits, want git's %d in its order", warm, len(got), len(want))
		}
	}
	f.h.store.compareCache.clear()
	if l := f.log(t, DiffSource{Kind: SourceMergeBase}, sourceRef("long"), len(want)+5); len(l.Commits) != 0 || l.Total != len(want) {
		t.Errorf("past the end: %d of %d", len(l.Commits), l.Total)
	}
}

// Files on disk and the index stand on HEAD, so what is staged or edited is no commit.
func TestLogSides(t *testing.T) {
	f := newCompareFixture(t)
	head, base := git(t, f.path, "rev-parse", "HEAD"), git(t, f.path, "rev-parse", "origin/main")
	mergeBase, history := DiffSource{Kind: SourceMergeBase}, strings.Fields(git(t, f.path, "rev-list", "HEAD"))
	for _, tt := range []struct {
		name             string
		base, head       DiffSource
		baseSHA, headSHA string
		want             []string
	}{
		{"the branch to the disk", mergeBase, sourceWorking, base, head, history[:1]},
		{"the branch to the index", mergeBase, sourceStaged, base, head, history[:1]},
		{"index to disk", sourceStaged, sourceWorking, head, head, nil},
		{"HEAD to the index", sourceRef("HEAD"), sourceStaged, head, head, nil},
		{"all", sourceRef(EmptyTree), sourceWorking, EmptyTree, head, history},
		{"nothing", mergeBase, sourceRef(EmptyTree), base, EmptyTree, nil},
	} {
		l := f.log(t, tt.base, tt.head, 0)
		var got []string
		for _, c := range l.Commits {
			got = append(got, c.SHA)
		}
		if !slices.Equal(got, tt.want) || l.Total != len(tt.want) || l.Base.SHA != tt.baseSHA || l.Head.SHA != tt.headSHA {
			t.Errorf("%s: %v of %d, %s to %s", tt.name, got, l.Total, l.Base.SHA, l.Head.SHA)
		}
	}
	for ref, want := range map[string]error{"nope": ErrNotFound, "--all": ErrInvalidArgument, "main..HEAD": ErrInvalidArgument} {
		_, err := f.h.store.Log(t.Context(), LogRequest{CompareCommitsRequest: CompareCommitsRequest{ProjectID: f.id, Path: f.path, Base: sourceRef(ref), Head: sourceWorking}})
		if !errors.Is(err, want) {
			t.Errorf("%s: %v", ref, err)
		}
	}
	git(t, f.path, "checkout", "-q", "--orphan", "fresh")
	if l := f.log(t, mergeBase, sourceWorking, 0); len(l.Commits) != 0 || l.Total != 0 || l.Head.SHA != "" || l.BaseRef != "" {
		t.Errorf("a branch without a commit: %+v", l)
	}
}

func TestCommitDetail(t *testing.T) {
	f := newCompareFixture(t)
	head, tree := git(t, f.path, "rev-parse", "HEAD"), git(t, f.path, "rev-parse", "HEAD^{tree}")
	if c := f.detail(t, head); c.Body != "" || c.Subject == "" {
		t.Errorf("a commit with no body: %+v", c)
	}
	c := f.detail(t, strings.TrimSpace(gitStdin(t, f.path, "one\ntwo\n\n  a list:\n\n- x\n", "commit-tree", tree, "-p", head)))
	if c.Subject != "one two" || c.Body != "a list:\n\n- x" || c.Author == "" || c.AuthorEmail == "" ||
		!slices.Equal(c.Parents, []string{head}) || time.Since(c.AuthoredAt) > time.Minute || time.Since(c.CommittedAt) > time.Minute || c.Shallow {
		t.Errorf("commit = %+v", c)
	}

	// All parents of a merge of many, and a message of any size.
	args, want := []string{"commit-tree", tree}, []string{}
	for i := range 60 {
		p := strings.TrimSpace(gitStdin(t, f.path, fmt.Sprint(i), "commit-tree", tree))
		args, want = append(args, "-p", p), append(want, p)
	}
	big := strings.TrimSpace(gitStdin(t, f.path, "s\n\n"+strings.Repeat("é", commitMessageMax), args...))
	c = f.detail(t, big)
	if !slices.Equal(c.Parents, want) {
		t.Errorf("%d parents, want %d", len(c.Parents), len(want))
	}
	if len(c.Body) > commitMessageMax || len(c.Body) < commitMessageMax-8 || !strings.HasSuffix(c.Body, "é…") || !utf8.ValidString(c.Body) {
		t.Errorf("a body of %d bytes", len(c.Body))
	}
	if l := f.log(t, sourceRef("HEAD"), sourceRef(big), 0); !slices.Equal(l.Commits[0].Parents, want) {
		t.Errorf("%d parents in the list, want %d", len(l.Commits[0].Parents), len(want))
	}

	blob := git(t, f.path, "rev-parse", "HEAD:keep.txt")
	for sha, want := range map[string]error{"": ErrInvalidArgument, "HEAD": ErrInvalidArgument, head[:12]: ErrInvalidArgument, "--output=x": ErrInvalidArgument,
		head + "^": ErrInvalidArgument, strings.ToUpper(head): ErrInvalidArgument, strings.Repeat("0", 40): ErrNotFound, blob: ErrNotFound} {
		if _, err := f.h.store.Commit(t.Context(), CompareCommitRequest{ProjectID: f.id, Path: f.path, SHA: sha}); !errors.Is(err, want) {
			t.Errorf("%q: %v", sha, err)
		}
	}
}
