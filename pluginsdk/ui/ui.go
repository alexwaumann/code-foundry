// Package ui is the typed view model of plugin surfaces: Go structs for every v1 node
// and value type of the surface schema (header, tabs, text, markdown, pairs, list,
// chips, log, actions, progress, notice, empty, section, form with fieldsets and option
// sources, thread, terminal, the layout containers columns, pane, grid, container,
// masterDetail and tabs,
// divider, spacer and the inline group; stats cards and a bar chart; the view's pinned
// toolbar and footer; menus on rows, the header and buttons; a table; inline spans with times and
// durations), builders, and
// Validate, which checks a view against the host's rules and limits before it leaves
// the plugin. The code-foundry-plugin skill's reference/primitives.md is the guide, with
// an index of every node.
//
// The view travels as JSON. Field names are lowerCamel; enums are short lowercase
// strings ("error", "running"); an Inline whose only content is plain text encodes as a
// bare string. A node is an object with a key and exactly one kind field:
//
//	{"key": "stages", "chips": {"chips": [{"key": "c1", "label": "Build", "status": "ok"}]}}
//
// The host never renders a filled button (no "primary" style; the main action is
// ButtonAttention), shows emerald only for ToneOK in pills, status glyphs, stat figures
// and bars, and sends destructive commands through its own confirm dialog.
//
// The component schema is deprecated. New views use HTML and cfView.
// Use pluginsdk.Host.UpdatePage for an optional backend. Existing UI 1
// plugins can continue to use the component schema during migration.
package ui

import (
	"encoding/json"
	"errors"
	"reflect"
	"strconv"
	"time"
)

// Tone colours text, pills, borders and notices. The zero value is neutral.
type Tone string

const (
	ToneNeutral   Tone = ""
	ToneMuted     Tone = "muted"
	ToneAttention Tone = "attention" // amber: needs the user
	ToneError     Tone = "error"     // red
	ToneOK        Tone = "ok"        // emerald: pills, status glyphs, stat figures and bars
)

// Status is a step's or a row's state; the host draws it as a dot or an icon.
type Status string

const (
	StatusNone      Status = ""
	StatusOK        Status = "ok"
	StatusFailed    Status = "failed"
	StatusAttention Status = "attention"
	StatusRunning   Status = "running" // a spinner
	StatusPending   Status = "pending" // queued, not started
	StatusSkipped   Status = "skipped"
	StatusOff       Status = "off" // aborted, disabled
)

// TimeStyle is how a Time span ticks.
type TimeStyle string

const (
	TimeRelative  TimeStyle = "relative"  // "12s ago", "in 3 days" (the default)
	TimeElapsed   TimeStyle = "elapsed"   // "4m 12s" since At, counting up
	TimeCountdown TimeStyle = "countdown" // "9:41" until At, then "expired"
)

// TextSize is a text node's size.
type TextSize string

const (
	TextBase TextSize = ""   // 13 px
	TextSm   TextSize = "sm" // 12 px, muted unless the spans say otherwise
	TextLg   TextSize = "lg" // 18 px mono: codes
)

// GlyphStyle is how a list draws row glyphs.
type GlyphStyle string

const (
	GlyphDot  GlyphStyle = "dot" // the default
	GlyphIcon GlyphStyle = "icon"
)

// Align places an actions bar (start or end) or a group's items (any of the four).
type Align string

const (
	AlignStart   Align = "start" // the default
	AlignEnd     Align = "end"
	AlignCenter  Align = "center"  // groups only
	AlignBetween Align = "between" // groups only: the free space between the items
)

// InputKind is a text input's kind.
type InputKind string

const (
	InputText      InputKind = "text" // the default
	InputSecret    InputKind = "secret"
	InputMultiline InputKind = "multiline" // Enter adds a line, cmd+Enter submits; not in a toolbar or footer
	InputNumber    InputKind = "number"    // the value still travels as a string
	// InputDate is a day picked from a calendar: the value is an ISO date ("2026-11-14",
	// time.DateOnly; "" for none), optionally between Min and Max.
	InputDate InputKind = "date"
)

// SelectStyle is how a select renders.
type SelectStyle string

const (
	SelectDropdown SelectStyle = "dropdown" // the default
	SelectList     SelectStyle = "list"     // radio (or checkbox) rows with descriptions
)

// OptionsSource makes the host fill a select's options and keep them current.
type OptionsSource string

const (
	OptionsProjects OptionsSource = "projects"
	OptionsThreads  OptionsSource = "threads"
)

// ButtonStyle is a button's look. There is no filled style.
type ButtonStyle string

const (
	ButtonMuted       ButtonStyle = "muted" // the default: borderless
	ButtonOutline     ButtonStyle = "outline"
	ButtonAttention   ButtonStyle = "attention"   // amber outline: the one thing that needs the user next
	ButtonDestructive ButtonStyle = "destructive" // red on hover; pair with a command that confirms
	ButtonLink        ButtonStyle = "link"
)

