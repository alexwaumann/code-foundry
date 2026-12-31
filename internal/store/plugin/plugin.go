// Package plugin is the plugin store: it finds plugin packages under
// ~/.code-foundry/plugins/<name>/plugin.json, keeps the user's choices about them in
// SQLite (migration 0029: enabled, when they consented, the dev link), and runs
// one actor per enabled plugin. An actor starts the plugin's process (internal/childproc),
// speaks the plugin protocol with it over stdio (pluginsdk: newline-delimited JSON-RPC
// 2.0), pings it, restarts it with backoff when it crashes or hangs, and stops it with
// shutdown → SIGTERM → SIGKILL. stderr and the plugin's log notifications go to
// logs/plugins/<name>.log (1 MiB, one rotation) and an in-memory tail.
//
// A plugin's manifest commands are registered in the command registry as
// plugin.<name>.<command> (Registry.ReplacePrefix) while it is enabled, also while it is
// down: invoking one then fails saying why. The plugin reaches the host through the
// methods in host.go: host/invoke (any command but the plugin.* management ones; it never
// confirms on the user's behalf), log, and secret/* (the Keychain, namespaced per
// plugin). An unknown method answers -32601.
//
// Surfaces (surface.go, surface_act.go): instances opened for their watchers, views the
// daemon validates, versions and coalesces, log appends, and actions forwarded to the
// plugin. Availability (predicate.go, facts.go, show.go): when clauses over host facts,
// plugins' context/set facts and the async pull request checks, carried to clients by
// the commands' When and plugin.<name>.show.<surface>.
//
// The store publishes an immutable Snapshot behind an atomic pointer and Changed /
// Removed events on the bus, like every store. The first design is in
// docs/sketches/plugins/.
package plugin

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// Errors returned by Store methods, wrapped with detail; test with errors.Is.
var (
	ErrNotFound           = errors.New("not found")
	ErrInvalidArgument    = errors.New("invalid argument")
	ErrFailedPrecondition = errors.New("failed precondition")
	ErrClosed             = errors.New("plugin store closed")
	// ErrUnavailable: the plugin went away while it had the request (it stopped or
	// crashed); trying again once it is back may work.
	ErrUnavailable = errors.New("unavailable")
)

// causedError has its own words and Is its cause (a sentinel or a context error)
// without saying it: the message reaches the user as it is.
type causedError struct {
	msg   string
	cause error
}

func (e causedError) Error() string { return e.msg }
func (e causedError) Unwrap() error { return e.cause }

// plainWords is err as the user reads it, without the sentinel it leads with: for a text that
// keeps no error, such as an install's last step.
func plainWords(err error) string {
	msg := err.Error()
	for _, s := range []error{ErrFailedPrecondition, ErrInvalidArgument, ErrNotFound} {
		msg = strings.TrimPrefix(msg, s.Error()+": ")
	}
	return msg
}

// State is where a plugin is in its lifecycle.
type State int

const (
	// StateDisabled: found, not enabled (new, or disabled by the user).
	StateDisabled State = iota + 1
	// StateStarting: spawned, initialize in flight.
	StateStarting
	// StateRunning: initialized and answering pings.
	StateRunning
	// StateCrashed: exited, hung or unreachable; waiting for the next attempt
	// (Plugin.NextRestartAt).
	StateCrashed
	// StateStopping: shutdown → SIGTERM → SIGKILL in progress.
	StateStopping
	// StateStopped: the daemon is shutting down.
	StateStopped
	// StateFailed: a bad manifest, a missing executable, or it crashed too often. Restart
	// (re-reads the manifest) leaves it.
	StateFailed
	// StateIncompatible: it was made for another Code Foundry than this one
	// (Plugin.NeedsUpdate, incompatible.go), whether it is enabled or not.
	StateIncompatible
)

func (s State) String() string {
	switch s {
	case StateDisabled:
		return "disabled"
	case StateStarting:
		return "starting"
	case StateRunning:
		return "running"
	case StateCrashed:
		return "crashed"
	case StateStopping:
		return "stopping"
	case StateStopped:
		return "stopped"
	case StateFailed:
		return "failed"
	case StateIncompatible:
		return "incompatible"
	}
	return fmt.Sprintf("State(%d)", int(s))
}

