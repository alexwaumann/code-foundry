package pageapi

import "time"

// Claude Code's skills and plugins. None of these asks the network unless fresh says so: they give
// what the app read last, which it does about once an hour.
var (
	// SkillList is skill.list.
	SkillList = watch[SkillListArgs, SkillListResult]("skill.list", AnyPage, "The skills and Claude Code plugins on this Mac, with the update each has; or, with worktree, user or app, the skills and commands in the .claude folders of those checkouts, of the user and of the app: what they offer after a slash beside Claude Code's own and those of its plugins.")
	// SkillSearch is skill.search.
	SkillSearch = watch[SkillSearchArgs, SkillSearchResult]("skill.search", AnyPage, "A search of what the marketplaces offer, best match first, with the marketplaces themselves. It searches what the app read last, which it fetches about once an hour; readAt and fetchedAt move then.")
)

// SkillListArgs are skill.list's.
type SkillListArgs struct {
	Skill    string    `json:"skill,omitempty" doc:"Only the one with this id or name. One that is not there is an error."`
	Worktree []string  `json:"worktree,omitempty" doc:"The skills and commands in the .claude folders of these checkouts, as worktree.list gives them, up to 16, in place of what is installed. One that is gone is passed over."`
	User     bool      `json:"user,omitempty" doc:"The skills and commands in the user's own .claude folder, by themselves or beside the checkouts', in place of what is installed."`
	App      Inclusion `json:"app,omitempty" doc:"The skills that the app and the enabled Code Foundry plugins give every thread, in place of what is installed. include: after those of worktree and user. only: these alone, without worktree and user. One by the name of one of theirs is left out, as a slash runs theirs."`
}

// SkillListResult is skill.list's result.
type SkillListResult struct {
	Items        []InstalledSkill `json:"items" doc:"What is installed, by name. Empty with worktree, user or app."`
	PluginsError string           `json:"pluginsError,omitempty" doc:"Why Claude Code's plugins could not be listed. Those here are from the last time they could."`
	Folders      []CheckoutSkill  `json:"folders" doc:"With worktree, user or app: their skills and commands, by checkout, then the user's, then the app's, each by name. Empty without."`
}

// CheckoutSkill is a skill or a command in a .claude folder.
type CheckoutSkill struct {
	Name        string `json:"name" doc:"What follows the slash."`
	Description string `json:"description,omitempty"`
	Path        string `json:"path,omitempty" doc:"Its file, absolute. Left out of the app's, which are in Code Foundry's own data."`
	ProjectID   string `json:"projectId,omitempty" doc:"Left out, as checkout, for the user's own and the app's."`
	Checkout    string `json:"checkout,omitempty"`
	App         bool   `json:"app,omitempty" doc:"The app or an enabled Code Foundry plugin gives it to every thread."`
}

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
	Fresh bool            `json:"fresh,omitempty" doc:"Fetch the marketplaces from their sources now, which takes the network, rather than search what the app read last. A watch gets what the hourly fetches bring."`
}

// SkillSearchResult is skill.search's result.
type SkillSearchResult struct {
	Items []SkillEntry `json:"items"`
	More  bool         `json:"more" doc:"More match after these."`
	Next  string       `json:"next,omitempty" doc:"Give it as after for them. Left out on the last page."`
	Total int32        `json:"total" doc:"How many match altogether."`
	// What is searched.
	Marketplaces        []Marketplace `json:"marketplaces" doc:"The marketplaces that Claude Code has."`
	Refreshing          bool          `json:"refreshing" doc:"The app fetches them from their sources now."`
	MarketplacesError   string        `json:"marketplacesError,omitempty" doc:"Why they could not be listed. Those here are from the last time they could."`
	ExpectedMarketplace string        `json:"expectedMarketplace" doc:"The one the app proposes when there is none."`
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

// SkillChangeList is skill.update's result.
type SkillChangeList struct {
	Items []SkillChange `json:"items" doc:"Each that was updated, or with check that has an update."`
}

// SkillChange is the result of skill.install, skill.enable and skill.uninstall, and one of
// skill.update's.
type SkillChange struct {
	Op              SkillOp   `json:"op"`
	Kind            SkillKind `json:"kind"`
	Name            string    `json:"name"`
	Plugin          string    `json:"plugin,omitempty" doc:"The Code Foundry plugin whose skill it is, with skill.enable and a plugin."`
	Registry        string    `json:"registry,omitempty" doc:"The marketplace."`
	Message         string    `json:"message,omitempty" doc:"What Claude Code said, for a plugin."`
	Version         string    `json:"version,omitempty" doc:"The version afterwards. A skill's is the day of its last commit, as YYYYMMDD. With skill.update and check, the one on offer."`
	PreviousVersion string    `json:"previousVersion,omitempty" doc:"The version that an update replaced, or with check the one installed."`
	Unchanged       bool      `json:"unchanged,omitempty" doc:"It was so already: installed, enabled, disabled or up to date."`
	Dir             string    `json:"dir,omitempty" doc:"Where it is afterwards. Left out once it is uninstalled or removed."`
	NeedsSetup      bool      `json:"needsSetup,omitempty" doc:"Its setup script has not run as it is now: skill.setup runs it."`
	SetupScript     string    `json:"setupScript,omitempty" doc:"Relative to dir."`
	Error           string    `json:"error,omitempty" doc:"Why this one did not update, when skill.update updated them all."`
}

// SkillOp is what a skill command did.
type SkillOp string

func (SkillOp) Values() []string {
	return []string{"install", "enable", "disable", "update", "uninstall"}
}
