package layout

import "maps"

// fileKept are the params that say what a File tab is in the middle of, each after the one
// that it belongs to: a thread's request that the user edit the file, the page that the tab
// is, and the thread whose checkout it waits for (gui/frontend/src/surfaces/fileTarget.ts).
var fileKept = [][]string{
	{"asker", "askId", "note", "askSaved", "edit"},
	{"page", "title"},
	{"heldFor"},
}

// fileAt are the params of the place in the file that a File tab goes to.
var fileAt = []string{"line", "endLine", SeqParam}

// reopenFile gives req what the open File tab same is in the middle of. The file can be opened
// again another way, as at a line, while a thread waits for the user's edit in it, and only
// another request takes the place of that one. (The window's own openings do the same:
// stores/filePanel.ts openFileInPanel.)
//
// A request with a look (file.open --look) changes that alone, and the place in the file when
// it names one: the tab stays as it is otherwise, as when the user picks the look in it.
func reopenFile(same, req *Tab) {
	if same.Kind != "file" || req.Params == nil {
		return
	}
	if look := req.Params["look"]; look != "" {
		params := maps.Clone(same.Params)
		if params == nil {
			params = map[string]string{}
		}
		if req.Params["line"] != "" {
			for _, name := range fileAt {
				params[name] = req.Params[name]
				if params[name] == "" {
					delete(params, name)
				}
			}
		}
		withLook(params, look)
		req.Params, req.Title = params, same.Title
		return
	}
	if same.Params["page"] != "" && req.Params["page"] == "" {
		req.Title = same.Title
	}
	for _, kept := range fileKept {
		if same.Params[kept[0]] == "" || req.Params[kept[0]] != "" {
			continue
		}
		for _, name := range kept {
			if v := same.Params[name]; v != "" {
				req.Params[name] = v
			}
		}
	}
}

// withLook picks look in a File tab's params, as the tab's own switch does
// (gui/frontend/src/surfaces/fileTarget.ts withLook): rendered also ends its being open to edit,
// but a thread's request to edit it stands until it is answered.
func withLook(params map[string]string, look string) {
	params["look"] = look
	if look == "rendered" && params["askId"] == "" {
		delete(params, "edit")
	}
}
