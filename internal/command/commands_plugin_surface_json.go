package command

import (
	"encoding/json"
	"reflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
)

// PluginSurface is plugin.check's and plugin.act's --json: an open view of a plugin, and
// what its page is given or what an operation on the page gave. A script that inspects a page
// reads one shape, whichever of the two verbs and their flags it went through.
type PluginSurface struct {
	Instance   string             `json:"instance" doc:"The open surface. plugin act and the app's tab name it by this."`
	Phase      SurfacePhase       `json:"phase"`
	Notice     string             `json:"notice,omitempty" doc:"The phase in words, as the app's notice has it: why the plugin is down or what it refused."`
	PageErrors []SurfacePageError `json:"pageErrors" doc:"What the page did not catch in the app's window, oldest first."`
	Version    uint64             `json:"version" doc:"Of the view: it grows with every view the plugin sends. 0 until the first."`
	Page       json.RawMessage    `json:"page,omitempty" doc:"What a packaged page is given: its key, title, summary, model, actions and requests. Left out before the first view, with --quiet and for a page operation."`
	Model      *SurfacePageModel  `json:"model,omitempty" doc:"With --model: what the page can see and call."`
	Acted      string             `json:"acted,omitempty" doc:"plugin.act: the name of the action that ran."`
	Read       string             `json:"read,omitempty" doc:"The read that --read ran."`
	Invoke     string             `json:"invoke,omitempty" doc:"The command that --invoke ran."`
	Request    string             `json:"request,omitempty" doc:"The request that --request sent."`
	Data       json.RawMessage    `json:"data,omitempty" doc:"What --read, --invoke or --request gave, as the page gets it."`
	Asked      bool               `json:"asked,omitempty" doc:"--invoke's command asked the user, and nothing ran yet."`
	Message    string             `json:"message,omitempty" doc:"What --invoke's command said."`
	ExitCode   int                `json:"exitCode,omitempty" doc:"--invoke's command's exit code."`
}

// SurfacePhase is how far an open surface is.
type SurfacePhase string

func (SurfacePhase) Values() []string {
	return []string{"opening", "live", "not-responding", "plugin-down", "failed"}
}

// SurfacePageError is an error that a plugin's page did not catch.
type SurfacePageError struct {
	Message string `json:"message" doc:"One line, with the file and line where they are known."`
	Failed  bool   `json:"failed" doc:"It ended the page, and the app shows the plugin's details in its place."`
	Count   int32  `json:"count" doc:"How often it happened since the page loaded."`
}

// SurfacePageKind is what a page is made of.
type SurfacePageKind string

func (SurfacePageKind) Values() []string { return []string{"packaged", "frontend"} }

// SurfacePageModel is what a page can see and call: plugin check --model.
type SurfacePageModel struct {
	Kind     SurfacePageKind    `json:"kind" doc:"packaged: a page that the plugin's program draws. frontend: one without a program, which reads the app itself."`
	Key      string             `json:"key,omitempty"`
	Entry    string             `json:"entry,omitempty" doc:"The page's HTML file in the package."`
	Title    string             `json:"title,omitempty"`
	Summary  string             `json:"summary,omitempty"`
	Model    json.RawMessage    `json:"model" doc:"What the page is given: a packaged page's model, or a frontend page's context."`
	Actions  []SurfaceAction    `json:"actions" doc:"A packaged page's actions, for plugin act."`
	Requests []SurfaceRequest   `json:"requests" doc:"A packaged page's requests, for plugin act --request."`
	Reads    []SurfaceOperation `json:"reads" doc:"A frontend page's reads, for plugin check --read."`
	Commands []SurfaceOperation `json:"commands" doc:"A frontend page's commands, for plugin act --invoke."`
}

// SurfaceAction is one of a packaged page's actions.
type SurfaceAction struct {
	Name  string `json:"name"`
	Label string `json:"label"`
}

// SurfaceRequest is one of a packaged page's requests.
type SurfaceRequest struct {
	Name string `json:"name"`
}

// SurfaceOperation is a read or command that a frontend page may call.
type SurfaceOperation struct {
	Name string   `json:"name"`
	Args []string `json:"args" doc:"The names of its arguments."`
}

// PluginTab is the --json of a plugin's command that shows a surface: the tab it opened or found.
// plugin.open gives what a page's plugin.open does (pageapi.NavigationResult), and says the ids.
type PluginTab struct {
	Thread   string `json:"threadId,omitempty" doc:"The thread the tab is linked to."`
	Space    string `json:"spaceId"`
	Pane     string `json:"paneId,omitempty" doc:"Left out when the tab waits beside a thread that no window shows."`
	Tab      string `json:"tabId"`
	Existing bool   `json:"existing,omitempty" doc:"The tab was open already."`
	Focused  bool   `json:"focused,omitempty" doc:"It took the user's focus."`
	// Revision is the layout's with the tab where it is, for the app's window alone (Result.LayoutTab).
	Revision uint64 `json:"-"`
}

// pluginSurfaceJSON is plugin.check's and plugin.act's --json.
var pluginSurfaceJSON = reflect.TypeFor[PluginSurface]()

// SurfaceOf is res as plugin.check prints it. page says whether the view's page goes in.
func SurfaceOf(res *GetSurfaceResult, page bool) PluginSurface {
	out := SurfaceStateOf(res.State)
	if v := res.View; v != nil {
		out.Version = v.GetVersion()
		if page && v.GetPageJson() != "" && json.Valid([]byte(v.GetPageJson())) {
			out.Page = json.RawMessage(v.GetPageJson())
		}
	}
	return out
}

// SurfaceStateOf is the part of PluginSurface that s says.
func SurfaceStateOf(s *v1.SurfaceState) PluginSurface {
	out := PluginSurface{
		Instance: s.GetInstance(), Phase: SurfacePhase(publicvalue.Of(s.GetPhase())), Notice: s.GetMessage(),
		PageErrors: []SurfacePageError{},
	}
	for _, e := range s.GetPageErrors() {
		out.PageErrors = append(out.PageErrors, SurfacePageError{Message: e.GetMessage(), Failed: e.GetFailed(), Count: e.GetCount()})
	}
	return out
}
