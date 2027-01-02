package project

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// BranchGone is what a delete took of one branch in one place, as its undo records it
// (internal/store/undo): the branch here or origin's, and the commit it was at, at which the undo
// makes it again (RestoreBranch).
type BranchGone struct {
	Project string `json:"project"`
	Branch  string `json:"branch"`
	// Origin is origin's copy of the branch; false is the branch here.
	Origin bool   `json:"origin,omitempty"`
	Tip    string `json:"tip"`
}

// Part is b as its undo records it: named by the branch, "origin/" before it for origin's.
func (b BranchGone) Part() undo.Part {
	data, _ := json.Marshal(b) // strings and a bool: it cannot fail
	id := b.Branch
	if b.Origin {
		id = "origin/" + b.Branch
	}
	return undo.Part{ID: id, Data: data}
}

// ParseBranchGone is the BranchGone that p records.
func ParseBranchGone(p undo.Part) (BranchGone, error) {
	var b BranchGone
	if err := json.Unmarshal(p.Data, &b); err != nil || b.Project == "" || b.Branch == "" || b.Tip == "" {
		return BranchGone{}, fmt.Errorf("an undo part of a branch that this version cannot read: %s", p.Data)
	}
	return b, nil
}

// BranchStands is how the branch of b stands now, beside the delete that took it: gone, as the
// delete left it; back at the commit it was at; or made again since at another. Origin is asked
// (ls-remote). Where it cannot be asked, the branch counts as gone: the way back's push is
// leased on its absence, so it makes nothing over a branch that is there.
func (g *Git) BranchStands(ctx context.Context, b BranchGone) (undo.Where, string) {
	st := g.project(b.Project)
	if st == nil {
		return undo.Gone, "the project was removed since"
	}
	m := st.meta.Load()
	if err := requireFolder(m); err != nil {
		return undo.Gone, "the project's folder is gone"
	}
	tip := ""
	if b.Origin {
		ctx, cancel := context.WithTimeout(ctx, fetchTimeout)
		defer cancel()
		out, err := g.runner.Run(ctx, m.Path, "ls-remote", "--heads", "origin", "refs/heads/"+b.Branch)
		if err != nil {
			return undo.AsLeft, ""
		}
		if f := strings.Fields(string(out)); len(f) > 0 {
			tip = f[0]
		}
	} else {
		tip = g.revParse(ctx, m.Path, "refs/heads/"+b.Branch)
	}
	switch tip {
	case "":
		return undo.AsLeft, ""
	case b.Tip:
		return undo.AsBefore, ""
	}
	// After the part's name, which says where: "origin/cf/x: made again since, at 1a2b3c4d5e6f".
	return undo.Moved, "made again since, at " + shortSHA(tip)
}
