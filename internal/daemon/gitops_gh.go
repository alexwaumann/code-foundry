package daemon

import (
	"context"
	"log/slog"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/gitops"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/update"
	"github.com/alexwaumann/code-foundry/internal/version"
)

// gitopsGitHubBridge connects gitops to gh.Store without gitops knowing that store:
// a pushed branch is watched and polled for (spaced, gh.Store.BranchPushed), so PR panels
// and checks update right away.
type gitopsGitHubBridge struct {
	gh  *gh.Store
	log *slog.Logger
}

var _ gitops.GitHub = gitopsGitHubBridge{}

// NotifyBranchChanged implements gitops.GitHub. It registers the branch watch and asks
// for a GitHub poll (non-blocking) so newly pushed commits and newly created pull
// requests appear without waiting for the regular poll interval: at once after a quiet
// stretch, spaced when many pushes come together (gh.Store.BranchPushed). It does not
// use Refresh, which is unspaced and kept for what a person waits on.
func (b gitopsGitHubBridge) NotifyBranchChanged(ctx context.Context, slug, branch string) {
	if err := b.gh.BranchPushed(ctx, slug, branch); err != nil && ctx.Err() == nil {
		b.log.Debug("gitops: notify github of push", "slug", slug, "branch", branch, "err", err)
	}
}

// configureUpdateSource applies daemon-level GitHub settings (configured gh path and
// User-Agent) to update.Options.Source when it is a *update.GhSource.
func configureUpdateSource(uo *update.Options, cfg settings.Settings) {
	src, ok := uo.Source.(*update.GhSource)
	if !ok {
		return
	}
	src.Gh = settings.ExpandedPath(cfg.Advanced.GhPath)
	src.UserAgent = "code-foundry/" + version.Version
}
