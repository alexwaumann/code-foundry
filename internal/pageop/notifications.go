package pageop

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.NotificationList, notificationList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.NotificationGet, notificationGet{d}) })
}

// notificationList is the bell.
type notificationList struct{ Deps }

func (notificationList) Normalize(a *pageapi.NotificationListArgs) error {
	switch {
	case a.Closed > notification.MaxClosedPage:
		return fmt.Errorf("closed is at most %d", notification.MaxClosedPage)
	case a.After != "" && a.Closed == 0:
		return errors.New("after is a page of closed ones: give closed too")
	}
	return nil
}

func (n notificationList) Read(ctx context.Context, a pageapi.NotificationListArgs) (out pageapi.Notifications, err error) {
	res, err := answer(n.Notification.List(ctx, connect.NewRequest(&v1.ListNotificationsRequest{IncludeClosed: a.Closed > 0})))
	if err != nil {
		return out, err
	}
	snap := res.GetSnapshot()
	out.Unseen, out.TimeSensitive = snap.GetUnseen(), snap.GetTimeSensitive()
	if out.Items, err = notificationRecords(snap.GetNotifications()); err != nil {
		return out, err
	}
	if a.Closed == 0 {
		return out, nil
	}
	closed := res.GetClosed()
	page, next, err := notification.ClosedPage(closed, func(n *v1.Notification) (time.Time, string) {
		return n.GetUpdatedAt().AsTime(), n.GetId()
	}, a.After, int(a.Closed))
	if err != nil {
		return out, pageapi.Errorf(pageapi.Invalid, "%w", err)
	}
	out.Closed = &pageapi.ClosedNotifications{More: next != "", Total: int32(len(closed)), Next: next}
	out.Closed.Items, err = notificationRecords(page)
	return out, err
}

func (n notificationList) Changes(pageapi.NotificationListArgs) []plugin.Change {
	return []plugin.Change{plugin.On[notification.Event](n.Bus, nil)}
}

// notificationGet is one of it, also after it closed.
type notificationGet struct{ Deps }

func (notificationGet) Normalize(a *pageapi.NotificationArgs) error {
	a.ID = strings.TrimSpace(a.ID)
	return wantID(a.ID, "a notification's")
}

func (n notificationGet) Read(ctx context.Context, a pageapi.NotificationArgs) (pageapi.Notification, error) {
	res, err := answer(n.Notification.List(ctx, connect.NewRequest(&v1.ListNotificationsRequest{IncludeClosed: true})))
	if err != nil {
		return pageapi.Notification{}, err
	}
	for _, x := range slices.Concat(res.GetSnapshot().GetNotifications(), res.GetClosed()) {
		if x.GetId() == a.ID {
			return notificationRecord(x)
		}
	}
	return pageapi.Notification{}, notFound("notification", a.ID)
}

func (n notificationGet) Changes(pageapi.NotificationArgs) []plugin.Change {
	return []plugin.Change{plugin.On[notification.Event](n.Bus, nil)}
}

func notificationRecords(list []*v1.Notification) ([]pageapi.Notification, error) {
	out := make([]pageapi.Notification, len(list))
	for i, n := range list {
		var err error
		if out[i], err = notificationRecord(n); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// notificationRecord is a notification as every read gives it. Its buttons are one of four
// kinds, each with fields of its own, and a record has them side by side.
func notificationRecord(n *v1.Notification) (pageapi.Notification, error) {
	actions := n.GetActions()
	bare := &v1.Notification{
		Id: n.GetId(), Source: n.GetSource(), Key: n.GetKey(), Level: n.GetLevel(), TimeSensitive: n.GetTimeSensitive(), Title: n.GetTitle(), Body: n.GetBody(),
		ThreadId: n.GetThreadId(), Seen: n.GetSeen(), ShowAt: n.GetShowAt(), CreatedAt: n.GetCreatedAt(), UpdatedAt: n.GetUpdatedAt(),
		ArrivedAt: n.GetArrivedAt(), SnoozedUntil: n.GetSnoozedUntil(),
	}
	out, err := sameFields[pageapi.Notification](bare)
	out.State = named[pageapi.NotificationState](n.GetStatus())
	out.Actions = []pageapi.NotificationAction{}
	for _, a := range actions {
		out.Actions = append(out.Actions, notificationAction(a))
	}
	return out, err
}

func notificationAction(a *v1.NotificationAction) pageapi.NotificationAction {
	out := pageapi.NotificationAction{Label: a.GetLabel(), Resolves: a.GetResolves(), Kind: pageapi.NotificationDoesSomething, Args: []pageapi.NameValue{}}
	switch k := a.GetKind().(type) {
	case *v1.NotificationAction_Command:
		out.Kind, out.Command = pageapi.NotificationRunsCommand, k.Command.GetCommand()
		out.Args = append(out.Args, nameValues(k.Command.GetArgs())...)
	case *v1.NotificationAction_Send:
		out.Kind, out.ThreadID, out.Text = pageapi.NotificationSendsText, k.Send.GetThreadId(), k.Send.GetText()
	case *v1.NotificationAction_Start:
		out.Kind, out.Prompt, out.ProjectID = pageapi.NotificationStartsThread, k.Start.GetPrompt(), k.Start.GetProjectId()
	case *v1.NotificationAction_Open:
		out.Kind, out.URL = pageapi.NotificationOpensALink, k.Open.GetUrl()
	}
	return out
}
