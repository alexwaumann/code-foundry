package pageop

import (
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/skill"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SkillList, skillList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.SkillSearch, skillSearch{d}) })
}

// skillsRead is a change whenever the app has read the marketplaces or what is installed. The
// reads take it from memory.
func (d Deps) skillsRead() []plugin.Change {
	return []plugin.Change{plugin.On[skill.Event](d.Bus, nil)}
}

// skillList is what is on this Mac, or what the .claude folders of some checkouts and of the
// user offer after a slash (checkoutSkills).
type skillList struct{ Deps }

// foldersRead is how often a watch of the folders reads them again: nothing tells the app when
// a file in one changes.
const foldersRead = 10 * time.Second

func (skillList) Normalize(a *pageapi.SkillListArgs) error {
	a.Skill = strings.TrimSpace(a.Skill)
	if a.App == "only" && (len(a.Worktree) > 0 || a.User) {
		return errors.New("app only lists the app's skills alone: not with worktree or user")
	}
	return checkCheckouts(a.Worktree, 0)
}

// folders is a list of the skills in .claude folders, not of what is installed.
func folders(a pageapi.SkillListArgs) bool { return len(a.Worktree) > 0 || a.User || a.App != "" }

func (s skillList) Read(ctx context.Context, a pageapi.SkillListArgs) (out pageapi.SkillListResult, err error) {
	out.Items, out.Folders = []pageapi.InstalledSkill{}, []pageapi.CheckoutSkill{}
	if folders(a) {
		found, err := checkoutSkills(s).Read(ctx, a.Worktree, a.User)
		if err != nil {
			return out, err
		}
		if a.App != "" {
			found = append(found, s.appSkills(found)...)
		}
		for _, f := range found {
			if a.Skill == "" || f.Name == a.Skill {
				out.Folders = append(out.Folders, f)
			}
		}
		return out, nil
	}
	res := s.Skill.Installed()
	out.PluginsError = withoutLogin(res.GetPluginsError())
	items, err := allSameFields[pageapi.InstalledSkill](res.GetInstalled())
	if err != nil {
		return out, err
	}
	for i, m := range res.GetInstalled() {
		if i >= len(items) {
			break
		}
		items[i].UpdatedAt = timeOf(m.GetLastUpdated())
		if u := items[i].Update; u != nil {
			u.UpdatedAt = timeOf(m.GetUpdate().GetLastUpdated())
		}
		if a.Skill == "" || items[i].ID == a.Skill || items[i].Name == a.Skill {
			out.Items = append(out.Items, items[i])
		}
	}
	if a.Skill != "" && len(out.Items) == 0 {
		return out, notFound("skill", a.Skill)
	}
	return out, nil
}

// appSkills are the skills every thread has from the app and the enabled plugins, but for those
// whose name one of theirs has: a slash runs theirs.
func (s skillList) appSkills(theirs []pageapi.CheckoutSkill) []pageapi.CheckoutSkill {
	out := []pageapi.CheckoutSkill{}
	for _, k := range fsx.ReadSkills(filepath.Join(s.AppSkills, ".claude"), false, slog.Default()) {
		if !k.Hidden && !slices.ContainsFunc(theirs, func(t pageapi.CheckoutSkill) bool { return t.Name == k.Name }) {
			out = append(out, pageapi.CheckoutSkill{Name: k.Name, Description: k.Description, App: true})
		}
	}
	return out
}

func (s skillList) Changes(a pageapi.SkillListArgs) []plugin.Change {
	if folders(a) {
		return []plugin.Change{plugin.Every(foldersRead)}
	}
	return s.skillsRead()
}

// marketplaces are the marketplaces that Claude Code has, into out.
func (d Deps) marketplaces(ctx context.Context, out *pageapi.SkillSearchResult) error {
	res := d.Skill.Registries()
	var err error
	out.MarketplacesError, out.ExpectedMarketplace, out.Refreshing = withoutLogin(res.GetError()), res.GetExpectedMarketplace(), res.GetRefreshing()
	if out.Marketplaces, err = allSameFields[pageapi.Marketplace](res.GetRegistries()); err != nil {
		return err
	}
	for i := range out.Marketplaces {
		r := &out.Marketplaces[i]
		r.FetchedAt = timeOf(res.GetRegistries()[i].GetRefreshedAt())
		r.URL, r.Repo, r.Error = withoutLogin(r.URL), withoutLogin(r.Repo), withoutLogin(r.Error)
		for j := range r.Issues {
			r.Issues[j] = withoutLogin(r.Issues[j])
		}
	}
	return nil
}

// skillSearch is what they offer.
type skillSearch struct{ Deps }

// The limits of the skill search, so that a page that leaves the limit out and one that
// gives the same number share a read.
const (
	defaultSkills = 50
	maxSkills     = 500
)

func (skillSearch) Normalize(a *pageapi.SkillSearchArgs) error {
	a.Query = strings.TrimSpace(a.Query)
	if err := checkLimit(&a.Limit, defaultSkills, maxSkills); err != nil {
		return err
	}
	return checkAfter(a.After)
}

func (s skillSearch) Read(ctx context.Context, a pageapi.SkillSearchArgs) (out pageapi.SkillSearchResult, err error) {
	// A watch gets what the hourly fetches bring; who reads once asked for a fetch now. What
	// went wrong is the marketplaces' error then, and the search is of what there is.
	refresh := a.Fresh && !plugin.Followed(ctx)
	search := func(offset, limit int) (*v1.SkillSearch, error) {
		res, err := plain(s.Skill.Search(ctx, &v1.SkillQuery{
			Query: a.Query, Kind: publicvalue.Parse[v1.SkillKind](string(a.Kind)), Tier: publicvalue.Parse[v1.SkillTier](string(a.Tier)),
			Limit: int32(limit), Offset: int32(offset), Refresh: refresh,
		}))
		refresh = false
		return res, err
	}
	from, _, _ := cutCursor(a.After)
	if from > 0 {
		last, err := search(from-1, 1)
		if err != nil {
			return out, err
		}
		if e := last.GetEntries(); len(e) == 0 || afterSkill(from, e[0]) != a.After {
			return out, errMoved
		}
	}
	res, err := search(from, a.Limit)
	if err != nil {
		return out, err
	}
	if err := s.marketplaces(ctx, &out); err != nil {
		return out, err
	}
	if e := res.GetRefreshError(); e != "" {
		out.MarketplacesError = withoutLogin(e)
	}
	out.Total = res.GetTotal()
	out.Items, err = allSameFields[pageapi.SkillEntry](res.GetEntries())
	for i, m := range res.GetEntries() {
		if i < len(out.Items) {
			out.Items[i].UpdatedAt = timeOf(m.GetLastUpdated())
		}
	}
	if n := len(out.Items); n > 0 && from+n < int(out.Total) {
		out.More, out.Next = true, afterSkill(from+n, res.GetEntries()[n-1])
	}
	return out, err
}

func afterSkill(from int, e *v1.SkillEntry) string {
	return afterItem(from, e.GetRegistry(), e.GetKind().String(), e.GetPath(), e.GetName())
}

func (s skillSearch) Changes(pageapi.SkillSearchArgs) []plugin.Change { return s.skillsRead() }

// Names: a fresh read is no answer for one that is not.
func (skillSearch) Names(a pageapi.SkillSearchArgs) bool { return !a.Fresh }
