package workspace

import (
	"context"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// A removed project's places: a part for each workspace it leaves, and one for the default that
// moves with it, each named after its workspace. Each stands as the removal left it until the
// project is a member again. The drop that follows a project store's event leaves a project that
// is registered again by then: an undo of the removal may have come first.
func TestMembershipParts(t *testing.T) {
	e := newStoreEnv(t)
	ctx := context.Background()
	shop, err := e.m.Create(ctx, CreateOptions{Name: "Shop", Members: []string{"web", "api"}, DefaultPrimary: "web"})
	if err != nil {
		t.Fatal(err)
	}
	docs, err := e.m.Create(ctx, CreateOptions{Name: "Docs", Members: []string{"docs", "web"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.Create(ctx, CreateOptions{Name: "Api", Members: []string{"api"}}); err != nil {
		t.Fatal(err)
	}
	parts := e.m.MembershipParts("r-web")
	var ids []string
	for _, p := range parts {
		ids = append(ids, p.ID)
	}
	slices.Sort(ids)
	want := []string{"member:" + docs.ID, "member:" + shop.ID, "primary:" + shop.ID}
	slices.Sort(want)
	if !slices.Equal(ids, want) {
		t.Fatalf("parts %v, want %v", ids, want)
	}

	if err := e.m.ProjectRemoved(ctx, "r-web"); err != nil {
		t.Fatal(err)
	}
	if w, _ := e.m.Snapshot().Workspace(shop.ID); !w.Member("r-web") {
		t.Fatal("a registered project left its workspace")
	}
	if err := e.pf.Unregister(ctx, "r-web"); err != nil {
		t.Fatal(err)
	}
	if err := e.m.ProjectRemoved(ctx, "r-web"); err != nil {
		t.Fatal(err)
	}
	for _, p := range parts {
		c, err := ParseChange(p)
		if err != nil {
			t.Fatal(err)
		}
		if got, why := e.m.MembershipStands(c); got != undo.AsLeft {
			t.Errorf("%s stands %v (%s)", p.ID, got, why)
		}
	}
}
