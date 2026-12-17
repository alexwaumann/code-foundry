package pageop_test

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/notification/notificationtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// bell is a notification service with one that is open and three that closed.
type bell struct {
	codefoundryv1connect.UnimplementedNotificationServiceHandler
}

func (bell) List(_ context.Context, r *connect.Request[v1.ListNotificationsRequest]) (*connect.Response[v1.ListNotificationsResponse], error) {
	out := &v1.ListNotificationsResponse{Snapshot: &v1.NotificationSnapshot{Unseen: 1, Notifications: []*v1.Notification{{
		Id: "n1", Source: "demo", Key: "k", Title: "Done", Level: v1.NotificationLevel_NOTIFICATION_LEVEL_INFO, Status: v1.NotificationStatus_NOTIFICATION_STATUS_SHOWN,
		Actions: []*v1.NotificationAction{
			{Label: "Run", Resolves: true, Kind: &v1.NotificationAction_Command{Command: &v1.NotificationCommandAction{Command: "demo.run", Args: map[string]string{"b": "2", "a": "1"}}}},
			{Label: "Tell", Kind: &v1.NotificationAction_Send{Send: &v1.NotificationSendAction{ThreadId: "t", Text: "go on"}}},
			{Label: "Begin", Kind: &v1.NotificationAction_Start{Start: &v1.NotificationStartAction{Prompt: "fix it", ProjectId: "p"}}},
			{Label: "Look", Kind: &v1.NotificationAction_Open{Open: &v1.NotificationOpenAction{Url: "https://example.com"}}},
			{Label: "Later"},
		},
	}}}}
	if r.Msg.GetIncludeClosed() {
		// The latest change first; c2 and c3 changed at the same time.
		at := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
		for i, id := range []string{"c1", "c2", "c3"} {
			out.Closed = append(out.Closed, &v1.Notification{Id: id, Level: v1.NotificationLevel_NOTIFICATION_LEVEL_INFO,
				Status: v1.NotificationStatus_NOTIFICATION_STATUS_DISMISSED, UpdatedAt: timestamppb.New(at.Add(-time.Duration(min(i, 1)) * time.Minute))})
		}
	}
	return connect.NewResponse(out), nil
}

func TestNotifications(t *testing.T) {
	d := deps()
	d.Notification = bell{}
	m := manager(t, d)
	list := read[pageapi.Notifications](t, m, "notification.list", `{}`)
	if len(list.Notifications) != 1 || list.Unseen != 1 || list.Closed != nil {
		t.Fatalf("the open ones = %+v", list)
	}
	equal(t, "the buttons", list.Notifications[0].Actions, []pageapi.NotificationAction{
		{Label: "Run", Resolves: true, Kind: "command", Command: "demo.run", Args: []pageapi.NameValue{{Name: "a", Value: "1"}, {Name: "b", Value: "2"}}},
		{Label: "Tell", Kind: "send", Args: []pageapi.NameValue{}, ThreadID: "t", Text: "go on"},
		{Label: "Begin", Kind: "start", Args: []pageapi.NameValue{}, Prompt: "fix it", ProjectID: "p"},
		{Label: "Look", Kind: "open", Args: []pageapi.NameValue{}, URL: "https://example.com"},
		{Label: "Later", Kind: "other", Args: []pageapi.NameValue{}},
	})
	equal(t, "notification.get", read[pageapi.Notification](t, m, "notification.get", `{"id":"n1"}`), list.Notifications[0])
	// Two pages of the closed ones, the second after the first's next.
	var ids []string
	args := `{"closed":2}`
	for range 2 {
		closed := read[pageapi.Notifications](t, m, "notification.list", args).Closed
		for _, n := range closed.Items {
			ids = append(ids, n.ID)
		}
		if closed.Total != 3 || closed.More != (closed.Next != "") {
			t.Errorf("a page = %+v", closed)
		}
		args = `{"closed":2,"after":"` + closed.Next + `"}`
	}
	equal(t, "the closed ones, page by page", ids, []string{"c1", "c2", "c3"})
	for _, args := range []string{`{"closed":2,"after":"c1"}`, `{"after":"1.c1"}`, `{"closed":501}`} {
		if got := told(m.ReadArtifactResource(t.Context(), "notification.list", args)); !strings.HasPrefix(got, "invalid: ") {
			t.Errorf("%s: %s", args, got)
		}
	}
	if got := read[pageapi.Notification](t, m, "notification.get", `{"id":"c3"}`); got.Status != "dismissed" {
		t.Errorf("a closed one = %+v", got)
	}
	if got := told(m.ReadArtifactResource(t.Context(), "notification.get", `{"id":"x"}`)); !strings.HasPrefix(got, "not-found: ") {
		t.Errorf("no such one: %s", got)
	}
}

