package thread

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// recreateRefs is a mutable ref set for RefExists and FetchBranch.
type recreateRefs struct {
	mu      sync.Mutex
	refs    []string
	onFetch []string // refs a fetch of the branch finds on origin
	fetched []string // branches fetched
}

func (r *recreateRefs) set(refs, onFetch []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.refs, r.onFetch = refs, onFetch
}

func (r *recreateRefs) exists(_ context.Context, _, ref string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Contains(r.refs, ref)
}

func (r *recreateRefs) fetch(_ context.Context, _, branch string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.fetched = append(r.fetched, branch)
	return slices.Contains(r.onFetch, "refs/remotes/origin/"+branch)
}

// createdHook records WorktreeCreated calls.
type createdHook struct {
	mu    sync.Mutex
	calls []string
}

func (h *createdHook) record(threadID, projectID, worktree string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.calls = append(h.calls, threadID+" "+projectID+" "+worktree)
}

func (h *createdHook) got() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.calls)
}

// A thread whose worktree a cleanup removed gets it back, at the same path, when a
// message starts it: on the local branch, origin's, or (both gone) a new one from the
// recorded base. The conversation resumes; the timeline says what happened; the
// on-worktree-create hook runs again. Anything outside the rule keeps the refusal.
func TestSendRecreatesRemovedWorktree(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		base string // CreateOptions.NewWorktree.BaseRef
		// refs RefExists reports at the send ("<b>" is the thread's branch); onFetch are
		// what a fetch of the branch finds.
		refs, onFetch []string
		// prepare changes the setup before the send (row fields, the project).
		prepare func(e *env, rr *recreatingEnv, s Thread)
		// wantBase is the CreateWorktree BaseRef of the recreation; wantNote a part of
		// its note.
		wantBase, wantNote string
		wantFetch          bool
		// wantErr: the start fails with this in the error item; nothing is recreated
		// when wantNoCreate.
		wantErr      string
		wantNoCreate bool
	}{
		{name: "local branch", refs: []string{"refs/heads/<b>"}, wantNote: "recreated from branch <b>. Untracked and ignored files"},
		{name: "only on origin", refs: []string{"refs/remotes/origin/<b>"}, wantNote: "recreated from branch <b>."},
		{name: "on origin after a fetch", onFetch: []string{"refs/remotes/origin/<b>"}, wantFetch: true,
			wantNote: "recreated from branch <b>."},
		{name: "branch gone: from the recorded base", base: "origin/release", wantFetch: true, wantBase: "origin/release",
			wantNote: "branch <b> no longer existed, so both were recreated from origin/release. Commits made on the branch earlier are on it only if they reached origin/release"},
		{name: "branch gone, no recorded base: the default", wantFetch: true,
			prepare: func(e *env, _ *recreatingEnv, s Thread) {
				e.m.update(s.ID, true, func(r *record) { r.s.BaseRef = "" })
			},
			wantNote: "recreated from origin/main."},
		{name: "a different path is refused", refs: []string{"refs/heads/<b>"},
			prepare: func(e *env, _ *recreatingEnv, _ Thread) {
				r, _ := e.projects.Snapshot().Project("r1")
				r.GitHubSlug = "acme/moved"
				e.projects.Put(r)
			},
			wantErr: "not at the thread's"},
		{name: "a workspace reference does not stop it", refs: []string{"refs/heads/<b>"},
			prepare: func(e *env, _ *recreatingEnv, s Thread) {
				e.m.update(s.ID, true, func(r *record) { r.s.WorkspaceID = "w1" })
			},
			wantNote: "recreated from branch <b>."},
		{name: "a row without a branch keeps the refusal", refs: []string{"refs/heads/<b>"},
			prepare: func(e *env, _ *recreatingEnv, s Thread) {
				e.m.update(s.ID, true, func(r *record) { r.s.Branch = "" })
			},
			wantErr: "Claude did not start: failed precondition: working directory ", wantNoCreate: true},
		{name: "a worktree outside the worktrees root keeps the refusal", refs: []string{"refs/heads/<b>"},
			prepare: func(e *env, _ *recreatingEnv, _ Thread) { e.m.opts.WorktreeRoot = t.TempDir() },
			wantErr: "Claude did not start: failed precondition: working directory ", wantNoCreate: true},
		{name: "a project that is gone is refused", refs: []string{"refs/heads/<b>"},
			prepare: func(e *env, _ *recreatingEnv, _ Thread) {
				if err := e.projects.Unregister(context.Background(), "r1"); err != nil {
					t.Fatal(err)
				}
			},
			wantErr: "its project r1 is no longer registered", wantNoCreate: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e, re := newRecreatingEnv(t)
			s := e.create(CreateOptions{ProjectID: "r1", InitialPrompt: "first", NewWorktree: &NewWorktree{BaseRef: tt.base}})
			e.waitItems(s.ID, "the first turn", turnCount(1))
			b := s.Branch
			if b == "" || s.WorktreePath == "" || !s.CreatedWorktree {
				t.Fatalf("created %+v", s)
			}
			cid := argOf(e.spec(s.ID).Argv, "--session-id")
			e.writeTranscriptIn(s.WorktreePath, cid, userLine("hi"))
			e.waitFor(s.ID, "discovered", func(s Thread) bool { return s.ClaudeSessionID == cid })
			if err := e.m.Close(e.ctx(), s.ID); err != nil {
				t.Fatal(err)
			}
			if err := os.RemoveAll(s.WorktreePath); err != nil {
				t.Fatal(err)
			}
			sub := func(refs []string) []string {
				out := make([]string, len(refs))
				for i, r := range refs {
					out[i] = strings.ReplaceAll(r, "<b>", b)
				}
				return out
			}
			re.refs.set(sub(tt.refs), sub(tt.onFetch))
			if tt.prepare != nil {
				tt.prepare(e, re, s)
			}
			creates := len(re.projects.created())

			if _, err := e.m.Send(e.ctx(), s.ID, Message{Text: "again"}); err != nil {
				t.Fatal(err)
			}
			if tt.wantErr != "" {
				got := e.waitFor(s.ID, "the failed start", func(s Thread) bool { return stopped(s) && s.Status == StatusError })
				items := e.items(s.ID).Items
				i := slices.IndexFunc(items, func(it Item) bool { return it.Kind == KindError })
				if i < 0 || !strings.Contains(items[i].Text, tt.wantErr) || !strings.Contains(got.LastError, tt.wantErr) {
					t.Errorf("want an error with %q; LastError %q\n%s", tt.wantErr, got.LastError, describeItems(items))
				}
				if n := len(re.projects.created()); tt.wantNoCreate && n != creates {
					t.Errorf("%d worktrees created for a refused start", n-creates)
				}
				if n := kindCount(items, KindNote); n != 0 {
					t.Errorf("%d notes for a refused start", n)
				}
				if calls := re.hook.got(); len(calls) != 1 {
					t.Errorf("worktree-created calls %q, want only Create's", calls)
				}
				return
			}

			e.waitDeliveries("again", func(f, r int) bool { return r == 1 })
			got := e.waitFor(s.ID, "connected", func(s Thread) bool { return s.State == StateConnected })
			if got.WorktreePath != s.WorktreePath || got.Branch != b || got.LastError != "" {
				t.Errorf("after the start %+v", got)
			}
			if _, err := os.Stat(s.WorktreePath); err != nil {
				t.Errorf("worktree not recreated: %v", err)
			}
			if argv := e.argvOf(); argOf(argv, "--resume") != cid {
				t.Errorf("argv %q, want --resume %s", argv, cid)
			}
			all := re.projects.created()
			if len(all) != creates+1 {
				t.Fatalf("CreateWorktree calls %+v", all)
			}
			want := project.CreateWorktreeOptions{ProjectID: "r1", Branch: b, BaseRef: tt.wantBase, Fetch: true, BaseFromOrigin: true}
			if !reflect.DeepEqual(all[creates], want) {
				t.Errorf("recreated with %+v, want %+v", all[creates], want)
			}
			if fetched := slices.Contains(re.refs.fetched, b); fetched != tt.wantFetch {
				t.Errorf("fetched %q, want a fetch of the branch %v", re.refs.fetched, tt.wantFetch)
			}
			items := e.items(s.ID).Items
			n := slices.IndexFunc(items, func(it Item) bool { return it.Kind == KindNote })
			u := slices.IndexFunc(items, func(it Item) bool { return it.Kind == KindUserMessage && it.Text == "again" })
			wantNote := strings.ReplaceAll(tt.wantNote, "<b>", b)
			if n < 0 || u != n+1 || !strings.Contains(items[n].Text, wantNote) {
				t.Errorf("want the note %q before the message\n%s", wantNote, describeItems(items))
			}
			wantHook := []string{s.ID + " r1 " + s.WorktreePath, s.ID + " r1 " + s.WorktreePath}
			if calls := re.hook.got(); !slices.Equal(calls, wantHook) {
				t.Errorf("worktree-created calls %q, want %q", calls, wantHook)
			}
		})
	}
}

