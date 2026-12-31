package command_test

import (
	"slices"
	"testing"
)

// answersForUser is every command that answers for the user (Command.AnswersForUser): a chord
// pressed in a page never runs one, not even a chord that the window saw pressed. Adding a
// verb here is a decision: it allows or approves something, says something to a thread in the
// user's name, or changes what a thread may do without asking.
var answersForUser = []string{
	"ember.followup.answer", // approves or rejects a proposal
	"page.trust",            // lets a page use the app
	"pr.review",             // approves a pull request in the user's name
	"pr.task",               // hands a thread a task in the user's name
	"request.answer",        // allows or denies a request
	"thread.edit",           // --permission: what the thread may do without asking
	"thread.message.resend", // says again what the user said
	"thread.respond",        // Claude's permission prompts, questions and plans
	"thread.send",           // says something in the user's name
}

// decides are the arguments that make a call an answer. A command that takes one answers for
// the user, unless it is in notAnswers with the reason.
var decides = []string{"answer", "decision", "permission", "verdict"}

var notAnswers = map[string]string{
	// The mode of the thread the user then makes by their own send in the composer.
	"thread.new": "permission",
	// What became of the app's own dialog, which the user answered there.
	"dialog.answered": "answer",
	"file.picked":     "answer",
	// What became of a page's toast, whose button the user pressed there or let go.
	"notification.toast.answer": "answer",
	// Files a message the user wrote as one of their decisions: it decides nothing itself.
	"ember.request.link": "decision",
}

// Every registered command is classified on purpose: the ones that answer for the user are
// exactly the list above, so marking a verb, or forgetting to mark one, fails here.
func TestAnswersForUserAreTheList(t *testing.T) {
	f := newFixture(t)
	var got []string
	for _, l := range f.reg.Declared() {
		if l.AnswersForUser {
			got = append(got, l.Name)
		}
	}
	slices.Sort(got)
	want := slices.Sorted(slices.Values(answersForUser))
	for _, n := range want {
		if _, ok := f.reg.Get(n); !ok {
			t.Errorf("%s is listed as answering for the user but not registered", n)
		}
	}
	if !slices.Equal(got, want) {
		t.Errorf("commands that answer for the user:\n got  %v\n want %v", got, want)
	}
}

// A new verb that takes a decision is not forgotten: it answers for the user, or says here why not.
func TestDecidingArgsAnswerForUser(t *testing.T) {
	f := newFixture(t)
	for _, l := range f.reg.Declared() {
		for _, a := range l.Args {
			if !slices.Contains(decides, a.Name) || l.AnswersForUser || notAnswers[l.Name] == a.Name {
				continue
			}
			t.Errorf("%s --%s decides something for the user: set AnswersForUser (and add it to answersForUser), or add it to notAnswers with why not", l.Name, a.Name)
		}
	}
}