// changingBell is a notification store where a notification is dismissed just before the
// read of the closed ones that is read number at: a change that lands while a read is made.
type changingBell struct {
	*notificationtest.Store
	t     *testing.T
	at    int
	reads int
	id    string
}

func (s *changingBell) closing() {
	if s.reads++; s.reads != s.at {
		return
	}
	s.Clock.Advance(time.Minute) // its change is the latest
	if _, err := s.Dismiss(s.t.Context(), s.id); err != nil {
		s.t.Fatal(err)
	}
}

func (s *changingBell) List(closed bool) []notification.Notification {
	if closed {
		s.closing()
	}
	return s.Store.List(closed)
}

func (s *changingBell) Closed() (*notification.Snapshot, []notification.Notification) {
	s.closing()
	return s.Store.Closed()
}

// onceEach fails unless every id is in the lists once, and nothing else is.
func onceEach(t *testing.T, ids []string, lists ...[]pageapi.Notification) {
	t.Helper()
	seen := map[string]int{}
	for _, l := range lists {
		for _, n := range l {
			seen[n.ID]++
		}
	}
	for _, id := range ids {
		if seen[id] != 1 {
			t.Errorf("%s is in the answer %d times", id, seen[id])
		}
		delete(seen, id)
	}
	if len(seen) > 0 {
		t.Errorf("unknown ones: %v", seen)
	}
}

// A notification dismissed while notification.list is read is shown or closed in its answer,
// not both: the two come from one moment of the store.
func TestNotificationListIsOneMoment(t *testing.T) {
	s := notificationtest.New(t, notificationtest.Options{})
	var ids []string
	for _, key := range []string{"build", "deploy"} {
		p, err := s.Post(t.Context(), notification.Post{Source: "ci", Key: key, Title: key})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, p.Notification.ID)
	}
	d := deps()
	d.Notification = api.NewNotification(&changingBell{Store: s, t: t, at: 1, id: ids[0]})
	list := read[pageapi.Notifications](t, manager(t, d), "notification.list", `{"closed":10}`)
	onceEach(t, ids, list.Notifications, list.Closed.Items)
	if len(list.Notifications) == 2 && list.Unseen != 2 || len(list.Notifications) == 1 && list.Unseen != 1 {
		t.Errorf("%d shown, %d unseen", len(list.Notifications), list.Unseen)
	}
}

// notification list --all reads its pages of closed ones again when a notification closed
// between two of them: else it would be in neither the closed ones (it closed after the
// first page) nor the shown ones (of the last page).
func TestNotificationListAllIsOneMoment(t *testing.T) {
	s := notificationtest.New(t, notificationtest.Options{})
	var ids []string
	for i := range notification.MaxClosedPage + 2 {
		p, err := s.Post(t.Context(), notification.Post{Source: "ci", Key: fmt.Sprint(i), Title: "build"})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, p.Notification.ID)
		if i < notification.MaxClosedPage+1 {
			if _, err := s.Dismiss(t.Context(), p.Notification.ID); err != nil {
				t.Fatal(err)
			}
		}
	}
	bell := &changingBell{Store: s, t: t, at: 2, id: ids[len(ids)-1]} // while the second page is read
	d := deps()
	d.Notification = api.NewNotification(bell)
	r := command.NewRegistry()
	r.SetData(api.NewData(manager(t, d)))
	if err := command.RegisterNotification(r, command.NotificationDeps{Store: bell, Now: s.Clock.Now}); err != nil {
		t.Fatal(err)
	}
	res, err := r.Invoke(t.Context(), command.Context{}, "notification.list", map[string]string{"all": "true"})
	if err != nil {
		t.Fatal(err)
	}
	out := res.JSON.(pageapi.Notifications)
	onceEach(t, ids, out.Notifications, out.Closed.Items)
	if len(out.Notifications) != 0 || out.Closed.Total != int32(len(ids)) {
		t.Errorf("%d shown, %d closed of %d", len(out.Notifications), len(out.Closed.Items), out.Closed.Total)
	}
	if strings.Count(res.Message, "dismissed") != len(ids) {
		t.Errorf("the table has %d dismissed, want %d", strings.Count(res.Message, "dismissed"), len(ids))
	}
}
