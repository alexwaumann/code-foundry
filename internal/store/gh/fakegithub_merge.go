package gh

import (
	"strings"
	"time"
)

// fakeMerge is the fake GitHub's merge button state: which methods the repository
// disallows, auto-merge, the merges asked for, and a refusal every merge gets.
type fakeMerge struct {
	disallowed map[MergeMethod]bool
	autoMerge  map[string]bool // by PR id
	calls      []fakeMergeCall
	// refusalMsg, when set, is the GraphQL error every MergePullRequest gets, with the
	// type refusal (FORBIDDEN: the viewer cannot push; empty: no type).
	refusal, refusalMsg string
	// refusedPR is the message the merges of one pull request get, by its id (FORBIDDEN).
	refusedPR map[string]string
}

type fakeMergeCall struct{ id, method, head string }

func (g *fakeGitHub) disallowMerge(m MergeMethod) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.detail.merge.disallowed == nil {
		g.detail.merge.disallowed = map[MergeMethod]bool{}
	}
	g.detail.merge.disallowed[m] = true
}

func (g *fakeGitHub) refuseMerges(errType, msg string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.detail.merge.refusal, g.detail.merge.refusalMsg = errType, msg
}

// refuseMerge makes every merge of the pull request id fail with msg; "" lets them through.
func (g *fakeGitHub) refuseMerge(id, msg string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.detail.merge.refusedPR == nil {
		g.detail.merge.refusedPR = map[string]string{}
	}
	if msg == "" {
		delete(g.detail.merge.refusedPR, id)
	} else {
		g.detail.merge.refusedPR[id] = msg
	}
}

func (g *fakeGitHub) merges() []fakeMergeCall {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]fakeMergeCall(nil), g.detail.merge.calls...)
}

// mergeSettings adds the repository's merge settings to a PullRequestFull repository.
// Called with g.mu held.
func (g *fakeGitHub) mergeSettings(repo map[string]any) {
	d := g.detail.merge.disallowed
	repo["mergeCommitAllowed"] = !d[MergeCommit]
	repo["squashMergeAllowed"] = !d[MergeSquash]
	repo["rebaseMergeAllowed"] = !d[MergeRebase]
	repo["autoMergeAllowed"] = !g.detail.state.autoMergeOff
	if pr, ok := repo["pullRequest"].(map[string]any); ok {
		id, _ := pr["id"].(string)
		pr["autoMergeRequest"] = g.autoMergeJSON(id) // fakegithub_draft.go
	}
}

// mergeOp answers MergePullRequest like GitHub: refusals are UNPROCESSABLE parts next
// to a null payload; a head other than expectedHeadOid is "Head branch was modified".
// Called with g.mu held.
func (g *fakeGitHub) mergeOp(vars map[string]any, data map[string]any, errs *[]map[string]any) {
	delete(data, "rateLimit") // the mutation does not select it
	id, method, head := vars["id"].(string), vars["method"].(string), vars["head"].(string)
	g.detail.merge.calls = append(g.detail.merge.calls, fakeMergeCall{id, method, head})
	refuse := func(errType, msg string) {
		data["mergePullRequest"] = nil
		e := map[string]any{"path": []any{"mergePullRequest"}, "message": msg}
		if errType != "" {
			e["type"] = errType
		}
		*errs = append(*errs, e)
	}
	p, ok := g.prs[id]
	switch {
	case g.detail.merge.refusalMsg != "":
		refuse(g.detail.merge.refusal, g.detail.merge.refusalMsg)
	case g.detail.merge.refusedPR[id] != "":
		refuse("FORBIDDEN", g.detail.merge.refusedPR[id])
	case !ok || p.State != PullRequestOpen:
		refuse("UNPROCESSABLE", "Pull Request is not mergeable")
	case p.Draft:
		refuse("UNPROCESSABLE", "Pull Request is still a draft")
	case p.HeadSHA != head:
		refuse("UNPROCESSABLE", "Head branch was modified. Review and try the merge again.")
	case g.detail.merge.disallowed[MergeMethod(method)]:
		refuse("UNPROCESSABLE", "Merge method "+strings.ToLower(method)+" merging is not allowed on this repository")
	default:
		now := time.Now().UTC()
		p.State, p.MergedAt = PullRequestMerged, now
		ts := now.Format(time.RFC3339)
		updatedAt := g.moved(p)
		data["mergePullRequest"] = map[string]any{"pullRequest": map[string]any{
			"merged":      true,
			"state":       "MERGED",
			"mergedAt":    ts,
			"mergedBy":    map[string]any{"login": g.viewer.Login},
			"mergeCommit": map[string]any{"oid": mergeSHA},
			"updatedAt":   updatedAt,
		}}
	}
}

// mergeSHA is the commit of every merge.
const mergeSHA = "5e1f000000000000000000000000000000000000"
