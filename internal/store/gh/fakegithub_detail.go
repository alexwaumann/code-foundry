package gh

import (
	"fmt"
	"strings"
	"time"
)

// fakeDetail is what the fake knows beyond the polled fields, for PullRequestFull,
// ReviewerCandidates, and RevertPullRequest. Pull requests come from fakeGitHub.prs.
type fakeDetail struct {
	permission string            // viewerPermission; "WRITE" when empty
	body       map[string]string // by PR id
	comments   map[string][]any  // by PR id, as a write answered them
	reviews    map[string][]any
	assignable []ReviewerCandidate
	reverted   []string // PR ids the RevertPullRequest mutation was called for
	// revertRefusal, when set, is the GraphQL error type every RevertPullRequest gets
	// (FORBIDDEN: the viewer cannot push).
	revertRefusal string
	// revertAnswer, when set, changes what a revert that was made answers with.
	revertAnswer func(pr map[string]any, errs *[]map[string]any) any
	// now is when a pull request is opened; time.Now when nil.
	now func() time.Time
	// named: PullRequest and PullRequestFull have the check runs that Checks answers, not only
	// their counts.
	named bool
	// checkStatus is the status of the pending check runs (checkNodes), IN_PROGRESS when "".
	checkStatus string
	// merge is the merge button's state (fakegithub_merge.go).
	merge fakeMerge
	// state is the draft and auto-merge state (fakegithub_draft.go).
	state fakeState
	// bodies is what description reads and writes did (fakegithub_checkbox.go).
	bodies fakeBody
	// close is who may close and reopen (fakegithub_close.go).
	close fakeClose
}

func (g *fakeGitHub) refuseReverts(errType string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.detail.revertRefusal = errType
}

func (g *fakeGitHub) setBody(id, body string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.detail.body == nil {
		g.detail.body = map[string]string{}
	}
	g.detail.body[id] = body
}

func (g *fakeGitHub) addComment(id, body string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	p, i := g.prs[id], len(g.detail.comments[id])
	g.keep(&g.detail.comments, id, map[string]any{"id": fmt.Sprintf("IC_%s_%d", id, i), "body": body,
		"author": map[string]any{"__typename": "User", "login": "kim"}, "createdAt": p.CreatedAt.Add(time.Duration(i) * time.Minute).UTC().Format(time.RFC3339),
		"url": fmt.Sprintf("https://github.com/%s/pull/%d#issuecomment-%d", p.Repo, p.Number, i)})
}

// keep adds a comment or a review, as it was answered, to what PullRequestFull has of id.
// Called with g.mu held.
func (g *fakeGitHub) keep(in *map[string][]any, id string, node map[string]any) {
	if *in == nil {
		*in = map[string][]any{}
	}
	(*in)[id] = append((*in)[id], node)
}

func (g *fakeGitHub) reverts() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]string(nil), g.detail.reverted...)
}

// findPR returns the pull request with number in owner/name. Called with g.mu held.
func (g *fakeGitHub) findPR(owner, name string, number int) *PullRequest {
	for _, p := range g.prs {
		if p.Repo == owner+"/"+name && p.Number == number {
			return p
		}
	}
	return nil
}