// View is everything a surface instance shows: the header, optional tabs, an optional
// toolbar, the body's nodes and an optional footer (the active tab's, when there are tabs:
// the host keeps nothing of one tab's toolbar or footer for another).
//
// Toolbar and Footer are strips pinned around the scrolling body: the toolbar under the
// header and tabs, the footer at the bottom of the surface; the body scrolls between them.
// Each holds at most MaxStripNodes nodes of StripKinds (text, chips, actions, progress, a
// form of inputs, dropdown selects (pickers too) and toggles: a search field, filters; a divider without
// a label, a vertical hairline; a spacer, space across, or with Flex the row's free width;
// a group), laid out in a row that wraps; they count toward MaxElements and share the
// view's keys.
//
// Page optionally renders the active tab's body in a dedicated web view.
// Check PageCapability for inline HTML or PackagedPageCapability for a
// manifest entry. Nodes supply the standard view and its event buttons.
type View struct {
	Page    *Page   `json:"page,omitempty"`
	Header  *Header `json:"header,omitempty"`
	Tabs    *Tabs   `json:"tabs,omitempty"`
	Toolbar []Node  `json:"toolbar,omitempty"`
	Nodes   []Node  `json:"nodes"`
	Footer  []Node  `json:"footer,omitempty"`
}

// NodeLists returns the view's node lists: the toolbar, the body's nodes and the footer,
// in that order. They share v's arrays, so a walk can change nodes in place; with
// Node.Children it reaches every node of the view.
func (v View) NodeLists() [][]Node { return [][]Node{v.Toolbar, v.Nodes, v.Footer} }

// MaxStripNodes is how many nodes a toolbar or a footer holds.
const MaxStripNodes = 6

// Header is the surface's identity and freshness line. The title is one line; the
// sub-line (after SublineIcon, a neutral icon from Icons) wraps to two and is cut after
// that, never revealed: longer guidance belongs in a Text node.
type Header struct {
	Icon        string   `json:"icon,omitempty"`  // empty: the manifest's
	Title       string   `json:"title,omitempty"` // empty: the manifest's
	Trailing    *Inline  `json:"trailing,omitempty"`
	Pill        *Pill    `json:"pill,omitempty"`
	Subline     *Inline  `json:"subline,omitempty"`
	SublineIcon string   `json:"sublineIcon,omitempty"`
	Actions     []Button `json:"actions,omitempty"` // at most 2; icon-only when given an icon
	TabTitle    string   `json:"tabTitle,omitempty"`
	// Menu is the header's overflow: a ⋯ after its actions (see Menu).
	Menu *Menu `json:"menu,omitempty"`
}

// Tabs are navigation tabs inside the surface (styled like the PR view's). The host
// sends a "tab" act when the user switches and keeps form drafts per tab; the plugin
// answers with the view of the new Active tab.
type Tabs struct {
	Items  []Tab  `json:"items"`
	Active string `json:"active"`
}

// Tab is one tab.
type Tab struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Badge *Pill  `json:"badge,omitempty"`
}

// Glyph is a status or a lucide icon. A status glyph's tooltip is the status
// in words unless Hint says more.
type Glyph struct {
	Status Status `json:"status,omitempty"`
	Icon   string `json:"icon,omitempty"`
	Tone   Tone   `json:"tone,omitempty"` // icon only
	Hint   string `json:"hint,omitempty"` // tooltip; see Button.Hint
}

// Inline is text that may mix tones, links and ticking times. With only Text set it
// encodes as a bare JSON string.
type Inline struct {
	Text  string
	Spans []Span
}

type inlineJSON struct {
	Text  string `json:"text,omitempty"`
	Spans []Span `json:"spans,omitempty"`
}

// MarshalJSON encodes a plain Inline as a string.
func (in Inline) MarshalJSON() ([]byte, error) {
	if len(in.Spans) == 0 {
		return json.Marshal(in.Text)
	}
	return json.Marshal(inlineJSON(in))
}

// UnmarshalJSON accepts a string or {text, spans}.
func (in *Inline) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err == nil {
		*in = Inline{Text: s}
		return nil
	}
	var j inlineJSON
	if err := json.Unmarshal(b, &j); err != nil {
		return errors.New("inline: want a string or {text, spans}")
	}
	*in = Inline(j)
	return nil
}

// Span is one piece of an Inline: text, a ticking time, or a duration.
type Span struct {
	Text     string    `json:"text,omitempty"`
	Time     *Time     `json:"time,omitempty"`
	Duration *Duration `json:"duration,omitempty"`
	Tone     Tone      `json:"tone,omitempty"`
	Mono     bool      `json:"mono,omitempty"`
	Strong   bool      `json:"strong,omitempty"`
	// URL makes the span a link the host opens (http and https only).
	URL string `json:"url,omitempty"`
	// Hint is the span's tooltip (a link's, in place of its URL); see Button.Hint.
	Hint string `json:"hint,omitempty"`
}

// Time is a moment the host formats and ticks on its own clock.
type Time struct {
	At    time.Time `json:"at"`
	Style TimeStyle `json:"style,omitempty"`
}

// Duration is a fixed length the host formats like an elapsed time ("1m 40s"), so
// finished and running durations read alike.
type Duration struct {
	Ms int64 `json:"ms"`
}

// Pill is a small tinted label.
type Pill struct {
	Label string `json:"label"`
	Tone  Tone   `json:"tone,omitempty"`
	Hint  string `json:"hint,omitempty"` // tooltip; see Button.Hint
}