// A start without a message (Reconnect, running) recreates too, and still notes it.
func TestReconnectRecreatesRemovedWorktree(t *testing.T) {
	t.Parallel()
	e, re := newRecreatingEnv(t)
	s := e.create(CreateOptions{ProjectID: "r1", InitialPrompt: "first", NewWorktree: &NewWorktree{}})
	e.waitItems(s.ID, "the first turn", turnCount(1))
	if err := e.m.Close(e.ctx(), s.ID); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(s.WorktreePath); err != nil {
		t.Fatal(err)
	}
	re.refs.set([]string{"refs/heads/" + s.Branch}, nil)
	if _, err := e.m.reconnect(e.ctx(), s.ID); err != nil {
		t.Fatal(err)
	}
	e.waitFor(s.ID, "connected", func(s Thread) bool { return s.State == StateConnected })
	items := e.items(s.ID).Items
	if !slices.ContainsFunc(items, func(it Item) bool {
		return it.Kind == KindNote && strings.Contains(it.Text, "recreated from branch "+s.Branch)
	}) {
		t.Errorf("no recreation note\n%s", describeItems(items))
	}
	if calls := re.hook.got(); len(calls) != 2 {
		t.Errorf("worktree-created calls %q", calls)
	}
}

// Fork copies what the parent's worktree was made for.
func TestForkCopiesWorktreeOrigin(t *testing.T) {
	t.Parallel()
	e, _ := newRecreatingEnv(t)
	s := e.create(CreateOptions{ProjectID: "r1", InitialPrompt: "first", NewWorktree: &NewWorktree{BaseRef: "origin/release"}})
	e.waitItems(s.ID, "the first turn", turnCount(1))
	cid := argOf(e.spec(s.ID).Argv, "--session-id")
	e.writeTranscriptIn(s.WorktreePath, cid, userLine("hi"))
	e.waitFor(s.ID, "discovered", func(s Thread) bool { return s.ClaudeSessionID == cid })
	f, err := e.m.Fork(e.ctx(), s.ID, ForkOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if f.Branch != s.Branch || f.BaseRef != "origin/release" || !f.CreatedWorktree || f.WorktreePath != s.WorktreePath {
		t.Errorf("fork %+v of %+v", f, s)
	}
}

// A fork of a thread whose worktree a cleanup removed makes it again, at the parent's
// path, through the parent's row, before the fork exists: the fork's timeline says so,
// the on-worktree-create hook runs for the fork, and neither row keeps the stale HEAD.
// A cwd that cannot be made again, a refused turn and a failed recreation make nothing.
func TestForkRecreatesRemovedWorktree(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		// refs as TestSendRecreatesRemovedWorktree's ("<b>" is the thread's branch).
		refs []string
		// lastHead is the branch the worktree had when it was removed ("": the created-for).
		lastHead string
		prepare  func(t *testing.T, e *env)
		at       string
		// wantBranch "<b>" is the created-for branch; wantNote a part of the fork's note.
		wantBranch, wantNote string
		wantErr              string
	}{
		{name: "branch still local", refs: []string{"refs/heads/<b>"},
			wantBranch: "<b>", wantNote: "recreated from branch <b>. Untracked and ignored files"},
		{name: "on its last HEAD", refs: []string{"refs/heads/<b>", "refs/heads/feat/y"}, lastHead: "feat/y",
			wantBranch: "feat/y", wantNote: "recreated from branch feat/y, where this thread had moved from <b>."},
		{name: "branch gone too", wantBranch: "<b>", wantNote: "no longer existed, so both were recreated from origin/main."},
		{name: "outside the worktrees root keeps the refusal", refs: []string{"refs/heads/<b>"},
			prepare: func(t *testing.T, e *env) { e.m.opts.WorktreeRoot = t.TempDir() },
			wantErr: ": stat "},
		{name: "a refused turn makes nothing", refs: []string{"refs/heads/<b>"}, at: "nope",
			wantErr: "the thread has no item nope"},
		{name: "a failed recreation makes no fork", refs: []string{"refs/heads/<b>"},
			prepare: func(t *testing.T, e *env) {
				if err := e.projects.Unregister(context.Background(), "r1"); err != nil {
					t.Fatal(err)
				}
			},
			wantErr: "its project r1 is no longer registered"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			e, re := newRecreatingEnv(t)
			s := e.create(CreateOptions{ProjectID: "r1", InitialPrompt: "first", NewWorktree: &NewWorktree{}})
			e.waitItems(s.ID, "the first turn", turnCount(1))
			b := s.Branch
			cid := argOf(e.spec(s.ID).Argv, "--session-id")
			e.writeTranscriptIn(s.WorktreePath, cid, userLine("hi"))
			e.waitFor(s.ID, "discovered", func(s Thread) bool { return s.ClaudeSessionID == cid })
			if err := e.m.Close(e.ctx(), s.ID); err != nil {
				t.Fatal(err)
			}
			if tt.lastHead != "" {
				e.m.RememberHead(project.Worktree{ProjectID: "r1", Path: s.WorktreePath, Branch: tt.lastHead})
			}
			if err := os.RemoveAll(s.WorktreePath); err != nil {
				t.Fatal(err)
			}
			sub := func(v string) string { return strings.ReplaceAll(v, "<b>", b) }
			refs := make([]string, len(tt.refs))
			for i, r := range tt.refs {
				refs[i] = sub(r)
			}
			re.refs.set(refs, nil)
			if tt.prepare != nil {
				tt.prepare(t, e)
			}
			before, err := e.m.List(e.ctx(), ListOptions{})
			if err != nil {
				t.Fatal(err)
			}
			creates := len(re.projects.created())

			f, err := e.m.Fork(e.ctx(), s.ID, ForkOptions{At: tt.at})
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v; want %q", err, tt.wantErr)
				}
				after, err := e.m.List(e.ctx(), ListOptions{})
				if err != nil {
					t.Fatal(err)
				}
				if len(after) != len(before) {
					t.Errorf("threads %d -> %d: a refused fork made one", len(before), len(after))
				}
				if n := len(re.projects.created()); n != creates {
					t.Errorf("%d worktrees created for a refused fork", n-creates)
				}
				if _, err := os.Stat(s.WorktreePath); !os.IsNotExist(err) {
					t.Errorf("worktree after a refused fork: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if f.WorktreePath != s.WorktreePath || f.ParentID != s.ID || len(f.LastHeads) != 0 {
				t.Errorf("fork %+v", f)
			}
			if _, err := os.Stat(s.WorktreePath); err != nil {
				t.Errorf("worktree not recreated: %v", err)
			}
			all := re.projects.created()
			if len(all) != creates+1 || all[creates].Branch != sub(tt.wantBranch) {
				t.Errorf("CreateWorktree calls %+v, want one on %s", all[creates:], sub(tt.wantBranch))
			}
			if p, err := e.m.Get(e.ctx(), s.ID); err != nil || len(p.LastHeads) != 0 {
				t.Errorf("parent after the fork %+v, %v", p, err)
			}
			e.waitFor(f.ID, "fork connected", func(s Thread) bool { return s.State == StateConnected })
			items := e.items(f.ID).Items
			wantNote := sub(tt.wantNote)
			if !slices.ContainsFunc(items, func(it Item) bool { return it.Kind == KindNote && strings.Contains(it.Text, wantNote) }) {
				t.Errorf("want the note %q in the fork\n%s", wantNote, describeItems(items))
			}
			wantHook := []string{s.ID + " r1 " + s.WorktreePath, f.ID + " r1 " + s.WorktreePath}
			if calls := re.hook.got(); !slices.Equal(calls, wantHook) {
				t.Errorf("worktree-created calls %q, want %q", calls, wantHook)
			}
		})
	}
}

