package command

import "context"

// ViewPullRequestGoto is the ShowView name of pr.goto: the palette's Go to Pull Request
// page, an action on per-window GUI state like ViewThreadGoto. Every window opens it over
// whatever it shows.
const ViewPullRequestGoto = "pr.goto"

// prGotoCommand is pr.goto. The GUI presents it in the window (keys/bindings.ts): a quick
// switcher over every pull request the app knows, in every repository, whose Enter opens
// the pull request in its tab as a row of the Pull Requests page does. It has no chord: the
// palette lists it, and typing a number in the palette opens it too. The CLI's reaches every
// window through ShowView. Left out of the agents' index (NoIndex): agents read pull
// requests with the pr.* verbs and gh.
func (d ViewDeps) prGotoCommand() Command {
	return Command{
		Name:        "pr.goto",
		Page:        &PageAction{AfterClick: true},
		JSON:        emitJSON,
		Title:       "Go to Pull Request",
		Description: "Jump to a pull request by number or title: every pull request the app knows, in every repository, open ones first.",
		Category:    "View",
		NoIndex:     true,
		Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
			return EmitTo(d.Emitter, showViewIntent(ViewPullRequestGoto, nil)).CLIResult(uctx), nil
		},
	}
}
