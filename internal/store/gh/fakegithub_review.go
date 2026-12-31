package gh

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
)

// requestOp answers a REST write to requested_reviewers: it is a fakeWriter's body.
func (g *fakeGitHub) requestOp(method, path string, body any) any {
	g.mu.Lock()
	defer g.mu.Unlock()
	var owner, name string
	var number int
	if _, err := fmt.Sscanf(strings.ReplaceAll(path, "/", " "), "repos %s %s pulls %d requested_reviewers", &owner, &name, &number); err != nil {
		return nil
	}
	p := g.findPR(owner, name, number)
	asked := slices.Clone(body.(map[string][]string)["reviewers"])
	for _, team := range body.(map[string][]string)["team_reviewers"] {
		asked = append(asked, owner+"/"+team)
	}
	p.ReviewRequests = slices.DeleteFunc(slices.Clone(p.ReviewRequests), func(r string) bool { return slices.Contains(asked, r) })
	if method == http.MethodPost {
		p.ReviewRequests = append(p.ReviewRequests, asked...)
	}
	users, teams := []any{}, []any{}
	for _, r := range p.ReviewRequests {
		if _, team, ok := strings.Cut(r, "/"); ok {
			teams = append(teams, map[string]any{"slug": team})
		} else {
			users = append(users, map[string]any{"login": r, "type": "User"})
		}
	}
	return map[string]any{"updated_at": g.moved(p), "requested_reviewers": users, "requested_teams": teams}
}

// fakeReview is the fake GitHub's review and comment state: the mutations received and
// a refusal every one of them gets.
type fakeReview struct {
	calls []fakeReviewCall
	// refusalMsg, when set, is the GraphQL error every review and comment gets, with
	// the type refusal (empty: no type).
	refusal, refusalMsg string
}

// fakeReviewCall is one mutation: op, the subject's node id, the event (reviews), the
// body, and the commit a review names (nil: sent as null).
type fakeReviewCall struct {
	op, id, event string
	body          any
	commit        any
}

func (g *fakeGitHub) refuseReviews(errType, msg string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.review.refusal, g.review.refusalMsg = errType, msg
}

func (g *fakeGitHub) reviewCalls() []fakeReviewCall {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]fakeReviewCall(nil), g.review.calls...)
}

// reviewOp answers AddPullRequestReview and AddComment like GitHub: refusals are parts
// next to a null payload; the viewer cannot approve or request changes on their own
// pull request. A comment shows up in the next PullRequestFull. Called with g.mu held.
func (g *fakeGitHub) reviewOp(op string, vars map[string]any, data map[string]any, errs *[]map[string]any) {
	delete(data, "rateLimit") // the mutations do not select it
	field := map[string]string{"AddPullRequestReview": "addPullRequestReview", "AddComment": "addComment"}[op]
	id := vars["id"].(string)
	event, _ := vars["event"].(string)
	g.review.calls = append(g.review.calls, fakeReviewCall{op: op, id: id, event: event, body: vars["body"], commit: vars["commit"]})
	refuse := func(errType, msg string) {
		data[field] = nil
		e := map[string]any{"path": []any{field}, "message": msg}
		if errType != "" {
			e["type"] = errType
		}
		*errs = append(*errs, e)
	}
	p, ok := g.prs[id]
	n := len(g.review.calls)
	switch {
	case g.review.refusalMsg != "":
		refuse(g.review.refusal, g.review.refusalMsg)
	case !ok:
		refuse("NOT_FOUND", fmt.Sprintf("Could not resolve to a node with the global id of '%s'", id))
	case op == "AddComment":
		body := vars["body"].(string)
		p.Comments++
		comment := map[string]any{
			"id":              fmt.Sprintf("IC_%d", n),
			"author":          map[string]any{"__typename": "User", "login": strings.ToLower(g.viewer.Login), "avatarUrl": g.viewer.AvatarURL},
			"body":            body,
			"url":             fmt.Sprintf("https://github.com/%s/pull/%d#issuecomment-%d", p.Repo, p.Number, n),
			"createdAt":       "2026-10-15T12:00:00Z",
			"updatedAt":       "2026-10-15T12:00:00Z",
			"viewerDidAuthor": true,
			"pullRequest":     map[string]any{"updatedAt": g.moved(p), "totalCommentsCount": p.Comments},
		}
		g.keep(&g.detail.comments, id, comment)
		data[field] = map[string]any{"commentEdge": map[string]any{"node": comment}}
	case event != "COMMENT" && p.Author == g.viewer.Login:
		verb := map[string]string{"APPROVE": "approve", "REQUEST_CHANGES": "request changes on"}[event]
		refuse("UNPROCESSABLE", "Review Can not "+verb+" your own pull request")
	default:
		state := map[string]string{"APPROVE": "APPROVED", "REQUEST_CHANGES": "CHANGES_REQUESTED", "COMMENT": "COMMENTED"}[event]
		switch event {
		case "APPROVE":
			p.ReviewDecision = ReviewApproved
		case "REQUEST_CHANGES":
			p.ReviewDecision = ReviewChangesRequested
		}
		bodyStr, _ := vars["body"].(string)
		commit, ok := vars["commit"].(string)
		if !ok {
			commit = p.HeadSHA
		}
		by := strings.ToLower(g.viewer.Login)
		p.Reviews++
		if !strings.EqualFold(p.Author, by) { // GitHub leaves the author out of latestReviews
			p.LatestReviews = append(slices.DeleteFunc(slices.Clone(p.LatestReviews), func(r Review) bool { return r.Author == by }),
				Review{Author: by, State: state, SubmittedAt: time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC), CommitSHA: commit})
		}
		p.ReviewRequests = slices.DeleteFunc(slices.Clone(p.ReviewRequests), func(r string) bool { return r == by })
		var dec any
		if p.ReviewDecision != "" {
			dec = string(p.ReviewDecision)
		}
		review := map[string]any{
			"id":          fmt.Sprintf("PRR_%d", n),
			"url":         fmt.Sprintf("https://github.com/%s/pull/%d#pullrequestreview-%d", p.Repo, p.Number, n),
			"state":       state,
			"body":        bodyStr,
			"submittedAt": "2026-10-15T12:00:00Z",
			"author":      map[string]any{"__typename": "User", "login": strings.ToLower(g.viewer.Login), "avatarUrl": g.viewer.AvatarURL},
			"commit":      map[string]any{"oid": commit},
			"pullRequest": map[string]any{"reviewDecision": dec, "updatedAt": g.moved(p), "totalCommentsCount": p.Comments,
				"reviews": map[string]any{"totalCount": p.Reviews}, "latestReviews": map[string]any{"totalCount": len(p.LatestReviews)}, "reviewRequests": map[string]any{"totalCount": len(p.ReviewRequests)}},
		}
		g.keep(&g.detail.reviews, id, review)
		data[field] = map[string]any{"pullRequestReview": review}
	}
}