func (g *fakeGitHub) detailOp(op string, vars map[string]any, data map[string]any, errs *[]map[string]any) {
	notFound := func(alias, msg string) {
		*errs = append(*errs, map[string]any{"type": "NOT_FOUND", "path": []any{alias}, "message": msg})
	}
	switch op {
	case "PullRequest":
		p := g.findPR(vars["owner"].(string), vars["name"].(string), vars["number"].(int))
		if p == nil {
			data["repository"] = map[string]any{"pullRequest": nil}
			notFound("repository", fmt.Sprintf("Could not resolve to a PullRequest with the number of %d.", vars["number"]))
			return
		}
		node := prJSON(p)
		if r, ok := rollupOrNil(p.Checks).(map[string]any); ok && g.detail.named {
			r["contexts"].(map[string]any)["nodes"] = g.checkNodes(p)
			node["checks"] = r
		}
		data["repository"] = map[string]any{"pullRequest": node}
	case "Checks":
		owner, name, ref := vars["owner"].(string), vars["name"].(string), vars["ref"].(string)
		slug := strings.ToLower(owner + "/" + name)
		var matched *PullRequest
		for _, p := range g.prs {
			if strings.ToLower(p.Repo) == slug && p.HeadSHA == ref {
				matched = p
				break
			}
		}
		if matched == nil {
			data["repository"] = map[string]any{"object": nil}
			return
		}
		ctxMap := rollupJSONMap(matched.Checks)["contexts"].(map[string]any)
		ctxMap["nodes"] = g.checkNodes(matched)
		ctxMap["pageInfo"] = map[string]any{"hasNextPage": false, "endCursor": ""}
		data["repository"] = map[string]any{
			"object": map[string]any{
				"oid": matched.HeadSHA,
				"statusCheckRollup": map[string]any{
					"state":    string(matched.Checks.State),
					"contexts": ctxMap,
				},
			},
		}
	case "PullRequestFull":
		owner, name, number := vars["owner"].(string), vars["name"].(string), vars["number"].(int)
		p := g.findPR(owner, name, number)
		perm := cmpString(g.detail.permission, "WRITE")
		if p == nil {
			data["repository"] = map[string]any{"viewerPermission": perm, "pullRequest": nil}
			notFound("repository", fmt.Sprintf("Could not resolve to a PullRequest with the number of %d.", number))
			return
		}
		repo := map[string]any{"viewerPermission": perm, "pullRequest": g.fullJSON(p), "defaultBranchRef": nil}
		if r := g.repos[owner+"/"+name]; r != nil {
			repo["defaultBranchRef"] = map[string]any{"name": r.branch}
		}
		g.mergeSettings(repo)
		g.closeSettings(p, repo)
		data["repository"] = repo
	case "ReviewerCandidates":
		owner, name, number := vars["owner"].(string), vars["name"].(string), vars["number"].(int)
		p := g.findPR(owner, name, number)
		repo := map[string]any{"pullRequest": nil}
		// GitHub matches login and name; the fake takes a case-insensitive substring of
		// the whole query (assignableUsers) and of each word (t0..t3, when sN is set).
		search := func(q string) map[string]any {
			q = strings.ToLower(q)
			users, hasNext := []any{}, false
			for _, u := range g.detail.assignable {
				if !strings.Contains(strings.ToLower(u.Login), q) && !strings.Contains(strings.ToLower(u.Name), q) {
					continue
				}
				if hasNext = len(users) == 20; hasNext {
					break
				}
				users = append(users, map[string]any{"id": u.ID, "login": u.Login, "name": u.Name, "avatarUrl": u.AvatarURL})
			}
			return map[string]any{"pageInfo": map[string]any{"hasNextPage": hasNext}, "nodes": users}
		}
		if all, _ := vars["all"].(bool); all {
			users := []any{}
			hasNext := false
			for i, u := range g.detail.assignable {
				if i >= 100 {
					hasNext = true
					break
				}
				users = append(users, map[string]any{"id": u.ID, "login": u.Login, "name": u.Name, "avatarUrl": u.AvatarURL})
			}
			repo["allAssignable"] = map[string]any{
				"pageInfo": map[string]any{"hasNextPage": hasNext},
				"nodes":    users,
			}
		}
		if vars["search"].(bool) {
			repo["assignableUsers"] = search(vars["query"].(string))
		}
		for i := range reviewerSearchMaxTokens {
			if on, _ := vars[fmt.Sprintf("s%d", i)].(bool); on {
				repo[fmt.Sprintf("t%d", i)] = search(vars[fmt.Sprintf("q%d", i)].(string))
			}
		}
		if p != nil {
			repo["pullRequest"] = map[string]any{"author": map[string]any{"login": p.Author}, "reviewRequests": requestsJSON(p)}
		}
		data["repository"] = repo
	case "RevertPullRequest":
		delete(data, "rateLimit") // the mutation does not select it
		id := vars["id"].(string)
		p, ok := g.prs[id]
		if t := g.detail.revertRefusal; t != "" {
			data["revertPullRequest"] = nil
			*errs = append(*errs, map[string]any{"type": t, "path": []any{"revertPullRequest"},
				"message": "Resource not accessible by integration"})
			return
		}
		if !ok || p.State != PullRequestMerged {
			data["revertPullRequest"] = nil
			*errs = append(*errs, map[string]any{"type": "UNPROCESSABLE", "path": []any{"revertPullRequest"},
				"message": "Pull request is not merged"})
			return
		}
		g.detail.reverted = append(g.detail.reverted, id)
		n := 900 + len(g.detail.reverted)
		opened := prJSON(g.openPR(p.Repo, n, fmt.Sprintf("revert-%d-%s", p.Number, p.HeadRef)))
		var answer any = opened
		if g.detail.revertAnswer != nil {
			answer = g.detail.revertAnswer(opened, errs)
		}
		data["revertPullRequest"] = map[string]any{"revertPullRequest": answer}
	}
}

// openPR opens a pull request of the viewer's. Its branch and who asks for it have it at once,
// the searches do not. Called with g.mu held.
func (g *fakeGitHub) openPR(repo string, number int, head string) *PullRequest {
	now := time.Now
	if g.detail.now != nil {
		now = g.detail.now
	}
	p := fakePR(fmt.Sprintf("PR_%d", number), repo, number, now().UTC())
	p.CreatedAt, p.HeadRef, p.Author = p.UpdatedAt, head, g.viewer.Login
	p.Mergeable, p.MergeStateStatus, p.Checks = MergeableUnknown, "UNKNOWN", CheckRollup{}
	g.prs[p.ID] = &p
	k := repo + "\x00" + head
	g.branches[k] = append([]string{p.ID}, g.branches[k]...)
	return &p
}