// recreatingEnv is newWorktreeEnv with mutable refs, the worktree root set and the
// worktree-created hook recorded.
type recreatingEnv struct {
	projects *recordingProjects
	refs     *recreateRefs
	hook     *createdHook
}

func newRecreatingEnv(t *testing.T) (*env, *recreatingEnv) {
	t.Helper()
	re := &recreatingEnv{refs: &recreateRefs{}, hook: &createdHook{}}
	e, rr := newWorktreeEnv(t, nil, func(o *Options) {
		o.RefExists, o.FetchBranch, o.WorktreeCreated = re.refs.exists, re.refs.fetch, re.hook.record
		o.WorktreeRoot = o.Projects.(*recordingProjects).WorktreeRoot
	})
	re.projects = rr
	return e, re
}

// The default FetchBranch is the project store's, which takes turns with the other fetches
// of the repository.
func TestOriginFetcher(t *testing.T) {
	t.Parallel()
	f := projecttest.New(nil)
	f.Put(project.Project{ID: "r1", Path: "/r", Git: true})
	f.SetRefs("r1", project.Refs{Remote: []string{"origin/there", "fork/elsewhere"}})
	tests := []struct {
		name     string
		projects ProjectSource
		branch   string
		want     bool
	}{
		{"on origin", f, "there", true},
		{"on another remote", f, "elsewhere", false},
		{"nowhere", f, "gone", false},
		{"no projects", nil, "there", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := originFetcher(tt.projects)(t.Context(), "/r", tt.branch); got != tt.want {
				t.Errorf("found = %v, want %v", got, tt.want)
			}
		})
	}
}