// Command names a command and its args.
type Command struct {
	Name string            `json:"name"`
	Args map[string]string `json:"args,omitempty"`
	// Yes answers the question the command asks first, so the click runs it at once
	// (pluginsdk.ConfirmYes says what it does not answer). Only for a button that says what
	// happens, such as "Merge now". An older host ignores it and asks.
	Yes bool `json:"yes,omitempty"`
}

// Action is what an element does: exactly one of Event (sent to the plugin as a
// surface act, with Data), Command (run with the panel's context, through the host's
// confirm dialog when it asks, unless Command.Yes answers), OpenURL or Copy (handled by the host).
type Action struct {
	Event   string   `json:"event,omitempty"`
	Command *Command `json:"command,omitempty"`
	OpenURL string   `json:"openUrl,omitempty"`
	Copy    string   `json:"copy,omitempty"`
	Data    string   `json:"data,omitempty"` // event only, at most 1 KB
}

// withYes is a copy of a whose command says yes; a itself when it has none.
func (a *Action) withYes() *Action {
	if a == nil || a.Command == nil {
		return a
	}
	out, c := *a, *a.Command
	c.Yes = true
	out.Command = &c
	return &out
}

// Button is a button inside a header, row, section, notice, empty state, actions bar or
// form. Buttons are never free nodes.
type Button struct {
	Key      string      `json:"key"`
	Label    string      `json:"label"` // required, also when IconOnly (aria-label)
	Icon     string      `json:"icon,omitempty"`
	Style    ButtonStyle `json:"style,omitempty"`
	Action   *Action     `json:"action,omitempty"`
	Disabled bool        `json:"disabled,omitempty"`
	Busy     bool        `json:"busy,omitempty"` // plugin-owned pending
	IconOnly bool        `json:"iconOnly,omitempty"`
	// Hint is a tooltip with what is not on screen (why a button is disabled), at most
	// MaxLabel characters. Never one that repeats the label; an icon-only button shows it
	// under its label.
	Hint string `json:"hint,omitempty"`
	// Menu makes the button open a menu instead of acting (a "Rebuild ▾"): set Action or
	// Menu, not both. Not on a header's, row's or form's buttons (Header.Menu, Row.Menu).
	Menu *Menu `json:"menu,omitempty"`
}

// Node is one body element: a key unique in the view and exactly one kind.
type Node struct {
	Key       string     `json:"key"`
	Text      *Text      `json:"text,omitempty"`
	Markdown  *Markdown  `json:"markdown,omitempty"`
	Pairs     *Pairs     `json:"pairs,omitempty"`
	List      *List      `json:"list,omitempty"`
	Chips     *Chips     `json:"chips,omitempty"`
	Log       *Log       `json:"log,omitempty"`
	Actions   *Actions   `json:"actions,omitempty"`
	Progress  *Progress  `json:"progress,omitempty"`
	Notice    *Notice    `json:"notice,omitempty"`
	Empty     *Empty     `json:"empty,omitempty"`
	Section   *Section   `json:"section,omitempty"`
	Form      *Form      `json:"form,omitempty"`
	Thread    *Thread    `json:"thread,omitempty"`
	Terminal  *Terminal  `json:"terminal,omitempty"`
	Columns   *Columns   `json:"columns,omitempty"`
	Pane      *Pane      `json:"pane,omitempty"`
	Grid      *Grid      `json:"grid,omitempty"`
	Divider   *Divider   `json:"divider,omitempty"`
	Spacer    *Spacer    `json:"spacer,omitempty"`
	Group     *Group     `json:"group,omitempty"`
	Container *Container `json:"container,omitempty"`
	// MasterDetail and Tabs are a list beside the chosen row's detail, and a node's own
	// tab strip over the active tab's nodes (docs: reference/ui-layout.md).
	MasterDetail *MasterDetail `json:"masterDetail,omitempty"`
	Tabs         *TabsNode     `json:"tabs,omitempty"`
	// Stats and Bars are a row of figure cards and a small bar chart in a card (docs:
	// reference/nodes.md; charts.go).
	Stats *Stats `json:"stats,omitempty"`
	Bars  *Bars  `json:"bars,omitempty"`
	// Table is rows under column headers that drop as the table narrows (docs:
	// reference/nodes.md; table.go).
	Table *Table `json:"table,omitempty"`
}

// Children returns the node lists a node holds (a section's children, each column's, a
// pane's, each grid item's, a group's items, a container's, a master-detail's detail, a
// tabs node's children), in order, and nil for any other node. The lists share n's
// arrays, so a walk can change nodes in place. (A master-detail's list rows and empty
// detail are not nodes: walks that look for buttons and rows look at them too.)
func (n Node) Children() [][]Node {
	switch {
	case n.Section != nil:
		return [][]Node{n.Section.Children}
	case n.Columns != nil:
		out := make([][]Node, len(n.Columns.Items))
		for i, c := range n.Columns.Items {
			out[i] = c.Children
		}
		return out
	case n.Pane != nil:
		return [][]Node{n.Pane.Children}
	case n.Grid != nil:
		out := make([][]Node, len(n.Grid.Items))
		for i, it := range n.Grid.Items {
			out[i] = it.Children
		}
		return out
	case n.Group != nil:
		return [][]Node{n.Group.Items}
	case n.Container != nil:
		return [][]Node{n.Container.Children}
	case n.MasterDetail != nil:
		return [][]Node{n.MasterDetail.Detail}
	case n.Tabs != nil:
		return [][]Node{n.Tabs.Children}
	}
	return nil
}