// checkNodes are the check runs of a pull request, as many of each outcome as its rollup
// counts: the passed, failed and skipped ones ended, the pending ones at checkStatus
// (IN_PROGRESS when ""). Run k keeps its id while the counts move, so that a run that ends is
// the run that ran.
func (g *fakeGitHub) checkNodes(p *PullRequest) []any {
	nodes := []any{}
	add := func(n int, status, conclusion string) {
		for range n {
			k := len(nodes) + 1
			nodes = append(nodes, map[string]any{
				"__typename": "CheckRun",
				"id":         fmt.Sprintf("CR_%d_%d", p.Number, k),
				"databaseId": p.Number*1000 + k,
				"name":       checkName(k),
				"status":     status,
				"conclusion": conclusion,
			})
		}
	}
	c := p.Checks
	add(c.Passed, "COMPLETED", "SUCCESS")
	add(c.Failed, "COMPLETED", "FAILURE")
	add(c.Skipped, "COMPLETED", "SKIPPED")
	add(c.Pending, cmpString(g.detail.checkStatus, "IN_PROGRESS"), "")
	return nodes
}

// checkNames are the fake's check runs' names, in order; a run past them is "check k".
var checkNames = []string{"build", "test", "lint", "typecheck", "e2e", "docs", "package", "licenses"}

func checkName(k int) string {
	if k <= len(checkNames) {
		return checkNames[k-1]
	}
	return fmt.Sprintf("check %d", k)
}

func requestsJSON(p *PullRequest) map[string]any {
	nodes := []any{}
	for _, r := range p.ReviewRequests {
		if org, team, ok := strings.Cut(r, "/"); ok {
			nodes = append(nodes, map[string]any{"requestedReviewer": map[string]any{"__typename": "Team", "id": "T_" + team,
				"slug": team, "name": team, "organization": map[string]any{"login": org}}})
		} else {
			nodes = append(nodes, map[string]any{"requestedReviewer": map[string]any{"__typename": "User", "id": "U_" + r, "login": r}})
		}
	}
	return map[string]any{"nodes": nodes}
}

// fullJSON renders p as pull_request_full.graphql's pullRequest.
func (g *fakeGitHub) fullJSON(p *PullRequest) map[string]any {
	m := prJSON(p)
	ts := func(t time.Time) string { return t.UTC().Format(time.RFC3339) }
	m["body"] = g.detail.body[p.ID]
	if p.State == PullRequestMerged {
		m["closedAt"] = ts(p.MergedAt)
		m["mergeCommit"] = map[string]any{"oid": mergeSHA}
		m["mergedBy"] = map[string]any{"login": "octocat"}
	}
	m["labels"] = map[string]any{"totalCount": 1, "nodes": []any{map[string]any{"name": "bug", "color": "d73a4a"}}}
	reviewers := []any{}
	for _, r := range p.LatestReviews {
		reviewers = append(reviewers, map[string]any{"author": map[string]any{"__typename": "User", "login": r.Author},
			"state": r.State, "submittedAt": ts(r.SubmittedAt), "commit": map[string]any{"oid": cmpString(r.CommitSHA, p.HeadSHA)}})
	}
	m["reviewers"] = map[string]any{"nodes": reviewers}
	m["requestedReviewers"] = requestsJSON(p)
	m["commits"] = map[string]any{"totalCount": 1, "nodes": []any{map[string]any{"commit": map[string]any{
		"oid": p.HeadSHA, "messageHeadline": "head of " + p.HeadRef, "committedDate": ts(p.CreatedAt),
		"author": map[string]any{"name": "Octo Cat", "user": map[string]any{"login": p.Author}}}}}}
	m["issueComments"] = map[string]any{"totalCount": len(g.detail.comments[p.ID]), "nodes": append([]any{}, g.detail.comments[p.ID]...)}
	m["reviewList"] = map[string]any{"totalCount": len(g.detail.reviews[p.ID]), "nodes": append([]any{}, g.detail.reviews[p.ID]...)}
	m["reviewThreads"] = map[string]any{"totalCount": 0, "nodes": []any{}}
	if r := rollupOrNil(p.Checks); r != nil {
		rm := r.(map[string]any)
		ctx := rm["contexts"].(map[string]any)
		ctx["nodes"] = []any{}
		if g.detail.named {
			ctx["nodes"] = g.checkNodes(p)
		}
		ctx["pageInfo"] = map[string]any{"hasNextPage": false, "endCursor": "x"}
		m["checks"] = rm
	}
	return m
}

// setCheckStatus sets the status of every pending check run (checkNodes).
func (g *fakeGitHub) setCheckStatus(status string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.detail.checkStatus = status
}
