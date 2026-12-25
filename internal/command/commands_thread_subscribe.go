package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	threadstore "github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Wake subscriptions: thread.subscribe has the daemon send a thread (default: the one
// this runs in) a wake message when another thread settles (or is idle, needs attention,
// has an error, is disconnected), an action run finishes, a pull request's checks finish,
// it gets a review or comment, is pushed, merged or closed, or a plugin fires one of its
// wake sources (--plugin <plugin>/<source> with --arg k=v), or at a time or every
// interval (--at, --every), so an agent that started other threads or opened a pull
// request is woken instead of polling. thread.unsubscribe and thread.subscriptions manage
// them. thread.new --notify subscribes the creator to the new thread
// (commands_thread_lifecycle.go).

// UnsubscribeThreadParams is what Thread.Unsubscribe takes.
type UnsubscribeThreadParams struct {
	// By id; or, without it, every subscription of SubscriberThreadID to the target.
	SubscriptionID     string
	SubscriberThreadID string
	TargetThreadID     string
	TargetRunID        string
	TargetPullRequest  string
	// "<plugin>/<source>": every subscription of the subscriber to it, whatever its args.
	TargetPlugin string
	// Every timer subscription of the subscriber.
	TargetTimer bool
}

// SubscribeThreadParams is what Thread.Subscribe takes.
type SubscribeThreadParams struct {
	// The subscriber thread.
	SubscriberThreadID string
	// Exactly one target: a thread id, an action run id, a pull request, a plugin's
	// wake source ("<plugin>/<source>"), or a timer (TargetAt or TargetEvery).
	TargetThreadID string
	TargetRunID    string
	// "owner/name#123" or a github.com pull request URL.
	TargetPullRequest string
	TargetPlugin      string
	// A one-shot timer: fires once at this time (after now; INVALID_ARGUMENT otherwise).
	TargetAt time.Time
	// A repeating timer: fires every interval (at least one minute) from now until
	// unsubscribed; repeat is implied.
	TargetEvery time.Duration
	// UNSPECIFIED: SETTLED for a thread, FINISHED for a run, CHECKS_DONE for a pull
	// request, FIRED for a plugin or a timer. A run takes only FINISHED (or SETTLED); a
	// thread SETTLED to DISCONNECTED; a pull request CHECKS_DONE to CHANGED; a plugin and a
	// timer only FIRED (or SETTLED) (INVALID_ARGUMENT otherwise).
	Condition v1.ThreadSubscriptionCondition
	// Ignored for a run and a timer (TargetAt fires once, TargetEvery repeats).
	Repeat bool
	// A plugin target's args, by the source's arg names. An arg with a context defaults
	// to the subscriber's (its id, pull request or project); a required one without a
	// value is INVALID_ARGUMENT naming it.
	Args map[string]string
	// Why: kept on the subscription (on one line, at most 200 characters; longer is
	// INVALID_ARGUMENT), carried by its wake (a timer's header and JSON, the others'
	// JSON) and listed. Subscribing again with a note replaces the note.
	Note string
	// A thread target only (INVALID_ARGUMENT otherwise; BeforeSend and AfterOrdinal
	// exclusive). pr.task's forward subscribes before it sends, so a refusal is known
	// before the message promises a wake, then arms the subscription with the sent
	// message's ordinal. BeforeSend: the subscription never fires until a Subscribe with
	// the same subscriber, target and condition gives AfterOrdinal. AfterOrdinal: the
	// target meets the condition only once a turn that took in the message with this
	// ordinal (or a later one) ended (Thread's handled ordinal), or on a pending request
	// asked after it; at once when that already happened. The same subscription existing:
	// BeforeSend leaves it unchanged; an unarmed one is armed; an armed one waits for
	// the later ordinal; any other keeps its repeat flag and gate, and the note goes on
	// its next wake only (added to that wake's note, not stored). Neither is kept across
	// a daemon restart (the subscription then fires on the next transition).
	BeforeSend   bool
	AfterOrdinal int64
}

