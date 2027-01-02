package gh

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// The pull request panel's direct state changes: ready for review / convert to draft
// (SetPullRequestDraft) and GitHub's auto-merge (SetPullRequestAutoMerge). One GraphQL
// mutation each, on the node id from the cached detail, paced on the store's worker
// and never retried. They run under the pull request's merge lock, so a merge and an
// auto-merge change never interleave.
//
// Each refuses up front what the detail shows cannot work (not open, already in the
// requested state, auto-merge or the method disallowed), but only after a fresh look:
// the cached copy may be behind. Everything else is GitHub's call, relayed with its
// message. No write memo: repeating one is harmless (the repeat is refused as already
// done once the detail shows it).

// Query names of the documents (queries/).
const (
	queryMarkReadyForReview = "mark_ready_for_review"
	queryConvertToDraft     = "convert_to_draft"
	queryEnableAutoMerge    = "enable_auto_merge"
	queryDisableAutoMerge   = "disable_auto_merge"
)

// DraftResult is what SetPullRequestDraft did.
type DraftResult struct {
	// Draft is whether GitHub reports the pull request a draft afterwards.
	Draft bool
	// Message says what happened, for people.
	Message string
}

// AutoMergeChange is what SetPullRequestAutoMerge asks for.
type AutoMergeChange struct {
	// Enabled turns auto-merge on (with Method) or off.
	Enabled bool
	Method  MergeMethod
	// ExpectedHeadSHA is, as for MergeRequest, the head commit the client showed
	// (optional): enabling is refused unless GitHub's head is still this commit.
	ExpectedHeadSHA string
}

// AutoMergeResult is what SetPullRequestAutoMerge did.
type AutoMergeResult struct {
	// Enabled is whether GitHub reports auto-merge on afterwards, and Method its method.
	Enabled bool
	Method  MergeMethod
	Message string
}

// SetPullRequestDraft implements Service.
func (s *Store) SetPullRequestDraft(ctx context.Context, slug string, number int, draft bool) (DraftResult, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return DraftResult{}, err
	}
	unlock, err := s.full.mergeLocks.lock(ctx, k)
	if err != nil {
		return DraftResult{}, err
	}
	defer unlock()
	refusal := func(d *FullPullRequest) string { return draftRefusal(d, draft) }
	var id string
	if e, ok := s.full.entry(k); ok && e.d.PullRequest.ID != "" && refusal(&e.d) == "" {
		id = e.d.PullRequest.ID
	} else if !ok {
		if p, has := s.records.get(k); has && !p.Partial && p.ID != "" && p.State != "" && refusal(&FullPullRequest{PullRequest: p}) == "" {
			id = p.ID
		}
	}
	if id == "" {
		d, err := s.freshFor(ctx, k, func(d *FullPullRequest) bool { return refusal(d) != "" }, refusal)
		if err != nil {
			return DraftResult{}, err
		}
		id = d.PullRequest.ID
	}
	doc, what := queryMarkReadyForReview, "marking it ready for review"
	if draft {
		doc, what = queryConvertToDraft, "converting it to a draft"
	}
	data, err := s.stateWrite(ctx, k, what, doc, map[string]any{"id": id}, writeRefused, func(ctx context.Context, data []byte) {
		det, err := decodeDraftDetail(data, draft)
		if err != nil {
			s.unsure(ctx, k)
			return
		}
		own := ownWrite{draft: &det.Draft, mergeState: det.MergeStateStatus, updatedAt: det.UpdatedAt}
		s.confirm(ctx, k, confirmed{own: own, detail: func(d *FullPullRequest) {
			if det.Draft {
				d.AutoMerge, d.AutoMergeMethod = false, ""
			}
		}})
	})
	if err != nil {
		return DraftResult{}, err
	}
	res, err := decodeDraft(data, draft)
	if err != nil {
		return DraftResult{}, fmt.Errorf("pull request #%d: GitHub accepted %s, but its answer could not be read: %w", k.number, what, err)
	}
	switch {
	case res.Draft != draft:
		res.Message = fmt.Sprintf("GitHub accepted %s (#%d), but reports it %s", what, k.number, draftWord(res.Draft))
	case draft:
		res.Message = fmt.Sprintf("Converted #%d to a draft", k.number)
	default:
		res.Message = fmt.Sprintf("Marked #%d ready for review", k.number)
	}
	s.log.Info("gh pull request draft set", "pr", k.String(), "draft", res.Draft)
	return res, nil
}

