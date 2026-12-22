package pageapi

import "time"

// Claude Code's skills and plugins. None of these asks the network: they give what the app read
// last, which it does about once an hour.
var (
	// SkillInstalled is skill.installed.
	SkillInstalled = watch[None, InstalledSkills]("skill.installed", AnyPage, "The skills and Claude Code plugins on this Mac, with the update each has.")
	// SkillRegistries is skill.registries.
	SkillRegistries = watch[None, MarketplaceList]("skill.registries", AnyPage, "The marketplaces that Claude Code has. The app fetches them about once an hour, and readAt and fetchedAt move then.")
	// SkillSearch is skill.search.
	SkillSearch = watch[SkillSearchArgs, SkillSearchResult]("skill.search", AnyPage, "A search of what the marketplaces offer, best match first. It searches what the app read last.")
)

// SkillKind is what sort of thing it is.
type SkillKind string

func (SkillKind) Values() []string { return []string{"plugin", "skill"} }

// SkillTier is who stands behind it.
type SkillTier string

func (SkillTier) Values() []string {
	return []string{"public", "enterprise", "community"}
}

// SkillSearchTier is a tier that has marketplaces to search.
type SkillSearchTier string

func (SkillSearchTier) Values() []string { return []string{"enterprise", "community"} }

// InstalledSkillState is how an installed one stands to its marketplace.
type InstalledSkillState string

func (InstalledSkillState) Values() []string {
	return []string{"installed", "local", "missing"}
}

// SkillEntryState is how one on offer stands to what is installed.
type SkillEntryState string

func (SkillEntryState) Values() []string {
	return []string{"not-installed", "enabled", "disabled"}
}

// SkillScope is whom a Claude Code plugin is installed for.
type SkillScope string

func (SkillScope) Values() []string { return []string{"user", "project", "local", "managed"} }

// InstalledSkills is skill.installed's result.
type InstalledSkills struct {
	Items        []InstalledSkill `json:"items" doc:"By name."`
	PluginsError string           `json:"pluginsError,omitempty" doc:"Why Claude Code's plugins could not be listed. Those here are from the last time they could."`
}

// InstalledSkill is a skill or a Claude Code plugin on this Mac.
type InstalledSkill struct {
	ID          string              `json:"id" doc:"name@marketplace for a plugin, the name for a skill."`
	Kind        SkillKind           `json:"kind"`
	Name        string              `json:"name"`
	State       InstalledSkillState `json:"state" doc:"local: a folder that Code Foundry did not install. missing: one that it did, and that is gone."`
	Enabled     bool                `json:"enabled,omitempty"`
	Registry    string              `json:"registry,omitempty" doc:"The marketplace it came from."`
	Path        string              `json:"path,omitempty" doc:"Its folder there."`
	Tier        SkillTier           `json:"tier"`
	Description string              `json:"description,omitempty"`
	By          string              `json:"by,omitempty"`
	Version     string              `json:"version,omitempty" doc:"A skill's is the day of its last commit, as YYYYMMDD."`
	UpdatedAt   time.Time           `json:"updatedAt,omitzero" doc:"When it last changed in its marketplace: the date of its last commit there."`
	Dir         string              `json:"dir,omitempty" doc:"Where it is on disk."`
	Scope       SkillScope          `json:"scope,omitempty" doc:"Of a plugin."`
	Skills      []string            `json:"skills" doc:"The names of a plugin's skills."`
	SetupScript string              `json:"setupScript,omitempty" doc:"Relative to dir."`
	NeedsSetup  bool                `json:"needsSetup,omitempty" doc:"That script has not run as it is now."`
	Update      *SkillOffer         `json:"update,omitempty" doc:"The marketplace's newer version, if it has one."`
}

// SkillOffer is a newer version.
type SkillOffer struct {
	Version   string    `json:"version"`
	UpdatedAt time.Time `json:"updatedAt,omitzero"`
	CommitSHA string    `json:"commitSha,omitempty"`
}