// SubscribeThreadResult is what Thread.Subscribe gives.
type SubscribeThreadResult struct {
	// The subscription; for a one-shot that fired at once, as it was when it fired (it
	// is no longer listed).
	Subscription *v1.ThreadSubscription
	// The target already met the condition: the wake was sent at once.
	Fired bool
	// The same subscription (subscriber, target, condition) existed: it is returned, with
	// repeat updated, and nothing fired.
	Existed bool
	// Why this subscription may not fire, one line each: a pull request whose state could
	// not be checked, a closed one, a stopped thread, a plugin that is not running. A wake
	// that cannot fire is refused (FAILED_PRECONDITION) instead.
	Warnings []string
}

// SubscriptionBackend is what the subscription commands need of internal/api's Thread.
type SubscriptionBackend interface {
	Subscribe(context.Context, SubscribeThreadParams) (*SubscribeThreadResult, error)
	Unsubscribe(context.Context, UnsubscribeThreadParams) ([]*v1.ThreadSubscription, error)
	ListSubscriptions(ctx context.Context, subscriberThreadID string) ([]*v1.ThreadSubscription, error)
}

// SubscriptionConditions are thread.subscribe's until values: a thread takes settled to
// disconnected, a run only finished (settled means finished for a run), a pull request
// checks-done to changed. A plugin's wake source takes none: its only condition is
// fired.
var SubscriptionConditions = append([]string{"settled", "idle", "attention", "error", "disconnected", "finished"}, pullRequestConditions...)

// pullRequestConditions are the conditions of a pull request target; the first is the
// default.
var pullRequestConditions = []string{"checks-done", "checks-failed", "checks-passed", "review", "comment",
	"review-requested", "head-pushed", "merged", "closed", "changed"}

// pullRequestVerbs say what a pull request does to meet a condition.
var pullRequestVerbs = map[v1.ThreadSubscriptionCondition]string{
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_CHECKS_DONE:      "finishes its checks",
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_CHECKS_FAILED:    "fails its checks",
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_CHECKS_PASSED:    "passes its checks",
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_REVIEW:           "gets a review",
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_COMMENT:          "gets a comment",
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_REVIEW_REQUESTED: "gets a review request",
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_HEAD_PUSHED:      "is pushed",
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_MERGED:           "is merged",
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_CLOSED:           "is closed",
	v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_CHANGED:          "changes",
}

// conditionName is a condition as thread.subscribe spells it.
func conditionName(c v1.ThreadSubscriptionCondition) string {
	return cmp.Or(publicvalue.Of(c), "settled")
}

// subscriptionTarget is "thread s-1", "run r-1", "pr acme/web#7", "plugin hello/tick" or
// "timer every 30m".
func subscriptionTarget(s *v1.ThreadSubscription) string {
	switch s.GetTarget() {
	case v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER:
		return "timer " + cmp.Or(s.GetTargetName(), strings.Replace(s.GetTargetId(), ":", " ", 1))
	case v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_ACTION_RUN:
		return "run " + s.GetTargetId()
	case v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PULL_REQUEST:
		return "pr " + s.GetTargetId()
	case v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PLUGIN:
		return "plugin " + s.GetTargetId()
	}
	return "thread " + s.GetTargetId()
}

// subscriptionArgs is a plugin subscription's args, "every=2s pr=a/b#1" (sorted), "" for
// none.
func subscriptionArgs(s *v1.ThreadSubscription) string {
	args := s.GetArgs()
	keys := make([]string, 0, len(args))
	for k := range args {
		if k == "until" && untilFinished(s) {
			continue // the repeat column and "until it finishes" say it
		}
		keys = append(keys, k)
	}
	slices.Sort(keys)
	parts := make([]string, len(keys))
	for i, k := range keys {
		parts[i] = k + "=" + args[k]
	}
	return strings.Join(parts, " ")
}

// untilFinished reports whether s is a --notify subscription, which ends with the wake
// reporting its thread finished.
func untilFinished(s *v1.ThreadSubscription) bool { return s.GetArgs()["until"] == "finished" }

