package command

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// NotificationDeps are what the notification.* commands use (docs/notes/notifications-1-store.md).
// A nil Store registers them failing with Unimplemented. Now is the clock --show-at and
// --until are read against (default time.Now).
type NotificationDeps struct {
	Store notification.Store
	Now   func() time.Time
}

// PostOutcome is what a post did: posted, scheduled (it waits for its show-at), updated (its
// key was posted before) or unchanged.
type PostOutcome string

// Values are notification.Outcome's.
func (PostOutcome) Values() []string { return []string{"posted", "scheduled", "updated", "unchanged"} }

// NotificationPosted is notification.post's --json: the notification and what the post did.
type NotificationPosted struct {
	Outcome      PostOutcome          `json:"outcome"`
	Notification pageapi.Notification `json:"notification"`
}

// NotificationActed is notification.act's --json: the notification after the action, the
// action, and what the command it ran gave.
type NotificationActed struct {
	Notification pageapi.Notification       `json:"notification"`
	Action       pageapi.NotificationAction `json:"action"`
	Contents     json.RawMessage            `json:"contents,omitempty" doc:"The --json of the command the action ran, as it gave it: thread.new's thread for a start button. Left out when it gave none."`
}

// NotificationsSeen is notification.seen's --json.
type NotificationsSeen struct {
	Seen int `json:"seen" doc:"How many were unseen before."`
}

// NotificationsCleared is notification.clear's --json.
type NotificationsCleared struct {
	Dismissed int `json:"dismissed"`
}

// notificationAction is a button as the notification reads give it.
func notificationAction(a notification.Action) pageapi.NotificationAction {
	out := pageapi.NotificationAction{Label: a.Label, Resolves: a.Resolves, Kind: pageapi.NotificationDoesSomething, Args: []pageapi.NameValue{},
		ThreadID: a.ThreadID, Text: a.Text, Prompt: a.Prompt, ProjectID: a.ProjectID, URL: a.URL}
	if slices.Contains(pageapi.NotificationActionKind("").Values(), string(a.Kind)) {
		out.Kind = pageapi.NotificationActionKind(a.Kind)
	}
	if a.Kind == notification.KindCommand {
		out.Command = a.Command
		out.Args = publicrecord.NameValues(a.Args)
	}
	return out
}

// notificationRecord is n as the notification reads give it, its times in UTC as theirs are.
func notificationRecord(n notification.Notification) pageapi.Notification {
	v := pageapi.Notification{ID: n.ID, Source: n.Source, Key: n.Key, Level: pageapi.NotificationLevel(n.Level), TimeSensitive: n.TimeSensitive,
		Title: n.Title, Body: n.Body, ThreadID: n.ThreadID, Actions: []pageapi.NotificationAction{}, Status: pageapi.NotificationStatus(n.Status()),
		ShowAt: utc(n.ShowAt), CreatedAt: utc(n.CreatedAt), UpdatedAt: utc(n.UpdatedAt), ArrivedAt: utc(n.ArrivedAt), SnoozedUntil: utc(n.SnoozedUntil), Seen: n.Seen}
	for _, a := range n.Present().Actions {
		v.Actions = append(v.Actions, notificationAction(a))
	}
	return v
}

// utc is t in UTC, and the zero time as it is: omitzero leaves that out.
func utc(t time.Time) time.Time {
	if t.IsZero() {
		return t
	}
	return t.UTC()
}

var notificationLevelNames = []string{string(notification.LevelInfo), string(notification.LevelWarning), string(notification.LevelError)}

// notificationIDArg is the notification an id-taking verb acts on.
var notificationIDArg = ArgSpec{Name: "id", Type: String, Required: true, Positional: true, ID: NotificationID,
	Description: "Notification id (notification list)" + IDHelp}

