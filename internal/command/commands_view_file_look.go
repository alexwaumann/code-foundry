package command

import (
	"context"
	"path/filepath"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// file.open --look: how a File tab shows an HTML file. Rendered is the page that it makes, which
// the app runs itself whatever view the user chose for files; source is its text, in that view
// (gui/frontend/src/components/files/FileView.tsx). The app has a look of its own for nothing
// else: how a view shows Markdown, say, is the view's business. An open tab of the file changes
// its look and nothing else, where it is (internal/layout reopenFile).

// fileLookArg is file.open's --look.
var fileLookArg = ArgSpec{Name: "look", Type: Enum, Enum: pageapi.FileLook("").Values(),
	Description: "How the tab shows an HTML file: rendered, the page that it makes; source, its text in the viewer chosen for files. " +
		"An open tab of the file changes that alone, where it is, and rendered ends its being open to edit, " +
		"but not a thread's request to edit it. Only for an .html or .htm file, and not with --edit"}

// htmlFile reports whether path is an HTML page, which the app can show as one (the html kind of
// gui/frontend/src/components/files/previews/registry.ts).
func htmlFile(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".html", ".htm":
		return true
	}
	return false
}

// lookCheck is file.open --look's check: fileCheck's, for an HTML file, and the look in the
// tab's params.
func (d ViewDeps) lookCheck(ctx context.Context, t *v1.Thread, a Args) (map[string]string, error) {
	if a.Bool("edit") {
		return nil, InvalidArg("look", "not with --edit, which opens the file to edit")
	}
	if a.Given("note") {
		return nil, InvalidArg("note", "only with --edit: it tells the user what to put in the file")
	}
	params, err := d.fileCheck(ctx, t, a)
	if err != nil {
		return nil, err
	}
	if !htmlFile(params["path"]) {
		return nil, InvalidArg("look", "%s is not an .html or .htm file: the app shows only an HTML page as it is itself, "+
			"and how any other file looks, Markdown too, is the business of the viewer chosen for files", tildePath(params["path"]))
	}
	params["look"] = a.String("look")
	return params, nil
}

// lookShown follows file.open --look's message: what the tab shows now.
func lookShown(look string) string {
	if look == "source" {
		return "; it shows the file's source, in the viewer chosen for files"
	}
	return "; it shows the page that the file makes"
}