// Plugin is an immutable snapshot of one plugin.
type Plugin struct {
	Name string
	// Dir is the package directory (a dev link resolved to the author's folder).
	Dir string
	// Dev: a folder linked with `plugin install <folder>`; DevPath is the linked folder. Dev plugins back off
	// at most 2 s and never fail for crashing.
	Dev     bool
	DevPath string
	// DevWatch: the daemon watches DevPath, builds on a change with DevBuild.Command and
	// restarts the plugin (`plugin install <folder> --enable --watch`, devwatch.go). DevBuild is set for every
	// dev plugin; its State only while watched.
	DevWatch bool
	DevBuild DevBuild
	// Manifest is the parsed plugin.json; zero when it could not be read.
	Manifest pluginsdk.Manifest
	// Issues are manifest warnings (unknown fields), registration problems and what is wrong
	// with its skills.
	Issues []string
	// Skills are the package's skills with the user's switches (skills.go).
	Skills []Skill
	// BuiltIn is the kind of view that each of its surfaces is the built-in of, by the surface's
	// id (builtin.go): such a plugin is always on, needs no consent and cannot be removed. Empty
	// for every other plugin.
	BuiltIn map[string]string
	Enabled bool
	// ConsentedAt is when the user agreed to add it; zero when never.
	ConsentedAt time.Time
	// NeedsConsent: enabling asks the user first, with Consent (ConsentText). Asked once:
	// no update, rescan or manifest change asks again.
	NeedsConsent bool
	Consent      string
	// ConsentParts is Consent in parts.
	ConsentParts Consent
	State        State
	// NeedsUpdate is what has to be updated before an incompatible plugin runs; LastError
	// says it in words.
	NeedsUpdate UpdateNeed
	PID         int
	StartedAt   time.Time
	// NextRestartAt is when a crashed plugin is tried again.
	NextRestartAt time.Time
	// Restarts counts crashes since the plugin was last enabled or restarted.
	Restarts  int
	LastError string
	// Protocol is from the plugin's initialize reply.
	Protocol int
	// LogPath is logs/plugins/<name>.log.
	LogPath string
	// Installed says where `plugin install` got the package (install.go); nil for one
	// put in the plugins directory by hand.
	Installed *InstallRecord
	// Update is a newer version a registry lists (updates.go); nil when there is none.
	Update *UpdateOffer
	// HeldUpdate is a newer version its source lists that needs a newer Code Foundry than
	// this one (HeldUpdate.MinHost, minhost.go): no update, so Update is nil. nil when
	// there is none.
	HeldUpdate *HeldUpdate
}

// DisplayName is the manifest's display name, else the name.
func (p Plugin) DisplayName() string {
	if p.Manifest.DisplayName != "" {
		return p.Manifest.DisplayName
	}
	return p.Name
}

// Snapshot is every plugin found, by name. Never mutate it.
type Snapshot struct {
	Plugins []Plugin
}

// Plugin returns the plugin called name.
func (s *Snapshot) Plugin(name string) (Plugin, bool) {
	if s == nil {
		return Plugin{}, false
	}
	i := slices.IndexFunc(s.Plugins, func(p Plugin) bool { return p.Name == name })
	if i < 0 {
		return Plugin{}, false
	}
	return s.Plugins[i], true
}

// Event is published on the bus as bus.Publish[plugin.Event]. *Snapshot also implements
// it so a consumer can merge a resync into the same stream.
type Event interface{ isPluginEvent() }

// Changed carries a plugin's full state after any change.
type Changed struct{ Plugin Plugin }

// Removed is sent when a plugin's package is gone.
type Removed struct{ Name string }

// Logged is sent when a line is added to the log of the plugin called Name. It is published as
// itself, not as an Event: a busy plugin writes many lines, which only a reader of its log is
// to hear of.
type Logged struct{ Name string }

func (Changed) isPluginEvent()   {}
func (Removed) isPluginEvent()   {}
func (*Snapshot) isPluginEvent() {}

// EnableResult is Enable's and Dev's answer. With NeedsConsent nothing was enabled: show
// Consent and call again with consent.
type EnableResult struct {
	Plugin       Plugin
	NeedsConsent bool
	// Consent is the text the user consents to (ConsentText), ConsentParts its parts.
	Consent      string
	ConsentParts Consent
	// RemovedThreads (Dev with force) are the ids of the threads of the plugin the link
	// took the name from.
	RemovedThreads []string
}

// LogLine is one line of a plugin's log.
type LogLine struct {
	Seq  uint64
	Time time.Time
	// Source is "stderr", "log" (a log notification), "build" (a watched dev plugin's
	// build output) or "host" (the daemon's own lines: starts, exits, refused calls).
	Source string
	// Level is the log notification's level; "" for stderr.
	Level string
	Text  string
}

// SecretInfo is one stored secret's name and when it was set.
type SecretInfo = pluginsdk.SecretInfo

