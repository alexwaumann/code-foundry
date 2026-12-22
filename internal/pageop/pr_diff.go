package pageop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.PRDiff, prDiff{d}) })
}

// prDiff is a pull request's patch in parts, all of one patch. The page names the pull
// request and the commit, never a checkout, a ref or a fork.
type prDiff struct{ Deps }

// diffPartBytes keeps a part under the host's limit for a result when it is base64.
const diffPartBytes = 1 << 20

func (prDiff) Normalize(a *pageapi.PRDiffArgs) error {
	if a.Offset < 0 || a.Offset >= gh.PullRequestDiffMax || (a.Offset == 0) != (a.Etag == "") {
		return errors.New("expected no offset and no etag, or the next and the etag of an earlier diff part")
	}
	if raw, err := hex.DecodeString(a.Etag); a.Offset > 0 && (err != nil || len(raw) != sha256.Size) {
		return errors.New("invalid diff etag")
	}
	if a.BaseSHA != "" && !gh.IsCommitSHA(a.BaseSHA) {
		return errors.New("expected the full pull request base SHA")
	}
	a.BaseSHA = strings.ToLower(a.BaseSHA)
	return normalizeRevision(&a.PullRequestRevision)
}

// Names: a head commit alone has another patch each time its base moves.
func (prDiff) Names(a pageapi.PRDiffArgs) bool { return a.BaseSHA != "" }

func (p prDiff) Read(ctx context.Context, a pageapi.PRDiffArgs) (pageapi.DiffPart, error) {
	var none pageapi.DiffPart
	if a.Offset == 0 {
		// Also so that the store knows the commits of the patch it fetches.
		pr, err := p.pullRequestAt(ctx, a.PullRequestRevision)
		if err != nil {
			return none, err
		}
		if a.BaseSHA != "" && !strings.EqualFold(pr.GetBaseSha(), a.BaseSHA) {
			return none, errBaseChanged()
		}
	}
	d, err := answer(p.Gh.GetPullRequestDiff(ctx, connect.NewRequest(&v1.GetPullRequestDiffRequest{RepoSlug: a.Repo, Number: a.Number})))
	if errors.Is(err, gh.ErrFailedPrecondition) {
		return none, &pageapi.Error{Code: pageapi.TooLarge, Err: err} // more than GitHub writes as a patch
	}
	if err != nil {
		return none, err
	}
	if !strings.EqualFold(d.GetHeadSha(), a.HeadSHA) {
		return none, pageapi.Errorf(pageapi.Changed, "diff head changed, refresh before reading changes")
	}
	if a.BaseSHA != "" && !strings.EqualFold(d.GetBaseSha(), a.BaseSHA) {
		return none, errBaseChanged()
	}
	patch := []byte(d.GetDiff())
	etag, start := patchEtag(a.PullRequestTarget, d), a.Offset
	if start > 0 && etag != a.Etag {
		return none, pageapi.Errorf(pageapi.Changed, "diff changed, reload the file list")
	}
	if start > len(patch) {
		return none, pageapi.Errorf(pageapi.Invalid, "the patch has only %d bytes", len(patch))
	}
	// Each part ends before a character, so that each is whole text.
	end := runeStart(patch, start+diffPartBytes)
	part, cut := textOrBytes(patchMIME, patch[start:end], false)
	if cut { // its escapes make it too long as text
		part = pageapi.FileContents{MIME: patchMIME, Contents: patch[start:end]}
	}
	out := pageapi.DiffPart{
		Etag: etag, HeadSHA: d.GetHeadSha(), BaseSHA: d.GetBaseSha(), Truncated: d.GetTruncated(),
		Size: len(patch), FileContents: part,
	}
	if end < len(patch) {
		out.Next = end
	}
	return out, nil
}

// patchMIME is what a patch is.
const patchMIME = "text/x-diff"

func errBaseChanged() error {
	return pageapi.Errorf(pageapi.Changed, "pull request base changed, refresh before reading changes")
}

// patchEtag names one exact patch: the same head can have another base or a refreshed
// patch, and the store may have dropped the one the first part came from.
func patchEtag(t pageapi.PullRequestTarget, d *v1.GetPullRequestDiffResponse) string {
	hash := sha256.New()
	fmt.Fprintf(hash, "%s\x00pr.diff\x00%d\x00%s\x00%s\x00%t\x00", t.Repo, t.Number, d.GetHeadSha(), d.GetBaseSha(), d.GetTruncated())
	_, _ = hash.Write([]byte(d.GetDiff()))
	return hex.EncodeToString(hash.Sum(nil))
}
