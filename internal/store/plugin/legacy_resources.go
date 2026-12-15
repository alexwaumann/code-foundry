package plugin

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"net/url"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// TEMPORARY. These reads have no provider of their own yet. Each one moves to a file in
// internal/pageop, as pr.branch did, and this file goes with the last of them. Add nothing
// here: a new operation is a declaration in pluginsdk/pageapi and a provider.

// legacyCommands are the reads the command of the same name answers. An installed page gets
// them from CallFrontend with its tab's context, any other page from readArtifactCommand.
var legacyCommands = []pageapi.Operation{
	pageapi.ThreadList.Operation, pageapi.ThreadGet.Operation, pageapi.ProjectList.Operation,
	pageapi.WorkspaceList.Operation, pageapi.PRChecks.Operation,
}

// ResourceQuery is one read of a ResourceReader.
type ResourceQuery struct {
	Name, Repo, Query            string
	HeadSHA, Revision, Path, URL string
	Part                         int
	Number                       int32
	Projects                     bool
}

// ResourceReader reads the same snapshots as the native client.
type ResourceReader interface {
	ReadResource(context.Context, ResourceQuery) (json.RawMessage, error)
}

// DiffPartBytes keeps even a base64-encoded, non-UTF8 patch under the 2 MiB result limit.
const DiffPartBytes = 1 << 20

func validPRPath(path string) bool {
	return len(path) <= 4096 && fs.ValidPath(path) && path != "." && !strings.ContainsAny(path, "\x00\r\n")
}

// readResource is the host's own use of a read, for a destination or an image.
func (m *Manager) readResource(ctx context.Context, q ResourceQuery) ResourceSnapshot {
	if m.opts.Resources == nil {
		return resourceResult(nil, errors.New("resource unavailable"))
	}
	return pageRead{log: m.log, read: func(ctx context.Context) (json.RawMessage, error) { return m.opts.Resources.ReadResource(ctx, q) }}.run(ctx)
}