// Another command can bring origin's branch while this one's own fetch fails. The branch is
// then there, and making it new would hide origin's.
func TestLooksAgainAfterAFailedFetch(t *testing.T) {
	t.Parallel()
	refs := &recreateRefs{}
	e, _ := newWorktreeEnv(t, nil, func(o *Options) {
		o.RefExists = refs.exists
		o.FetchBranch = func(ctx context.Context, dir, branch string) bool {
			if branch == "theirs" {
				refs.set([]string{"refs/remotes/origin/theirs"}, nil)
			}
			return false
		}
	})
	for _, tt := range []struct {
		branch string
		want   bool
	}{{"nowhere", false}, {"theirs", true}} {
		refs.set(nil, nil)
		if local, remote := e.m.findBranch(e.ctx(), "/r", tt.branch); local || remote != tt.want {
			t.Errorf("findBranch(%s) = %v, %v; want on origin: %v", tt.branch, local, remote, tt.want)
		}
		refs.set(nil, nil)
		if got := e.m.userBranchExists(e.ctx(), []string{"/r"}, tt.branch); got != tt.want {
			t.Errorf("userBranchExists(%s) = %v, want %v", tt.branch, got, tt.want)
		}
	}
}

// Rows from before the branch column get it from their worktree once their project
// listed worktrees; the others are left without one.
func TestBackfillBranch(t *testing.T) {
	t.Parallel()
	snap := &project.Snapshot{Projects: []project.Project{
		{ID: "r1", Worktrees: []project.Worktree{
			{ProjectID: "r1", Path: "/w/main", IsMain: true, Branch: "main"},
			{ProjectID: "r1", Path: "/w/a", Branch: "cf/a"},
			{ProjectID: "r1", Path: "/w/d", Detached: true},
		}},
		{ID: "r2"}, // not reconciled yet
		{ID: "r3", Cached: true, Worktrees: []project.Worktree{ // the last run's, not listed this run
			{ProjectID: "r3", Path: "/w/c", Branch: "cf/old"},
		}},
	}}
	tests := []struct {
		name        string
		s           Thread
		wantBranch  string
		wantDecided bool
	}{
		{"its worktree's branch", Thread{ProjectID: "r1", WorktreePath: "/w/a"}, "cf/a", true},
		{"worktree gone", Thread{ProjectID: "r1", WorktreePath: "/w/gone"}, "", true},
		{"detached", Thread{ProjectID: "r1", WorktreePath: "/w/d"}, "", true},
		{"project gone", Thread{ProjectID: "r9", WorktreePath: "/w/a"}, "", true},
		{"project without worktrees yet", Thread{ProjectID: "r2", WorktreePath: "/w/b"}, "", false},
		{"project with the last run's worktrees only", Thread{ProjectID: "r3", WorktreePath: "/w/c"}, "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b, decided := backfillBranch(snap, tt.s)
			if b != tt.wantBranch || decided != tt.wantDecided {
				t.Errorf("backfillBranch = %q, %v; want %q, %v", b, decided, tt.wantBranch, tt.wantDecided)
			}
		})
	}
}

