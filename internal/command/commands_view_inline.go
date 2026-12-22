package command

import (
	"cmp"
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bridge"
	"github.com/alexwaumann/code-foundry/internal/pagelib"
	pagestore "github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// view.inline adds a link to a file-backed Page. Only opening the link or a
// separate tab (--panel) loads the document. See view.visual for reply HTML.

// HTMLShower appends an html item to a thread (ThreadService.ShowHtml).
type HTMLShower interface {
	ShowHtml(context.Context, *connect.Request[v1.ShowThreadHtmlRequest]) (*connect.Response[v1.ShowThreadHtmlResponse], error)
}

var _ HTMLShower = codefoundryv1connect.ThreadServiceHandler(nil)

// InlineResult is view.inline's JSON result.
type InlineResult struct {
	Thread string `json:"threadId"`
	// Item is the html item's id; Path the path it holds (relative to the thread's cwd
	// when inside it, else absolute).
	Item string `json:"itemId" doc:"The page's item in the thread's conversation."`
	Path string `json:"path" doc:"The page's file: relative to the thread's folder when it is in it."`
	// Panel is the --panel result: view.open.file's result.
	Panel *PanelResult `json:"panel,omitempty" doc:"With --panel: where its tab opened, as view.open.file says."`
	// Reused is set when the page's card was still live (shown since the thread's last
	// user message, or ever with --panel), so no card was added: Item is that card.
	Reused bool `json:"reused,omitempty" doc:"The page's card was shown since the user last wrote, so no other was added: itemId is that one."`
	// Warnings say what the page misses to look and fit right (pageWarnings); the CLI
	// prints them as warning lines too.
	Warnings []string `json:"warnings" doc:"What the page misses to look and fit right."`
}

// VisualResult is view.visual's JSON.
type VisualResult struct {
	ThreadID string `json:"threadId"`
	ItemID   string `json:"itemId" doc:"The visual's item in the thread's conversation."`
}

// Page warnings (docs/notes/inline-html-2-fixes.md): what a page the model wrote misses,
// told back to the model at once so it fixes the page in the same turn.
const (
	// WarnNoThemeCSS is for an app page only (appPage): a mockup of another product paints
	// itself (docs/notes/page-library.md).
	WarnNoThemeCSS = "page does not link " + theme.FrameCSSPath + ", so it will not follow the user's theme; add " +
		`<link rel="stylesheet" href="/cf/v1/theme.css"> and use --cf-* variables (--cf-surface, --cf-text, ` +
		"--cf-text-muted, --cf-accent, --cf-border, …), not fixed colors or prefers-color-scheme"
	// WarnNoResize points at the bridge, not a hand-posted cf:resize: models that read the
	// old wording wrote the pre-bridge workaround (docs/notes/page-library-fixes-b.md).
	WarnNoResize = "page does not load " + bridge.Path + "; for app integration add " + loadBridge + "; the code-foundry-pages skill says how pages are made"
	// WarnNoBridge: the page calls window.cf without the script that defines it
	// (docs/notes/bridge-3-skill.md). It replaces WarnNoResize: the script sizes the card.
	WarnNoBridge = "page uses cf.* but does not load " + bridge.Path + ", so window.cf is undefined; add " + loadBridge + " before your own scripts"
	// WarnEarlierBridge and WarnEarlierArtifact: the page names another contract than today's, so
	// its calls may give something else than it expects. The app says so to the user as well.
	WarnEarlierBridge   = "page loads " + bridge.OldPath + ": " + earlierBridge
	WarnEarlierArtifact = "page starts with <!-- cf:artifact -->: " + earlierArtifact
	earlierBridge       = earlier + ", then load " + bridge.Path
	earlierArtifact     = earlier + ", then start it with <!-- cf:artifact v1 -->"
	earlier             = "it counts as written for an earlier Code Foundry, so the app asks the user to have it updated, and runs none of its actions until then. " + updateCalls
	updateCalls         = "Check every call first: cf.run, cf.read, cf.watch, cf.invoke and cf.fetch give {ok: true, data, message} or {ok: false, code, error} and " +
		"never reject, and a fetch's HTTP status is data.status (the code-foundry-pages skill's reference/earlier-pages.md has the old and the new of each)"
	loadBridge = `<script src="` + bridge.Path + `"></script>`
	// The bridge's misuses a test round found (docs/notes/bridge-fix-c-daemon.md).
	WarnPolling = "page polls the app with cf.run on a timer (setInterval or setTimeout): use cf.watch(name, args, fn) for live data; a timer that only redraws " +
		"(a clock, relative times) or refreshes a cf.fetch is fine"
	// WarnRemovedCalls takes the calls the page still makes, with what to write instead.
	WarnRemovedCalls = "page uses what Code Foundry no longer has: %s"
	// WarnUnsupportedBridge: the page loads the script of a contract that this Code Foundry does
	// not have, a newer one's say, which no address serves.
	WarnUnsupportedBridge = "page loads %s: " + unsupportedBridge
	unsupportedBridge     = "this Code Foundry has no such script, so window.cf is undefined; load " + bridge.Path +
		", the contract it has (a newer Code Foundry may have the other)"
	WarnConfirm = "page calls confirm(): the app asks the user in its own dialog before a verb that needs it " +
		"(merging a PR, archiving a busy thread); remove it"
	WarnReservedArg = "page passes yes or force to cf.run: leave them out; the app's dialog asks the user when a " +
		"verb needs it (yes is refused)"
	// The page library's (docs/notes/page-library.md).
	WarnNoJSXLoader = "page has text/tsx, text/jsx or text/babel scripts, or imports react, @cf/ui or @cf/icons, " +
		"but does not load /cf/v1/jsx.js, so none of it runs; add " + `<script src="/cf/v1/jsx.js"></script>` + " in <head>, " +
		"before any module script, and put the code in <script type=\"text/tsx\">"
	WarnNoUICSS = "page imports @cf/ui but does not link /cf/v1/ui.css, so the components are unstyled; add " +
		`<link rel="stylesheet" href="/cf/v1/ui.css">` + " after /cf/v1/theme.css"
	WarnCDN = "page loads React, Babel or Tailwind from the internet: use the app's own, /cf/v1/jsx.js (React, @cf/ui, " +
		"@cf/icons, TSX) and /cf/v1/tailwind.js, which work offline and match the app"
	// A self-contained page (pagestore.SelfContained) loads nothing from /cf/ and has the theme's
	// variables, its size and the libraries' names without it, so what it may get wrong is its own.
	WarnSelfContainedCalls = "page starts with <!-- cf:artifact v1 --> and uses cf.run, cf.on, cf.ready, cf.storage or cf.thread, which a " +
		"self-contained page does not have: its cf has read, watch, invoke and fetch. Use those, or leave out that first line and load " + bridge.Path
	WarnSelfContainedTSX = "page starts with <!-- cf:artifact v1 --> and has text/tsx, text/jsx or text/babel scripts, which do not run in a " +
		"self-contained page: write the code as JavaScript in <script type=\"module\">, with createElement"
	WarnSelfContainedUICSS = "page imports @cf/ui but does not link its stylesheet, so the components are unstyled; add " +
		`<link rel="stylesheet" href="cf-sdk://v1/ui.css">`
	// refusedArtifact is why a new self-contained page is not shown, and what to write instead.
	refusedArtifact = "Code Foundry takes no new self-contained pages (those that exist still work). Leave out that first line and write an ordinary page: " +
		loadBridge + " in <head> gives window.cf with the same read, watch, invoke and fetch; link " + theme.FrameCSSPath + " and then " + pagelib.UICSSPath +
		" for the app's look, in place of cf-sdk://v1/ui.css; " + pagelib.JSXPath + " runs React and @cf/ui in <script type=\"text/tsx\"> (the code-foundry-pages skill has the skeletons)"
	// WarnUnversioned takes the addresses without a version that the page names.
	WarnUnversioned = "page names addresses from before there was a version in them: %s. They keep working, as v1; in a page you write, use the ones with it, such as " + pagelib.JSXPath
	// WarnShownBefore takes the earlier card's item id.
	WarnShownBefore = "this page was already shown in this thread (%s), and both links open the current file; after an edit, do not run view.inline for the same file"
)

var (
	// bridgeCall is how a page uses the bridge's window.cf.
	bridgeCall = regexp.MustCompile(`\bcf\.(run|read|watch|invoke|fetch|on|ready|storage|thread)\b`)
	// scriptCall is what window.cf has only from the bridge's script: read, watch, invoke and fetch
	// are in a self-contained page without it.
	scriptCall = regexp.MustCompile(`\bcf\.(run|on|ready|storage|thread)\b`)
	// confirmCall is window.confirm, called bare or through window.
	confirmCall = regexp.MustCompile(`(?:^|[^\w.$]|window\.)confirm\s*\(`)
	// reservedArg is yes or force as a key of a cf.run args object.
	reservedArg = regexp.MustCompile(`cf\.run\(\s*[^,)]+,\s*\{(?:[^}]*?[,\s])?(?:"(?:yes|force)"|'(?:yes|force)'|yes|force)\s*:`)
	// timerCall is the start of a setInterval or setTimeout call.
	timerCall = regexp.MustCompile(`\bset(Interval|Timeout)\s*\(`)
	// jsxScript is a script the TSX loader runs; libImport an import of what its map names.
	jsxScript = regexp.MustCompile(`(?i)<script[^>]*\btype\s*=\s*["']?text/(tsx|jsx|babel)\b`)
	libImport = regexp.MustCompile(`\bfrom\s*["'](react|react-dom|react-dom/client|@cf/ui|@cf/icons)["']`)
	// uiImport is an import of @cf/ui (or its file); cdnLib a CDN's React, Babel or Tailwind.
	uiImport = regexp.MustCompile(`["'](@cf/ui|/cf/(?:v1/)?ui\.js)["']`)
	cdnLib   = regexp.MustCompile(`(?i)src\s*=\s*["']https?://[^"']*(react|babel|tailwind)`)
)

// pageReadMax is how much of a page pageWarnings reads.
const pageReadMax = 256 << 10

// timerReach is how far pollsCfRun reads a timer's arguments, or a function's head, when
// its brackets do not close.
const timerReach = 400

// page is what pageWarnings knows of a page: its text, whether it loads the bridge's script,
// whether it is self-contained, which loads nothing from /cf/, whether it does either as a page of
// an earlier contract, and whether it is an app page, one that uses Code Foundry (cf.*), its components or its
// theme's variables, rather than a mockup of another product with its own styles.
type page struct {
	text               string
	hasBridge, earlier bool
	// unsupported are the addresses of the script for contracts that this Code Foundry does not have.
	unsupported       []string
	self, earlierSelf bool
	app               bool
}

func pageOf(text string) page {
	p := page{text: text, app: appPage(text)}
	l := bridge.Loads(text)
	p.hasBridge, p.earlier, p.unsupported = l.Loaded, l.Old, l.Unsupported
	p.self, p.earlierSelf = pagestore.SelfContained(text)
	return p
}

// pageCheck is one thing a page may miss or get wrong: warn, when it says so.
type pageCheck struct {
	warning string
	warn    func(p page) bool
}

// pageListCheck is a check that says what it found: its warning is a format with one %s,
// filled with the names, when there are any. They print after pageChecks'.
type pageListCheck struct {
	warning string
	names   func(p page) []string
}

// pageListChecks are added by the files that define them (commands_view_inline_classes.go).
var pageListChecks []pageListCheck

// pageChecks are pageWarnings' checks, in the order the warnings print. Plain text
// tests: a page that names them only in a comment passes, or warns, which is fine for a
// hint.
var pageChecks = []pageCheck{
	{WarnNoThemeCSS, func(p page) bool { return p.app && !p.self && !pagelib.Names(p.text, theme.FrameCSSPath) }},
	// The bridge posts cf:resize itself; a page that uses cf.* without it gets
	// WarnNoBridge instead, which fixes both (hand-written resize code is what the
	// bridge replaced).
	{WarnNoResize, func(p page) bool {
		return !p.hasBridge && !p.self && !strings.Contains(p.text, "cf:resize") && !bridgeCall.MatchString(p.text)
	}},
	{WarnNoBridge, func(p page) bool { return !p.hasBridge && !p.self && bridgeCall.MatchString(p.text) }},
	{WarnSelfContainedCalls, func(p page) bool { return p.self && scriptCall.MatchString(p.text) }},
	{WarnEarlierBridge, func(p page) bool { return p.earlier }},
	{WarnEarlierArtifact, func(p page) bool { return p.earlierSelf }},
	{WarnNoJSXLoader, func(p page) bool {
		// A page with an import map of its own may import the libraries from plain modules.
		return !p.self && !pagelib.Names(p.text, pagelib.JSXPath) &&
			(jsxScript.MatchString(p.text) || libImport.MatchString(p.text) && !strings.Contains(p.text, `type="importmap"`))
	}},
	{WarnNoUICSS, func(p page) bool {
		return uiImport.MatchString(p.text) && !p.self && !pagelib.Names(p.text, pagelib.UICSSPath)
	}},
	// Babel from the internet runs them there.
	{WarnSelfContainedTSX, func(p page) bool { return p.self && jsxScript.MatchString(p.text) && !cdnLib.MatchString(p.text) }},
	{WarnSelfContainedUICSS, func(p page) bool {
		return p.self && uiImport.MatchString(p.text) && !strings.Contains(p.text, "cf-sdk://v1/ui.css")
	}},
	{WarnCDN, func(p page) bool { return cdnLib.MatchString(p.text) && !p.self }},
	{WarnPolling, func(p page) bool { return pollsCfRun(p.text) }},
	{WarnConfirm, func(p page) bool { return confirmCall.MatchString(p.text) }},
	{WarnReservedArg, func(p page) bool { return reservedArg.MatchString(p.text) }},
}

// appPage reports whether a page uses Code Foundry's look or calls: cf.*, @cf/ui or its
// stylesheet, or the theme's --cf-* variables. A page that loads the bridge only so its
// card follows its height is not one by that alone.
func appPage(text string) bool {
	return bridgeCall.MatchString(text) || uiImport.MatchString(text) || pagelib.Names(text, pagelib.UICSSPath) ||
		strings.Contains(text, "var(--cf-")
}

// pollsCfRun reports whether a page re-runs cf.run on a timer: a setInterval or setTimeout
// whose own callback calls cf.run, inline or through a function the page defines (two
// calls deep). A timer that only redraws (a clock, "5m ago" labels) or refreshes a
// cf.fetch is fine, though the page calls cf.run elsewhere (docs/notes/pages-skill-trial.md).
func pollsCfRun(text string) bool {
	if !strings.Contains(text, "cf.run(") {
		return false
	}
	for _, m := range timerCall.FindAllStringIndex(text, -1) {
		open := m[1] - 1
		end := closeOf(text, open)
		if end < 0 {
			end = min(len(text), m[1]+timerReach)
		}
		args := text[open+1 : end]
		// setInterval(load, 5000): the callback is a function the page names.
		if name := timerCallbackName(args); name != "" {
			args = definitionOf(text, name)
		}
		if callsCfRun(text, args, 2) {
			return true
		}
	}
	return false
}

// timerCallbackName is the callback's name when a timer's first argument is a bare
// identifier (setInterval(load, 5000)), else "".
func timerCallbackName(args string) string {
	args = strings.TrimSpace(args)
	i := 0
	for i < len(args) && isIdentByte(args[i]) {
		i++
	}
	if i == 0 || args[0] >= '0' && args[0] <= '9' {
		return ""
	}
	if rest := strings.TrimSpace(args[i:]); rest == "" || rest[0] == ',' {
		return args[:i]
	}
	return ""
}

// callsCfRun reports whether code calls cf.run, or calls a function text defines that does,
// following such calls depth more levels.
func callsCfRun(text, code string, depth int) bool {
	if strings.Contains(code, "cf.run(") {
		return true
	}
	if depth == 0 {
		return false
	}
	for _, m := range plainCall.FindAllStringSubmatchIndex(code, -1) {
		if m[2] > 0 && code[m[2]-1] == '.' {
			continue // a method (Date.now(), list.map()): not the page's function
		}
		if def := definitionOf(text, code[m[2]:m[3]]); def != "" && callsCfRun(text, def, depth-1) {
			return true
		}
	}
	return false
}

// plainCall is a call by a bare name: load(…), refresh (…).
var plainCall = regexp.MustCompile(`\b([A-Za-z_$][\w$]*)\s*\(`)

// definitionOf returns a function's definition in text, from its name to the end of its
// body (function load() {…}), or of the statement that assigns it (const load = async () =>
// {…}; load = useCallback(() => {…}, [])), or "" when text defines nothing by that name.
func definitionOf(text, name string) string {
	q := regexp.QuoteMeta(name)
	re := regexp.MustCompile(`\bfunction\s*\*?\s*` + q + `\s*\(|(?:^|[^\w$.])` + q + `\s*=[^=>]`)
	loc := re.FindStringIndex(text)
	if loc == nil {
		return ""
	}
	if strings.HasSuffix(text[loc[0]:loc[1]], "(") {
		// function load(…) {…}: the block after the parameters.
		params := closeOf(text, loc[1]-1)
		if params < 0 {
			return ""
		}
		if open := strings.IndexByte(text[params:], '{'); open >= 0 {
			if end := closeOf(text, params+open); end >= 0 {
				return text[loc[0] : end+1]
			}
		}
		return text[loc[0]:min(len(text), params+timerReach)]
	}
	// An assignment: to its first block, or to the statement's end.
	for i := loc[1] - 1; i < len(text); {
		if j := skipJS(text, i); j != i {
			i = j
			continue
		}
		switch text[i] {
		case '(', '[':
			end := closeOf(text, i)
			if end < 0 {
				return text[loc[0]:min(len(text), i+timerReach)]
			}
			i = end + 1
			continue
		case '{':
			if end := closeOf(text, i); end >= 0 {
				return text[loc[0] : end+1]
			}
			return text[loc[0]:min(len(text), i+timerReach)]
		case ';', '<':
			return text[loc[0]:i]
		case '\n':
			if prev := strings.TrimRight(text[loc[0]:i], " \t"); !strings.HasSuffix(prev, "=>") && !strings.HasSuffix(prev, "=") {
				return text[loc[0]:i]
			}
		}
		i++
	}
	return text[loc[0]:]
}

// pageWarnings reads the page shown (through Files, as view.open.file's check does) and
// says what it misses or gets wrong (pageChecks). Nothing when the page cannot be read
// (it was shown; the GUI says what is wrong).
func (d ViewDeps) pageWarnings(ctx context.Context, base, path string) []string {
	text, ok := d.pageText(ctx, base, path)
	if !ok {
		return nil
	}
	p := pageOf(text)
	var out []string
	for _, c := range pageChecks {
		if c.warn(p) {
			out = append(out, c.warning)
		}
	}
	for _, c := range pageListChecks {
		if names := c.names(p); len(names) > 0 {
			out = append(out, fmt.Sprintf(c.warning, strings.Join(names, ", ")))
		}
	}
	return out
}

// pageText is the page at path as Files reads it, at most pageReadMax of it.
func (d ViewDeps) pageText(ctx context.Context, base, path string) (text string, ok bool) {
	if d.Files == nil {
		return "", false
	}
	res, err := d.Files.ReadFile(ctx, connect.NewRequest(&v1.ReadFileRequest{BaseDir: base, Path: path, MaxBytes: pageReadMax}))
	if err != nil || res.Msg.GetNotFound() || res.Msg.GetIsDir() {
		return "", false
	}
	return string(res.Msg.GetContents()), true
}

// refuseSelfContained is the refusal of a new self-contained page, nil for any other. What cannot
// be read or is no page is left to the verb, which says what is wrong with it.
func (d ViewDeps) refuseSelfContained(ctx context.Context, base, path string) error {
	if d.TakesSelfContained == nil {
		return nil
	}
	text, ok := d.pageText(ctx, base, path)
	if !ok {
		return nil
	}
	if self, _ := pagestore.SelfContained(text); !self {
		return nil
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(base, path)
	}
	if takes, err := d.TakesSelfContained(ctx, path); err != nil || takes {
		return nil //nolint:nilerr // The verb refuses such a path in its own words.
	}
	return InvalidArg("path", "%s starts with <!-- cf:artifact -->: %s", path, refusedArtifact)
}

// inlineCommand is view.inline.
func (d ViewDeps) inlineCommand() Command {
	return Command{
		Name:         "view.inline",
		JSON:         reflect.TypeFor[InlineResult](),
		NoPalette:    true,
		Title:        "Show Page Link",
		Description:  "Add a Page card to the thread.",
		Category:     "Thread",
		NoKeybinding: true,
		// The CLI outside a thread too, so it reaches runInline's "needs a thread" (and
		// works there with --thread) rather than "not available in this context".
		When: hasThreadOrCLI,
		Args: []ArgSpec{
			{Name: "path", Type: Path, Required: true, Positional: true,
				Description: "HTML file under home"},
			{Name: "title", Type: String, Description: "Page card title"},
			{Name: "description", Type: String, Description: "Subtitle"},
			{Name: "icon", Type: String, Description: "activity/chart/dashboard/calendar/checklist/document/table/code/page"},
			{Name: "thumbnail", Type: String, FileOrStdin: true, Description: "Base64 PNG, 96 KiB, 1024px max" + FileInput},
			{Name: "panel", Type: Bool, Description: "Also open beside the thread"},
			{Name: "again", Type: Bool, Description: "Repeat the card"},
			{Name: "thread", Type: String, Context: ContextThread, ID: ThreadID,
				Description: "Default: yours"},
		},
		Run: d.runInline,
	}
}

func (d ViewDeps) runInline(ctx context.Context, uctx Context, a Args) (Result, error) {
	id := a.String("thread")
	if id == "" {
		return Result{}, InvalidArg("thread", "needs a thread to show it in (--thread, or run it inside a thread)")
	}
	name, base := id, ""
	if d.Thread != nil {
		res, err := d.Thread.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: id}))
		if err != nil {
			return Result{}, err
		}
		id = cmp.Or(res.Msg.GetThread().GetId(), id)
		name, base = cmp.Or(res.Msg.GetThread().GetName(), id), res.Msg.GetThread().GetWorktreePath()
	}
	if err := d.refuseSelfContained(ctx, base, a.Path("path")); err != nil {
		return Result{}, err
	}
	res, err := d.Inline.ShowHtml(ctx, connect.NewRequest(&v1.ShowThreadHtmlRequest{ThreadId: id, Path: a.Path("path"), Title: a.String("title"), Icon: a.String("icon"), Description: a.String("description"), Thumbnail: a.String("thumbnail"),
		Again: a.Bool("again"), Panel: a.Bool("panel")}))
	if err != nil {
		return Result{}, err
	}
	it := res.Msg.GetItem()
	out := InlineResult{Thread: id, Item: it.GetId(), Path: cmp.Or(it.GetHtml().GetPath(), a.Path("path")), Reused: res.Msg.GetReused()}
	out.Warnings = append([]string{}, d.pageWarnings(ctx, it.GetHtml().GetBaseDir(), a.Path("path"))...)
	// What is said below of the showing is no check of the file.
	checks := len(out.Warnings)
	if e := res.Msg.GetEarlierItemId(); e != "" && !a.Bool("again") {
		out.Warnings = append(out.Warnings, fmt.Sprintf(WarnShownBefore, e))
	}
	msg := fmt.Sprintf("shown %s in thread %s", out.Path, name)
	if out.Reused {
		msg = fmt.Sprintf("updated the page already shown in thread %s (%s): its link opens the latest file and no new link was added; run view.inline only for a new file", name, out.Path)
	}
	if a.Bool("panel") {
		pr, err := d.showItem(ctx, uctx, a, id, tabFile, d.fileCheck)
		if err != nil {
			return Result{}, fmt.Errorf("shown inline, but not in a tab: %w", err)
		}
		if p, ok := pr.JSON.(PanelResult); ok {
			out.Panel = &p
			if out.Reused {
				msg = fmt.Sprintf("opened %s in tab %s beside thread %s; the thread already has a link to it", out.Path, p.Tab, name)
			} else {
				msg += fmt.Sprintf(" and in tab %s beside it", p.Tab)
			}
			if p.Windows == 0 {
				msg += "; no app window is open"
			}
		}
	}
	msg += "\n" + NextCheckLine(a.Path("path"), checks)
	return Result{JSON: out, Message: msg, Warnings: out.Warnings}, nil
}
