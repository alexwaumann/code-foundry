package plugin

import (
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

func TestRefreshPublishesOnlyToCurrentMatchingDetail(t *testing.T) {
	q := keyOf(pageapi.PRDetail.Operation, pageapi.PullRequestTarget{Repo: "org/repo", Number: 12})
	ch := make(chan ResourceSnapshot, 1)
	f := &resourceFeed{listeners: map[chan ResourceSnapshot]struct{}{ch: {}}}
	p := resourcePool{active: map[readKey]*resourceFeed{q: f}}
	args := map[string]string{"repo-slug": "Org/Repo", "number": "12"}
	detail := &v1.PullRequestDetail{PullRequest: &v1.PullRequest{RepoSlug: "org/repo", Number: 12, Title: "Latest"}}
	deliver := p.refreshing(args)
	if deliver == nil {
		t.Fatal("missing active feed")
	}
	deliver(nil)
	deliver(&v1.PullRequestDetail{PullRequest: &v1.PullRequest{RepoSlug: "org/other", Number: 12}})
	deliver(&v1.PullRequestDetail{PullRequest: &v1.PullRequest{RepoSlug: "org/repo", Number: 11}})
	deliver(&v1.PullRequestDetail{PullRequest: detail.PullRequest, LastError: "failed"})
	if len(ch) != 0 {
		t.Fatal("unrelated or failed response delivered")
	}
	deliver(detail)
	select {
	case result := <-ch:
		var got v1.GetPullRequestDetailResponse
		if err := protojson.Unmarshal(result.Data, &got); err != nil || !proto.Equal(detail, got.Detail) {
			t.Fatalf("invalid detail envelope: %s (%v)", result.Data, err)
		}
	default:
		t.Fatal("refresh waited for event")
	}
	p.refreshing(args)(detail)
	if len(ch) != 0 {
		t.Fatal("duplicate refresh")
	}
	late := p.refreshing(args)
	f.publish(ResourceSnapshot{Data: []byte("{}")})
	<-ch
	late(detail)
	replaced := p.refreshing(args)
	p.active[q] = &resourceFeed{listeners: f.listeners}
	replaced(detail)
	if len(ch) != 0 {
		t.Fatal("older response replaced a newer snapshot or crossed watch lifetimes")
	}
	delete(p.active, q)
	if p.refreshing(args) != nil {
		t.Fatal("refresh created an unsolicited feed")
	}
}
