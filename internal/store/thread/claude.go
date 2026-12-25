package thread

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/model"
)

// Claude CLI facts, verified against `claude --help` of Claude Code 2.1.294:
//
//	--model <model>      alias ("fable", "opus", "sonnet"; "haiku" also works) or full name
//	--effort <level>     low, medium, high, xhigh, max (the app offers all but max)
//	--session-id <uuid>  use this session id (the transcript is <uuid>.jsonl)
//	-r, --resume <id>    resume a conversation by session id
//	--fork-session       with --resume: continue under a new session id
//	-p, --print          non-interactive; skips the trust dialog
//	--no-session-persistence, --tools "" (with -p, for naming)
//
// and Claude Code 2.1.295:
//
//	--permission-mode <mode>  acceptEdits, auto, bypassPermissions, manual, dontAsk, plan
//	--add-dir <dir>           also allow tool access to dir; without it, Read of a staged
//	                          attachment outside the worktree asks for permission even
//	                          in auto mode ("Allow this read outside the working
//	                          directories?"). Claude resolves symlinks first, so one
//	                          inside dir that leads out of it is not covered. dir's
//	                          .claude/skills load; its CLAUDE.md does not, unless
//	                          CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1 is set
//	                          (then the one in its root, for every added dir)
//	--append-system-prompt <prompt>
//	                          appended to the default system prompt; recorded on the
//	                          conversation's first request and reused verbatim on every
//	                          later request and resume until compaction
//	                          (--system-prompt-snapshot, default on)
//
// and Claude Code 2.1.296:
//
//	--safe-mode               no user customizations (CLAUDE.md, skills, plugins, hooks,
//	                          MCP servers); managed settings still apply. Used for
//	                          naming instead of --strict-mcp-config, which Claude
//	                          refuses under an enterprise MCP config (naming.go)
//
// and Claude Code 2.1.325 (hidden from --help; the CLI side of the SDK's resumeSessionAt):
//
//	--resume-session-at <uuid>  with --resume: keep the loaded transcript up to and
//	                          including the record with this uuid (any record with a
//	                          uuid: a message, an attachment, a system record), drop
//	                          the rest; works with --fork-session and over stream-json.
//	                          A uuid it did not load (unknown, or before the last
//	                          compaction and not in its kept tail) prints "No message
//	                          found with message.uuid of: <uuid>" and exits 1 before any
//	                          session starts. The fork's transcript keeps the records'
//	                          uuids, so a fork of a fork can be cut too (forkcut.go).

// Efforts are the --effort levels a thread takes: the ones the app offers
// (internal/model). Claude also takes max, which the app retired: a thread saved with it
// was moved to its replacement (migration 0074).
var Efforts = model.EffortValues()