// Text is a sentence or a value to copy.
type Text struct {
	Content  *Inline  `json:"content"`
	Size     TextSize `json:"size,omitempty"`
	Copyable bool     `json:"copyable,omitempty"`
}

// Markdown is explanatory copy (GFM, at most 16 KB; raw HTML shows as text).
type Markdown struct {
	Source string `json:"source"`
}

// Pairs are facts about one thing.
type Pairs struct {
	Items []Pair `json:"items"`
}

// Pair is one fact.
type Pair struct {
	Key      string  `json:"key"`
	Label    string  `json:"label"`
	Value    *Inline `json:"value,omitempty"`
	Pill     *Pill   `json:"pill,omitempty"`
	Copyable bool    `json:"copyable,omitempty"`
}

// List is a list of things.
type List struct {
	Rows       []Row      `json:"rows"`
	GlyphStyle GlyphStyle `json:"glyphStyle,omitempty"`
	// Dense draws 24 px single-line rows: a row's line2 and its labelled buttons are
	// not shown (icon-only buttons and trailing are). For steps, env vars, short names.
	Dense     bool   `json:"dense,omitempty"`
	EmptyText string `json:"emptyText,omitempty"`
	// Interactive rows (list_rows.go): a checkbox per row, drag to reorder, an add input.
	Checkable   bool     `json:"checkable,omitempty"`
	Reorderable bool     `json:"reorderable,omitempty"`
	Add         *ListAdd `json:"add,omitempty"`
}

// Row is one list row.
type Row struct {
	Key       string   `json:"key"`
	Glyph     *Glyph   `json:"glyph,omitempty"`
	Title     string   `json:"title"`
	TitleMeta *Inline  `json:"titleMeta,omitempty"`
	Pill      *Pill    `json:"pill,omitempty"`
	Line2     *Inline  `json:"line2,omitempty"`
	Trailing  *Inline  `json:"trailing,omitempty"`
	Actions   []Button `json:"actions,omitempty"` // at most 3
	Action    *Action  `json:"action,omitempty"`  // the whole row
	Selected  bool     `json:"selected,omitempty"`
	// Menu is the row's ⋯ (shown on hover and focus) and right-click menu; a narrow row
	// folds its Actions into it (see Menu).
	Menu *Menu `json:"menu,omitempty"`
	// Interactive rows (list_rows.go): the checkbox's state, a title renamed in place.
	Checked  bool `json:"checked,omitempty"`
	Editable bool `json:"editable,omitempty"`
}

// Chips is a strip of stages or steps.
type Chips struct {
	Chips []Chip `json:"chips"`
}

// Chip is one stage.
type Chip struct {
	Key      string  `json:"key"`
	Label    string  `json:"label"`
	Status   Status  `json:"status,omitempty"`
	Meta     *Inline `json:"meta,omitempty"`
	Selected bool    `json:"selected,omitempty"`
	Action   *Action `json:"action,omitempty"`
	Hint     string  `json:"hint,omitempty"` // tooltip; see Button.Hint
}

// Log is a monospace tail. Text (or Lines, each with its own tone) is replaced by a
// render.
type Log struct {
	Text      string    `json:"text,omitempty"`
	Lines     []LogLine `json:"lines,omitempty"`
	NoFollow  bool      `json:"noFollow,omitempty"`
	Rows      int       `json:"rows,omitempty"` // 4..40, 0 = 16
	Wrap      bool      `json:"wrap,omitempty"`
	Truncated bool      `json:"truncated,omitempty"`
	Title     string    `json:"title,omitempty"`
	// ANSI has the host read the text's SGR escapes (colours, bold, dim, italic, underline,
	// reset) in the theme's terminal colours; every other escape sequence is dropped. Off,
	// the text shows as it is. An older host (no view.log.ansi) shows escapes raw: strip
	// them there with StripANSI.
	ANSI bool `json:"ansi,omitempty"`
}

// LogLine is a log line with a tone (warnings amber, errors red). With Log.ANSI the text's
// own colours win over the tone where they are set.
type LogLine struct {
	Text string `json:"text"`
	Tone Tone   `json:"tone,omitempty"`
}

// Actions is a bar of buttons.
type Actions struct {
	Buttons []Button `json:"buttons"` // at most 6
	Align   Align    `json:"align,omitempty"`
}

// Progress is one operation's progress; a nil Value is indeterminate.
type Progress struct {
	Value *float64 `json:"value,omitempty"` // 0..1
	Label string   `json:"label,omitempty"`
	Meta  *Inline  `json:"meta,omitempty"`
	Tone  Tone     `json:"tone,omitempty"` // ToneError when it failed
}