// RegisterNotification registers notification.post, .list, .dismiss, .snooze, .act,
// .seen, .clear and .withdraw: the bell's notifications. A notification posted here has the
// source "command"; a plugin's come through the plugin protocol.
func RegisterNotification(r *Registry, d NotificationDeps) error {
	s := d.Store
	if s == nil {
		s = noNotifications{}
	}
	now := d.Now
	if now == nil {
		now = time.Now
	}
	r.SetIDLister(NotificationID, func(context.Context) ([]string, error) {
		var ids []string
		for _, n := range s.List(true) {
			ids = append(ids, n.ID)
		}
		return ids, nil
	})
	return r.RegisterAll(
		Command{
			Name:      "notification.post",
			JSON:      reflect.TypeFor[NotificationPosted](),
			NoIndex:   true,
			NoPalette: true,
			Title:     "Notifications: Post",
			Description: "Post a notification to the bell. One per key: posting a key again with the same content changes nothing, " +
				"with new content updates it in place; a key the user dismissed stays dismissed until its content changes. " +
				"Without a key, the title, body and thread are the key.",
			Category:     "Notifications",
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "title", Type: String, Required: true, Positional: true, Rest: true,
					Description: fmt.Sprintf("The title, one line of at most %d characters (several words need no quotes)", notification.MaxTitle)},
				{Name: "body", Type: String, Description: fmt.Sprintf("More detail, at most %d characters", notification.MaxBody)},
				{Name: "level", Type: Enum, Enum: notificationLevelNames, Default: string(notification.LevelInfo), Description: "How serious it is"},
				{Name: "key", Type: String, Description: "Identifies it: post the key again to update it, notification withdraw to take it back"},
				{Name: "thread", Type: String, ID: ThreadID, Description: "The thread it is about" + IDHelp},
				{Name: "time-sensitive", Type: Bool, Description: "Sort it first and count it in the Dock badge"},
				{Name: "show-at", Type: String, Description: "Keep it out of the bell until then: " + SnoozeUntilHelp},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				p := notification.Post{Source: notification.SourceCommand, Key: a.String("key"), Level: notification.Level(a.String("level")),
					TimeSensitive: a.Bool("time-sensitive"), Title: a.String("title"), Body: a.String("body"), ThreadID: a.String("thread")}
				if a.Has("show-at") {
					t, err := parseSnoozeUntil(a.String("show-at"), now(), time.Local)
					if err != nil {
						return Result{}, InvalidArg("show-at", "%v", err)
					}
					p.ShowAt = t
				}
				res, err := s.Post(ctx, p)
				if err != nil {
					return Result{}, notificationErr(err, "title")
				}
				return Result{Message: postMessage(res, now()), JSON: NotificationPosted{Outcome: PostOutcome(res.Outcome), Notification: notificationRecord(res.Notification)}}, nil
			},
		},
		Command{
			Name:      "notification.list",
			JSON:      reflect.TypeFor[pageapi.Notifications](),
			NoIndex:   true,
			NoPalette: true,
			ReadOnly:  true,
			Title:     "Notifications: List",
			Description: "List the bell's notifications, then the snoozed and scheduled ones; with closed or all, also the dismissed, " +
				"withdrawn and resolved ones the daemon keeps.",
			Category:     "Notifications",
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "closed", Type: Int, Description: fmt.Sprintf("Also a page of this many of the dismissed, withdrawn and resolved ones, the latest change first (at most %d)", notification.MaxClosedPage)},
				{Name: "after", Type: String, Description: "With closed: the page that follows this one's closed.next"},
				{Name: "all", Type: Bool, CLIOnly: true, Description: "Also every dismissed, withdrawn and resolved one the daemon keeps, all pages"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				closed, after := a.Int("closed"), a.String("after")
				switch {
				case a.Bool("all") && (a.Has("closed") || after != ""):
					return Result{}, InvalidArg("all", "all is every page: give it without closed and after")
				case closed < 0 || closed > notification.MaxClosedPage:
					return Result{}, InvalidArg("closed", "closed must be 0 to %d, not %d", notification.MaxClosedPage, closed)
				case after != "" && closed == 0:
					return Result{}, InvalidArg("after", "after is a page of closed ones: give closed too")
				}
				// The table and --json are one read's.
				var out pageapi.Notifications
				var read bool
				var err error
				if a.Bool("all") {
					out, read, err = allNotifications(ctx, r, uctx, s)
				} else {
					out, read, err = sameRead[pageapi.Notifications](ctx, r, uctx, "notification.list", a, nil)
				}
				if err != nil {
					return Result{}, err
				}
				if !read {
					// Without the app's data (a test that registers only this domain): the store's.
					ns, err := storeNotifications(s, closed, after, a.Bool("all"))
					if err != nil {
						return Result{}, InvalidArg("after", "%v", err)
					}
					return Result{Message: formatNotifications(ns, now())}, nil
				}
				ns := out.Notifications
				if out.Closed != nil {
					ns = append(slices.Clone(ns), out.Closed.Items...)
				}
				return Result{Message: formatNotifications(ns, now()), JSON: out}, nil
			},
		},
		Command{
			Name:         "notification.dismiss",
			JSON:         reflect.TypeFor[pageapi.Notification](),
			NoPalette:    true,
			NoIndex:      true,
			Title:        "Notifications: Dismiss",
			Description:  "Dismiss a notification. Its source posting it again with the same content leaves it dismissed.",
			Category:     "Notifications",
			NoKeybinding: true,
			Args:         []ArgSpec{notificationIDArg},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				before, err := s.Get(a.String("id"))
				if err != nil {
					return Result{}, notificationErr(err, "id")
				}
				n, err := s.Dismiss(ctx, before.ID)
				if err != nil {
					return Result{}, notificationErr(err, "id")
				}
				msg := fmt.Sprintf("dismissed notification %s: %s", n.ID, n.Title)
				if before.State != notification.StateActive {
					msg = fmt.Sprintf("notification %s was %s already", n.ID, n.State)
				}
				return Result{Message: msg, JSON: notificationRecord(n)}, nil
			},
		},
		Command{
			Name:         "notification.snooze",
			JSON:         reflect.TypeFor[pageapi.Notification](),
			NoPalette:    true,
			NoIndex:      true,
			Title:        "Notifications: Snooze",
			Description:  "Hide a notification until a time, when it comes back to the bell as if it had just arrived.",
			Category:     "Notifications",
			NoKeybinding: true,
			Args: []ArgSpec{notificationIDArg,
				{Name: "until", Type: String, Required: true, Description: "When it comes back: " + SnoozeUntilHelp}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				t := now()
				until, err := parseSnoozeUntil(a.String("until"), t, time.Local)
				if err != nil {
					return Result{}, InvalidArg("until", "%v", err)
				}
				n, err := s.Snooze(ctx, a.String("id"), until)
				if err != nil {
					return Result{}, notificationErr(err, "until")
				}
				return Result{Message: fmt.Sprintf("snoozed notification %s until %s", n.ID, formatSnoozeTime(n.SnoozedUntil, t, time.Local)),
					JSON: notificationRecord(n)}, nil
			},
		},
		notificationAct(r, s),
		Command{
			// Not in the palette: opening the bell runs it (every shown one), and acting on a
			// notification marks that one seen in the store.
			Name:         "notification.seen",
			JSON:         reflect.TypeFor[NotificationsSeen](),
			NoIndex:      true,
			NoPalette:    true,
			Title:        "Notifications: Mark Seen",
			Description:  "Mark the bell's notifications seen, which takes the badge off the bell; with an id, only that one. A notification is unseen again when it next arrives.",
			Category:     "Notifications",
			NoKeybinding: true,
			Args: []ArgSpec{{Name: "id", Type: String, Positional: true, ID: NotificationID,
				Description: "Notification id (notification list); omit for every one in the bell" + IDHelp}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				id := a.String("id")
				if id != "" {
					n, err := s.Get(id)
					if err != nil {
						return Result{}, notificationErr(err, "id")
					}
					id = n.ID
				}
				k, err := s.See(ctx, id)
				if err != nil {
					return Result{}, notificationErr(err, "id")
				}
				msg := "no unseen notifications"
				switch {
				case id != "" && k == 0:
					msg = fmt.Sprintf("notification %s was seen already", id)
				case id != "":
					msg = fmt.Sprintf("marked notification %s seen", id)
				case k > 0:
					msg = "marked " + plural(k, "notification") + " seen"
				}
				return Result{Message: msg, JSON: NotificationsSeen{Seen: k}}, nil
			},
		},
		Command{
			Name:         "notification.clear",
			JSON:         reflect.TypeFor[NotificationsCleared](),
			NoIndex:      true,
			Title:        "Notifications: Clear All",
			Description:  "Dismiss every notification in the bell. Snoozed and scheduled ones stay.",
			Category:     "Notifications",
			NoKeybinding: true,
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				n, err := s.Clear(ctx)
				if err != nil {
					return Result{}, notificationErr(err, "")
				}
				if n == 0 {
					return Result{Message: "no notifications to clear", JSON: NotificationsCleared{}}, nil
				}
				return Result{Message: "dismissed " + plural(n, "notification"), JSON: NotificationsCleared{Dismissed: n}}, nil
			},
		},
		Command{
			Name:         "notification.withdraw",
			JSON:         reflect.TypeFor[pageapi.Notification](),
			NoIndex:      true,
			NoPalette:    true,
			Title:        "Notifications: Withdraw",
			Description:  "Take back a notification notification post put up with a key, once what it says no longer holds.",
			Category:     "Notifications",
			NoKeybinding: true,
			Args:         []ArgSpec{{Name: "key", Type: String, Required: true, Positional: true, Description: "The key it was posted with"}},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				n, err := s.Withdraw(ctx, notification.SourceCommand, strings.TrimSpace(a.String("key")))
				if err != nil {
					return Result{}, notificationErr(err, "key")
				}
				return Result{Message: fmt.Sprintf("withdrew notification %s: %s", n.ID, n.Title), JSON: notificationRecord(n)}, nil
			},
		},
	)
}

