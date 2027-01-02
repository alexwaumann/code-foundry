// Package paths resolves the on-disk locations code-foundry uses: the config home,
// the daemon's socket, token, port and lock files, the SQLite database, logs, the
// worktrees New Worktree creates, cloned and created projects, staged prompt
// attachments, backdrop images, the skills shipped to threads, and the app memory.
//
// The home directory is, in order of precedence:
//
//  1. $CODE_FOUNDRY_HOME, if set (used by tests and for side-by-side installs).
//  2. ~/.code-foundry.
//
// A dot-directory in the user's home, like ~/.claude, keeps every path short, free of
// spaces and well under the socket path limit. XDG_CONFIG_HOME is deliberately not
// consulted: code-foundry is macOS-only.
package paths

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// EnvHome overrides the config home directory.
const EnvHome = "CODE_FOUNDRY_HOME"

// EnvBin is the code-foundry CLI the daemon runs as. `code-foundry daemon` sets it to
// itself when unset (the GUI sets it before auto-starting one); the daemon puts its
// directory on the PATH of everything it starts, so threads find the CLI by name.
const EnvBin = "CODE_FOUNDRY_BIN"

// The daemon sets these in every Claude session it spawns: its loopback endpoint
// (http://127.0.0.1:<port>) and a bearer token that says which thread asks
// (internal/capability). The CLI prefers them over the Unix socket (client.EndpointFromEnv);
// sandboxed threads cannot connect to sockets. A thread's action runs get the token alone,
// which the CLI then sends over the socket.
const (
	EnvEndpoint = "CODE_FOUNDRY_ENDPOINT"
	EnvToken    = "CODE_FOUNDRY_TOKEN"
)

// EnvThread is the id of the thread a process belongs to. The daemon sets it in every
// Claude process it spawns for a thread (and in a thread's action runs); the CLI sends it
// as the default --context-thread, so `code-foundry terminal new` or `action run` from a
// thread's agent belongs to that thread (a tab linked to it).
const EnvThread = "CODE_FOUNDRY_THREAD"

// EnvPages is the directory a thread's claude makes its artifacts in (Artifacts/<id>), set in
// every Claude process the daemon spawns for a thread. Its name is from before the folder was
// the artifacts folder, and stays: pages and skills that threads wrote name it.
const EnvPages = "CODE_FOUNDRY_PAGES"

// ThreadVars are what the daemon gives a thread's processes to say whose they are and where
// the daemon is. What runs as the user's (a daemon started by hand, the app's window) leaves
// them out of what it inherits, so that it is not taken for the thread.
var ThreadVars = []string{EnvEndpoint, EnvToken, EnvThread, EnvPages}

// Every action run (internal/store/action) gets these: the project's main checkout and
// the worktree the run belongs to (its cwd).
const (
	EnvProjectRoot = "CODE_FOUNDRY_PROJECT_ROOT"
	EnvWorktree    = "CODE_FOUNDRY_WORKTREE"
)

// DirName is the default config home's name inside the user's home directory.
const DirName = ".code-foundry"

// MaxSocketPath is the longest Unix socket path macOS accepts (sun_path is 104 bytes
// including the trailing NUL).
const MaxSocketPath = 103

// Paths is a resolved config home. The zero value is not usable; use Resolve or New.
type Paths struct {
	home string
}

// New returns Paths rooted at home.
func New(home string) Paths { return Paths{home: home} }

// Resolve returns Paths for the current user, honouring $CODE_FOUNDRY_HOME.
func Resolve() (Paths, error) {
	if h := os.Getenv(EnvHome); h != "" {
		abs, err := filepath.Abs(h)
		if err != nil {
			return Paths{}, fmt.Errorf("resolve %s: %w", EnvHome, err)
		}
		return New(abs), nil
	}
	return Default()
}

// Default returns Paths for the default home, whatever $CODE_FOUNDRY_HOME says.
func Default() (Paths, error) {
	userHome, err := os.UserHomeDir()
	if err != nil {
		return Paths{}, fmt.Errorf("resolve user home: %w", err)
	}
	return New(filepath.Join(userHome, DirName)), nil
}

// Home is the config home directory.
func (p Paths) Home() string { return p.home }

// App is the default install directory (scripts/install.sh): the code-foundry and
// "Code Foundry" executables and a VERSION file.
func (p Paths) App() string { return filepath.Join(p.home, "app") }

// Socket is the daemon's Unix socket.
func (p Paths) Socket() string { return filepath.Join(p.home, "daemon.sock") }

// Token is the file holding the loopback HTTP bearer token (hex).
func (p Paths) Token() string { return filepath.Join(p.home, "daemon.token") }