// SetPullRequestAutoMerge implements Service.
func (s *Store) SetPullRequestAutoMerge(ctx context.Context, slug string, number int, r AutoMergeChange) (AutoMergeResult, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return AutoMergeResult{}, err
	}
	if r.Enabled {
		switch r.Method {
		case MergeCommit, MergeSquash, MergeRebase:
		default:
			return AutoMergeResult{}, fmt.Errorf("%w: merge method %q", ErrInvalidArgument, r.Method)
		}
		if r.ExpectedHeadSHA != "" && !IsCommitSHA(r.ExpectedHeadSHA) {
			return AutoMergeResult{}, fmt.Errorf("%w: expected head %q is not a full commit SHA", ErrInvalidArgument, r.ExpectedHeadSHA)
		}
	} else {
		r.Method, r.ExpectedHeadSHA = "", ""
	}
	unlock, err := s.full.mergeLocks.lock(ctx, k)
	if err != nil {
		return AutoMergeResult{}, err
	}
	defer unlock()
	mr := MergeRequest{Method: r.Method, ExpectedHeadSHA: r.ExpectedHeadSHA}
	refusal := func(d *FullPullRequest) string { return autoMergeRefusal(d, r) }
	var d FullPullRequest
	if e, ok := s.full.entry(k); ok && e.d.PullRequest.ID != "" && refusal(&e.d) == "" && !headDiffers(&e.d, mr) && (!r.Enabled || e.d.PullRequest.HeadSHA != "") {
		d = e.d
	} else if !ok && r.Enabled {
		if p, has := s.records.get(k); has && !p.Partial && p.ID != "" && p.HeadSHA != "" && p.State == PullRequestOpen && !p.Draft && !headDiffers(&FullPullRequest{PullRequest: p}, mr) {
			d = FullPullRequest{PullRequest: p}
		}
	}
	if d.PullRequest.ID == "" {
		d, err = s.freshFor(ctx, k, func(d *FullPullRequest) bool { return refusal(d) != "" || headDiffers(d, mr) }, refusal)
		if err != nil {
			return AutoMergeResult{}, err
		}
	}
	pr := d.PullRequest
	doc, vars, what := queryDisableAutoMerge, map[string]any{"id": pr.ID}, "disabling auto-merge"
	if r.Enabled {
		if pr.HeadSHA == "" {
			return AutoMergeResult{}, fmt.Errorf("pull request #%d: no head commit", k.number)
		}
		if headDiffers(&d, mr) {
			s.invalidateFull(ctx, k)
			return AutoMergeResult{}, refuse.Changed("%w: pull request #%d has new commits since it was shown (head %s, shown %s), so %s; look at them before you %s",
				ErrFailedPrecondition, k.number, short(pr.HeadSHA), short(r.ExpectedHeadSHA), autoMergeSaid.notDone, autoMergeSaid.do)
		}
		head := pr.HeadSHA
		if r.ExpectedHeadSHA != "" {
			head = r.ExpectedHeadSHA
		}
		doc, vars, what = queryEnableAutoMerge, map[string]any{"id": pr.ID, "method": string(r.Method), "head": head}, "enabling auto-merge"
	}
	data, err := s.stateWrite(ctx, k, what, doc, vars, func(pe *PartialError) error { return autoMergeRefused(k, &pr, pe) }, func(ctx context.Context, data []byte) {
		det, err := decodeAutoMergeDetail(data, r.Enabled)
		if err != nil {
			s.unsure(ctx, k)
			return
		}
		s.confirm(ctx, k, confirmed{own: ownWrite{updatedAt: det.UpdatedAt}, detail: func(d *FullPullRequest) {
			d.AutoMerge, d.AutoMergeMethod = det.Enabled, det.Method
		}})
	})
	if err != nil {
		return AutoMergeResult{}, err
	}
	res, err := decodeAutoMerge(data, r.Enabled)
	if err != nil {
		return AutoMergeResult{}, fmt.Errorf("pull request #%d: GitHub accepted %s, but its answer could not be read: %w", k.number, what, err)
	}
	switch {
	case res.Enabled != r.Enabled:
		res.Message = fmt.Sprintf("GitHub accepted %s (#%d), but reports auto-merge %s", what, k.number, onOff(res.Enabled))
	case r.Enabled:
		res.Message = fmt.Sprintf("Auto-merge on for #%d: GitHub merges it with %s once its requirements pass",
			k.number, mergeMethodName(cmp.Or(res.Method, r.Method)))
	default:
		res.Message = fmt.Sprintf("Auto-merge off for #%d", k.number)
	}
	s.log.Info("gh pull request auto-merge set", "pr", k.String(), "enabled", res.Enabled, "method", res.Method)
	return res, nil
}