// postMessage is notification.post's text.
func postMessage(res notification.PostResult, now time.Time) string {
	n := res.Notification
	switch res.Outcome {
	case notification.OutcomePosted:
		return fmt.Sprintf("posted notification %s: %s", n.ID, n.Title)
	case notification.OutcomeScheduled:
		return fmt.Sprintf("scheduled notification %s for %s: %s", n.ID, formatSnoozeTime(n.ShowAt, now, time.Local), n.Title)
	case notification.OutcomeUpdated:
		return fmt.Sprintf("updated notification %s in place (%s): %s", n.ID, n.Status(), n.Title)
	}
	return fmt.Sprintf("unchanged: notification %s says this already (%s)", n.ID, n.Status())
}

// storeNotifications are the store's active notifications and, with closed or all, a page of
// the closed ones (all: every one), as notification.list has them.
func storeNotifications(s notification.Store, closed int, after string, all bool) ([]pageapi.Notification, error) {
	snap, shut := s.Closed()
	ns := snap.Notifications
	if closed > 0 || all {
		page, _, err := notification.ClosedPage(shut, func(n notification.Notification) (time.Time, string) { return n.UpdatedAt, n.ID },
			after, cmp.Or(closed, len(shut)))
		if err != nil {
			return nil, err
		}
		ns = append(slices.Clone(ns), page...)
	}
	out := make([]pageapi.Notification, 0, len(ns))
	for _, n := range ns {
		out = append(out, notificationRecord(n))
	}
	return out, nil
}