// parseWakeArgs reads thread.subscribe's --arg values: "k=v" lines (the CLI joins a
// repeated flag's values with newlines).
func parseWakeArgs(raw string) (map[string]string, error) {
	var out map[string]string
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		k = strings.TrimSpace(k)
		_, dup := out[k]
		switch {
		case !ok || k == "":
			return nil, InvalidArg("arg", "%q is not name=value", line)
		case dup:
			return nil, InvalidArg("arg", "%s given twice", k)
		}
		if out == nil {
			out = map[string]string{}
		}
		out[k] = strings.TrimSpace(v)
	}
	return out, nil
}

// subscriptionLine is one subscription in a message: "sub-1: s-p wakes when thread s-c
// is settled (repeat)", then " · <note>" when it has one.
func subscriptionLine(s *v1.ThreadSubscription) string {
	line := subscriptionWhat(s)
	if n := s.GetNote(); n != "" {
		line += " · " + n
	}
	return line
}

// subscriptionWhat is subscriptionLine without the note.
func subscriptionWhat(s *v1.ThreadSubscription) string {
	how := "once"
	switch {
	case untilFinished(s):
		how = "repeat until it finishes"
	case s.GetRepeat():
		how = "repeat"
	}
	verb := "is " + conditionName(s.GetCondition())
	switch s.GetCondition() {
	case v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FIRED:
		verb = "fires"
		if a := subscriptionArgs(s); a != "" {
			verb += " (" + a + ")"
		}
	case v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_ATTENTION:
		verb = "needs attention"
	case v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_ERROR:
		verb = "has an error"
	case v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FINISHED:
		verb = "finishes"
	}
	if v, ok := pullRequestVerbs[s.GetCondition()]; ok {
		verb = v
	}
	if s.GetTarget() == v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER {
		return s.GetId() + ": " + s.GetSubscriberThreadId() + " wakes " + timerWhen(s) + " (" + how + ")"
	}
	return s.GetId() + ": " + s.GetSubscriberThreadId() + " wakes when " + subscriptionTarget(s) + " " + verb + " (" + how + ")"
}

// timerWhen is a timer subscription's schedule: "every 30m", or "at 14:00 CDT" in local
// time ("at Oct 21 14:00 CDT" when not today), as thread subscriptions lists it and the
// wake says it; --json keeps the UTC target id.
func timerWhen(s *v1.ThreadSubscription) string {
	kind, v, _ := strings.Cut(s.GetTargetId(), ":")
	if kind == "at" {
		if t, err := time.Parse(time.RFC3339Nano, v); err == nil {
			v = threadstore.ClockTime(t, time.Now())
		}
	}
	return kind + " " + v
}

// parseTimerAt reads thread.subscribe's --at: an RFC 3339 time, or a duration from now
// ("30m", "2h").
func parseTimerAt(raw string, now time.Time) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t, nil
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return time.Time{}, InvalidArg("at", "%q is neither an RFC 3339 time (2026-10-20T09:00:00-05:00) nor a duration from now (30m, 2h)", raw)
	}
	return now.Add(d), nil
}

// parseTimerEvery reads thread.subscribe's --every: a duration of at least a minute.
func parseTimerEvery(raw string) (time.Duration, error) {
	d, err := time.ParseDuration(strings.TrimSpace(raw))
	if err != nil || d < time.Minute {
		return 0, InvalidArg("every", "%q is not a duration of at least 1m (30m, 2h)", raw)
	}
	return d, nil
}

// subscribeTargetArgs reads exactly one of target, run, a pull request (repo and number) and
// plugin, or none of them with timers (the count of the timer args given: at, every;
// unsubscribe's timers).
func subscribeTargetArgs(a Args, timers int) (target, run, pr, plugin string, err error) {
	target, run = strings.TrimSpace(a.String("target")), strings.TrimSpace(a.String("run"))
	if pr, err = wakePR(a, false); err != nil {
		return "", "", "", "", err
	}
	plugin = strings.TrimSpace(a.String("plugin"))
	n := timers
	for _, t := range []string{target, run, pr, plugin} {
		if t != "" {
			n++
		}
	}
	if n != 1 {
		why := "give exactly one target: target (a thread id), run (an action run id), repo and number (a pull request), plugin (<plugin>/<source>; code-foundry plugin list <plugin> lists them), or a timer (at or every)"
		if n == 0 && a.Given("thread") {
			// Until 1.0.0 --thread was the thread to wake on; it is the subscribed one now.
			why += "; --thread is the subscribed thread (default: yours), the thread to wake on is --target"
		}
		return "", "", "", "", InvalidArg("target", "%s", why)
	}
	return target, run, pr, plugin, nil
}