// Port is the file holding the loopback HTTP port (decimal).
func (p Paths) Port() string { return filepath.Join(p.home, "daemon.port") }

// PagesPort is the file holding the pages listener's port (decimal): the origin the HTML
// pages the model shows are served from. The daemon tries it again on the next start, so
// a page's origin, and its storage, survive restarts.
func (p Paths) PagesPort() string { return filepath.Join(p.home, "pages.port") }

// PagesKey is the file holding the secret a page grant's id is derived from (hex, 0600):
// with the kept pages port, it gives a page the same origin, and so the same storage, after
// the daemon restarts (preview.Grants.WithKey). Kept across restarts like pages.port.
func (p Paths) PagesKey() string { return filepath.Join(p.home, "pages.key") }

// Lock is the single-instance lock file.
func (p Paths) Lock() string { return filepath.Join(p.home, "daemon.lock") }

// Stopped is there while the daemon was stopped on purpose (daemon.stop): nothing starts it by
// itself then, until daemon.start, or a daemon that starts anyway, takes it away.
func (p Paths) Stopped() string { return filepath.Join(p.home, "daemon.stopped") }

// Children holds one small file per long-lived process the daemon has started and that still
// runs (childproc.Ledger): what the next daemon stops when this one dies.
func (p Paths) Children() string { return filepath.Join(p.home, "children") }

// DB is the SQLite database.
func (p Paths) DB() string { return filepath.Join(p.home, "db.sqlite") }

// Logs is the log directory.
func (p Paths) Logs() string { return filepath.Join(p.home, "logs") }

// DaemonLog is the daemon's JSON log file.
func (p Paths) DaemonLog() string { return filepath.Join(p.Logs(), "daemon.log") }

// GUILog is the GUI's stderr.
func (p Paths) GUILog() string { return filepath.Join(p.Logs(), "gui.log") }

// Worktrees is where New Worktree puts worktrees: <Worktrees>/<owner>/<repo>/<branch>.
// git creates the directories on demand.
func (p Paths) Worktrees() string { return filepath.Join(p.home, "worktrees") }

// Projects is where projects the app creates live: clones at
// <Projects>/<owner>/<repo> (ProjectService.Clone), new projects at <Projects>/<name>.
// Not configurable. The clone store creates it (0700) on first use.
func (p Paths) Projects() string { return filepath.Join(p.home, "projects") }

// Attachments is where images and PDFs staged for a thread's messages are kept
// (ThreadService.StageAttachment). The thread store creates it on demand and
// reaps files older than thread.AttachmentMaxAge.
func (p Paths) Attachments() string { return filepath.Join(p.home, "attachments") }

// Backdrops holds the images the user added as backdrops (backdrop.import):
// copies named <32 hex of the content>.<ext>, never the originals. The backdrop store
// creates it (0700) on the first import.
func (p Paths) Backdrops() string { return filepath.Join(p.home, "backdrops") }

// Claude is the directory every thread's claude gets as its first --add-dir: the daemon
// writes the skills it ships to threads under .claude/skills in it at every start,
// with a VERSION file (internal/skills). Wholly the daemon's: anything else in it is
// removed.
func (p Paths) Claude() string { return filepath.Join(p.home, "claude") }

// Tmp holds one directory per thread, named by its id: that thread's claude gets it as
// TMPDIR (internal/store/thread childcontext.go). Removed with the thread.
func (p Paths) Tmp() string { return filepath.Join(p.home, "tmp") }

// Output holds one directory per thread, named by its id, with the whole output of what it was
// told the end of: a command that the user allowed it, or a terminal it read
// (internal/store/request output.go). Only the daemon writes there. Removed when the thread is
// archived or removed.
func (p Paths) Output() string { return filepath.Join(p.home, "output") }

// Search is agent search's directory (internal/store/search): cwd/, the empty directory
// every hidden run starts in (its read-only shell commands see nothing), and tmp/<search
// id>, each run's TMPDIR, removed with its history entry.
func (p Paths) Search() string { return filepath.Join(p.home, "search") }

// Artifacts is the artifacts folder: one directory per thread, named by its id, where that thread
// makes new pages, documents and images (EnvPages). Every thread may write in all of it
// (--add-dir, internal/store/thread childcontext.go), since the artifact it links can be one that
// another made. A directory goes with its thread unless an artifact in it stays
// (internal/store/artifact folders.go). The preview route may serve it (internal/preview
// floor.go), unlike the rest of the config home.
func (p Paths) Artifacts() string { return filepath.Join(p.home, "artifacts") }