// legacyProviders answer the GitHub reads with the ResourceReader of m's options.
func legacyProviders(m *Manager) []Provider {
	b := m.opts.Bus
	viewer := On[gh.ViewerUpdated](b, nil)
	hot := Every(gh.DefaultHotLease / 2)
	// detail is a change to the pull request; unchanged also counts one fetched again as it was.
	detail := func(repo string, number int32, unchanged bool) Change {
		return On(b, func(e gh.PullRequestDetailUpdated) bool {
			return e.Slug == repo && e.Number == int(number) && (unchanged || !e.Unchanged)
		})
	}
	return []Provider{
		bridged(pageapi.PRViewer.Operation, legacy[pageapi.None]{
			normalize: func(*pageapi.None) error { return nil },
			read: func(ctx context.Context, _ pageapi.None) (json.RawMessage, error) {
				return m.opts.Resources.ReadResource(ctx, ResourceQuery{Name: "pr.viewer"})
			},
			changes: func(pageapi.None) []Change { return []Change{viewer} },
		}),
		bridged(pageapi.PRDashboard.Operation, legacy[pageapi.PRDashboardArgs]{
			normalize: func(*pageapi.PRDashboardArgs) error { return nil },
			read: func(ctx context.Context, a pageapi.PRDashboardArgs) (json.RawMessage, error) {
				return m.opts.Resources.ReadResource(ctx, ResourceQuery{Name: "pr.dashboard", Projects: a.Projects})
			},
			changes: func(a pageapi.PRDashboardArgs) []Change {
				// An empty first poll or a change to just the freshness
				// timestamps need not publish DashboardUpdated.
				out := []Change{viewer, On[gh.DashboardUpdated](b, nil), On[gh.Polled](b, nil)}
				if a.Projects {
					out = append(out, hot)
				}
				return out
			},
		}),
		bridged(pageapi.PRDetail.Operation, legacy[pageapi.PullRequestTarget]{
			normalize: normalizeTarget,
			read: func(ctx context.Context, a pageapi.PullRequestTarget) (json.RawMessage, error) {
				return m.opts.Resources.ReadResource(ctx, ResourceQuery{Name: "pr.detail", Repo: a.Repo, Number: a.Number})
			},
			changes: func(a pageapi.PullRequestTarget) []Change {
				return []Change{viewer, hot, detail(a.Repo, a.Number, true)}
			},
		}),
		bridged(pageapi.PRReviewers.Operation, legacy[pageapi.PRReviewersArgs]{
			normalize: func(a *pageapi.PRReviewersArgs) error {
				if len(a.Query) > 256 {
					return errors.New("reviewer search is limited to 256 bytes")
				}
				return normalizeTarget(&a.PullRequestTarget)
			},
			read: func(ctx context.Context, a pageapi.PRReviewersArgs) (json.RawMessage, error) {
				return m.opts.Resources.ReadResource(ctx, ResourceQuery{Name: "pr.reviewers", Repo: a.Repo, Number: a.Number, Query: a.Query})
			},
			changes: func(a pageapi.PRReviewersArgs) []Change {
				return []Change{viewer, detail(a.Repo, a.Number, false)}
			},
		}),
		bridged(pageapi.PRDiff.Operation, legacy[pageapi.PRDiffArgs]{
			normalize: func(a *pageapi.PRDiffArgs) error {
				if a.Part < 0 || a.Part >= gh.PullRequestDiffMax/DiffPartBytes || (a.Part == 0) != (a.Revision == "") {
					return errors.New("expected the first diff part or its revision and a continuation")
				}
				if raw, err := hex.DecodeString(a.Revision); a.Part > 0 && (err != nil || len(raw) != 32) {
					return errors.New("invalid diff revision")
				}
				return normalizeRevision(&a.PullRequestRevision)
			},
			read: func(ctx context.Context, a pageapi.PRDiffArgs) (json.RawMessage, error) {
				return m.opts.Resources.ReadResource(ctx, ResourceQuery{
					Name: "pr.diff", Repo: a.Repo, Number: a.Number, HeadSHA: a.HeadSHA, Part: a.Part, Revision: a.Revision,
				})
			},
		}),
		bridged(pageapi.PRFile.Operation, legacy[pageapi.PRFileArgs]{
			normalize: func(a *pageapi.PRFileArgs) error {
				if !validPRPath(a.Path) {
					return errors.New("expected a repository-relative file path")
				}
				return normalizeRevision(&a.PullRequestRevision)
			},
			read: func(ctx context.Context, a pageapi.PRFileArgs) (json.RawMessage, error) {
				return m.opts.Resources.ReadResource(ctx, ResourceQuery{
					Name: "pr.file", Repo: a.Repo, Number: a.Number, HeadSHA: a.HeadSHA, Path: a.Path,
				})
			},
		}),
		bridged(pageapi.PRImage.Operation, legacy[pageapi.PRImageArgs]{
			normalize: func(a *pageapi.PRImageArgs) error {
				if u, err := url.Parse(a.URL); err != nil || !githubImage(u) || len(a.URL) > 4096 {
					return errors.New("expected a GitHub image URL")
				}
				return normalizeTarget(&a.PullRequestTarget)
			},
			read: m.readPRImage,
		}),
	}
}

// legacy is a provider made of functions, whose value is JSON already. A new one returns the
// declared type instead (Watched).
type legacy[A any] struct {
	normalize func(*A) error
	read      func(context.Context, A) (json.RawMessage, error)
	changes   func(A) []Change // nil for a one-shot read
}

func (l legacy[A]) Normalize(args *A) error { return l.normalize(args) }
func (l legacy[A]) Read(ctx context.Context, args A) (json.RawMessage, error) {
	return l.read(ctx, args)
}

func bridged[A any](op pageapi.Operation, l legacy[A]) Provider {
	return provide(op, l, l.changes, func(raw json.RawMessage) (json.RawMessage, error) { return raw, nil })
}

func normalizeTarget(t *pageapi.PullRequestTarget) error {
	slug, err := gh.NormalizeSlug(t.Repo)
	if err != nil {
		return errors.New("repo must be owner/name")
	}
	if t.Number < 1 {
		return errors.New("number must be a positive integer")
	}
	t.Repo = slug
	return nil
}

func normalizeRevision(r *pageapi.PullRequestRevision) error {
	if err := normalizeTarget(&r.PullRequestTarget); err != nil {
		return err
	}
	if !gh.IsCommitSHA(r.HeadSHA) {
		return errors.New("expected the full pull request head SHA")
	}
	r.HeadSHA = strings.ToLower(r.HeadSHA)
	return nil
}
