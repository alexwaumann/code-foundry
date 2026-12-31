package command

import (
	"context"
	"fmt"
	"reflect"
	"strconv"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// LinkThreadPullRequestParams is what Thread.LinkPullRequest takes.
type LinkThreadPullRequestParams struct {
	ID string
	// A GitHub pull request URL (https://github.com/owner/name/pull/123, anything after
	// the number ignored) or "owner/name#123".
	PullRequest string
	// Link it as a review (LINKED_PULL_REQUEST_ROLE_REVIEW) of ReviewHeadSHA, the pull
	// request's head commit at the hand-off: the link is made when missing, then marked,
	// given that head (empty keeps the recorded one) and the time, and the thread is
	// republished on every such call. pr.task review sends it.
	Review        bool
	ReviewHeadSHA string
	// Off takes the link off the thread instead, and keeps it off: what linked it (Claude, a
	// branch, a child) does not again, only a link by hand or a review. Not with Review.
	Off bool
}

// LinkThreadPullRequestResult is what Thread.LinkPullRequest gives.
type LinkThreadPullRequestResult struct {
	Thread *v1.Thread
	// The link is new; false when the thread already had it.
	Linked bool
	// The link as the thread has it (the existing one when linked is false); with off, the
	// pull request's.
	Link *v1.LinkedPullRequest
	// With off: the thread had the link.
	Removed bool
}

// PullRequestLinkBackend backs thread.pr.link.
type PullRequestLinkBackend interface {
	LinkPullRequest(context.Context, LinkThreadPullRequestParams) (*LinkThreadPullRequestResult, error)
}

// threadPRLink is thread.pr.link: a pull request linked to a thread by hand, like the
// ones Claude and the daemon link, or with --linked=false taken off it for good. A page
// names the thread that the user picked in it, after their click, or with ask has them pick
// one in the app's thread pick, as the palette's row does for the pull request in front.
func threadPRLink(b ThreadBackend) Command {
	dlg := &AppDialog{View: ViewThreadPRLink, Name: "the thread pick", Shows: "thread.list", Guarded: true}
	dlg.Params = func(_ context.Context, _ Context, a Args) (map[string]string, error) {
		if err := notInDialog(a, dlg, "thread", "linked"); err != nil {
			return nil, err
		}
		slug, n, err := prTarget(a)
		if err != nil {
			return nil, err
		}
		return map[string]string{"repo": slug, "number": strconv.Itoa(n)}, nil
	}
	return Command{
		Name:        "thread.pr.link",
		Page:        &PageAction{Changes: []string{"pr.get", "thread.list"}},
		JSON:        reflect.TypeFor[pageapi.PullRequestLinked](),
		Title:       "Link Pull Request to Thread",
		Description: "Link a pull request to a thread by hand. --linked=false takes it off for good: only a link by hand brings it back. With ask the user picks the thread in the app's thread pick.",
		Category:    "Thread",
		Dialog:      dlg,
		// The palette's row for the pull request in front, "Link #142 to a Thread": the window
		// opens the thread pick for it (keys/bindings.ts), as ask does, rather than running the
		// command on the thread in context. thread.pr.link.pick picks another pull request first.
		DynamicTitle: linkInFrontTitle,
		CallWhen:     pullRequestInFront,
		Args: []ArgSpec{
			{Name: "repo", Type: String, Required: true, Positional: true, Description: `GitHub repository, "owner/name"`},
			{Name: "number", Type: Int, Required: true, Positional: true, Description: "Pull request number"},
			{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, Description: "The thread (default: the one this runs in, or the selected one)" + IDHelp + "; a page names the one that the user picked in it, by its whole id"},
			{Name: "linked", Type: Bool, Default: "true", CLIOnly: true, Description: "false takes it off"},
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			if err := pageNamesThread(uctx, a, "thread.pr.link"); err != nil {
				return Result{}, err
			}
			if a.String("thread") == "" {
				return Result{}, InvalidArg("thread", "name the thread to link it to")
			}
			slug, n, err := prTarget(a)
			if err != nil {
				return Result{}, err
			}
			ref := fmt.Sprintf("%s#%d", slug, n)
			off := !a.Bool("linked")
			res, err := b.LinkPullRequest(ctx, LinkThreadPullRequestParams{ID: a.String("thread"), PullRequest: ref, Off: off})
			if err != nil {
				return Result{}, err
			}
			l, s := res.Link, res.Thread
			var msg string
			switch {
			case off && res.Removed:
				msg = fmt.Sprintf("took %s#%d off thread %s; it stays off", l.GetSlug(), l.GetNumber(), threadLabel(s))
			case off:
				msg = fmt.Sprintf("thread %s had no %s#%d linked; it stays off", threadLabel(s), l.GetSlug(), l.GetNumber())
			case res.Linked:
				msg = fmt.Sprintf("linked %s#%d to thread %s", l.GetSlug(), l.GetNumber(), threadLabel(s))
			default:
				msg = fmt.Sprintf("thread %s already has %s#%d linked", threadLabel(s), l.GetSlug(), l.GetNumber())
			}
			return Result{Message: msg, JSON: pageapi.PullRequestLinked{
				Thread: publicrecord.Thread(s), Linked: res.Linked, Removed: res.Removed, PullRequest: publicrecord.LinkedPullRequest(l),
			}}, nil
		},
	}
}

// ViewThreadPRLink is the window's thread pick for a pull request's link, which thread.pr.link
// with ask opens: Go to Thread as a pick, whose row runs thread.pr.link with that thread.
const ViewThreadPRLink = "thread.pr.link"

// linkInFrontTitle is the palette row's title of thread.pr.link for the pull request in front,
// "Link #142 to a Thread"; "" (the command's own title) for none.
func linkInFrontTitle(c Context) string {
	if _, n, err := ParsePullRequestRef(c.ActivePullRequest); err == nil {
		return fmt.Sprintf("Link #%d to a Thread", n)
	}
	return ""
}

// prTarget is the pull request that repo and number name.
func prTarget(a Args) (slug string, n int, err error) {
	if slug, err = repoArg(a); err != nil {
		return "", 0, err
	}
	if n, err = prNumber(a); err != nil {
		return "", 0, err
	}
	return slug, n, nil
}

// pageNamesThread holds a page's call without ask to the thread that the user picked in it: one
// that it names, by its whole id, from a click. A command takes the end of an id for the whole,
// which could be another thread; and the thread of the page's context is not one the user picked.
// What a page learnt of a thread before, as a result of an earlier ask, gives it no more.
func pageNamesThread(uctx Context, a Args, name string) error {
	if uctx.Origin != OriginPage && uctx.Origin != OriginPlugin {
		return nil
	}
	if !uctx.AfterClick {
		return Failed(pageapi.Errorf(pageapi.Gesture, "%s from a page takes the user's click: a plugin's backend does not call it", name))
	}
	if !a.Given("thread") {
		return InvalidArg("thread", "from a page, pass { ask: true } for the app's thread pick, or the thread that the user picked in the page")
	}
	if id := a.String("thread"); len(id) < 3 || !strings.HasPrefix(id, "s-") || strings.ContainsAny(id, " ,\t\r\n") {
		return InvalidArg("thread", "expected a thread's whole id")
	}
	return nil
}