// countSet counts the String args of names that are not empty.
func countSet(a Args, names ...string) int {
	n := 0
	for _, name := range names {
		if strings.TrimSpace(a.String(name)) != "" {
			n++
		}
	}
	return n
}

// boolCount is 1 for true.
func boolCount(b bool) int {
	if b {
		return 1
	}
	return 0
}

func threadSubscribe(b ThreadBackend) Command {
	return Command{
		Name:      "thread.subscribe",
		JSON:      reflect.TypeFor[Subscribed](),
		NoPalette: true,
		Title:     "Subscribe Thread to Wakes",
		Description: "Wake a thread with a message when another thread settles, " +
			"an action run finishes, a pull request's checks finish, a plugin wake fires (plugin list <plugin>), or at a time or every interval (at, every). " +
			"Fires on each change into the condition, and at once when already met; once by default, every time with repeat. " +
			"Refuses a wake that cannot fire; warns when it may not.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "thread", Type: String, Required: true, Context: ContextThread, ID: ThreadID, Description: "The thread to wake (default: the active one; in a thread, your own)" + IDHelp},
			{Name: "target", Type: String, ID: ThreadID, Description: "Target thread id" + IDHelp},
			{Name: "run", Type: String, ID: RunID, Description: "Target action run id (r-…; see action runs)" + IDHelp},
			wakeRepoArg("wake on that pull request"),
			wakeNumberArg(),
			{Name: "plugin", Type: String, Description: "Target wake source, <plugin>/<source> (code-foundry plugin list <plugin> lists them)"},
			{Name: "arg", Type: String, Repeatable: true, Description: "A wake source's arg as name=value; " +
				"args with a context default to this thread's (its id, pull request, project)"},
			{Name: "at", Type: String, Description: "A timer: wake once at this time, RFC 3339 (2026-10-20T09:00:00-05:00) or a duration from now (30m, 2h)"},
			{Name: "every", Type: String, Description: "A timer: wake every interval (at least 1m: 30m, 2h) until unsubscribed; repeat is implied"},
			{Name: "until", Type: Enum, Enum: SubscriptionConditions,
				Description: "Default: settled for a thread, finished for a run, checks-done for a pull request"},
			{Name: "repeat", Type: Bool, Description: "Wake on every change into the condition, not once"},
			{Name: "note", Type: String, Description: "Why: what to do when it fires (one line, at most 200 characters); " +
				"the wake carries it and thread subscriptions lists it. Subscribing again with a note replaces it"},
		},
		When: hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			target, run, pr, plugin, err := subscribeTargetArgs(a, countSet(a, "at", "every"))
			if err != nil {
				return Result{}, err
			}
			var at time.Time
			var every time.Duration
			if raw := a.String("at"); raw != "" {
				if at, err = parseTimerAt(raw, time.Now()); err != nil {
					return Result{}, err
				}
			}
			if raw := a.String("every"); raw != "" {
				if every, err = parseTimerEvery(raw); err != nil {
					return Result{}, err
				}
			}
			args, err := parseWakeArgs(a.String("arg"))
			if err != nil {
				return Result{}, err
			}
			if _, err := threadstore.CleanNote(a.String("note")); err != nil {
				return Result{}, InvalidArg("note", "is at most %d characters", threadstore.MaxNote)
			}
			until := a.String("until")
			isPR := slices.Contains(pullRequestConditions, until)
			switch {
			case run != "" && until != "" && until != "settled" && until != "finished":
				return Result{}, InvalidArg("until", "an action run's only condition is finished, not %s", until)
			case target != "" && (until == "finished" || isPR):
				return Result{}, InvalidArg("until", "%s is not a thread's condition; a thread takes settled, idle, attention, error or disconnected", until)
			case pr != "" && until != "" && !isPR:
				return Result{}, InvalidArg("until", "%s is not a pull request's condition; a pull request takes %s", until, strings.Join(pullRequestConditions, ", "))
			case plugin != "" && until != "" && until != "settled":
				return Result{}, InvalidArg("until", "a plugin's wake source fires when the plugin fires it; leave until out (not %s)", until)
			case (!at.IsZero() || every != 0) && until != "" && until != "settled":
				return Result{}, InvalidArg("until", "a timer fires at its time; leave until out (not %s)", until)
			case plugin == "" && len(args) > 0:
				return Result{}, InvalidArg("arg", "args are for a plugin's wake source (--plugin)")
			}
			cond := publicvalue.Parse[v1.ThreadSubscriptionCondition](until)
			if plugin != "" || !at.IsZero() || every != 0 {
				cond = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_UNSPECIFIED
			}
			res, err := b.Subscribe(ctx, SubscribeThreadParams{
				SubscriberThreadID: a.String("thread"), TargetThreadID: target, TargetRunID: run, TargetPullRequest: pr,
				TargetPlugin: plugin, TargetAt: at, TargetEvery: every, Args: args, Condition: cond, Repeat: a.Bool("repeat"),
				Note: a.String("note"),
			})
			if err != nil {
				return Result{}, err
			}
			s := res.Subscription
			msg := "subscribed " + subscriptionLine(s)
			switch {
			case res.Existed:
				msg = "already subscribed " + subscriptionLine(s)
			case res.Fired && !s.GetRepeat():
				msg = "woke " + s.GetSubscriberThreadId() + " at once: " + subscriptionTarget(s) + " already met the condition (" +
					conditionName(s.GetCondition()) + "); the one-shot subscription " + s.GetId() + " is done"
			case res.Fired:
				msg += "; woke it at once: the target already met the condition"
			}
			if !res.Existed && (!res.Fired || s.GetRepeat()) {
				msg += "\n" + lookHint(s.GetSubscriberThreadId())
			}
			out := Subscribed{Subscription: publicrecord.Subscriptions([]*v1.ThreadSubscription{s})[0], Fired: res.Fired, Existed: res.Existed,
				Warnings: orEmpty(res.Warnings)}
			return Result{Message: msg, JSON: out, Warnings: res.Warnings}, nil
		},
	}
}

