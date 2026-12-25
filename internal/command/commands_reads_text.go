package command

import (
	"cmp"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// readTexts are how the commands that RegisterReads makes print their reads where a person or an
// agent reads something better than the JSON: the text itself, or a line for each item. Each
// says how to go on where a read comes in parts. --json is the read's whole result.
var readTexts = map[string]func(any) string{
	"terminal.text":   func(v any) string { return terminalRowsText(v.(pageapi.TerminalRows)) },
	"file.read":       func(v any) string { return filePartText(v.(pageapi.FilePart)) },
	"diff.file":       func(v any) string { return fileVersionText(v.(pageapi.GitFileVersion)) },
	"diff.get":        func(v any) string { return differencesText(v.(pageapi.Differences)) },
	"git.log":         func(v any) string { return historyText(v.(pageapi.GitHistory)) },
	"git.branch.list": func(v any) string { return branchesText(v.(pageapi.ProjectRefs)) },
	"file.match":      func(v any) string { return fileMatchesText(v.(pageapi.FileMatches)) },
	"file.search":     func(v any) string { return textMatchesText(v.(pageapi.TextMatches)) },
	"pr.reviewers":    func(v any) string { return reviewersText(v.(pageapi.ReviewerCandidates)) },
}

func terminalRowsText(r pageapi.TerminalRows) string {
	if r.Before > 0 {
		return r.Text + fmt.Sprintf("\n(rows %d to %d of %d: --before %d for those above)", r.Start, r.End, r.Total, r.Before)
	}
	return r.Text
}

// contentsText is a file's text, or what it is when it is none.
func contentsText(c pageapi.FileContents, size int) string {
	if c.Text != nil {
		return *c.Text
	}
	return fmt.Sprintf("(%d bytes of %s, no text: --json has them in base64)", size, cmp.Or(c.MIME, "a binary file"))
}

func filePartText(p pageapi.FilePart) string {
	text := contentsText(p.FileContents, p.Size)
	if p.Next > 0 {
		text += fmt.Sprintf("\n(bytes %d to %d of %d: --after %s for what follows)", p.Offset, p.Next, p.Size, p.Mark)
	}
	return text
}

func fileVersionText(v pageapi.GitFileVersion) string {
	switch {
	case !v.Exists:
		return "(this side has no such file)"
	case v.Truncated:
		return contentsText(v.FileContents, v.Size) + fmt.Sprintf("\n(only the beginning of %d bytes)", v.Size)
	}
	return contentsText(v.FileContents, v.Size)
}

// differencesText is the files, and of a pull request after them its part of the patch.
func differencesText(d pageapi.Differences) string {
	var b strings.Builder
	for _, f := range d.Items {
		path := f.Path
		if f.OldPath != "" {
			path = f.OldPath + " → " + f.Path
		}
		fmt.Fprintf(&b, "%-10s %s", f.Status, path)
		if !f.Binary {
			fmt.Fprintf(&b, "  +%d -%d", f.Added, f.Deleted)
		}
		b.WriteString("\n")
	}
	switch {
	case d.Patch != nil && d.Patch.Offset > 0: // a page after the first: the patch goes on
	case len(d.Items) == 0:
		b.WriteString("nothing differs\n")
	}
	if d.Patch != nil && d.Patch.Offset < d.Patch.Size { // a page past the patch's end has files alone
		b.WriteString("\n" + contentsText(d.Patch.FileContents, d.Patch.Size) + "\n")
	}
	if d.Next != "" {
		more := "files"
		if d.Patch != nil {
			more = "files and of the patch"
		}
		b.WriteString("(--after " + d.Next + " for more " + more + ")\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

func historyText(h pageapi.GitHistory) string {
	var b strings.Builder
	for _, c := range h.Items {
		fmt.Fprintf(&b, "%s %s\n", cmp.Or(c.ShortSHA, c.SHA), c.Subject)
		if c.Body != "" {
			b.WriteString(indentLines(c.Body) + "\n")
		}
	}
	if len(h.Items) == 0 {
		b.WriteString("no commits\n")
	}
	if h.Next != "" {
		fmt.Fprintf(&b, "(%d of %d: --after %s for the next ones)\n", len(h.Items), h.Total, h.Next)
	}
	return strings.TrimRight(b.String(), "\n")
}

func branchesText(p pageapi.ProjectRefs) string {
	var b strings.Builder
	for _, r := range p.Items {
		b.WriteString(r.Name)
		if r.Name == p.DefaultBranch {
			b.WriteString(" (default)")
		}
		b.WriteString("\n")
	}
	if len(p.Items) == 0 {
		b.WriteString("no branches\n")
	}
	if p.Next != "" {
		fmt.Fprintf(&b, "(%d of %d: --after %s for the next ones)\n", len(p.Items), p.Total, p.Next)
	}
	return strings.TrimRight(b.String(), "\n")
}

func fileMatchesText(m pageapi.FileMatches) string {
	var b strings.Builder
	for _, f := range m.Items {
		path := strings.TrimSuffix(f.Checkout, "/") + "/" + f.Path
		if f.Dir {
			path += "/"
		}
		b.WriteString(path + "\n")
	}
	if len(m.Items) == 0 {
		b.WriteString("no match\n")
	}
	if m.More {
		b.WriteString("(more match: a larger --limit, or more of the name)\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

func textMatchesText(m pageapi.TextMatches) string {
	var b strings.Builder
	for _, f := range m.Items {
		path := strings.TrimSuffix(f.Checkout, "/") + "/" + f.Path
		for _, l := range f.Lines.Items {
			fmt.Fprintf(&b, "%s:%d: %s\n", path, l.Line, l.Text)
		}
		if f.Lines.More {
			fmt.Fprintf(&b, "%s: more lines match\n", path)
		}
	}
	if len(m.Items) == 0 {
		b.WriteString("no match\n")
	}
	switch {
	case m.TimedOut:
		b.WriteString("(it stopped at its time: later files may match too)\n")
	case m.More:
		b.WriteString("(it stopped at the limit: later files may match too)\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

func reviewersText(r pageapi.ReviewerCandidates) string {
	var b strings.Builder
	for _, c := range r.Items {
		b.WriteString(c.Login)
		if c.Name != "" {
			b.WriteString(" (" + c.Name + ")")
		}
		if c.Requested {
			b.WriteString(": asked already")
		}
		b.WriteString("\n")
	}
	if len(r.Items) == 0 {
		b.WriteString("nobody\n")
	}
	if r.More {
		b.WriteString("(more match: --query with more of the name)\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// indentLines is text with each line begun by four spaces.
func indentLines(text string) string {
	return "    " + strings.ReplaceAll(text, "\n", "\n    ")
}