// formatNotifications is notification.list's table.
func formatNotifications(ns []pageapi.Notification, now time.Time) string {
	if len(ns) == 0 {
		return "no notifications"
	}
	var b strings.Builder
	tw := tabwriter.NewWriter(&b, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "ID\tSTATUS\tLEVEL\tSOURCE\tTITLE\tACTIONS")
	for _, n := range ns {
		status := string(n.Status)
		switch notification.Status(n.Status) {
		case notification.StatusSnoozed:
			status += " until " + formatSnoozeTime(n.SnoozedUntil, now, time.Local)
		case notification.StatusScheduled:
			status += " for " + formatSnoozeTime(n.ShowAt, now, time.Local)
		}
		level := string(n.Level)
		if n.TimeSensitive {
			level += " (time-sensitive)"
		}
		var labels []string
		for i, a := range n.Actions {
			labels = append(labels, fmt.Sprintf("%d %s", i+1, a.Label))
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", n.ID, status, level, n.Source, n.Title, strings.Join(labels, ", "))
	}
	_ = tw.Flush()
	return strings.TrimRight(b.String(), "\n")
}

// notificationErr maps the store's errors: a bad argument to an argument error on arg
// (a connect InvalidArgument without one), an unknown notification or thread to NotFound,
// a closed or not yet shown one and a full source to the command's own failure.
func notificationErr(err error, arg string) error {
	switch {
	case connect.CodeOf(err) != connect.CodeUnknown:
		return err
	case errors.Is(err, notification.ErrInvalidArgument) && arg != "":
		return InvalidArg(arg, "%s", strings.TrimPrefix(err.Error(), notification.ErrInvalidArgument.Error()+": "))
	case errors.Is(err, notification.ErrInvalidArgument):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, notification.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	}
	return Failed(err)
}

type noNotifications struct{}

var errNoNotifications = connect.NewError(connect.CodeUnimplemented, errors.New("this daemon has no notifications"))

func (noNotifications) Snapshot() *notification.Snapshot      { return &notification.Snapshot{} }
func (noNotifications) List(bool) []notification.Notification { return nil }
func (noNotifications) Closed() (*notification.Snapshot, []notification.Notification) {
	return &notification.Snapshot{}, nil
}
func (noNotifications) Get(string) (notification.Notification, error) {
	return notification.Notification{}, errNoNotifications
}
func (noNotifications) Post(context.Context, notification.Post) (notification.PostResult, error) {
	return notification.PostResult{}, errNoNotifications
}
func (noNotifications) Withdraw(context.Context, string, string) (notification.Notification, error) {
	return notification.Notification{}, errNoNotifications
}
func (noNotifications) Dismiss(context.Context, string) (notification.Notification, error) {
	return notification.Notification{}, errNoNotifications
}
func (noNotifications) Snooze(context.Context, string, time.Time) (notification.Notification, error) {
	return notification.Notification{}, errNoNotifications
}
func (noNotifications) Clear(context.Context) (int, error) { return 0, errNoNotifications }
func (noNotifications) Act(context.Context, string, int, func(context.Context, notification.Notification, notification.Action) error) (notification.Notification, notification.Action, error) {
	return notification.Notification{}, notification.Action{}, errNoNotifications
}
func (noNotifications) ThreadGone(context.Context, string) (int, error) { return 0, errNoNotifications }
func (noNotifications) See(context.Context, string) (int, error)        { return 0, errNoNotifications }

// allNotificationsTries is how often --all reads its pages before it gives up on the store
// holding still between the first and the last.
const allNotificationsTries = 3

// allNotifications is notification.list with every page of the closed ones as one: --all. Each
// page is one moment's, and its cursor keeps the next page's place, but between two pages a
// notification can close (then it is in neither the closed pages before it nor the shown ones
// of the last page) or open again (then it is in both). So the pages are read again when the
// store changed while they were read; read is false without the app's data.
func allNotifications(ctx context.Context, r *Registry, uctx Context, s notification.Store) (out pageapi.Notifications, read bool, err error) {
	for range allNotificationsTries {
		before := s.Snapshot().Version
		out, read, err = notificationPages(ctx, r, uctx)
		if err != nil || !read || s.Snapshot().Version == before {
			return out, read, err
		}
	}
	return out, false, Failed(fmt.Errorf("the notifications changed while their pages were read, %d times in a row; try again", allNotificationsTries))
}

// notificationPages is notification.list's every page of closed ones as one, with the shown
// ones of the last page.
func notificationPages(ctx context.Context, r *Registry, uctx Context) (pageapi.Notifications, bool, error) {
	args := map[string]any{"closed": notification.MaxClosedPage}
	var out pageapi.Notifications
	var items []pageapi.Notification
	for {
		page, ok, err := readAs[pageapi.Notifications](ctx, r, uctx, "notification.list", args)
		if err != nil || !ok {
			return out, ok, err
		}
		out = page
		if page.Closed == nil {
			return out, false, Failed(errors.New("notification.list gave no closed ones"))
		}
		items = append(items, page.Closed.Items...)
		if page.Closed.Next == "" {
			break
		}
		args["after"] = page.Closed.Next
	}
	out.Closed.Items, out.Closed.More, out.Closed.Next = items, false, ""
	return out, true, nil
}