// lookHint is the line thread.subscribe adds when it adds a subscription: the subscriber
// now waits, sorted under Working, where the user rarely looks, and a notification about it is
// how it asks them to look meanwhile.
func lookHint(id string) string {
	return id + " is now waiting and may be out of the user's sight; if they need to look at something meanwhile, run " +
		"code-foundry notification post \"<what to look at>\" --thread " + id + " (it does nothing when the thread is on their screen)."
}

func threadUnsubscribe(b ThreadBackend) Command {
	stopping := stopWaitingShells(b)
	return Command{
		Name:      "thread.unsubscribe",
		JSON:      reflect.TypeFor[UnsubscribeResult](),
		NoPalette: true,
		Title:     "Unsubscribe Thread from Wakes",
		Description: "Remove wake subscriptions by id (several separated by spaces or commas: every one must exist, or none " +
			"is removed; exit 1 if a removal fails), or every subscription of a thread (default: the thread this runs in) to a target, " +
			"or with all everything that would wake it; all with shells also stops its background shells. Child threads keep working, subagents run to their end.",
		Category:     "Thread",
		NoKeybinding: true,
		// The waiting strip's Stop waiting.
		Rows: []Row{{Args: map[string]string{"all": "true", "shells": "true"}, Title: "Stop Waiting", NoKeybinding: true, When: canStopWaiting(b)}},
		Args: []ArgSpec{
			{Name: "subscription", Type: String, Positional: true, Repeatable: true, ID: SubscriptionID, IDList: true,
				Description: "Subscription id (sub-…), or several separated by spaces or commas" + IDHelp},
			{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID, Description: "With a target or all: the subscribed thread (default: the active one; in a thread, your own)" + IDHelp},
			{Name: "target", Type: String, ID: ThreadID, Description: "Remove the subscriptions to this thread" + IDHelp},
			{Name: "run", Type: String, ID: RunID, Description: "Remove the subscriptions to this action run" + IDHelp},
			wakeRepoArg("remove the subscriptions to that pull request"),
			wakeNumberArg(),
			{Name: "plugin", Type: String, Description: "Remove the subscriptions to this wake source, <plugin>/<source> (whatever their args)"},
			{Name: "timers", Type: Bool, Description: "Remove every timer (at, every) of the thread"},
			{Name: "all", Type: Bool, Description: "Remove everything that would wake the thread: its subscriptions of every kind, and the wakes on their way or held for it"},
			{Name: "shells", Type: Bool, Description: "With all: also stop the thread's background shells (it asks first, naming them)"},
			shownArg,
		},
		Confirm:      "Stop this thread's background shells?",
		ConfirmLabel: "Stop waiting",
		BindConfirm:  shownArg.Name,
		ConfirmIf:    func(ctx context.Context, _ Context, a Args) bool { return len(stopping(ctx, a)) > 0 },
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) string {
			return stopWaitingConfirm(stopping(ctx, a))
		},
		ConfirmBind: func(ctx context.Context, _ Context, a Args, asked string) string {
			now := stopping(ctx, a)
			if stopWaitingConfirm(now) != asked {
				return noShellsShown
			}
			return shellIDs(now)
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			ids := splitList(a.String("subscription"))
			targeted := a.String("target") != "" || a.String("run") != "" || a.String("repo") != "" || a.Has("number") || a.String("plugin") != "" || a.Bool("timers")
			switch {
			case a.Bool("shells") && !a.Bool("all"):
				return Result{}, InvalidArg("shells", "shells goes with all")
			case a.Bool("all") && (len(ids) > 0 || targeted):
				return Result{}, InvalidArg("all", "give all alone, without subscription ids or a target")
			case a.Bool("all"):
				return stopWaiting(ctx, b, a, stopping)
			case len(ids) > 1:
				if targeted {
					return Result{}, InvalidArg("subscription", "give subscription ids or a target, not both")
				}
				return unsubscribeEach(ctx, b, ids)
			}
			req := UnsubscribeThreadParams{}
			if len(ids) == 1 {
				req.SubscriptionID = ids[0]
			}
			if req.SubscriptionID == "" {
				target, run, pr, plugin, err := subscribeTargetArgs(a, boolCount(a.Bool("timers")))
				if err != nil {
					if targeted {
						return Result{}, err
					}
					return Result{}, InvalidArg("subscription", "give a subscription id, a target (target, run, repo and number, plugin or timers), or all")
				}
				if a.String("thread") == "" {
					return Result{}, InvalidArg("thread", "give the subscribed thread's id with a target")
				}
				req.SubscriberThreadID, req.TargetThreadID, req.TargetRunID, req.TargetPullRequest, req.TargetPlugin = a.String("thread"), target, run, pr, plugin
				req.TargetTimer = a.Bool("timers")
			} else if targeted {
				return Result{}, InvalidArg("subscription", "give a subscription id or a target, not both")
			}
			res, err := b.Unsubscribe(ctx, req)
			if err != nil {
				return Result{}, err
			}
			var lines []string
			for _, s := range res {
				lines = append(lines, "removed "+subscriptionLine(s))
			}
			return Result{Message: strings.Join(lines, "\n"), JSON: UnsubscribeResult{Removed: publicrecord.Subscriptions(res), Failed: []SubscriptionFailure{}, StoppedShells: []pageapi.BackgroundShell{}}}, nil
		},
	}
}

