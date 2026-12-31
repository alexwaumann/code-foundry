package gh

// A try build's GitHub (scripts/try): the store tests' fake answers every request, so that the
// build reaches no GitHub and can write nothing there. Its pull requests come from the JSON files
// of a folder that the try's seeds write, and a file added or changed while the daemon runs is
// read at the next request. Only the try build's daemon refers to TryGitHub (daemon/try.go,
// -tags cftry), so the linker leaves this out of every other build.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// TrySeed is one seed file of a try's GitHub. Every field may be left out.
type TrySeed struct {
	// Viewer is who the app is signed in as; octocat when no file names one.
	Viewer *struct {
		Login string `json:"login"`
		Name  string `json:"name"`
	} `json:"viewer"`
	// Reviewers are who a review can be asked of.
	Reviewers []string `json:"reviewers"`
	// Orgs are the organizations the viewer belongs to: where else a new project is published.
	Orgs  []TryOrg  `json:"orgs"`
	Repos []TryRepo `json:"repos"`
	Pulls []TryPull `json:"pulls"`
}

// TryOrg is an organization of the viewer's.
type TryOrg struct {
	Login string `json:"login"`
	// Allows is what its members may make: public, private and internal (GitHub Enterprise's);
	// public and private when left out.
	Allows []string `json:"allows"`
	// Closed: only its owners make repositories, so it is not offered (viewerCanCreateRepositories).
	Closed bool `json:"closed"`
}

// TryRepo is a repository. One that a pull request names is made with passing checks.
type TryRepo struct {
	Slug   string `json:"slug"`
	Branch string `json:"branch"` // main when ""
	Checks string `json:"checks"` // passing, failing, pending
	// Description and Visibility (public, the default, private or internal) are what the Add
	// Project dialog's search shows of it.
	Description string `json:"description"`
	Visibility  string `json:"visibility"`
}

// TryPull is a pull request. What is left out is what most pull requests have.
type TryPull struct {
	Repo   string `json:"repo"`
	Number int    `json:"number"`
	Title  string `json:"title"`
	Head   string `json:"head"`   // branch-<number> when ""
	Base   string `json:"base"`   // main when ""
	Author string `json:"author"` // the viewer when ""
	// State is open (the default), draft, merged or closed.
	State string `json:"state"`
	// Review is required (the default), approved or changes.
	Review string `json:"review"`
	// Checks is passing (the default), failing, pending or none.
	Checks string `json:"checks"`
	// Conflicts: the branch cannot be merged as it is.
	Conflicts bool `json:"conflicts"`
	// Merge is GitHub's mergeStateStatus where the rest does not say it: BLOCKED (a rule
	// waits), BEHIND (the base moved on), UNSTABLE and the others.
	Merge string `json:"merge"`
	// Refuse is GitHub's answer to every merge of it, such as a rule the viewer cannot pass.
	Refuse string `json:"refuse"`
	// Requested are the logins asked for a review; the viewer's puts it in their review list.
	Requested []string `json:"requested"`
	Body      string   `json:"body"`
	// Ago is how long ago it last changed, as a Go duration or in days ("3d"); an hour when "".
	Ago      string `json:"ago"`
	Comments int    `json:"comments"`
	// Size is additions, deletions and files changed.
	Size [3]int `json:"size"`
}

// TryGitHub is the store's GitHub in a try build: the fake, with the seeds in dir.
func TryGitHub(dir string) func(*Options) {
	r := &tryRunner{g: newFakeGitHub(), dir: dir, read: map[string]time.Time{}, op: regexp.MustCompile(`^(?:query|mutation) (\w+)`)}
	r.g.viewer = Viewer{ID: "U_octocat", Login: "octocat", Name: "Sample User"}
	r.g.detail.named = true
	r.reload()
	return func(o *Options) {
		o.Runner = r
		o.MinGap, o.UserGap = 10*time.Millisecond, 10*time.Millisecond
	}
}

type tryRunner struct {
	g   *fakeGitHub
	dir string
	op  *regexp.Regexp

	mu   sync.Mutex
	read map[string]time.Time // seed file -> its modification time when read
	orgs []TryOrg             // in the order read, the last of a login winning
}

func (r *tryRunner) GraphQL(_ context.Context, q string, vars map[string]any) (data json.RawMessage, err error) {
	r.reload()
	m := r.op.FindStringSubmatch(q)
	if m == nil {
		return nil, errors.New("try GitHub: a request it does not know")
	}
	// The fake panics at what no test asks of it; the app may ask it.
	defer func() {
		if p := recover(); p != nil {
			data, err = nil, fmt.Errorf("try GitHub: %s is not in the sample data (%v)", m[1], p)
		}
	}()
	// An answer takes a moment, as GitHub's does, so that what waits for one shows.
	time.Sleep(40 * time.Millisecond)
	if m[1] == "PublishOwners" {
		return r.publishOwners()
	}
	return r.g.respond(m[1], q, vars)
}

