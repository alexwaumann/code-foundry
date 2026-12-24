package artifact

import (
	"fmt"
	"html"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/fsx"
)

const (
	// MaxImages is the most images in one artifact: a card and a tab show them all.
	MaxImages = 200
	// titleRead is how much of a file is read for its title, and maxTitle the longest title that
	// it can have, in characters.
	titleRead = 64 << 10
	maxTitle  = 200
)

// KindOf is the kind of artifact that files with these names are: one page, one document, or any
// number of images.
func KindOf(paths []string) (Kind, error) {
	if len(paths) == 0 {
		return "", fmt.Errorf("%w: no file", ErrInvalidArgument)
	}
	if len(paths) > MaxImages {
		return "", fmt.Errorf("%w: %d images, at most %d: attach the ones that matter", ErrInvalidArgument, len(paths), MaxImages)
	}
	kinds := make([]Kind, len(paths))
	for i, p := range paths {
		switch ext := strings.ToLower(filepath.Ext(p)); {
		case ext == ".html" || ext == ".htm":
			kinds[i] = Page
		case ext == ".md" || ext == ".markdown":
			kinds[i] = Document
		case strings.HasPrefix(fsx.DetectMIME(p, nil), "image/"):
			kinds[i] = Images
		default:
			return "", fmt.Errorf("%w: %s is no page (.html), document (.md) or image: view.open.file shows any other file in a tab", ErrInvalidArgument, p)
		}
	}
	if len(paths) > 1 && slices.ContainsFunc(kinds, func(k Kind) bool { return k != Images }) {
		return "", fmt.Errorf("%w: several files are one artifact only if all of them are images: attach a page or a document by itself", ErrInvalidArgument)
	}
	return kinds[0], nil
}

// onDisk are the files at paths, as records name them: absolute, symlinks resolved and spelled as
// on disk, without repeats. Each is there, is a regular file, and may be read by a page.
func (s *Store) onDisk(kind Kind, paths []string) ([]string, error) {
	var out []string
	for _, p := range paths {
		if !filepath.IsAbs(p) {
			return nil, fmt.Errorf("%w: %q is not an absolute path", ErrInvalidArgument, p)
		}
		p = filepath.Clean(p)
		if s.o.CheckPage != nil && kind == Page {
			if err := s.o.CheckPage(p); err != nil {
				return nil, err
			}
		}
		real, err := filepath.EvalSymlinks(p)
		if err != nil {
			return nil, fmt.Errorf("%w: no file at %s", ErrNotFound, p)
		}
		real = fsx.OnDiskPath(real)
		if s.o.Versions != "" && fsx.Within(s.o.Versions, real) {
			return nil, fmt.Errorf("%w: %s is a version that Code Foundry keeps, which nothing changes: artifact edit --version makes it current", ErrInvalidArgument, p)
		}
		if r := s.o.Files; r != nil {
			if r.Refused(p) || r.Refused(real) {
				return nil, fmt.Errorf("%w: %s is in a protected folder (Code Foundry's own data, credentials or ~/Library)", ErrGuarded, p)
			}
			if !r.Roots.Allows(real) {
				return nil, fmt.Errorf("%w: %s is outside your home directory and the temp folders", ErrInvalidArgument, p)
			}
		}
		fi, err := os.Stat(real)
		if err != nil {
			return nil, fmt.Errorf("%w: no file at %s", ErrNotFound, p)
		}
		if !fi.Mode().IsRegular() {
			return nil, fmt.Errorf("%w: %s is not a file", ErrInvalidArgument, p)
		}
		if !slices.Contains(out, real) {
			out = append(out, real)
		}
	}
	return out, nil
}

// find is path as records name it, for a file that may be gone: "" for a relative path.
func find(path string) string {
	if !filepath.IsAbs(path) {
		return ""
	}
	path = filepath.Clean(path)
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return fsx.OnDiskPath(real)
	}
	// Its folder may still be there, behind a link.
	if dir, err := filepath.EvalSymlinks(filepath.Dir(path)); err == nil {
		return filepath.Join(fsx.OnDiskPath(dir), filepath.Base(path))
	}
	return path
}

var (
	pageTitle = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	mdTitle   = regexp.MustCompile(`(?m)^#[ \t]+(.+?)[ \t]*#*[ \t]*$`)
	mdMeta    = regexp.MustCompile(`(?s)\A---\r?\n(.*?)\r?\n---\r?\n`)
	metaTitle = regexp.MustCompile(`(?m)^title:[ \t]*(.+?)[ \t]*$`)
)

// titleOf is what the files call themselves: a page's <title>, a document's title or first
// heading, else the file's name.
func titleOf(kind Kind, files []string) string {
	if len(files) == 0 {
		return ""
	}
	name := filepath.Base(files[0])
	switch kind {
	case Images:
		if len(files) > 1 {
			return fmt.Sprintf("%d images", len(files))
		}
	case Page, Document:
		text := head(files[0])
		title := ""
		if kind == Page {
			if m := pageTitle.FindStringSubmatch(text); m != nil {
				title = html.UnescapeString(m[1])
			}
		} else {
			if m := mdMeta.FindStringSubmatch(text); m != nil {
				if t := metaTitle.FindStringSubmatch(m[1]); t != nil {
					title = strings.Trim(t[1], `"'`)
				}
				text = text[len(m[0]):]
			}
			if m := mdTitle.FindStringSubmatch(text); title == "" && m != nil {
				title = m[1]
			}
		}
		if title = oneLine(title); title != "" {
			return title
		}
	}
	return name
}

// head is the start of the file at path, "" if it cannot be read.
func head(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	b, err := io.ReadAll(io.LimitReader(f, titleRead))
	if err != nil {
		return ""
	}
	return strings.ToValidUTF8(string(b), "")
}

// oneLine is text on one line, at most maxTitle characters of it.
func oneLine(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if utf8.RuneCountInString(text) > maxTitle {
		text = string([]rune(text)[:maxTitle-1]) + "…"
	}
	return text
}