// modelPattern guards --model values (aliases or full names like
// "claude-opus-5-5[1m]") so nothing that looks like a flag reaches argv.
var modelPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._\-\[\]]{0,79}$`)

func validateModelEffort(model, effort string) error {
	if model != "" && !modelPattern.MatchString(model) {
		return fmt.Errorf("%w: model %q", ErrInvalidArgument, model)
	}
	if effort != "" && !slices.Contains(Efforts, effort) {
		return fmt.Errorf("%w: effort %q (want one of %s)", ErrInvalidArgument, effort, strings.Join(Efforts, ", "))
	}
	return nil
}

// launch describes how to start claude for a thread.
type launch struct {
	// resume is the Claude session id to resume; empty starts a new conversation.
	resume string
	// fork continues resume under newID instead of reusing it.
	fork bool
	// newID is passed as --session-id for new conversations and forks.
	newID string
	// at, with resume, is passed as --resume-session-at: the conversation ends with
	// that record (a fork from a turn, forkcut.go).
	at string
	// freshPrompt: a resumed conversation that recorded no system prompt (Create's
	// ResumeSession), so this spawn's is rendered on its first request as a new one's.
	freshPrompt bool
	// move is the Move this start is for (move.go): the process starts in the old cwd
	// with the destination's --add-dir list, and set_cwd takes it there.
	move *moveJob
}

// claudeID is the Claude session id the process will run under.
func (l launch) claudeID() string {
	if l.resume != "" && !l.fork {
		return l.resume
	}
	return l.newID
}

// spawnArgs are the per-spawn claude options besides the conversation (launch).
type spawnArgs struct {
	model, effort string
	perm          PermissionMode
	addDirs       []string
	// appendSystemPrompt is passed as --append-system-prompt when set.
	appendSystemPrompt string
	// allowedTools / disallowedTools are permission rules ("Bash(git push:*)") passed
	// as --allowedTools / --disallowedTools (an effort restart's session grants).
	allowedTools, disallowedTools []string
	// settings is passed as --settings when set: Claude's settings as JSON (private.go).
	settings string
}

// streamArgs are the protocol flags of every thread's claude: no positional prompt, the
// first prompt is the first stdin message; --permission-prompt-tool stdio routes
// permission prompts to us as can_use_tool control requests (--permission-prompts host
// does not). The transcript is still written (no --no-session-persistence): naming,
// usage, PR links and /clear read it.
var streamArgs = []string{
	"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
	"--include-partial-messages", "--permission-prompt-tool", "stdio",
}

// argv builds the claude command line. The prompt is never part of it: it is the
// first user message on stdin.
func (l launch) argv(claude string, a spawnArgs) []string {
	argv := append([]string{claude}, streamArgs...)
	if l.resume != "" {
		argv = append(argv, "--resume", l.resume)
		if l.fork {
			argv = append(argv, "--fork-session")
		}
		if l.at != "" {
			argv = append(argv, "--resume-session-at", l.at)
		}
	}
	if l.newID != "" && (l.resume == "" || l.fork) {
		argv = append(argv, "--session-id", l.newID)
	}
	if a.model != "" {
		argv = append(argv, "--model", a.model)
	}
	if a.effort != "" {
		argv = append(argv, "--effort", a.effort)
	}
	if f := a.perm.Flag(); f != "" {
		argv = append(argv, "--permission-mode", f)
	}
	for _, d := range a.addDirs {
		argv = append(argv, "--add-dir", d)
	}
	// One flag, the rules after it (the CLI's variadic form; a rule never starts with "-").
	if len(a.allowedTools) > 0 {
		argv = append(append(argv, "--allowedTools"), a.allowedTools...)
	}
	if len(a.disallowedTools) > 0 {
		argv = append(append(argv, "--disallowedTools"), a.disallowedTools...)
	}
	if a.settings != "" {
		argv = append(argv, "--settings", a.settings)
	}
	if a.appendSystemPrompt != "" {
		argv = append(argv, "--append-system-prompt", a.appendSystemPrompt)
	}
	return argv
}

// buildPrompt is the text claude gets for a message: the user's text, then, after a
// blank line, one line per attachment (attachmentLine). A prompt of only whitespace
// counts as none.
//
// The text may carry file references, "@cf-file://<projectId>/<percent-encoded relative
// path>" (the composer's file tags), which name a file in a worktree that may not
// exist yet. buildPrompt leaves them alone; Create and Send rewrite them to absolute
// paths with rewriteFileRefs once the thread's worktrees exist, before claude gets them. See
// filerefs.go for the token format. Thread references ("[Thread "<name>" (id <id>)]")
// are completed with the thread's transcript the same way (threadrefs.go), and artifact
// references with the artifact's file and version (artifactrefs.go), in Create and Send
// (refs.go).
func buildPrompt(text string, attachments []attachment) string {
	text = strings.TrimSpace(text)
	if len(attachments) == 0 {
		return text
	}
	lines := make([]string, len(attachments))
	for i, a := range attachments {
		lines[i] = attachmentLine(a)
	}
	if text == "" {
		return strings.Join(lines, "\n")
	}
	return text + "\n\n" + strings.Join(lines, "\n")
}

// attachmentLine names one attachment in the prompt: "Attached image: <path>", or for a
// PDF "Attached PDF: <path> (<N> pages)" ("about N pages" when estimated). A PDF that
// is not sent inline also tells Claude how to read it, the way Claude Code words its
// own reference to a long pasted PDF.
func attachmentLine(a attachment) string {
	if !a.pdf {
		return "Attached image: " + a.path
	}
	n := strconv.Itoa(a.pages) + " pages"
	if a.pages == 1 {
		n = "1 page"
	}
	if !a.exact {
		n = "about " + n
	}
	if a.inline() {
		return "Attached PDF: " + a.path + " (" + n + ")"
	}
	return "Attached PDF: " + a.path + " (" + n + ", not sent inline); read it with the Read tool's pages parameter, at most 20 pages per call"
}

// SessionIDPattern is a Claude session id: a UUID in lower-case hex. The search store
// checks a stored one against it before deleting files named by it.
var SessionIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// newUUID returns a random (version 4) UUID string.
func newUUID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("uuid: %w", err)
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:], nil
}

// newThreadID returns our own thread id ("s-" + 12 hex digits).
func newThreadID() (string, error) {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("thread id: %w", err)
	}
	return "s-" + hex.EncodeToString(b[:]), nil
}

var nonAlnum = regexp.MustCompile(`[^A-Za-z0-9]`)

// projectSlug is the directory name Claude uses under ~/.claude/projects for a cwd:
// the cwd with symlinks resolved (/tmp -> /private/tmp), every character that is not
// an ASCII letter or digit replaced by '-'. Verified: /Users/alex/.t3/projects/x ->
// -Users-alex--t3-projects-x, "/tmp/cf2a_slug test.v2" -> -private-tmp-cf2a-slug-test-v2.
// Very long paths may be shortened by Claude; transcriptPath falls back to a glob.
func projectSlug(realCwd string) string {
	return nonAlnum.ReplaceAllString(realCwd, "-")
}

// realPath resolves symlinks, returning the cleaned input if that fails.
func realPath(p string) string {
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	return filepath.Clean(p)
}

// ClaudePaths locates Claude's files.
type ClaudePaths struct {
	// Dir is Claude's config dir: $CLAUDE_CONFIG_DIR, else ~/.claude. It holds
	// projects/<slug>/<session-id>.jsonl and sessions/<pid>.json.
	Dir string
	// Config is the global config file holding per-project trust: ~/.claude.json, or
	// $CLAUDE_CONFIG_DIR/.claude.json.
	Config string
}

// DefaultClaudePaths resolves ClaudePaths from the environment.
func DefaultClaudePaths() (ClaudePaths, error) {
	if d := os.Getenv("CLAUDE_CONFIG_DIR"); d != "" {
		return ClaudePaths{Dir: d, Config: filepath.Join(d, ".claude.json")}, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ClaudePaths{}, fmt.Errorf("claude paths: %w", err)
	}
	return ClaudePaths{Dir: filepath.Join(home, ".claude"), Config: filepath.Join(home, ".claude.json")}, nil
}

// projectDir is where transcripts for cwd live.
func (p ClaudePaths) projectDir(cwd string) string {
	return filepath.Join(p.Dir, "projects", projectSlug(realPath(cwd)))
}

// transcriptPath returns the transcript path for a Claude session id in cwd, and
// whether it exists. If it is not in the computed project dir, any project dir is
// searched (Claude shortens very long slugs).
func (p ClaudePaths) transcriptPath(cwd, claudeID string) (string, bool) {
	want := filepath.Join(p.projectDir(cwd), claudeID+".jsonl")
	if _, err := os.Stat(want); err == nil {
		return want, true
	}
	if matches, _ := filepath.Glob(filepath.Join(p.Dir, "projects", "*", claudeID+".jsonl")); len(matches) > 0 {
		return matches[0], true
	}
	return want, false
}

// pidFile is Claude's per-process session record: {"pid":..,"sessionId":..,"cwd":..}.
// It is rewritten when the session id changes (/clear) and removed on exit.
func (p ClaudePaths) pidFile(pid int) string {
	return filepath.Join(p.Dir, "sessions", fmt.Sprintf("%d.json", pid))
}