// publishOwners answers PublishOwners (owners.go): the viewer and their organizations.
func (r *tryRunner) publishOwners() (json.RawMessage, error) {
	r.mu.Lock()
	nodes := []any{}
	for _, o := range r.orgs {
		nodes = append(nodes, map[string]any{"login": o.Login, "viewerCanCreateRepositories": !o.Closed})
	}
	r.mu.Unlock()
	r.g.mu.Lock()
	login := r.g.viewer.Login
	r.g.mu.Unlock()
	return json.Marshal(map[string]any{"viewer": map[string]any{"login": login, "organizations": map[string]any{"nodes": nodes}}})
}

// REST answers GET orgs/{org}, an organization's policy for new repositories (owners.go), as
// GitHub answers its owners; and the commit counts of the activity chart.
func (r *tryRunner) REST(_ context.Context, path string, params map[string]string) (json.RawMessage, error) {
	if org, ok := strings.CutPrefix(path, "orgs/"); ok {
		r.mu.Lock()
		defer r.mu.Unlock()
		for _, o := range slices.Backward(r.orgs) {
			if !strings.EqualFold(o.Login, org) {
				continue
			}
			allows := o.Allows
			if allows == nil {
				allows = []string{"public", "private"}
			}
			policy := map[string]any{"login": o.Login, "members_can_create_repositories": len(allows) > 0}
			for _, v := range []string{"public", "private", "internal"} {
				// GitHub leaves internal out where an organization cannot have such repositories.
				if v != "internal" || slices.Contains(allows, v) {
					policy["members_can_create_"+v+"_repositories"] = slices.Contains(allows, v)
				}
			}
			return json.Marshal(policy)
		}
		return nil, fmt.Errorf("try GitHub: no organization %s: %w", org, ErrNotFound)
	}
	if path == "search/commits" {
		// A few commits a month, the same each time it is asked.
		var n int
		for _, c := range params["q"] {
			n = (n*31 + int(c)) % 997
		}
		return json.Marshal(map[string]any{"total_count": 4 + n%23, "incomplete_results": false, "items": []any{}})
	}
	return nil, fmt.Errorf("try GitHub: GET %s is not in the sample data: %w", path, ErrNotFound)
}

func (r *tryRunner) AuthStatus(context.Context) (AuthStatus, error) {
	r.g.mu.Lock()
	defer r.g.mu.Unlock()
	return AuthStatus{LoggedIn: true, Login: r.g.viewer.Login}, nil
}

// RESTWrite deletes a branch and asks for reviews as the fake does; nothing else is kept.
func (r *tryRunner) RESTWrite(_ context.Context, method, path string, body any) (json.RawMessage, error) {
	if slug, branch, ok := strings.Cut(strings.TrimPrefix(path, "repos/"), "/git/refs/heads/"); ok && method == "DELETE" {
		r.g.deleteBranch(slug, branch)
		return nil, nil
	}
	if strings.Contains(path, "requested_reviewers") {
		return json.Marshal(r.g.requestOp(method, path, body))
	}
	return nil, nil
}

// reload reads the seed files that are new or changed since the last read. A pull request read
// again replaces the one of the same repository and number, and what the app did to it.
func (r *tryRunner) reload() {
	r.mu.Lock()
	defer r.mu.Unlock()
	files, _ := filepath.Glob(filepath.Join(r.dir, "*.json"))
	slices.Sort(files)
	for _, f := range files {
		fi, err := os.Stat(f)
		if err != nil || r.read[f].Equal(fi.ModTime()) {
			continue
		}
		r.read[f] = fi.ModTime()
		var s TrySeed
		b, err := os.ReadFile(f)
		if err == nil {
			err = json.Unmarshal(b, &s)
		}
		if err != nil {
			// A seed with a mistake in it shows as GitHub's error, where the try's maker looks.
			r.g.failNext("Poll", fmt.Errorf("try GitHub: %s: %w", filepath.Base(f), err))
			continue
		}
		r.apply(s)
	}
}