// At startup a row the app made the worktree of, without a branch, gets its worktree's
// branch, persisted.
func TestBackfillBranchesAtStartup(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	wt := filepath.Join(t.TempDir(), "wt")
	if err := os.MkdirAll(wt, 0o755); err != nil {
		t.Fatal(err)
	}
	r, _ := e.projects.Snapshot().Project("r1")
	r.Worktrees = append(slices.Clone(r.Worktrees), project.Worktree{ProjectID: "r1", Path: wt, Branch: "cf/old"})
	e.projects.Put(r)
	s := e.connected(CreateOptions{ProjectID: "r1", WorktreePath: wt})
	other := e.connected(CreateOptions{})
	for _, id := range []string{s.ID, other.ID} {
		e.m.update(id, true, func(r *record) { r.s.CreatedWorktree = true })
	}
	e.restart()
	e.waitFor(s.ID, "the branch filled in", func(s Thread) bool { return s.Branch == "cf/old" })
	if got := e.snapshot(other.ID); got.Branch != "" {
		t.Errorf("main checkout's thread got branch %q", got.Branch)
	}
	e.restart()
	if got := e.snapshot(s.ID); got.Branch != "cf/old" {
		t.Errorf("after another restart branch %q (not persisted?)", got.Branch)
	}
}
