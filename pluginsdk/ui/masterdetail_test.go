package ui

import (
	"strconv"
	"strings"
	"testing"
)

// Every validation branch of masterDetail and tabs
// (docs/notes/plugins-layout-4-master-detail.md).
func TestValidateMasterDetailAndTabs(t *testing.T) {
	text := func(k string) Node { return NewText(k, Plain("x")) }
	rows := func(keys ...string) List {
		l := List{}
		for _, k := range keys {
			l.Rows = append(l.Rows, NewRow(k, "Run "+k))
		}
		return l
	}
	md := func(m MasterDetail) Node { return Node{Key: "md", MasterDetail: &m} }
	tabs := func(n int) []Tab {
		out := make([]Tab, n)
		for i := range out {
			out[i] = NewTab("t"+strconv.Itoa(i), "Tab "+strconv.Itoa(i))
		}
		return out
	}
	tn := func(active string, items []Tab, children ...Node) Node {
		return NewTabsNode("tabs", &Tabs{Items: items, Active: active}, children...)
	}
	tests := []struct {
		name string
		node Node
		want string // "" = valid
	}{
		// masterDetail
		{"nothing selected", NewMasterDetail("md", rows("a", "b"), ""), ""},
		{"a row selected with detail", NewMasterDetail("md", rows("a", "b"), "b", text("d1"), NewPane("dp", HeightPx(240), NewLog("dl", "x"))), ""},
		{"no rows", NewMasterDetail("md", List{EmptyText: "No runs"}, ""), ""},
		{"list width at the bounds", md(MasterDetail{List: rows("a"), ListWidth: MinListWidth}), ""},
		{"list width at the top", md(MasterDetail{List: rows("a"), ListWidth: MaxListWidth}), ""},
		{"list width too small", md(MasterDetail{List: rows("a"), ListWidth: 199}), "nodes[0].masterDetail.listWidth: 199 px is outside 200..400 (0 is 280)"},
		{"list width too big", md(MasterDetail{List: rows("a"), ListWidth: 401}), "nodes[0].masterDetail.listWidth: 401 px is outside 200..400"},
		{"negative list width", md(MasterDetail{List: rows("a"), ListWidth: -1}), "listWidth: -1 px is outside"},
		{"selected is not a row", NewMasterDetail("md", rows("a", "b"), "c"), `nodes[0].masterDetail.selected: "c" is not a row of the list`},
		{"selected without rows", NewMasterDetail("md", List{}, "a"), `selected: "a" is not a row of the list`},
		{"duplicate row key", NewMasterDetail("md", rows("a", "a"), "a"), `nodes[0].masterDetail.list.rows[1].key: "a" is already used by nodes[0].masterDetail.list.rows[0]`},
		{"row key used by the node", NewMasterDetail("md", rows("md"), ""), `nodes[0].masterDetail.list.rows[0].key: "md" is already used by nodes[0]`},
		{"row key used in the detail", NewMasterDetail("md", rows("a"), "a", text("a")), `nodes[0].masterDetail.detail[0].key: "a" is already used by nodes[0].masterDetail.list.rows[0]`},
		{"bad row key", NewMasterDetail("md", rows("a b"), ""), `nodes[0].masterDetail.list.rows[0].key: "a b" must match`},
		{"row without a title", md(MasterDetail{List: List{Rows: []Row{{Key: "a"}}}}), "nodes[0].masterDetail.list.rows[0].title: required"},
		{"row with its own action", md(MasterDetail{List: List{Rows: []Row{{Key: "a", Title: "A", Action: EventAction("open", "a")}}}, Selected: "a"}), ""},
		{"bad row action", md(MasterDetail{List: List{Rows: []Row{{Key: "a", Title: "A", Action: &Action{}}}}}), "nodes[0].masterDetail.list.rows[0].action: an action is exactly one of"},
		{"unknown glyph style", md(MasterDetail{List: List{GlyphStyle: "star", Rows: rows("a").Rows}}), `nodes[0].masterDetail.list.glyphStyle: unknown style "star"`},
		{"empty detail", md(MasterDetail{List: rows("a"), EmptyDetail: &Empty{Glyph: IconGlyph("list", ToneMuted), Title: "No run", Body: Plain("Choose one"),
			Actions: []Button{EventButton("e1", "New", "new"), EventButton("e2", "Import", "import")}}}), ""},
		{"empty detail title too long", md(MasterDetail{List: rows("a"), EmptyDetail: &Empty{Title: strings.Repeat("x", MaxLabel+1)}}), "nodes[0].masterDetail.emptyDetail.title: 201 characters, at most 200"},
		{"empty detail with three buttons", md(MasterDetail{List: rows("a"), EmptyDetail: &Empty{Actions: []Button{EventButton("e1", "A", "a"), EventButton("e2", "B", "b"), EventButton("e3", "C", "c")}}}),
			"nodes[0].masterDetail.emptyDetail.actions: 3 buttons, at most 2"},
		{"empty detail button key taken", md(MasterDetail{List: rows("a"), EmptyDetail: &Empty{Actions: []Button{EventButton("a", "A", "a")}}}), `emptyDetail.actions[0].key: "a" is already used`},
		{"empty detail bad glyph", md(MasterDetail{List: rows("a"), EmptyDetail: &Empty{Glyph: &Glyph{}}}), "nodes[0].masterDetail.emptyDetail.glyph: a glyph needs a status or an icon"},
		{"empty detail body too long", md(MasterDetail{List: rows("a"), EmptyDetail: &Empty{Body: Plain(strings.Repeat("x", MaxTextContent+1))}}), "nodes[0].masterDetail.emptyDetail.body.text: 4097 characters"},
		{"reset token", md(MasterDetail{List: rows("a"), ResetToken: "3"}), ""},
		{"reset token too long", md(MasterDetail{List: rows("a"), ResetToken: strings.Repeat("x", MaxLabel+1)}), "nodes[0].masterDetail.resetToken: 201 characters, at most 200"},
		{"bad node in the detail", NewMasterDetail("md", rows("a"), "a", Node{Key: "x"}), "nodes[0].masterDetail.detail[0]: a node has exactly one kind"},
		{"live nodes in the detail", NewMasterDetail("md", rows("a"), "a", NewThread("th", "s-1"), NewTerminal("te", "t-1")), ""},
		// tabs
		{"two tabs", tn("t0", tabs(2), text("c")), ""},
		{"most tabs", tn("t7", tabs(MaxTabs)), ""},
		{"one tab", tn("t0", tabs(1)), "nodes[0].tabs.items: 1 tabs, want 2 to 8"},
		{"no tabs", tn("", nil), "nodes[0].tabs.items: 0 tabs, want 2 to 8"},
		{"nine tabs", tn("t0", tabs(MaxTabs+1)), "nodes[0].tabs.items: 9 tabs, want 2 to 8"},
		{"active is not a tab", tn("t9", tabs(2)), `nodes[0].tabs.active: "t9" is not one of the tabs`},
		{"no active", tn("", tabs(2)), `nodes[0].tabs.active: "" is not one of the tabs`},
		{"tab without a label", tn("a", []Tab{{Key: "a"}, NewTab("b", "B")}), "nodes[0].tabs.items[0].label: required"},
		{"tab label too long", tn("a", []Tab{NewTab("a", strings.Repeat("x", MaxTabTitle+1)), NewTab("b", "B")}), "nodes[0].tabs.items[0].label: 41 characters, at most 40"},
		{"tab badge", tn("a", []Tab{{Key: "a", Label: "A", Badge: NewPill("3", ToneAttention)}, NewTab("b", "B")}), ""},
		{"bad tab badge", tn("a", []Tab{{Key: "a", Label: "A", Badge: &Pill{}}, NewTab("b", "B")}), "nodes[0].tabs.items[0].badge.label: required"},
		{"duplicate tab key", tn("a", []Tab{NewTab("a", "A"), NewTab("a", "B")}), `nodes[0].tabs.items[1].key: "a" is already used by nodes[0].tabs.items[0]`},
		{"tab key used by the node", tn("tabs", []Tab{NewTab("tabs", "A"), NewTab("b", "B")}), `nodes[0].tabs.items[0].key: "tabs" is already used by nodes[0]`},
		{"bad tab key", tn("a b", []Tab{NewTab("a b", "A"), NewTab("b", "B")}), `nodes[0].tabs.items[0].key: "a b" must match`},
		{"bad child", tn("t0", tabs(2), Node{Key: "x"}), "nodes[0].tabs.children[0]: a node has exactly one kind"},
		{"tabs in the detail", NewMasterDetail("md", rows("a"), "a", tn("t0", tabs(2), NewPane("p", HeightPx(200), NewLog("lg", "x")))), ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := (View{Nodes: []Node{tt.node}}).Validate()
			switch {
			case tt.want == "" && err != nil:
				t.Fatalf("Validate: %v", err)
			case tt.want != "" && (err == nil || !strings.Contains(err.Error(), tt.want)):
				t.Fatalf("Validate = %v, want %q", err, tt.want)
			}
		})
	}
	// A view-level tab and a node's tab share the namespace.
	v := View{Tabs: NewTabs("a", NewTab("a", "A")), Nodes: []Node{tn("t0", []Tab{NewTab("t0", "T"), NewTab("a", "A")})}}
	if err := v.Validate(); err == nil || !strings.Contains(err.Error(), `nodes[0].tabs.items[1].key: "a" is already used by tabs.items[0]`) {
		t.Errorf("a node tab keyed like a view tab: %v", err)
	}
	// A tab node's invalid UTF-8 is named by its JSON path (the embedded Tabs is flat).
	bad := tn("t0", []Tab{NewTab("t0", "T\xff"), NewTab("t1", "U")})
	if err := (View{Nodes: []Node{bad}}).Validate(); err == nil || !strings.Contains(err.Error(), "nodes[0].tabs.items[0].label: not valid UTF-8") {
		t.Errorf("invalid UTF-8 in a node tab: %v", err)
	}
}