// Subscribed is thread.subscribe's --json.
type Subscribed struct {
	Subscription pageapi.ThreadSubscription `json:"subscription" doc:"For a one-shot that fired at once, as it was when it fired: it is no longer listed."`
	Fired        bool                       `json:"fired" doc:"The target already met the condition, and the wake went at once."`
	Existed      bool                       `json:"existed" doc:"The same subscription was there: it is given, with repeat as asked, and nothing fired."`
	Warnings     []string                   `json:"warnings" doc:"Why it may not fire, a line each."`
}

func threadSubscriptions(r *Registry, b ThreadBackend) Command {
	return Command{
		Name:      "thread.subscriptions",
		JSON:      reflect.TypeFor[pageapi.ThreadSubscriptionList](),
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Thread Wake Subscriptions",
		Description: "List a thread's wake subscriptions (default: the thread this runs in; --all for every thread) " +
			"with their targets' status and how often they fired.",
		Category:     "Thread",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "thread", Type: String, Positional: true, Context: ContextThread, ID: ThreadID, Description: "The subscribed thread (default: the thread this runs in)" + IDHelp},
			{Name: "all", Type: Bool, CLIOnly: true, Description: "Every thread's subscriptions"},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			id := a.String("thread")
			if a.Bool("all") {
				id = ""
			} else if id == "" {
				return Result{}, InvalidArg("thread", "give a thread, or --all for every thread")
			}
			res, err := b.ListSubscriptions(ctx, id)
			if err != nil {
				return Result{}, err
			}
			// The text and --json (as thread.subscriptions reads it) of one answer.
			return Result{Message: formatSubscriptions(res, id), JSON: pageapi.ThreadSubscriptionList{Items: publicrecord.Subscriptions(res)}}, nil
		},
	}
}

