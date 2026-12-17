package command

import (
	"context"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
)

// thread.pass-up (docs/notes/pass-up-question.md, docs/notes/pass-up-permission.md): a lead
// passes a worker's question or permission prompt up to the user without answering it and
// without stopping. It becomes the lead's ask in Needs you; the user's answer goes straight
// to the worker and the lead gets a wake saying what it was. A worker's question is the
// lead's to answer: this is only for a product decision the lead genuinely does not know,
// and a permission prompt only when the lead's own answer is refused or the call is not its
// to make, so the help says so in the agreed words and no more.
//
// The name: "pass up" is what the user called it, and it says the direction (to the user,
// above the lead) and that the lead hands it on rather than answering. "escalate" reads as
// a problem, "forward" names no direction, "ask-user" would read as the lead's own question.

// PassUpBackend is the slice of ThreadService thread.pass-up needs.
type PassUpBackend interface {
	PassUp(context.Context, *connect.Request[v1.PassUpQuestionRequest]) (*connect.Response[v1.PassUpQuestionResponse], error)
}

// PassUpRule is what a lead is told about a worker's question, in the skill, the help and
// the texts a lead reads when a worker asks.
const PassUpRule = "A worker's question is yours to answer. Answer it when you know the answer or can infer what the user wants. " +
	"Pass it up (thread pass-up) only for a product decision you are genuinely unsure of; then keep working. " +
	"A permission prompt: approve or deny it yourself; if your answer is refused, or the call is not yours to make, pass it up."

func threadPassUpCmd(b ThreadBackend) Command {
	return Command{
		Name:      "thread.pass-up",
		JSON:      reflect.TypeFor[PassedUp](),
		NoPalette: true,
		Title:     "Pass a Request Up to the User",
		Description: "Pass a worker's question or permission prompt up to the user without answering it: its pending request " +
			"(its question tool's prompt or its permission prompt), else its thread ask you have not answered. The user sees it as yours; " +
			"their answer goes straight to the worker, and you are woken with it. The app passes a permission prompt up itself when " +
			"you end a turn you were told of it in without answering. " + PassUpRule,
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "id", Type: String, Required: true, Positional: true, ID: ThreadID, Description: "The worker whose request goes up" + IDHelp},
			{Name: "request", Type: String, Description: "Its pending request's id (default: its oldest pending question or permission prompt, else its thread ask)"},
			{Name: "by", Type: String, DefaultToThreadEnv: true, ID: ThreadID,
				Description: "The lead passing it up, a thread above the worker (the CLI sets it from $CODE_FOUNDRY_THREAD)"},
		},
		When: hasThreadOrCLI,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			res, err := b.PassUp(ctx, connect.NewRequest(&v1.PassUpQuestionRequest{
				LeadThreadId: a.String("by"), WorkerId: a.String("id"), RequestId: a.String("request"),
			}))
			if err != nil {
				return Result{}, err
			}
			w := res.Msg.GetWorker()
			what := "question"
			if res.Msg.GetPermission() {
				what = "permission prompt"
			}
			msg := "passed thread " + threadLabel(w) + "'s " + what + " up to the user; keep working. "
			if res.Msg.GetThreadAsk() {
				msg += "It goes on with its assumption; the user's answer reaches it as your message, and you are woken with the answer"
			} else {
				msg += "It waits on the answer, which reaches it as if the user had answered it there; you are woken with the answer"
			}
			return Result{Message: msg, JSON: PassedUp{Thread: publicrecord.Thread(w), Question: res.Msg.GetQuestion(), Item: publicrecord.Item(res.Msg.GetItem(), true), Permission: res.Msg.GetPermission(), ThreadAsk: res.Msg.GetThreadAsk()}}, nil
		},
	}
}