// freshFor returns k's detail for a state change: the cached one unless look says it
// needs a fresh look (it would refuse, or the client saw another head), else a fresh
// one, which must be fetched: the cached copy may be behind. It refuses with
// ErrFailedPrecondition when refusal still finds something ("is a draft").
func (s *Store) freshFor(ctx context.Context, k fullKey, look func(*FullPullRequest) bool, refusal func(*FullPullRequest) string) (FullPullRequest, error) {
	d, err := s.currentFull(ctx, k)
	if err != nil {
		return FullPullRequest{}, err
	}
	if look(&d) {
		if d, err = s.fetchFullJob(ctx, k); err != nil {
			return FullPullRequest{}, fmt.Errorf("pull request #%d: cannot confirm its state: %w", k.number, err)
		}
	}
	if why := refusal(&d); why != "" {
		return FullPullRequest{}, fmt.Errorf("%w: pull request #%d %s", ErrFailedPrecondition, k.number, why)
	}
	if d.PullRequest.ID == "" {
		return FullPullRequest{}, fmt.Errorf("pull request #%d: no node id", k.number)
	}
	return d, nil
}

// stateWrite sends one state-changing mutation for k on the worker. refused maps
// GitHub's refusal (a part next to a null payload); a refusal in the pull request's
// state, or no answer, invalidates the detail so clients re-read. On success confirmed
// shows what the answer says (Store.confirm).
// what names the change in errors ("disabling auto-merge").
func (s *Store) stateWrite(ctx context.Context, k fullKey, what, doc string, vars map[string]any,
	refused func(*PartialError) error, confirmed func(context.Context, []byte)) ([]byte, error) {
	return submitFunc(ctx, s, doc+"|"+k.String(), func(ctx context.Context) ([]byte, error) {
		data, err := s.call(ctx, doc, vars)
		var pe *PartialError
		switch {
		case errors.As(err, &pe):
			err = refused(pe)
		case outcomeUnknown(err):
			err = fmt.Errorf("pull request #%d: GitHub did not confirm %s, and it may have happened; refresh before trying again: %w",
				k.number, what, err)
		}
		// On the worker, as a caller that left is not there to do it.
		switch {
		case err == nil:
			confirmed(ctx, data)
		case outcomeUnknown(err):
			s.unsure(ctx, k)
		case errors.Is(err, ErrFailedPrecondition) || errors.Is(err, ErrNotFound):
			s.invalidateFull(ctx, k)
		}
		if err != nil {
			return nil, err
		}
		return data, nil
	})
}

// draftRefusal says why d cannot be made a draft (draft) or ready for review, or "".
func draftRefusal(d *FullPullRequest, draft bool) string {
	pr := d.PullRequest
	switch {
	case pr.State != PullRequestOpen:
		return fmt.Sprintf("is %s, not open", strings.ToLower(string(pr.State)))
	case draft && pr.Draft:
		return "is already a draft"
	case !draft && !pr.Draft:
		return "is already ready for review"
	}
	return ""
}

// autoMergeRefusal says why auto-merge cannot be changed as r asks on d, or "".
func autoMergeRefusal(d *FullPullRequest, r AutoMergeChange) string {
	pr := d.PullRequest
	switch {
	case pr.State != PullRequestOpen:
		return fmt.Sprintf("is %s, not open", strings.ToLower(string(pr.State)))
	case !r.Enabled && !d.AutoMerge:
		return "does not have auto-merge on"
	case !r.Enabled:
		return ""
	case d.AutoMerge && d.AutoMergeMethod == r.Method:
		return fmt.Sprintf("already has auto-merge on with %s", mergeMethodName(r.Method))
	case d.AutoMerge:
		return fmt.Sprintf("already has auto-merge on with %s; turn it off first to merge with %s",
			mergeMethodName(d.AutoMergeMethod), mergeMethodName(r.Method))
	case pr.Draft:
		return "is a draft; mark it ready for review first"
	case !d.AutoMergeAllowed:
		return "cannot use auto-merge: the repository does not allow it (its settings' Allow auto-merge)"
	case len(d.MergeMethods) > 0 && !slices.Contains(d.MergeMethods, r.Method):
		return fmt.Sprintf("cannot be merged with %s: the repository does not allow it", mergeMethodName(r.Method))
	}
	return ""
}