// Notice is a state the user should know about.
type Notice struct {
	Tone    Tone     `json:"tone,omitempty"` // neutral, attention or error
	Title   string   `json:"title,omitempty"`
	Body    *Inline  `json:"body,omitempty"`
	Detail  string   `json:"detail,omitempty"` // mono, at most 2 KB
	Icon    string   `json:"icon,omitempty"`
	Actions []Button `json:"actions,omitempty"` // at most 3
}

// Empty is the whole body when there is nothing yet.
type Empty struct {
	Glyph   *Glyph   `json:"glyph,omitempty"`
	Title   string   `json:"title,omitempty"`
	Body    *Inline  `json:"body,omitempty"`
	Actions []Button `json:"actions,omitempty"` // at most 2
}

// Section groups nodes under a title, optionally as a card or collapsible.
type Section struct {
	Title       string   `json:"title,omitempty"`
	Meta        *Inline  `json:"meta,omitempty"`
	Pill        *Pill    `json:"pill,omitempty"`
	Actions     []Button `json:"actions,omitempty"` // at most 2
	Collapsible bool     `json:"collapsible,omitempty"`
	Collapsed   bool     `json:"collapsed,omitempty"` // initial; the user's toggle wins
	Card        bool     `json:"card,omitempty"`
	Tone        Tone     `json:"tone,omitempty"` // card border: attention or error
	// Stale marks last-known data (the backend is unreachable): the host dims it.
	Stale    bool   `json:"stale,omitempty"`
	Children []Node `json:"children"`
}

// Form is the one way values travel to the plugin.
type Form struct {
	Fields     []Field  `json:"fields"`
	Submit     *Button  `json:"submit,omitempty"` // event, or command when no secret field
	Secondary  []Button `json:"secondary,omitempty"`
	Error      string   `json:"error,omitempty"`
	Busy       bool     `json:"busy,omitempty"`       // disables the form (no spinner: Submit.Busy) for work past the act
	ResetToken string   `json:"resetToken,omitempty"` // a change drops every draft
}

// Field is a form field: exactly one of Input, Select, Toggle or Fieldset.
type Field struct {
	Key         string    `json:"key"`
	Name        string    `json:"name,omitempty"` // payload key and command arg name
	Label       string    `json:"label,omitempty"`
	Description *Inline   `json:"description,omitempty"`
	Error       string    `json:"error,omitempty"`
	Required    bool      `json:"required,omitempty"`
	Disabled    bool      `json:"disabled,omitempty"`
	Change      *Action   `json:"change,omitempty"` // event only; on a committed edit (blur, pick), not per keystroke
	Input       *Input    `json:"input,omitempty"`
	Select      *Select   `json:"select,omitempty"`
	Toggle      *Toggle   `json:"toggle,omitempty"`
	Fieldset    *Fieldset `json:"fieldset,omitempty"`
}

// Input is a text input: one line, secret, multi-line, a number or a date.
type Input struct {
	Kind           InputKind `json:"kind,omitempty"`
	Value          string    `json:"value,omitempty"` // never for a secret
	Placeholder    string    `json:"placeholder,omitempty"`
	MaxLength      int       `json:"maxLength,omitempty"`
	Pattern        string    `json:"pattern,omitempty"`
	PatternMessage string    `json:"patternMessage,omitempty"`
	Mono           bool      `json:"mono,omitempty"`
	// HasValue (secret): a value is stored; the host shows "Saved · type to replace".
	HasValue bool `json:"hasValue,omitempty"`
	// Store (secret): on submit the host writes the value into the plugin's secret
	// namespace under this key and the submit carries {key, stored: true} instead.
	Store string `json:"store,omitempty"`
	// Rows (multiline) is the height in text rows (MinInputRows..MaxInputRows, 0 =
	// DefaultInputRows).
	Rows int `json:"rows,omitempty"`
	// Live sends the field's change event as the user types, once they pause, for a filter
	// that follows the text. It needs a change event. The host sends one at a time, the
	// latest text last. A date sends its change event on each pick either way; Live adds
	// the one-at-a-time order.
	Live bool `json:"live,omitempty"`
	// Min and Max (date) bound the days the calendar offers, as ISO dates; either may be
	// "" (no bound).
	Min string `json:"min,omitempty"`
	Max string `json:"max,omitempty"`
}

// A multi-line input's rows.
const (
	DefaultInputRows = 4
	MinInputRows     = 2
	MaxInputRows     = 12
)

// Select picks one or more options.
type Select struct {
	Options       []Option      `json:"options,omitempty"` // at most 200
	Value         []string      `json:"value,omitempty"`   // one unless Multiple
	Multiple      bool          `json:"multiple,omitempty"`
	Style         SelectStyle   `json:"style,omitempty"` // with Multiple: a checkbox menu or checkbox rows
	Placeholder   string        `json:"placeholder,omitempty"`
	OptionsSource OptionsSource `json:"optionsSource,omitempty"` // host-filled options
	// Search makes a dropdown a picker the plugin searches (picker.go): Options are what
	// it lists before the user types, Search.Results the plugin's answer to a query.
	Search *Search `json:"search,omitempty"`
}

