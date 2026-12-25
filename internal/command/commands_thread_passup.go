package command

import (
	"context"
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"reflect"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.pass-up: a lead passes a worker's question or permission prompt up to the user
// without answering it and without stopping. It becomes the lead's ask in Needs you; the
// user's answer goes straight to the worker and the lead gets a wake saying what it was. A
// worker's question is the lead's to answer: this is only for a product decision the lead
// genuinely does not know, and a permission prompt only when the lead's own answer is
// refused or the call is not its to make, so the help says exactly that and no more.
//
// The name: "pass up" is what the user called it, and it says the direction (to the user,
// above the lead) and that the lead hands it on rather than answering. "escalate" reads as
// a problem, "forward" names no direction, "ask-user" would read as the lead's own question.

// PassUpQuestionResult is what Thread.PassUp gives.
type PassUpQuestionResult struct {
	Worker *v1.Thread
	// The question was the worker's thread ask (it keeps working); else its question tool's
	// prompt or its permission prompt (it waits).
	ThreadAsk bool
	// Its first question's text.
	Question string
	// The question item on the lead, which the user answers (Respond on the lead).
	Item *v1.ThreadItem
	// It was the worker's permission prompt: item is a permission request.
	Permission bool
}

// PassUpBackend is what thread.pass-up needs of internal/api's Thread.
type PassUpBackend interface {
	PassUp(ctx context.Context, leadThreadID, workerID, requestID string) (*PassUpQuestionResult, error)
}

// PassUpRule is what a lead is told about a worker's question, in the skill, the help and
// the texts a lead reads when a worker asks.
const PassUpRule = "A worker's question is yours to answer. Answer it when you know the answer or can infer what the user wants. " +
	"Pass it up (thread pass-up) only for a product decision you are genuinely unsure of; then keep working. " +
	"A permission prompt: approve or deny it yourself; if your answer is refused, or the call is not yours to make, pass it up."

func threadPassUpCmd(b ThreadBackend) Command {
	return Command{
		Name:      "thread.pass-up",
		Page:      &PageAction{Changes: []string{"thread.list", "thread.read"}},
		JSON:      reflect.TypeFor[pageapi.PassedUp](),
		NoPalette: true,
		Title:     "Pass a Request Up to the User",
		Description: "Pass a worker's question or permission prompt up to the user without answering it: its pending request " +
			"(its question tool's prompt or its permission prompt), else its thread ask you have not answered. The user sees it as yours; " +
			"their answer goes straight to the worker, and you are woken with it. The app passes a permission prompt up itself when " +
			"you end a turn you were told of it in without answering. " + PassUpRule,
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "thread", Type: String, Required: true, Positional: true, ID: ThreadID, Description: "The worker whose request goes up" + IDHelp},
			{Name: "request", Type: String, Description: "Its pending request's id (default: its oldest pending question or permission prompt, else its thread ask)"},
		},
		When: hasThreadOrCLI,
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			res, err := b.PassUp(ctx, uctx.SenderThread(), a.String("thread"), a.String("request"))
			if err != nil {
				return Result{}, err
			}
			w := res.Worker
			what := "question"
			if res.Permission {
				what = "permission prompt"
			}
			msg := "passed thread " + threadLabel(w) + "'s " + what + " up to the user; keep working. "
			if res.ThreadAsk {
				msg += "It goes on with its assumption; the user's answer reaches it as your message, and you are woken with the answer"
			} else {
				msg += "It waits on the answer, which reaches it as if the user had answered it there; you are woken with the answer"
			}
			return Result{Message: msg, JSON: pageapi.PassedUp{Thread: publicrecord.Thread(w), Question: res.Question, Item: publicrecord.Item(res.Item, true), Permission: res.Permission, ThreadAsk: res.ThreadAsk}}, nil
		},
	}
}
