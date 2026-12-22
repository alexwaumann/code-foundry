package pageop_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/desktop/desktoptest"
	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What opens in the user's other apps, and what does not: a page names no program but an
// editor that the app found (desktop's TestOpenEditorApp).
func TestOtherApps(t *testing.T) {
	p, _ := openPages(t)
	apps := p.d.Desktop.(*desktoptest.Fake)
	type args = map[string]any
	file, repo, notes := p.at("repo/src/a.go"), p.at("repo"), p.at("notes")
	for _, tc := range []struct {
		op   string
		args args
		// want is the call of the launcher, empty for one that is refused with code and text.
		want string
		code pageapi.ErrorCode
		text string
	}{
		{"editor.open", args{"path": file}, "OpenEditor " + repo + " " + file + ":0", "", ""},
		{"editor.open", args{"path": "src/a.go", "base": repo, "line": 7}, "OpenEditor " + repo + " " + file + ":7", "", ""},
		{"editor.open", args{"path": "~/notes/b.md"}, "OpenEditor " + notes + " " + notes + "/b.md:0", "", ""},
		{"editor.open", args{"path": notes, "line": 7}, "OpenEditor " + notes, "", ""},
		{"editor.open", args{"path": notes + "/none"}, "", pageapi.NotFound, "there is nothing at"},
		{"editor.open", args{"path": "~/.ssh/id"}, "", pageapi.Invalid, "keys and Code Foundry's own data may not be read"},
		{"editor.open", args{"path": "~/.ssh/none"}, "", pageapi.Invalid, "keys and Code Foundry's own data may not be read"},
		{"editor.open", args{"path": notes + "/key"}, "", pageapi.Invalid, "keys and Code Foundry's own data may not be read"},
		{"editor.open", args{"path": "/etc/hosts"}, "", pageapi.Invalid, "outside"},
		{"editor.open", args{"path": file, "line": 0}, "", pageapi.Invalid, "line"},
		{"editor.open", args{"path": file, "app": "dev.zed.Zed"}, "OpenEditor " + repo + " " + file + ":0 app=dev.zed.Zed", "", ""},
		{"editor.open", args{"path": file, "app": 7}, "", pageapi.Invalid, "app"},
		{"file.reveal", args{"path": file}, "Reveal " + repo + " " + file, "", ""},
		{"file.reveal", args{"path": notes}, "Reveal " + notes, "", ""},
		{"file.reveal", args{"path": notes + "/none"}, "", pageapi.NotFound, "there is nothing at"},
		{"file.reveal", args{"path": "~/.ssh/id"}, "", pageapi.Invalid, "keys and Code Foundry's own data may not be read"},
		{"file.reveal", args{"path": file, "line": 7}, "", pageapi.Invalid, "line"},
		{"url.open", args{"url": "HTTPS://Example.org/a b"}, "OpenURL https://example.org/a%20b", "", ""},
		{"url.open", args{"url": "http://localhost:3000/"}, "OpenURL http://localhost:3000/", "", ""},
		{"url.open", args{"url": "https://github.com/owner/repo/pull/7"}, "OpenURL https://github.com/owner/repo/pull/7", "", ""},
		{"url.open", args{"url": "file://" + file}, "", pageapi.Invalid, "expected an http or https address"},
		{"url.open", args{"url": "javascript:alert(1)"}, "", pageapi.Invalid, "expected an http or https address"},
		{"url.open", args{"url": "https://me:secret@example.org"}, "", pageapi.Invalid, "expected an http or https address"},
		{"url.open", args{"url": file}, "", pageapi.Invalid, "expected an http or https address"},
		{"url.open", args{}, "", pageapi.Invalid, "url"},
	} {
		apps.Calls = nil
		res, code, err := p.does(tc.op, tc.args)
		var calls []string
		if tc.want != "" {
			calls = []string{tc.want}
		}
		if !slices.Equal(apps.Calls, calls) || code != tc.code || res.Data != nil || res.Question != nil {
			t.Errorf("%s %v: %v %q %+v, want %q %q", tc.op, tc.args, apps.Calls, err, res, tc.want, tc.code)
		}
		if err != nil && !strings.Contains(plugin.PageErrorText(err), tc.text) {
			t.Errorf("%s %v: %v, want %q", tc.op, tc.args, err, tc.text)
		}
	}

	// An app that does not open is an error, with the reason the app's own button gives.
	calls := map[string]args{"editor.open": {"path": file}, "file.reveal": {"path": file}, "url.open": {"url": "https://example.org"}}
	apps.Fail = "no editor found"
	for op, a := range calls {
		if _, code, err := p.does(op, a); code != pageapi.Failed || !strings.HasSuffix(plugin.PageErrorText(err), " failed: no editor found") {
			t.Errorf("%s that failed: %q %v", op, code, err)
		}
	}
	apps.Err = operation.ErrInvalidArgument
	for op, a := range calls {
		if _, code, err := p.does(op, a); code != pageapi.Invalid || err == nil {
			t.Errorf("%s refused: %q %v", op, code, err)
		}
	}
}
