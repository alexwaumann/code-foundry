package pageop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.GitFile, gitFile{d}) })
}

// contentsBytes is what a file's contents may take in a result, of the 2 MiB a page may be
// given. Escapes can make a file of 1 MiB six times as long.
const contentsBytes = plugin.MaxReadBytes - 8<<10

// gitFile is one side of one file.
type gitFile struct{ Deps }

func (gitFile) Normalize(a *pageapi.GitFileArgs) error {
	if err := checkTarget(a.CheckoutTarget); err != nil {
		return err
	}
	if a.Path == "" {
		return errors.New("expected a file's path in the checkout")
	}
	_, err := source(a.Source)
	return err
}

func (p gitFile) Read(ctx context.Context, a pageapi.GitFileArgs) (pageapi.GitFileVersion, error) {
	if _, err := p.findCheckout(a.CheckoutTarget); err != nil {
		return pageapi.GitFileVersion{}, err
	}
	src, err := source(a.Source)
	if err != nil {
		return pageapi.GitFileVersion{}, err
	}
	// Also for a side that is not on disk: what is committed at the path of a private file is
	// a version of it.
	path := filepath.Join(a.Worktree, a.Path)
	if err := p.Files.Check(path); err != nil {
		return pageapi.GitFileVersion{}, fileError(err)
	}
	v, err := p.Git.ReadSource(ctx, project.SourceFileRequest{ProjectID: a.Project, Path: a.Worktree, Source: src, File: a.Path,
		Check: func(f *os.File) error { return p.Files.CheckOpen(f, path) }})
	if errors.Is(err, fsx.ErrRefused) {
		return pageapi.GitFileVersion{}, fileError(err)
	}
	if err != nil {
		return pageapi.GitFileVersion{}, compareError(ctx, err, "reading this file")
	}
	out := pageapi.GitFileVersion{
		Exists: v.Present, Etag: sideRevision(v.Revision), Size: int(v.Size),
		Binary: v.Binary, Submodule: v.Submodule, Truncated: v.Truncated,
	}
	if a.Etag != "" && a.Etag != out.Etag {
		return pageapi.GitFileVersion{}, pageapi.Errorf(pageapi.Changed, "%s has changed since the comparison", a.Path)
	}
	if !v.Present {
		return out, nil
	}
	if !v.Submodule {
		out.MIME = fsx.DetectMIME(a.Path, v.Contents[:min(len(v.Contents), fsx.BinarySniff)])
	}
	text := v.Contents
	if v.Truncated {
		text = wholeRunes(text)
	}
	if v.Binary || !utf8.Valid(text) {
		out.Contents = v.Contents
		if out.Contents == nil {
			out.Contents = []byte{}
		}
		return out, nil
	}
	fitting := fit(text)
	out.Truncated = out.Truncated || len(fitting) < len(text)
	s := string(fitting)
	out.Text = &s
	return out, nil
}

// wholeRunes is b without the part of a character its cut may have left at the end.
func wholeRunes(b []byte) []byte {
	for i := len(b) - 1; i >= 0 && i >= len(b)-utf8.UTFMax; i-- {
		if utf8.RuneStart(b[i]) {
			if !utf8.FullRune(b[i:]) {
				return b[:i]
			}
			break
		}
	}
	return b
}

// fit is the most of a text that leaves the result under the limit.
func fit(text []byte) []byte { return fitIn(text, contentsBytes) }

// fitIn is the most of a text that takes up to limit bytes in a result.
func fitIn(text []byte, limit int) []byte {
	for {
		n := jsonLen(text)
		if n <= limit {
			return text
		}
		// Short of the mark if the escapes are at the end, so it ends soon.
		text = wholeRunes(text[:len(text)*9/10*limit/n])
	}
}

func jsonLen(text []byte) int {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false) // as the plugin store writes a result
	_ = enc.Encode(string(text))
	return b.Len()
}