// Option is one select option.
type Option struct {
	Key         string  `json:"key"`
	Value       string  `json:"value"`
	Label       string  `json:"label"`
	Description *Inline `json:"description,omitempty"` // list style only
	Disabled    bool    `json:"disabled,omitempty"`
	// A searched select's (Select.Search) options also take a Group (the heading they are
	// listed under), a Detail (muted text at the row's end), and an Avatar (initials on a
	// colour the host picks from the value) or an Icon (a lucide name).
	Group  string `json:"group,omitempty"`
	Detail string `json:"detail,omitempty"`
	Avatar string `json:"avatar,omitempty"`
	Icon   string `json:"icon,omitempty"`
}

// Toggle is a switch.
type Toggle struct {
	Value bool `json:"value"`
}

// Fieldset groups inputs under one label, hint and error (a checkbox group, a pair of
// related inputs). Fieldsets do not nest.
type Fieldset struct {
	Label  string  `json:"label,omitempty"`
	Hint   *Inline `json:"hint,omitempty"`
	Error  string  `json:"error,omitempty"`
	Fields []Field `json:"fields"`
}

// Thread renders a plugin-owned Claude thread (Host.CreateThread)
// with the host's rendered thread view and its composer. A thread that is gone (removed,
// or not the plugin's) shows a muted empty state; an archived one still renders. Each
// Thread or Terminal node is a live stream the GUI attaches while it is on screen. A view
// draws each thread or terminal once: a later node naming the same id shows "Shown above".
type Thread struct {
	ThreadID string `json:"threadId"`
	// ReadOnly leaves the composer out: the plugin alone sends (Host.SendThread).
	ReadOnly bool `json:"readOnly,omitempty"`
	// Placeholder is the composer's empty text ("Ask the assistant…").
	Placeholder string `json:"placeholder,omitempty"`
	// Height: HeightAuto (the zero value: about 420 px), HeightFill (the rest of its box's
	// height, at least 240 px: see Pane) or HeightPx(n).
	Height Height `json:"height,omitzero"`
}

// Terminal renders a plugin-owned terminal (Host.CreateTerminal)
// with the host's terminal view and an "Open in a tab" button, which shows it as a
// terminal tab (the node steps aside while that tab shows it). A terminal that is gone shows a
// muted empty state.
type Terminal struct {
	TerminalID string `json:"terminalId"`
	// Rows is the height in text rows (4..60, 0 = 16) when Height is HeightAuto.
	Rows  int    `json:"rows,omitempty"`
	Title string `json:"title,omitempty"`
	// Height: HeightAuto (the zero value: Rows), HeightFill or HeightPx(n).
	Height Height `json:"height,omitzero"`
	// Actions are up to 2 more buttons beside "Open in a tab" (Restart, Stop).
	Actions []Button `json:"actions,omitempty"`
}

// ColumnsCollapse is how a Columns node degrades when its container is narrower than
// the columns need (a pane beside a thread usually is).
type ColumnsCollapse string

const (
	// CollapseStack (the default) shows the columns one under another, in order.
	CollapseStack ColumnsCollapse = "stack"
	// CollapseFirst shows only the first column and drops the others: for page-only
	// detail beside a first column that is the panel's summary.
	CollapseFirst ColumnsCollapse = "first"
)

// Columns lays out 2 to 4 columns side by side, ColumnGap px apart, when its container
// is at least as wide as they need: ColumnMinWidth px a column (a fixed column wider than
// that, its Width), plus the gaps (2 columns: 492 px). Narrower (always in the side
// panel, about 360 px) it degrades by Collapse. Side by side, every column is as tall as
// the tallest, and a weighted column never gets less than ColumnMinWidth.
type Columns struct {
	Items    []Column        `json:"items"`
	Collapse ColumnsCollapse `json:"collapse,omitempty"`
}

// Column is one column: a key (in the view's namespace; it counts as an element) and its
// nodes. Weight (1..MaxColumnWeight, 0 = 1) shares the width left after the fixed
// columns; Width fixes it in px (MinColumnWidth..MaxColumnWidth). Set one, not both.
type Column struct {
	Key      string `json:"key"`
	Weight   int    `json:"weight,omitempty"`
	Width    int    `json:"width,omitempty"`
	Children []Node `json:"children"`
}

// Columns' numbers, which the GUI uses too.
const (
	MinColumns      = 2
	MaxColumns      = 4
	MaxColumnWeight = 6
	MinColumnWidth  = 160 // a fixed column's Width
	MaxColumnWidth  = 640
	// ColumnMinWidth is the width every column needs for the columns to sit side by
	// side; a weighted one never gets less.
	ColumnMinWidth = 240
	// ColumnGap is the space between columns, side by side (the design system's pane gap).
	ColumnGap = 12
)

// Pane is a box of nodes with its own height and scroll: Height HeightAuto (the zero
// value: as tall as its nodes), HeightPx(n) or HeightFill (the rest of its own box, see
// HeightFill). A pane with a px or fill height is the box its fill nodes fill: a Thread
// with HeightFill in Pane{Height: HeightPx(600)} takes the pane's height below the
// thread's top. Its nodes scroll inside it when they are taller, unless NoScroll (then
// they are cut: for a pane whose one node scrolls itself, a thread or a terminal).
// MinHeight (0, or MinHeightPx..MaxHeightPx) is an auto pane's least height and a fill
// pane's floor (instead of 240 px); a px pane's MinHeight is at most its height. The pane
// draws no border or background of its own.
type Pane struct {
	Height    Height `json:"height,omitzero"`
	MinHeight int    `json:"minHeight,omitempty"`
	NoScroll  bool   `json:"noScroll,omitempty"`
	Children  []Node `json:"children"`
}

