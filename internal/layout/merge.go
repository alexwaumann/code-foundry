package layout

import "maps"

// SeqParam is the param with another number for each time a tab was opened at a place in what
// it shows: a file's line, a diff's file. The same place asked for again is then news.
const SeqParam = "seq"

// keepSeq gives req the number of the last opening that the open diff tab same has, unless req is
// another one. A page that draws the tab follows the number, so it never goes back, also when the
// tab is opened again at no file.
func keepSeq(same, req *Tab) {
	if same.Kind != "diff" && same.Kind != "prdiff" || req.Params == nil {
		return
	}
	if seq := same.Params[SeqParam]; seq != "" && req.Params[SeqParam] == "" {
		req.Params[SeqParam] = seq
	}
}

// diffBack are a Diff tab's params while it shows one commit, each with the param of the
// comparison before it that it keeps, and puts back when the tab leaves the commit
// (gui/frontend/src/surfaces/diffTarget.ts).
var diffBack = map[string]string{"commit": "", "backBase": "base", "backHead": "head", "backPath": "path", "backOldPath": "oldPath"}

// mergeTab gives req, which has the params that were asked for and "" for those to take away,
// the others and the title of the open tab same, if there is one.
func mergeTab(same, req *Tab) {
	params := map[string]string{}
	if same != nil {
		params, req.Title = maps.Clone(same.Params), same.Title
	}
	if same != nil && same.Kind == "diff" && params["commit"] != "" && asksOfDiff(req) {
		// Another file or side is asked for, of the comparison that the commit was picked in.
		for from, to := range diffBack {
			v := params[from]
			delete(params, from)
			switch {
			case to == "":
			case v == "":
				delete(params, to)
			default:
				params[to] = v
			}
		}
	}
	for name, v := range req.Params {
		if v == "" {
			delete(params, name)
		} else {
			params[name] = v
		}
	}
	req.Params = params
}

func asksOfDiff(req *Tab) bool {
	for _, name := range []string{"base", "head", "path"} {
		if _, ok := req.Params[name]; ok {
			return true
		}
	}
	return false
}
