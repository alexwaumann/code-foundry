package pageapi

// The app's window: its spaces, their panes and tabs, and what has the focus. The actions that
// change it are declared on their commands (actions_gen.go).
var (
	// LayoutGet is layout.get.
	LayoutGet = watch[LayoutGetArgs, Layout]("layout.get", AnyPage, "The spaces, their panes as a tree of splits with the tabs in them, and what is focused: what the app's window shows, as the daemon lays it out. With thread, only that thread's tab and its linked ones, and where they are. A watch is woken by a change of the layout, not by the window's size alone.")
)

// LayoutGetArgs narrow layout.get.
type LayoutGetArgs struct {
	Space  string `json:"space,omitempty" doc:"Only this space: its id, a unique end of it, or its name."`
	Thread string `json:"thread,omitempty" doc:"Only this thread's tab and its linked tabs, by the thread's id."`
}

// Layout is layout.get's result: the spaces at a revision and the pane area the daemon lays them
// out in.
type Layout struct {
	Revision       int            `json:"revision" doc:"Goes up with each change. An action's result names the one that has its change."`
	Width          float64        `json:"width" doc:"Of the pane area, in the window's points."`
	Height         float64        `json:"height"`
	CurrentSpaceID string         `json:"currentSpaceId" doc:"The space that the window shows."`
	DefaultSpaceID string         `json:"defaultSpaceId" doc:"The space that threads with no space of their own live in."`
	Spaces         []LayoutSpace  `json:"spaces"`
	Threads        []LayoutThread `json:"threads" doc:"The threads that the layout knows, and the space each lives in."`
}

// LayoutSpace is a space: its panes as a tree of splits.
type LayoutSpace struct {
	ID            string        `json:"id"`
	Name          string        `json:"name"`
	Root          *LayoutNode   `json:"root,omitempty" doc:"Its panes, as a tree of splits. Left out when it has none."`
	FocusedPaneID string        `json:"focusedPaneId,omitempty" doc:"The pane with the focus."`
	Drafts        []LayoutDraft `json:"drafts" doc:"Its composer drafts, newest first, whether a tab shows one or not. Their text is not in the layout."`
}

// LayoutDraft is a composer draft that a space lists.
type LayoutDraft struct {
	ID    string `json:"id"`
	Label string `json:"label,omitempty" doc:"What the user named it."`
}

// LayoutNodeKind tells a pane from a split.
type LayoutNodeKind string

// Values are the kinds of a node.
func (LayoutNodeKind) Values() []string { return []string{"pane", "split"} }

// SplitDirection is how a split lays its children out.
type SplitDirection string

// Values are the directions: a row is left to right, a column top to bottom.
func (SplitDirection) Values() []string { return []string{"row", "column"} }

// LayoutNode is a pane, with its tabs, or a split, with its children.
type LayoutNode struct {
	ID        string         `json:"id"`
	Kind      LayoutNodeKind `json:"kind"`
	Direction SplitDirection `json:"direction,omitempty" doc:"A split's."`
	Sizes     []float64      `json:"sizes" doc:"A split's: the share of each child, adding up to 1."`
	Children  []LayoutNode   `json:"children" doc:"A split's."`
	Tabs      []LayoutTab    `json:"tabs" doc:"A pane's, in the order of its strip."`
	Collapsed bool           `json:"collapsed,omitempty" doc:"A pane that is folded to its strip."`
}

// LayoutThread is where the layout keeps a thread.
type LayoutThread struct {
	ID        string `json:"id"`
	SpaceID   string `json:"spaceId"`
	QuickOpen bool   `json:"quickOpen,omitempty" doc:"Its quick terminal is open."`
	Snoozed   bool   `json:"snoozed,omitempty"`
}

// LayoutTab is a tab.
type LayoutTab struct {
	ID         string `json:"id"`
	SpaceID    string `json:"spaceId"`
	PaneID     string `json:"paneId"`
	Kind       string `json:"kind" doc:"What it shows, such as thread, terminal, file, diff or plugin."`
	ThreadID   string `json:"threadId,omitempty" doc:"The thread it shows, or that it is linked to."`
	TerminalID string `json:"terminalId,omitempty" doc:"A terminal tab's terminal."`
	DraftID    string `json:"draftId,omitempty" doc:"A composer tab's draft. Left out for the space's empty composer."`
	Title      string `json:"title,omitempty" doc:"What it shows, as its strip has it."`
	Name       string `json:"name,omitempty" doc:"The name the user gave it."`
	Active     bool   `json:"active" doc:"It is its pane's active tab."`
	Preview    bool   `json:"preview,omitempty" doc:"It is a preview, which the next one opened in its place replaces."`
}

// LayoutChange is what an action that changes the layout did.
type LayoutChange struct {
	Revision     int    `json:"revision" doc:"The layout's revision once the change is in it. layout.get has it from this one on."`
	Changed      bool   `json:"changed" doc:"Whether anything changed: false when it was so already."`
	SpaceID      string `json:"spaceId,omitempty" doc:"The space that the change was in."`
	PaneID       string `json:"paneId,omitempty" doc:"The pane that the change made, or moved or opened something into."`
	TabID        string `json:"tabId,omitempty" doc:"The tab that the change opened, moved or focused."`
	Existing     bool   `json:"existing,omitempty" doc:"The tab asked for was open already, and was used."`
	Collapsed    bool   `json:"collapsed,omitempty" doc:"The pane came back or opened folded, since there was no room to open it."`
	DraftID      string `json:"draftId,omitempty" doc:"The composer draft that the change started, opened or ended."`
	NextThreadID string `json:"nextThreadId,omitempty" doc:"The thread whose tab took the place of the thread tab that closed."`
}

// ShownInWindows is the result of an action that shows the user something over what the app's window
// shows, such as a switcher or the help, or that changes only how the window draws it: whether a
// window was there to show it.
type ShownInWindows struct {
	Windows int `json:"windows" doc:"How many of the app's windows showed it. 0: none was open, and nothing was shown."`
}

// NextThread is where thread.next went. It names that thread alone: the sidebar it chose from
// holds threads that the caller may not be shown.
type NextThread struct {
	Thread   string `json:"thread,omitempty" doc:"The thread it went to. Left out when there was none to go to."`
	Popup    bool   `json:"popup,omitempty" doc:"Its Needs you popup opened, and the focus stayed where it was."`
	Revision int    `json:"revision,omitempty" doc:"The layout's revision once the thread is open in it."`
}
