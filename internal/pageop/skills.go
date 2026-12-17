package pageop

import (
	"context"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SkillInstalled, skillInstalled{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SkillRegistries, skillRegistries{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SkillSearch, skillSearch{d}) })
}

// skillsRead is a change whenever the app has read the marketplaces or what is installed. The
// three reads take it from memory.
func (d Deps) skillsRead() []plugin.Change {
	return []plugin.Change{plugin.On[skill.Event](d.Bus, nil)}
}

// skillInstalled is what is on this Mac.
type skillInstalled struct{ Deps }

func (skillInstalled) Normalize(*pageapi.None) error { return nil }

func (s skillInstalled) Read(ctx context.Context, _ pageapi.None) (out pageapi.InstalledSkills, err error) {
	res, err := answer(s.Skill.Installed(ctx, connect.NewRequest(&v1.ListInstalledSkillsRequest{})))
	if err != nil {
		return out, err
	}
	out.PluginsError = withoutLogin(res.GetPluginsError())
	out.Installed, err = allSameFields[pageapi.InstalledSkill](res.GetInstalled())
	for i, m := range res.GetInstalled() {
		if i < len(out.Installed) {
			out.Installed[i].UpdatedAt = timeOf(m.GetLastUpdated())
			if u := out.Installed[i].Update; u != nil {
				u.UpdatedAt = timeOf(m.GetUpdate().GetLastUpdated())
			}
		}
	}
	return out, err
}

func (s skillInstalled) Changes(pageapi.None) []plugin.Change { return s.skillsRead() }

// skillRegistries is the marketplaces.
type skillRegistries struct{ Deps }

func (skillRegistries) Normalize(*pageapi.None) error { return nil }

func (s skillRegistries) Read(ctx context.Context, _ pageapi.None) (out pageapi.MarketplaceList, err error) {
	res, err := answer(s.Skill.Registries(ctx, connect.NewRequest(&v1.ListSkillRegistriesRequest{})))
	if err != nil {
		return out, err
	}
	out.Error, out.ExpectedMarketplace, out.Refreshing = withoutLogin(res.GetError()), res.GetExpectedMarketplace(), res.GetRefreshing()
	out.Registries, err = allSameFields[pageapi.Marketplace](res.GetRegistries())
	for i := range out.Registries {
		r := &out.Registries[i]
		r.FetchedAt = timeOf(res.GetRegistries()[i].GetRefreshedAt())
		r.URL, r.Repo, r.Error = withoutLogin(r.URL), withoutLogin(r.Repo), withoutLogin(r.Error)
		for j := range r.Issues {
			r.Issues[j] = withoutLogin(r.Issues[j])
		}
	}
	return out, err
}

func (s skillRegistries) Changes(pageapi.None) []plugin.Change { return s.skillsRead() }

// skillSearch is what they offer.
type skillSearch struct{ Deps }

// The limits of SkillService.Search, so that a page that leaves the limit out and one that
// gives the same number share a read.
const (
	defaultSkills = 50
	maxSkills     = 500
)

func (skillSearch) Normalize(a *pageapi.SkillSearchArgs) error {
	a.Query = strings.TrimSpace(a.Query)
	if a.Tier != "" && publicvalue.Parse[v1.SkillTier](string(a.Tier)) == 0 {
		return pageapi.Errorf(pageapi.Invalid, "a search is for the tier enterprise or community, or for all of them without one")
	}
	return checkLimit(&a.Limit, defaultSkills, maxSkills)
}

func (s skillSearch) Read(ctx context.Context, a pageapi.SkillSearchArgs) (out pageapi.SkillSearchResult, err error) {
	res, err := answer(s.Skill.Search(ctx, connect.NewRequest(&v1.SearchSkillsRequest{
		Query: a.Query, Kind: publicvalue.Parse[v1.SkillKind](string(a.Kind)), Tier: publicvalue.Parse[v1.SkillTier](string(a.Tier)),
		Limit: int32(a.Limit), Offset: a.Offset,
	})))
	if err != nil {
		return out, err
	}
	out.Total = res.GetTotal()
	out.Items, err = allSameFields[pageapi.SkillEntry](res.GetEntries())
	for i, m := range res.GetEntries() {
		if i < len(out.Items) {
			out.Items[i].UpdatedAt = timeOf(m.GetLastUpdated())
		}
	}
	out.More = int(a.Offset)+len(out.Items) < int(out.Total)
	return out, err
}

func (s skillSearch) Changes(pageapi.SkillSearchArgs) []plugin.Change { return s.skillsRead() }