// PagesLink is the artifacts folder's name before 1.0.0, which the update left as a link to it
// (internal/upgrade artifacts.go): conversations, threads' sessions, layouts and pages from before
// name files by it. Only a home from before has it. The stores key files by the path with links
// resolved, so it leads to the same records; what compares paths by their names takes it too.
func (p Paths) PagesLink() string { return filepath.Join(p.home, "pages") }

// ArtifactVersions holds the versions of artifacts: <id>/<number>/<position>/<name>, read-only
// (internal/store/artifact versions.go). Not under Artifacts, where every thread may write: no thread
// is given this folder, and the preview route does not serve it.
func (p Paths) ArtifactVersions() string { return filepath.Join(p.home, "artifact-versions") }

// PageStorage holds one directory per thread, named by its id, with what that thread's
// pages kept through cf.storage before v0.26.0, which keeps it per page file. Nothing reads
// it. A directory in it is removed with its thread, since it may hold an API token.
func (p Paths) PageStorage() string { return filepath.Join(p.home, "page-storage") }

// PageFileStorage holds what each page keeps through cf.storage, whichever thread it acts
// for, one directory per page file, named by a hash of its path (internal/store/page).
// Removed when the page's file has been gone 30 days (at the daemon's start), or with the
// thread whose pages directory held it. Not under Artifacts: the preview route serves that, and
// a page's stored values (an API token) are not a page's to fetch as a file.
func (p Paths) PageFileStorage() string { return filepath.Join(p.home, "page-file-storage") }

// Residents holds each resident thread's own directory, its cwd: <Residents>/<name>
// (internal/store/thread resident.go).
func (p Paths) Residents() string { return filepath.Join(p.home, "residents") }

// Plugins is where plugin packages live: <Plugins>/<name>/plugin.json, a directory or,
// for a folder that `plugin install` linked, a symlink to the author's folder (internal/store/plugin).
func (p Paths) Plugins() string { return filepath.Join(p.home, "plugins") }

// PluginData is a plugin's own state directory (0700), outside its package so an update
// never wipes it: <PluginData>/<name>.
func (p Paths) PluginData() string { return filepath.Join(p.home, "plugin-data") }

// PluginLogs is where each plugin's log goes: <PluginLogs>/<name>.log (stderr and its
// log notifications, 1 MiB, one rotation).
func (p Paths) PluginLogs() string { return filepath.Join(p.Logs(), "plugins") }

// DisabledSkills holds the marketplace skills the user disabled, moved out of
// ~/.claude/skills so Claude Code no longer loads them: <DisabledSkills>/<name>
// (internal/store/skill).
func (p Paths) DisabledSkills() string { return filepath.Join(p.home, "skills", "disabled") }

// Memory is the app memory: the user's standing preferences about the app and the model
// inside it, a directory of one markdown file per entry and an index, MEMORY.md
// (internal/store/memory). The daemon reads it at every thread spawn and appends it to
// the system prompt; only the daemon writes it.
func (p Paths) Memory() string { return filepath.Join(p.home, "memory") }

// Themes is the user's own colour themes, one <id>.json theme file each
// (internal/store/usertheme). The theme.* commands write it; a file written by hand is
// read the same way.
func (p Paths) Themes() string { return filepath.Join(p.home, "themes") }

// Workspaces holds each workspace's managed dir, <home>/workspaces/<id>: its
// instructions and skills, or links to a rooted workspace's.
func (p Paths) Workspaces() string { return filepath.Join(p.home, "workspaces") }

// Held is where a change puts aside a folder that it took away until its undo ends (internal/held):
// <home>/held/<random>/<the folder's name>. The undo puts it back from there, and its end moves it
// on to the Trash.
func (p Paths) Held() string { return filepath.Join(p.home, "held") }

// DictationModels holds the dictation model (internal/store/dictation): downloaded once
// on request, kept until the user removes it.
func (p Paths) DictationModels() string { return filepath.Join(p.home, "dictation", "models") }

// DictationVocabulary is the user's word list for dictation (internal/store/dictation): their
// words, so it is no part of the settings file, which plugins and pages may read.
func (p Paths) DictationVocabulary() string {
	return filepath.Join(p.home, "dictation", "vocabulary.json")
}

// WindowBackground is the GUI host's own state: the window colour of each scheme, so the
// window opens in the last theme's colour before the page (and the daemon's settings)
// load (gui/windowbg.go). Not under App(): an update replaces that directory.
func (p Paths) WindowBackground() string { return filepath.Join(p.home, "window-background.json") }