// formatSubscriptions is thread.subscriptions' table, with a NOTE column when any has
// a note.
func formatSubscriptions(subs []*v1.ThreadSubscription, subscriber string) string {
	if len(subs) == 0 {
		if subscriber != "" {
			return "thread " + subscriber + " has no wake subscriptions"
		}
		return "no wake subscriptions"
	}
	named := func(id, name string) string {
		if name != "" {
			return id + " (" + name + ")"
		}
		return id
	}
	notes := slices.ContainsFunc(subs, func(s *v1.ThreadSubscription) bool { return s.GetNote() != "" })
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	header := "ID\tSUBSCRIBER\tTARGET\tUNTIL\tREPEAT\tFIRED\tLAST FIRED\tTARGET STATUS"
	if notes {
		header += "\tNOTE"
	}
	_, _ = fmt.Fprintln(tw, header)
	for _, s := range subs {
		repeat, last := "no", "-"
		switch {
		case untilFinished(s):
			repeat = "until done"
		case s.GetRepeat():
			repeat = "yes"
		}
		if t := s.GetLastFiredAt(); t != nil {
			last = t.AsTime().Local().Format(time.DateTime)
		}
		id := s.GetTargetId()
		if args := subscriptionArgs(s); args != "" {
			id += " " + args
		}
		target := strings.SplitN(subscriptionTarget(s), " ", 2)[0] + " " + named(id, s.GetTargetName())
		switch s.GetTarget() {
		case v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PULL_REQUEST:
			target = "pr " + cmp.Or(s.GetTargetName(), s.GetTargetId()) // the name starts with the id
		case v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER:
			target = subscriptionTarget(s) // "timer every 30m"
		}
		row := strings.Join([]string{s.GetId(), named(s.GetSubscriberThreadId(), s.GetSubscriberName()), target,
			conditionName(s.GetCondition()), repeat, strconv.FormatInt(s.GetFiredCount(), 10), last, s.GetTargetStatus()}, "\t")
		if notes {
			row += "\t" + s.GetNote()
		}
		_, _ = fmt.Fprintln(tw, row)
	}
	_ = tw.Flush()
	lines := strings.Split(strings.TrimRight(sb.String(), "\n"), "\n")
	for i, l := range lines {
		lines[i] = strings.TrimRight(l, " ") // a row without a note
	}
	return strings.Join(lines, "\n")
}