// autoMergeRefused maps GitHub's refusal of an auto-merge mutation like mergeRefused,
// and says what to do about a pull request GitHub could merge right away ("Pull request
// is in clean status": auto-merge only waits for requirements that are not met yet).
func autoMergeRefused(k fullKey, pr *PullRequest, pe *PartialError) error {
	err := mergeRefused(k, pr, pe, autoMergeSaid)
	if !errors.Is(err, ErrFailedPrecondition) {
		return err
	}
	for _, e := range pe.Errors {
		if strings.Contains(strings.ToLower(e.Message), "clean status") {
			return cleanStatusError{fmt.Errorf("%w: pull request #%d can be merged now, so GitHub will not wait to auto-merge it (%s); merge it instead",
				ErrFailedPrecondition, k.number, e.Message)}
		}
	}
	return err
}

// cleanStatusError is a refusal that is ErrMergeableNow too, with the words of the one it wraps.
type cleanStatusError struct{ error }

func (e cleanStatusError) Unwrap() []error { return []error{e.error, ErrMergeableNow} }

type draftDetail struct {
	Draft            bool
	UpdatedAt        time.Time
	MergeStateStatus MergeStateStatus
}

// decodeDraft maps a MarkReadyForReview or ConvertToDraft response.
func decodeDraft(data []byte, draft bool) (DraftResult, error) {
	det, err := decodeDraftDetail(data, draft)
	if err != nil {
		return DraftResult{}, err
	}
	return DraftResult{Draft: det.Draft}, nil
}

func decodeDraftDetail(data []byte, draft bool) (draftDetail, error) {
	type payload struct {
		PullRequest *struct {
			IsDraft          bool             `json:"isDraft"`
			UpdatedAt        time.Time        `json:"updatedAt"`
			MergeStateStatus MergeStateStatus `json:"mergeStateStatus"`
		} `json:"pullRequest"`
	}
	var d struct {
		Ready *payload `json:"markPullRequestReadyForReview"`
		Draft *payload `json:"convertPullRequestToDraft"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return draftDetail{}, fmt.Errorf("decode draft: %w", err)
	}
	p := d.Ready
	if draft {
		p = d.Draft
	}
	if p == nil || p.PullRequest == nil {
		return draftDetail{}, errors.New("decode draft: no pull request in the response")
	}
	return draftDetail{
		Draft:            p.PullRequest.IsDraft,
		UpdatedAt:        p.PullRequest.UpdatedAt,
		MergeStateStatus: p.PullRequest.MergeStateStatus,
	}, nil
}

type autoMergeDetail struct {
	Enabled   bool
	Method    MergeMethod
	UpdatedAt time.Time
}

// decodeAutoMerge maps an EnableAutoMerge or DisableAutoMerge response.
func decodeAutoMerge(data []byte, enabled bool) (AutoMergeResult, error) {
	det, err := decodeAutoMergeDetail(data, enabled)
	if err != nil {
		return AutoMergeResult{}, err
	}
	return AutoMergeResult{Enabled: det.Enabled, Method: det.Method}, nil
}

func decodeAutoMergeDetail(data []byte, enabled bool) (autoMergeDetail, error) {
	type payload struct {
		PullRequest *struct {
			AutoMergeRequest *autoMergeRequestJSON `json:"autoMergeRequest"`
			UpdatedAt        time.Time             `json:"updatedAt"`
		} `json:"pullRequest"`
	}
	var d struct {
		Enable  *payload `json:"enablePullRequestAutoMerge"`
		Disable *payload `json:"disablePullRequestAutoMerge"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return autoMergeDetail{}, fmt.Errorf("decode auto-merge: %w", err)
	}
	p := d.Disable
	if enabled {
		p = d.Enable
	}
	if p == nil || p.PullRequest == nil {
		return autoMergeDetail{}, errors.New("decode auto-merge: no pull request in the response")
	}
	a := p.PullRequest.AutoMergeRequest
	if a == nil {
		return autoMergeDetail{UpdatedAt: p.PullRequest.UpdatedAt}, nil
	}
	return autoMergeDetail{
		Enabled:   true,
		Method:    MergeMethod(a.MergeMethod),
		UpdatedAt: p.PullRequest.UpdatedAt,
	}, nil
}

func draftWord(draft bool) string {
	if draft {
		return "a draft"
	}
	return "ready for review"
}

func onOff(on bool) string {
	if on {
		return "on"
	}
	return "off"
}
