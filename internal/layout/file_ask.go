package layout

import "maps"

// FileAskParams are the params a File tab's request to edit its file lives in (file.open
// --edit; gui/frontend/src/surfaces/fileTarget.ts ASK_PARAMS): dropping them ends it.
var FileAskParams = []string{"edit", "askId", "asker", "note", "askSaved", "focus"}

// AskSaved is the daemon's own op, which no client sends: a save of the user's answers the
// requests to edit the file. Each tab is held to the request it had when the daemon looked (its
// askId), so a request that ended or was replaced meanwhile is left as it is. A request whose
// thread is told of the save ends; one still standing records the save, so that its thread can
// be told of it later, from wherever the band shows.
type AskSaved struct {
	// Saved maps a tab's id to its request's: that request records Etag as saved (askSaved).
	Saved map[string]string
	// Etag is the file as the save left it.
	Etag string
	// Ends maps a tab's id to its request's: that request is over.
	Ends map[string]string
}

// OpName implements Op. To a window it is what it does, a change of tabs' params.
func (*AskSaved) OpName() string { return "set_tab_params" }

func (o *AskSaved) apply(t *tx) (Result, error) {
	asked := func(id, ask string, change func(params map[string]string)) {
		_, _, tb := t.st.FindTab(id)
		if tb == nil || ask == "" || tb.Params["askId"] != ask {
			return
		}
		next := tb.Clone()
		next.Params = maps.Clone(tb.Params)
		change(next.Params)
		*tb = *next
	}
	for id, ask := range o.Saved {
		asked(id, ask, func(p map[string]string) { p["askSaved"] = o.Etag })
	}
	for id, ask := range o.Ends {
		asked(id, ask, func(p map[string]string) {
			for _, name := range FileAskParams {
				delete(p, name)
			}
		})
	}
	return Result{}, nil
}
