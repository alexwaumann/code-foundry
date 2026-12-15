package layout

// fileKept are the params that say what a File tab is in the middle of, each after the one
// that it belongs to: a thread's request that the user edit the file, the page that the tab
// is, and the thread whose checkout it waits for (gui/frontend/src/surfaces/fileTarget.ts).
var fileKept = [][]string{
	{"asker", "askId", "note", "askSaved", "edit"},
	{"page", "title"},
	{"heldFor"},
}

// reopenFile gives req what the open File tab same is in the middle of. The file can be opened
// again another way, as at a line, while a thread waits for the user's edit in it, and only
// another request takes the place of that one. (The window's own openings do the same:
// stores/filePanel.ts openFileInPanel.)
func reopenFile(same, req *Tab) {
	if same.Kind != "file" || req.Params == nil {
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