// Grid lays its items out in as many equal columns as fit its own width:
// max(1, floor((width + GridGap) / (MinWidth + GridGap))), at most MaxGridColumns, GridGap
// px apart both ways. MinWidth (MinGridMinWidth..MaxGridMinWidth, 0 = GridMinWidth) is
// the least width of a column. In one column (a pane beside a thread, with the default
// MinWidth) the items stack in order like the list around the grid. 1 to MaxGridItems
// items; the columns do not shrink to fewer items, so two items in a wide grid keep a
// card's width and leave the rest of the row empty.
type Grid struct {
	MinWidth int        `json:"minWidth,omitempty"`
	Items    []GridItem `json:"items"`
}

// GridItem is one cell: a key (in the view's namespace; it counts as an element), its
// nodes, and Span (1..MaxGridSpan, 0 = 1) columns, at most the grid's column count. An
// item's only node stretches to the row's height, so cards in a row line up.
type GridItem struct {
	Key      string `json:"key"`
	Span     int    `json:"span,omitempty"`
	Children []Node `json:"children"`
}

// Grids' numbers, which the GUI uses too.
const (
	GridMinWidth    = 240 // a column's least width when MinWidth is 0
	MinGridMinWidth = 160
	MaxGridMinWidth = 480
	MaxGridColumns  = 6
	MaxGridSpan     = 2
	MaxGridItems    = 24
	GridGap         = ColumnGap
)

// Divider is a hairline across its list, or with a Label (one line, at most MaxLabel
// characters, cut when longer than the width) a hairline either side of a centred
// small-caps label: to separate groups of nodes without a section.
type Divider struct {
	Label string `json:"label,omitempty"`
}

// Spacer is extra space between its neighbours: Size px (MinSpacer..MaxSpacer, 0 =
// SpacerSize) on top of the list's own gap. With Flex, in a box (a Pane with a px or fill
// height, or the surface's scrolling body itself, not a section, column or grid item
// inside them) it grows to take the box's free height, so the nodes after it sit at the
// box's bottom (an actions bar under a short list); anywhere else, and when the box has
// no free height, it is Size px.
type Spacer struct {
	Size int  `json:"size,omitempty"`
	Flex bool `json:"flex,omitempty"`
}

// Spacers' numbers.
const (
	SpacerSize = 12
	MinSpacer  = 4
	MaxSpacer  = 64
)

// Group puts 1 to MaxGroupItems leaf nodes on one line, GroupGap px apart and centred
// vertically: text, chips, actions and progress, not containers or blocks.
// Items wrap onto more lines when they do not fit, unless NoWrap (then they shrink and
// wrap inside themselves). Align places them: AlignStart (the default), AlignCenter,
// AlignEnd or AlignBetween. A progress item grows to take the free width (at least
// 160 px). A group is not a container: its items sit at its own depth; they count as
// nodes (elements) do.
type Group struct {
	Items  []Node `json:"items"`
	Align  Align  `json:"align,omitempty"`
	NoWrap bool   `json:"noWrap,omitempty"`
}

// Groups' numbers.
const (
	MaxGroupItems = 8
	GroupGap      = 8
)

// ContainerWidth is how wide a Container lets its nodes be.
type ContainerWidth string

const (
	// ContainerFull (the default) is the width of the container's own box.
	ContainerFull ContainerWidth = "full"
	// ContainerWide is at most ContainerWideWidth px, centred: a page's main content.
	ContainerWide ContainerWidth = "wide"
	// ContainerNarrow is at most ContainerNarrowWidth px, centred: reading width, forms.
	ContainerNarrow ContainerWidth = "narrow"
)

// A Container's widest, by Width (px), which the GUI uses too.
const (
	ContainerNarrowWidth = 680
	ContainerWideWidth   = 1080
)

// Container caps its nodes' width and centres them: Width ContainerNarrow (at most 680
// px), ContainerWide (1080 px) or ContainerFull (the default: no cap). A pane beside a thread is
// narrower than either cap, so there every width is full; in a wide pane a narrow container
// keeps text and forms at reading width. It draws nothing of its own, lays its nodes out
// like the list around it, and counts as a container toward MaxDepth.
type Container struct {
	Width    ContainerWidth `json:"width,omitempty"`
	Children []Node         `json:"children"`
}