// WindowZoom is the GUI host's copy of appearance.zoom, so the window opens at the last
// zoom before the page (and the daemon's settings) load (gui/windowzoom.go).
func (p Paths) WindowZoom() string { return filepath.Join(p.home, "window-zoom.json") }

// WindowFrame is the GUI host's other state file: the window's last position and size,
// which the next launch reopens in, fitted to the screens then attached
// (gui/windowframe.go).
func (p Paths) WindowFrame() string { return filepath.Join(p.home, "window-frame.json") }

// LoweredAudio is the directory of markers for an output volume the GUI host has lowered for
// a hold, one file per device, which the next launch reads after a crash.
func (p Paths) LoweredAudio() string { return filepath.Join(p.home, "audio-lowered") }

// InputNames is the last name seen for each input device, so the settings page can name a
// microphone that is not connected.
func (p Paths) InputNames() string { return filepath.Join(p.home, "input-names.json") }

// PluginSkills is the plugin store's record of the plugin skills the user turned off
// (internal/store/plugin/skills.go): a small file, so no table holds it.
func (p Paths) PluginSkills() string { return filepath.Join(p.home, "plugin-skills.json") }

// SandboxSaid is what Claude last said of its sandbox, by project (internal/store/thread
// private.go): a small file, so no table holds it.
func (p Paths) SandboxSaid() string { return filepath.Join(p.home, "sandbox-said.json") }

// Upgrades is what the steps of updates keep (internal/upgrade): done, which steps this home has
// had, and backups/, copies of what they changed.
func (p Paths) Upgrades() string { return filepath.Join(p.home, "upgrades") }

// ThreadWrites are the entries of the home that a sandboxed thread writes in: worktrees,
// projects, and artifacts by both names. ThreadKept are all the others, as paths and patterns:
// a sandboxed thread's file tools write in none of them but in the folders that it is given in
// them, such as its own TMPDIR (internal/store/thread private.go). A new entry of the home goes
// in one of the two (TestEveryEntryIsWrittenOrKept).
func (p Paths) ThreadWrites() []string {
	return []string{p.Worktrees(), p.Projects(), p.Artifacts(), p.PagesLink()}
}

// ThreadKept: see ThreadWrites.
func (p Paths) ThreadKept() []string {
	return []string{
		p.App(), p.Socket(), p.Token(), p.Port(), p.PagesPort(), p.PagesKey(), p.Lock(), p.Stopped(),
		p.Children(), p.DB() + "*", p.Logs(), p.Attachments(), p.Backdrops(), p.Claude(), p.Tmp(),
		p.Output(), p.Search(), p.ArtifactVersions(), p.PageStorage(), p.PageFileStorage(),
		p.Residents(), p.Plugins(), p.PluginData(), filepath.Dir(p.DisabledSkills()), p.Memory(),
		p.Themes(), p.Workspaces(), p.Held(), filepath.Dir(p.DictationModels()), p.WindowBackground(),
		p.WindowZoom(), p.WindowFrame(), p.LoweredAudio(), p.InputNames(), p.PluginSkills(),
		p.SandboxSaid(), p.Upgrades(),
		// The settings and their last good copy (internal/store/settings FileName).
		filepath.Join(p.home, "settings.toml*"),
	}
}

// Shown are the files of the home that the app itself opens for the user to read or edit: the
// settings (Open Settings File), a workspace's instructions in its managed dir (Edit
// instructions) and the file of a skill they turned off (Settings, Skills). They are the only
// files of the home that the user may show to a plugin's view of a File tab
// (preview.Floor.Showable), as patterns of filepath.Match. The token, the ports, the keys and
// the database are never among them.
func (p Paths) Shown() []string {
	return []string{
		filepath.Join(p.home, "settings.toml"), // internal/store/settings FileName
		filepath.Join(p.Workspaces(), "*", "CLAUDE.md"),
		filepath.Join(p.Workspaces(), "*", "AGENTS.md"),
		filepath.Join(p.DisabledSkills(), "*", "SKILL.md"),
	}
}

// Ensure creates the home and logs directories with 0700 permissions and checks that
// the socket path fits in sun_path.
func (p Paths) Ensure() error {
	if p.home == "" {
		return errors.New("paths: empty home")
	}
	if n := len(p.Socket()); n > MaxSocketPath {
		return fmt.Errorf("paths: socket path %q is %d bytes, macOS allows %d; set %s to a shorter directory",
			p.Socket(), n, MaxSocketPath, EnvHome)
	}
	for _, dir := range []string{p.home, p.Logs()} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("paths: create %s: %w", dir, err)
		}
	}
	return nil
}
