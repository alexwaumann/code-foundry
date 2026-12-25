package api

import (
	"context"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/internal/store/skill/marketplace"
)

// SkillStore is the skill store (*skill.Store) as the skill reads and the EventService skill
// source read it. The lifecycle is the skill.* commands'.
type SkillStore interface {
	Snapshot() *skill.Snapshot
	Search(q marketplace.Query) marketplace.Result
	Refresh(ctx context.Context) error
}

var _ SkillStore = (*skill.Store)(nil)

// Skill is what skill.search and skill.list read of the skill store. It has no RPC: every
// client reads them by name.
type Skill struct {
	store SkillStore
}

// NewSkill returns the skill reads over store.
func NewSkill(store SkillStore) *Skill { return &Skill{store: store} }

// Search searches the marketplaces' entries, each with what is installed of it.
func (h *Skill) Search(ctx context.Context, m *v1.SkillQuery) (*v1.SkillSearch, error) {
	out := &v1.SkillSearch{}
	if m.GetRefresh() {
		if err := h.store.Refresh(ctx); err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			out.RefreshError = err.Error()
		}
	}
	snap := h.store.Snapshot()
	res := h.store.Search(marketplace.Query{
		Text: m.GetQuery(), Tier: skillTiers.from(m.GetTier()), Kind: skillKinds.from(m.GetKind()), Limit: int(m.GetLimit()), Offset: int(m.GetOffset()),
	})
	out.Total, out.Epoch = int32(res.Total), snap.Epoch
	for _, e := range res.Entries {
		out.Entries = append(out.Entries, skillEntryToProto(snap, e))
	}
	return out, nil
}

// Installed lists what is installed.
func (h *Skill) Installed() *v1.InstalledSkills {
	snap := h.store.Snapshot()
	out := &v1.InstalledSkills{PluginsError: snap.PluginsErr, Epoch: snap.Epoch}
	for _, in := range snap.Installed {
		out.Installed = append(out.Installed, installedSkillToProto(in))
	}
	return out
}

// Registries lists the marketplaces.
func (h *Skill) Registries() *v1.SkillRegistries {
	snap := h.store.Snapshot()
	out := &v1.SkillRegistries{Error: snap.Err, ExpectedMarketplace: skill.ExpectedMarketplace, Epoch: snap.Epoch, Refreshing: snap.Refreshing}
	for _, r := range snap.Registries {
		out.Registries = append(out.Registries, &v1.SkillRegistry{
			Name: r.Name, Repo: r.Repo, Source: r.Source, Url: r.URL, Ref: r.Ref, Dir: r.Dir, Owner: r.Owner,
			Plugins: int32(r.Plugins), Skills: int32(r.Skills), Shallow: r.Shallow,
			ReadAt: timestamp(r.ReadAt), RefreshedAt: timestamp(r.RefreshedAt), Error: r.Err, Issues: r.Issues,
		})
	}
	return out
}

// skillEventToProto converts a bus event (or a *skill.Snapshot) to the wire event.
func skillEventToProto(ev skill.Event) *v1.SkillEvent {
	switch e := ev.(type) {
	case skill.Changed:
		return &v1.SkillEvent{Epoch: e.Epoch}
	case *skill.Snapshot:
		return &v1.SkillEvent{Epoch: e.Epoch}
	}
	return nil
}

// enumMap maps a store string enum to its wire enum and back; "" is UNSPECIFIED.
type enumMap[S ~string, P comparable] map[S]P

func (m enumMap[S, P]) to(s S) P { return m[s] }

func (m enumMap[S, P]) from(p P) S {
	for s, v := range m {
		if v == p {
			return s
		}
	}
	return ""
}

var (
	skillKinds = enumMap[marketplace.Kind, v1.SkillKind]{
		marketplace.KindPlugin: v1.SkillKind_SKILL_KIND_PLUGIN,
		marketplace.KindSkill:  v1.SkillKind_SKILL_KIND_SKILL,
	}
	skillTiers = enumMap[marketplace.Tier, v1.SkillTier]{
		marketplace.TierEnterprise: v1.SkillTier_SKILL_TIER_ENTERPRISE,
		marketplace.TierCommunity:  v1.SkillTier_SKILL_TIER_COMMUNITY,
	}
)

func skillEntryToProto(snap *skill.Snapshot, e marketplace.Entry) *v1.SkillEntry {
	out := &v1.SkillEntry{
		Kind: skillKinds.to(e.Kind), Tier: skillTiers.to(e.Tier), Name: e.Name, Description: e.Description, By: e.By,
		Version: e.Version, DeclaredVersion: e.DeclaredVersion, LastUpdated: timestamp(e.LastUpdated),
		Registry: e.Registry, Path: e.Path, Keywords: e.Keywords, Skills: e.Skills, SetupScript: e.SetupScript,
		State: v1.SkillEntryState_SKILL_ENTRY_STATE_NOT_INSTALLED,
	}
	if in, ok := snap.InstalledOf(e); ok {
		out.State, out.InstalledVersion = v1.SkillEntryState_SKILL_ENTRY_STATE_DISABLED, in.Version
		if in.Enabled {
			out.State = v1.SkillEntryState_SKILL_ENTRY_STATE_ENABLED
		}
		if in.Update != nil {
			out.UpdateVersion = in.Update.Version
		}
	}
	return out
}

func installedSkillToProto(in skill.Installed) *v1.InstalledSkill {
	out := &v1.InstalledSkill{
		Kind: skillKinds.to(in.Kind), Name: in.Name, Id: in.ID(), Registry: in.Registry, Path: in.Path,
		Tier: skillTiers.to(in.Tier), Description: in.Description, By: in.By, Version: in.Version,
		LastUpdated: timestamp(in.LastUpdated), Enabled: in.Enabled, Dir: in.Dir, Scope: in.Scope,
		Skills: in.Skills, SetupScript: in.SetupScript, NeedsSetup: in.NeedsSetup,
		State: v1.InstalledSkillState_INSTALLED_SKILL_STATE_INSTALLED,
	}
	switch {
	case in.Local:
		out.State = v1.InstalledSkillState_INSTALLED_SKILL_STATE_LOCAL
	case in.Missing:
		out.State = v1.InstalledSkillState_INSTALLED_SKILL_STATE_MISSING
	}
	if u := in.Update; u != nil {
		out.Update = &v1.SkillOffer{Version: u.Version, LastUpdated: timestamp(u.LastUpdated), CommitSha: u.CommitSHA}
	}
	return out
}

// skillSource is EventService's skill source: the epoch, on connect and per read.
type skillSource struct {
	store SkillStore
	bus   *bus.Bus
}

func (skillSource) kind() v1.EventSource { return v1.EventSource_EVENT_SOURCE_SKILL }

func skillWrap(ev skill.Event) *v1.Event {
	if m := skillEventToProto(ev); m != nil {
		return &v1.Event{Event: &v1.Event_Skill{Skill: m}}
	}
	return nil
}

func (s skillSource) topics() []topic {
	return []topic{busTopic(s.bus, watchBuffer, skillWrap)}
}

func (s skillSource) snapshot(context.Context) []*v1.Event {
	return []*v1.Event{skillWrap(s.store.Snapshot())}
}