// MasterDetail is a list beside the detail of its chosen row: where its own width is at
// least ListWidth + MasterDetailGap + MasterDetailMinDetail px (the default 612 px), the
// list on the left at ListWidth (MinListWidth..MaxListWidth, 0 = MasterDetailListWidth)
// and Detail filling the rest, MasterDetailGap px apart, each scrolling on its own; the
// node is as tall as the taller side, never taller than the rest of its box (a pane with
// a px or fill height, else the surface's body) below its top, at least 240 px. Narrower
// (a pane beside a thread usually is) it shows the list alone; choosing a row shows the detail
// alone under a back button with the row's title, until the user goes back, Selected
// changes to a key that is not a row, or ResetToken changes.
//
// Choosing a row sends the row's own Action when it has one, else an act of kind
// pluginsdk.ActSelect ("select") with Key the row's key and Node the master-detail's key;
// the plugin answers with a view whose Selected is that row and whose Detail is its
// detail (like a tab act). The host shows the row selected while the act is pending and
// goes back to Selected when it fails. EmptyDetail is the detail side while Selected is
// "" (wide only). Selected is "" or a row's key; Detail is empty while Selected is "",
// and the list's rows set no Selected of their own (Validate refuses both: neither is
// shown). Form drafts in the detail are kept per selected row.
type MasterDetail struct {
	List        List   `json:"list"`
	Selected    string `json:"selected,omitempty"`
	Detail      []Node `json:"detail"`
	ListWidth   int    `json:"listWidth,omitempty"`
	EmptyDetail *Empty `json:"emptyDetail,omitempty"`
	// ResetToken: a change shows the list again in the narrow layout (as a form's
	// resetToken drops its drafts).
	ResetToken string `json:"resetToken,omitempty"`
}

// A MasterDetail's numbers (px), which the GUI uses too.
const (
	MasterDetailListWidth = 280
	MinListWidth          = 200
	MaxListWidth          = 400
	// MasterDetailMinDetail is the least width of the detail side by side with the list.
	MasterDetailMinDetail = 320
	MasterDetailGap       = ColumnGap
)

// TabsNode is a node's own tab strip (a section's, a pane's, a column's, a detail's) over
// the active tab's nodes: Tabs (MinNodeTabs..MaxTabs items; Active one of them; tab keys
// share the view's namespace) and Children, the active tab's content. It is styled like
// the view's tabs, one step smaller, and scrolls with its list. Switching sends an act of
// kind pluginsdk.ActTab ("tab") with Key and Value the tab's key and Node the tabs node's
// key (the view's own tabs send Node ""); the plugin answers with a view whose Active is
// that tab and whose Children are its nodes. Form drafts are kept per node tab, as per
// view tab. In JSON: {"key": "k", "tabs": {"items": [...], "active": "a", "children": [...]}}.
type TabsNode struct {
	Tabs
	Children []Node `json:"children"`
}

// MinNodeTabs is how few tabs a tabs node has (a view's tabs may have one).
const MinNodeTabs = 2

// Height is a thread, terminal or pane node's height: HeightAuto (the zero value),
// HeightFill or HeightPx(n). It travels as "auto", "fill" or a number of pixels.
type Height struct {
	mode string // "", "auto", "fill", "px"
	px   int
}

// Heights.
var (
	// HeightAuto is the host's default height for the node.
	HeightAuto = Height{mode: "auto"}
	// HeightFill takes the rest of its box's height below the node (at least 240 px): the
	// nearest enclosing Pane with a HeightPx or HeightFill height, else the surface's
	// scrolling body (the surface's, in its pane).
	HeightFill = Height{mode: "fill"}
)

// HeightPx is a fixed height in CSS pixels (MinHeightPx..MaxHeightPx).
func HeightPx(n int) Height { return Height{mode: "px", px: n} }

// Pixel bounds of HeightPx.
const (
	MinHeightPx = 120
	MaxHeightPx = 1600
)

// IsZero reports whether h is unset (the host's default, like HeightAuto).
func (h Height) IsZero() bool { return h.mode == "" }

// Fill reports whether h is HeightFill.
func (h Height) Fill() bool { return h.mode == "fill" }

// Px is a HeightPx height's pixels, 0 for any other.
func (h Height) Px() int {
	if h.mode == "px" {
		return h.px
	}
	return 0
}

// String is "auto", "fill" or the pixels.
func (h Height) String() string {
	switch h.mode {
	case "fill":
		return "fill"
	case "px":
		return strconv.Itoa(h.px)
	default:
		return "auto"
	}
}

// MarshalJSON encodes "auto", "fill" or a number.
func (h Height) MarshalJSON() ([]byte, error) {
	if h.mode == "px" {
		return []byte(strconv.Itoa(h.px)), nil
	}
	return json.Marshal(h.String())
}

// UnmarshalJSON accepts "auto", "fill" or a whole number of pixels. Anything else is a
// *json.UnmarshalTypeError, so encoding/json names the field it is in
// ("Go struct field Pane.nodes.pane.height").
func (h *Height) UnmarshalJSON(b []byte) error {
	bad := func() error {
		v := string(b)
		if len(v) > 40 {
			v = v[:40] + "…"
		}
		return &json.UnmarshalTypeError{Value: v + ` (want "auto", "fill" or a whole number of pixels)`, Type: reflect.TypeFor[Height]()}
	}
	var s string
	if err := json.Unmarshal(b, &s); err == nil {
		switch s {
		case "auto", "":
			*h = HeightAuto
		case "fill":
			*h = HeightFill
		default:
			return bad()
		}
		return nil
	}
	var n float64
	if err := json.Unmarshal(b, &n); err != nil || n != float64(int(n)) {
		return bad()
	}
	*h = HeightPx(int(n))
	return nil
}