// Store is the plugin store's API. *Manager implements it; plugintest.Fake is an
// in-memory fake.
type Store interface {
	// Snapshot returns the current immutable snapshot. It never returns nil.
	Snapshot() *Snapshot
	// Enable turns a plugin on. Without consent it only reports what needs consent
	// (when anything does); with consent it records that and starts it.
	Enable(ctx context.Context, name string, consent bool) (EnableResult, error)
	// EnableShown is Enable with consent bound to what the user was shown: shown is
	// command.ConfirmDigest of the consent text they agreed to, and when the plugin needs
	// consent and its consent text now differs, nothing is enabled
	// (ErrFailedPrecondition). An empty shown is Enable with consent.
	EnableShown(ctx context.Context, name, shown string) (EnableResult, error)
	// Disable stops a plugin and removes its commands. Its secrets stay.
	Disable(ctx context.Context, name string) (Plugin, error)
	// SetSkill turns one of a plugin's skills (by name) on or off for every thread
	// (skills.go).
	SetSkill(ctx context.Context, name, skill string, on bool) (Plugin, error)
	// Restart re-reads the manifest and starts the plugin afresh (also from failed).
	Restart(ctx context.Context, name string) (Plugin, error)
	// Dev links a plugin folder into the plugins dir and enables it (consent as Enable).
	// dryRun only reads the folder's manifest and reports the consent needed. force takes
	// the name from a package of another source, deleting what it left (origin.go).
	Dev(ctx context.Context, dir string, consent, dryRun, force bool) (EnableResult, error)
	// DevShown is Dev with consent, bound like EnableShown to the dry run's consent text
	// (takeover included).
	DevShown(ctx context.Context, dir, shown string, force bool) (EnableResult, error)
	// SetDevWatch turns a dev plugin's watch on or off and sets its build command (""
	// keeps it). On builds and restarts it now and waits; a failed build is an error with
	// its last lines (devwatch.go).
	SetDevWatch(ctx context.Context, name string, on bool, build string) (Plugin, error)
	// Reload rescans the plugins dir.
	Reload(ctx context.Context) error
	// Logs returns the last n lines of a plugin's log (all kept when n <= 0).
	Logs(name string, n int) ([]LogLine, error)
	// FollowLogs sends the last n lines, then new ones, until ctx ends.
	FollowLogs(ctx context.Context, name string, n int) (<-chan LogLine, error)
	// Secrets lists a plugin's stored secrets (names only).
	Secrets(ctx context.Context, name string) ([]SecretInfo, error)
	// DeleteSecret removes one.
	DeleteSecret(ctx context.Context, name, key string) error
	// Environments returns the plugins' session environments as applied
	// (environment.go): one plugin's with a name (none when it has none), else every one.
	Environments(name string) ([]Environment, error)
}

// Consent is the one question a plugin is added with, in parts: what it is, where it comes
// from, that it can read the user's files and, for an executable, the program it runs as the
// user, and how many skills it teaches the user's agents. Installing it is trusting it: from
// then on it may use the whole plugin API, so there is nothing more to list. Text words it, for
// the CLI and a thread's card; a window lays out the parts. A yes binds to the words.
type Consent struct {
	// Name is what the plugin's author calls it (its display name, else its name).
	Name, Version string
	// Source says where its package comes from (originWords); "" when not known.
	Source string
	// Program is what it runs as the user (its manifest's exec); nil for a plugin with pages only.
	Program []string
	// Skills is how many skills it teaches the user's agents.
	Skills int
	// Takeover is what enabling it also deletes when it takes the name of a plugin from another
	// source (takeoverConsent); "" when it takes none.
	Takeover string
}

// consentOf is the question that adds the plugin of manifest m from origin ("" when not
// known), which teaches skills skills.
func consentOf(m pluginsdk.Manifest, origin string, skills int) Consent {
	c := Consent{Name: displayName(m), Version: m.Version, Skills: skills}
	if origin != "" {
		c.Source = originWords(origin)
	}
	if !frontendOnly(m) {
		c.Program = append([]string{}, m.Exec...)
	}
	return c
}

// ConsentText words the question that adds the plugin of manifest m (consentOf).
func ConsentText(m pluginsdk.Manifest, origin string, skills int) string {
	return consentOf(m, origin, skills).Text()
}

// Text is the question in words.
func (c Consent) Text() string {
	from := ""
	if c.Source != "" {
		from = "comes from " + c.Source + ". It "
	}
	what := "adds pages that can read your files and use Code Foundry for you. It runs no program of its own."
	if c.Program != nil {
		what = fmt.Sprintf("can read your files and runs programs as you (%s).", strings.Join(c.Program, " "))
	}
	text := fmt.Sprintf("Enable %s %s? It %s%s", c.Name, c.Version, from, what)
	switch {
	case c.Skills == 1:
		text += " It also teaches your agents 1 skill."
	case c.Skills > 1:
		text += fmt.Sprintf(" It also teaches your agents %d skills.", c.Skills)
	}
	if c.Takeover != "" {
		text += "\n" + c.Takeover
	}
	return text
}
