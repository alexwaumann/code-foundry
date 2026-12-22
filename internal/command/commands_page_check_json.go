package command

import (
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// PageCheck is page.check's JSON: what one render of the page saw.
type PageCheck struct {
	// Path is the page's resolved path, Width the card's width it was rendered at, and
	// ThreadID the thread it acted for (left out for none).
	Path     string `json:"path"`
	Width    int    `json:"width"`
	ThreadID string `json:"threadId,omitempty"`
	// Report is what the render saw; left out when the app sent none.
	Report *PageCheckReport `json:"report,omitempty"`
	// Shot is the card as a PNG when --shot asked for one and the app drew it. The CLI writes
	// it to that file and leaves it out of what it prints.
	Shot *PageShot `json:"shot,omitempty"`
}

// PageCheckReport is what one render of a page saw (the GUI's src/lib/pageCheck.ts).
type PageCheckReport struct {
	// Loaded: the frame's document loaded and answered the app.
	Loaded bool `json:"loaded"`
	// Loader is how far the page library's TSX loader (/cf/v1/jsx.js) got; left out when the
	// page has none.
	Loader   PageLoader         `json:"loader,omitempty"`
	Problems []PageCheckProblem `json:"problems"`
	// Height is the card frame's height in CSS px (the page's own ask, else the card's
	// default), and PageHeight the document's own scroll height.
	Height     int `json:"height"`
	PageHeight int `json:"pageHeight"`
	// Resized: the page asked for its height.
	Resized bool `json:"resized"`
	// SettleMs is how long from the frame's start until nothing more happened; with settled
	// false, the bound it gave up at.
	SettleMs int  `json:"settleMs"`
	Settled  bool `json:"settled"`
	// Busy counts the bridge calls still waiting at the bound.
	Busy int `json:"busy"`
	// StorageWrites counts the cf.storage writes the page made (kept in the check, never saved).
	StorageWrites int `json:"storageWrites"`
	// Calls counts the bridge calls and subscriptions the page made.
	Calls int `json:"calls"`
	// Failure says why there is no render at all; ShotError why there is no PNG when one was
	// asked for.
	Failure   string `json:"failure,omitempty"`
	ShotError string `json:"shotError,omitempty"`
}

// PageLoader is how far the page library's TSX loader got: every script ran, one did not
// (failed), or it had not finished.
type PageLoader string

// Values are a PageLoader's words.
func (PageLoader) Values() []string { return []string{"ready", "failed", "running"} }

// pageLoaderOf is the report's loader word as a PageLoader.
func pageLoaderOf(s string) PageLoader {
	if s == "error" {
		return "failed"
	}
	return PageLoader(s)
}

// PageCheckProblem is one thing that went wrong in a check, repeats counted.
type PageCheckProblem struct {
	Kind PageProblemKind `json:"kind"`
	// Call is, for bridge and unsupported, the call (a verb, cf.watch("resource"), cf.fetch
	// host, alert).
	Call string `json:"call,omitempty"`
	// Code is, for bridge, the bridge error code (one of pageapi.ErrorCodes), outdated for
	// a page written for an earlier contract, or unsupported for one that loads the script of a
	// contract that this Code Foundry does not have.
	Code    string `json:"code,omitempty"`
	Message string `json:"message"`
	// Where is "page.html:42:13", or the URL that did not load.
	Where string `json:"where,omitempty"`
	Count int    `json:"count"`
}

// PageProblemKind is what went wrong: an uncaught error (script), an unhandled promise
// rejection, a compile, import or evaluation error in the loader, a file that did not load
// (resource), a bridge call the app refused or that failed, or what the frame cannot do
// (unsupported: alert, confirm, a download).
type PageProblemKind string

// Values are a PageProblemKind's words.
func (PageProblemKind) Values() []string {
	return []string{"script", "rejection", "loader", "resource", "bridge", "unsupported"}
}

// PageShot is a PNG of a page's card.
type PageShot struct {
	Contents []byte `json:"contents"`
	Mime     string `json:"mime"`
}

// pageCheckOf is res as page.check's JSON.
func pageCheckOf(res *v1.CheckPageResponse) PageCheck {
	out := PageCheck{Path: res.GetPath(), Width: int(res.GetWidth()), ThreadID: res.GetThreadId()}
	if len(res.GetPng()) > 0 {
		out.Shot = &PageShot{Contents: res.GetPng(), Mime: "image/png"}
	}
	r := res.GetReport()
	if r == nil {
		return out
	}
	rep := &PageCheckReport{
		Loaded: r.GetLoaded(), Loader: pageLoaderOf(r.GetLoader()), Problems: []PageCheckProblem{},
		Height: int(r.GetHeight()), PageHeight: int(r.GetPageHeight()), Resized: r.GetResized(),
		SettleMs: int(r.GetSettleMs()), Settled: r.GetSettled(), Busy: int(r.GetBusy()),
		StorageWrites: int(r.GetStorageWrites()), Calls: int(r.GetCalls()),
		Failure: r.GetFailure(), ShotError: r.GetShotError(),
	}
	for _, p := range r.GetProblems() {
		rep.Problems = append(rep.Problems, PageCheckProblem{
			Kind: PageProblemKind(p.GetKind()), Call: p.GetCall(), Code: p.GetCode(),
			Message: p.GetMessage(), Where: p.GetWhere(), Count: int(max(p.GetCount(), 1)),
		})
	}
	out.Report = rep
	return out
}
