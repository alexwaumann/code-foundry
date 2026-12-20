package gh

import (
	"fmt"
	"slices"
	"strings"
)

// deleteBranch deletes a branch as GitHub does: the open pull requests based on it are closed.
func (g *fakeGitHub) deleteBranch(slug, branch string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.detail.close.gone == nil {
		g.detail.close.gone = map[string]bool{}
	}
	g.detail.close.gone[slug+"\x00"+branch] = true
	for _, p := range g.prs {
		if p.Repo == slug && p.BaseRef == branch && p.State == PullRequestOpen {
			p.State = PullRequestClosed
			g.moved(p)
		}
	}
}

// branchGone reports whether p's base or head was deleted, so that nobody can reopen it.
// Called with g.mu held.
func (g *fakeGitHub) branchGone(p *PullRequest) bool {
	return g.ref(p, p.BaseRef) == nil || g.ref(p, p.HeadRef) == nil
}

// ref is a branch of p's repository, null when it was deleted. Called with g.mu held.
func (g *fakeGitHub) ref(p *PullRequest, branch string) any {
	if g.detail.close.gone[p.Repo+"\x00"+branch] {
		return nil
	}
	return map[string]any{"name": branch}
}

// refuseBaseChange refuses to give the pull request id another base.
func (g *fakeGitHub) refuseBaseChange(id, msg string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.detail.close.keepsBase == nil {
		g.detail.close.keepsBase = map[string]string{}
	}
	g.detail.close.keepsBase[id] = msg
}

// stackedOp answers StackedPullRequests (100 at most), ChangePullRequestBase and
// PullRequestBranches. Called with g.mu held.
func (g *fakeGitHub) stackedOp(op string, vars map[string]any, data map[string]any, errs *[]map[string]any) {
	switch op {
	case "StackedPullRequests":
		slug := vars["owner"].(string) + "/" + vars["name"].(string)
		var numbers []int
		ids := map[int]string{}
		for id, p := range g.prs {
			if p.Repo == slug && p.BaseRef == vars["base"] && p.State == PullRequestOpen {
				numbers, ids[p.Number] = append(numbers, p.Number), id
			}
		}
		slices.Sort(numbers)
		nodes := []any{}
		for _, n := range numbers[:min(100, len(numbers))] {
			nodes = append(nodes, map[string]any{"id": ids[n], "number": n})
		}
		data["repository"] = map[string]any{"pullRequests": map[string]any{"totalCount": len(numbers), "nodes": nodes}}
	case "PullRequestBranches":
		p := g.findPR(vars["owner"].(string), vars["name"].(string), vars["number"].(int))
		data["repository"] = map[string]any{"pullRequest": map[string]any{"baseRefName": p.BaseRef, "headRefName": p.HeadRef,
			"baseRef": g.ref(p, p.BaseRef), "headRef": g.ref(p, p.HeadRef)}}
	case "ChangePullRequestBase":
		delete(data, "rateLimit") // the mutation does not select it
		p := g.prs[vars["id"].(string)]
		if msg := g.detail.close.keepsBase[p.ID]; msg != "" {
			data["updatePullRequest"] = nil
			*errs = append(*errs, map[string]any{"type": "UNPROCESSABLE", "path": []any{"updatePullRequest"}, "message": msg})
			return
		}
		p.BaseRef, p.BaseSHA = vars["base"].(string), "tip-of-"+vars["base"].(string)
		data["updatePullRequest"] = map[string]any{"pullRequest": map[string]any{"baseRefName": p.BaseRef, "baseRefOid": p.BaseSHA, "updatedAt": g.moved(p)}}
	default:
		panic(fmt.Sprintf("stackedOp: %s", op))
	}
}

// deletesBranches has w's branch deletes happen on g.
func (w *fakeWriter) deletesBranches(g *fakeGitHub) {
	w.setAnswer(func(_, path string) error {
		slug, branch, _ := strings.Cut(strings.TrimPrefix(path, "repos/"), "/git/refs/heads/")
		g.deleteBranch(slug, branch)
		return nil
	})
}