// MarketplaceList is skill.registries' result.
type MarketplaceList struct {
	Items               []Marketplace `json:"items"`
	Refreshing          bool          `json:"refreshing" doc:"The app fetches them from their sources now."`
	Error               string        `json:"error,omitempty" doc:"Why they could not be listed. Those here are from the last time they could."`
	ExpectedMarketplace string        `json:"expectedMarketplace" doc:"The one the app proposes when there is none."`
}

// Marketplace is one that Claude Code has.
type Marketplace struct {
	Name      string    `json:"name"`
	Source    string    `json:"source" doc:"github, git or directory, for example."`
	Repo      string    `json:"repo,omitempty" doc:"owner/name on GitHub."`
	URL       string    `json:"url,omitempty" doc:"Without a user name or a password, if it has one."`
	Ref       string    `json:"ref,omitempty"`
	Dir       string    `json:"dir" doc:"Its checkout on this Mac."`
	Owner     string    `json:"owner,omitempty"`
	Plugins   int32     `json:"plugins" doc:"How many it offers."`
	Skills    int32     `json:"skills" doc:"How many it offers outside of plugins."`
	Shallow   bool      `json:"shallow,omitempty" doc:"The checkout has no history, so every date is that of its last commit."`
	ReadAt    time.Time `json:"readAt,omitzero" doc:"When the app last read its checkout."`
	FetchedAt time.Time `json:"fetchedAt,omitzero" doc:"When it was last fetched from its source since the app started."`
	Error     string    `json:"error,omitempty" doc:"Why fetching or reading it failed. What it offers is then from before."`
	Issues    []string  `json:"issues" doc:"What was left out of it, and why."`
}

// SkillSearchArgs are skill.search's.
type SkillSearchArgs struct {
	Query string          `json:"query,omitempty" doc:"Words that all have to be in the name, the description, the keywords or the author. Everything by name if left out."`
	Kind  SkillKind       `json:"kind,omitempty"`
	Tier  SkillSearchTier `json:"tier,omitempty" doc:"All of them if left out."`
	Limit int             `json:"limit,omitempty" min:"1" doc:"50 if left out, 500 at most."`
	After string          `json:"after,omitempty" doc:"next of the page before, with the same other arguments. If that page's last entry is at another place by now, the error is changed: start again without it."`
}

// SkillSearchResult is skill.search's result.
type SkillSearchResult struct {
	Items []SkillEntry `json:"items"`
	More  bool         `json:"more" doc:"More match after these."`
	Next  string       `json:"next,omitempty" doc:"Give it as after for them. Left out on the last page."`
	Total int32        `json:"total" doc:"How many match altogether."`
}

// SkillEntry is a skill or a plugin that a marketplace offers.
type SkillEntry struct {
	Kind             SkillKind       `json:"kind"`
	Tier             SkillTier       `json:"tier"`
	Name             string          `json:"name"`
	Description      string          `json:"description,omitempty"`
	By               string          `json:"by,omitempty"`
	Version          string          `json:"version,omitempty" doc:"A skill's is the day of its last commit, as YYYYMMDD."`
	DeclaredVersion  string          `json:"declaredVersion,omitempty" doc:"What a skill itself says its version is."`
	UpdatedAt        time.Time       `json:"updatedAt,omitzero" doc:"When it last changed in its marketplace: the date of its last commit there."`
	Registry         string          `json:"registry" doc:"The marketplace's name."`
	Path             string          `json:"path,omitempty" doc:"Its folder there. A plugin from another repository has none."`
	Keywords         []string        `json:"keywords"`
	Skills           []string        `json:"skills" doc:"The names of a plugin's skills."`
	SetupScript      string          `json:"setupScript,omitempty"`
	State            SkillEntryState `json:"state"`
	InstalledVersion string          `json:"installedVersion,omitempty"`
	UpdateVersion    string          `json:"updateVersion,omitempty" doc:"The version that an update would bring."`
}
