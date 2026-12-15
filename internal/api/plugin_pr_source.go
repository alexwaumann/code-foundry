package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Pull requests name the repository and commit. Never accept a worktree,
// Git ref or fork slug from a page. A file grant covers any path at this head.
func (h *Gh) readPRSource(ctx context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
	if q.Part < 0 || q.Part >= gh.PullRequestDiffMax/plugin.DiffPartBytes {
		return nil, pageapi.Errorf(pageapi.Invalid, "invalid diff part")
	}
	if q.Part == 0 {
		res, err := h.GetPullRequestDetail(ctx, connect.NewRequest(&v1.GetPullRequestDetailRequest{RepoSlug: q.Repo, Number: q.Number}))
		if err != nil {
			return pageop.GitHub(res, err)
		}
		pr := res.Msg.GetDetail().GetPullRequest()
		if !strings.EqualFold(pr.GetHeadSha(), q.HeadSHA) || q.HeadSHA == "" {
			return nil, pageapi.Errorf(pageapi.Changed, "pull request head changed, refresh before reading files")
		}
		if q.Name == "pr.file" {
			repo := pr.GetHeadRepoSlug()
			if repo == "" {
				repo = q.Repo
			}
			return pageop.GitHub(h.GetPullRequestFile(ctx, connect.NewRequest(&v1.GetPullRequestFileRequest{RepoSlug: repo, Ref: q.HeadSHA, Path: q.Path})))
		}
	}
	res, err := h.GetPullRequestDiff(ctx, connect.NewRequest(&v1.GetPullRequestDiffRequest{RepoSlug: q.Repo, Number: q.Number}))
	if err != nil {
		return pageop.GitHub(res, err)
	}
	d := res.Msg
	if !strings.EqualFold(d.HeadSha, q.HeadSHA) || q.HeadSHA == "" {
		return nil, pageapi.Errorf(pageapi.Changed, "diff head changed, refresh before reading changes")
	}
	// The same head can have a different base or a refreshed patch.
	// Pin every continuation to one exact result, even across cache evictions.
	hash := sha256.New()
	fmt.Fprintf(hash, "%s\x00%s\x00%d\x00%s\x00%s\x00%t\x00", q.Repo, q.Name, q.Number, d.HeadSha, d.BaseSha, d.Truncated)
	_, _ = hash.Write([]byte(d.Diff))
	revision := fmt.Sprintf("%x", hash.Sum(nil))
	start := q.Part * plugin.DiffPartBytes
	if q.Part > 0 && (revision != q.Revision || start >= len(d.Diff)) {
		return nil, pageapi.Errorf(pageapi.Changed, "diff changed or part unavailable, reload the file list")
	}
	end := min(start+plugin.DiffPartBytes, len(d.Diff))
	return json.Marshal(struct {
		Revision  string `json:"revision"`
		Head      string `json:"headSha"`
		Base      string `json:"baseSha"`
		Truncated bool   `json:"truncated"`
		More      bool   `json:"more"`
		Contents  []byte `json:"contents"`
	}{revision, d.HeadSha, d.BaseSha, d.Truncated, end < len(d.Diff), []byte(d.Diff[start:end])})
}