// apply adds a seed to the fake. Called with r.mu held.
func (r *tryRunner) apply(s TrySeed) {
	g := r.g
	g.mu.Lock()
	if s.Viewer != nil {
		g.viewer = Viewer{ID: "U_" + s.Viewer.Login, Login: s.Viewer.Login, Name: cmp.Or(s.Viewer.Name, s.Viewer.Login)}
	}
	for _, login := range s.Reviewers {
		g.detail.assignable = append(g.detail.assignable, ReviewerCandidate{ID: "U_" + login, Login: login})
	}
	viewer := g.viewer.Login
	g.mu.Unlock()
	for _, o := range s.Orgs { // r.mu is held: reload
		r.orgs = slices.DeleteFunc(r.orgs, func(x TryOrg) bool { return strings.EqualFold(x.Login, o.Login) })
		r.orgs = append(r.orgs, o)
	}
	for _, repo := range s.Repos {
		g.setRepo(repo.Slug, &fakeRepo{branch: cmp.Or(repo.Branch, "main"), sha: "m1", rollup: tryChecks(repo.Checks)})
		r.card(repo)
	}
	now := time.Now().UTC()
	for _, p := range s.Pulls {
		g.mu.Lock()
		_, known := g.repos[p.Repo]
		g.mu.Unlock()
		if !known {
			g.setRepo(p.Repo, &fakeRepo{branch: "main", sha: "m1", rollup: tryChecks("")})
			r.card(TryRepo{Slug: p.Repo})
		}
		pr := fakePR(fmt.Sprintf("PR_%s_%d", strings.ReplaceAll(p.Repo, "/", "_"), p.Number), p.Repo, p.Number, now.Add(-tryAgo(p.Ago)))
		pr.Title = cmp.Or(p.Title, pr.Title)
		pr.HeadRef, pr.BaseRef = cmp.Or(p.Head, pr.HeadRef), cmp.Or(p.Base, "main")
		pr.Author = cmp.Or(p.Author, viewer)
		pr.HeadSHA = fmt.Sprintf("%040x", p.Number*7919)
		pr.URL = fmt.Sprintf("https://github.com/%s/pull/%d", p.Repo, p.Number)
		pr.Checks = tryChecks(p.Checks)
		pr.ReviewRequests, pr.Comments = p.Requested, p.Comments
		if p.Size != [3]int{} {
			pr.Additions, pr.Deletions, pr.ChangedFiles = p.Size[0], p.Size[1], p.Size[2]
		}
		switch p.Review {
		case "approved":
			pr.ReviewDecision = ReviewApproved
		case "changes":
			pr.ReviewDecision = ReviewChangesRequested
		}
		switch {
		case p.Conflicts:
			pr.Mergeable, pr.MergeStateStatus = MergeableConflicting, "DIRTY"
		case pr.ReviewDecision == ReviewApproved && pr.Checks.State == RollupSuccess:
			pr.MergeStateStatus = "CLEAN"
		}
		if p.Merge != "" {
			pr.MergeStateStatus = MergeStateStatus(strings.ToUpper(p.Merge))
		}
		var lists []string
		switch p.State {
		case "merged":
			pr.State, pr.MergedAt = PullRequestMerged, pr.UpdatedAt
			lists = append(lists, sectionProjectMerged)
			if pr.Author == viewer {
				lists = append(lists, sectionMerged)
			}
		case "closed":
			pr.State = PullRequestClosed
		default:
			pr.Draft = p.State == "draft"
			lists = append(lists, sectionProjectOpen)
			if pr.Author == viewer {
				lists = append(lists, sectionAuthored)
			}
			if slices.Contains(p.Requested, viewer) {
				lists = append(lists, sectionReview)
			}
		}
		g.mu.Lock()
		for name, ids := range g.sections {
			g.sections[name] = slices.DeleteFunc(ids, func(id string) bool { return id == pr.ID })
		}
		key := p.Repo + "\x00" + pr.HeadRef
		if !slices.Contains(g.branches[key], pr.ID) {
			g.branches[key] = append(g.branches[key], pr.ID)
		}
		g.mu.Unlock()
		g.addPR(pr, lists...)
		g.refuseMerge(pr.ID, p.Refuse)
		if p.Body != "" {
			g.setBody(pr.ID, p.Body)
		}
	}
}

// card puts repo in what the Add Project dialog finds, in place of one of the same name.
func (r *tryRunner) card(repo TryRepo) {
	owner, name, ok := strings.Cut(repo.Slug, "/")
	if !ok {
		return
	}
	c := Repository{Owner: owner, Name: name, Description: repo.Description, Visibility: strings.ToUpper(cmp.Or(repo.Visibility, "public"))}
	r.g.mu.Lock()
	r.g.cards = slices.DeleteFunc(r.g.cards, func(x Repository) bool { return strings.EqualFold(x.Slug(), c.Slug()) })
	r.g.mu.Unlock()
	r.g.addCards(c)
}

// tryChecks is a rollup of four checks in the state named.
func tryChecks(state string) CheckRollup {
	switch state {
	case "failing":
		return CheckRollup{State: RollupFailure, Total: 4, Passed: 3, Failed: 1}
	case "pending":
		return CheckRollup{State: RollupPending, Total: 4, Passed: 2, Pending: 2}
	case "none":
		return CheckRollup{}
	}
	return CheckRollup{State: RollupSuccess, Total: 4, Passed: 4}
}

// tryAgo reads "90m", "2h" or "3d"; an hour when it reads neither.
func tryAgo(s string) time.Duration {
	if days, ok := strings.CutSuffix(s, "d"); ok {
		var n int
		if _, err := fmt.Sscan(days, &n); err == nil {
			return time.Duration(n) * 24 * time.Hour
		}
	}
	if d, err := time.ParseDuration(s); err == nil {
		return d
	}
	return time.Hour
}
