package pack

import (
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// A package has one immutable public directory. Each WebKit view gets its
// own copy, so both its size and the number of its files are bounded.
const (
	// MaxFrontendBytes is how large the files of ui/ may be together.
	MaxFrontendBytes = 4 << 20
	// maxFrontendFiles is how many files and directories ui/ may have, itself included.
	maxFrontendFiles = 256
)

// Asset is one public file of a package: its content, and the type that it is served as.
type Asset struct {
	MIME string
	Data []byte
}

var assetTypes = map[string]string{
	".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".svg": "image/svg+xml", ".avif": "image/avif", ".woff": "font/woff", ".woff2": "font/woff2",
}

// ReadFrontend takes a bounded snapshot of ui/ without following links. Only
// these files are exposed to the page. A reload takes a new snapshot.
func ReadFrontend(dir string, m pluginsdk.Manifest) (map[string]Asset, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return readFrontend(m, root.Lstat, func(name string) (fs.File, error) { return root.Open(name) })
}

// ReadEmbeddedFrontend validates a read-only package embedded in the host.
// For packages on disk use ReadFrontend, which also confines paths to the root.
func ReadEmbeddedFrontend(root fs.FS, m pluginsdk.Manifest) (map[string]Asset, error) {
	return readFrontend(m, func(name string) (fs.FileInfo, error) { return fs.Stat(root, name) }, root.Open)
}

func readFrontend(m pluginsdk.Manifest, stat func(string) (fs.FileInfo, error), open func(string) (fs.File, error)) (map[string]Asset, error) {
	files := make(map[string]Asset)
	left := MaxFrontendBytes
	count := 0
	var read func(string) error
	read = func(name string) error {
		count++
		if count > maxFrontendFiles {
			return fmt.Errorf("ui: at most %d files and directories", maxFrontendFiles)
		}
		if name != "ui" && !hostkit.AssetPath(name) {
			return fmt.Errorf("unsupported asset path %q", name)
		}
		info, err := stat(name)
		if err != nil {
			return err
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return fmt.Errorf("%s: only regular files and directories are allowed", name)
		}
		f, err := open(name)
		if err != nil {
			return err
		}
		defer f.Close()
		if info.IsDir() {
			dir, ok := f.(fs.ReadDirFile)
			if !ok {
				return fmt.Errorf("%s: directory cannot be listed", name)
			}
			list, err := dir.ReadDir(maxFrontendFiles + 1)
			if err != nil && err != io.EOF {
				return err
			}
			for _, item := range list {
				if item.Name() == ".DS_Store" {
					continue
				}
				if err := read(name + "/" + item.Name()); err != nil {
					return err
				}
			}
			return nil
		}
		typ := assetTypes[path.Ext(name)]
		if typ == "" {
			return fmt.Errorf("%s: unsupported asset type", name)
		}
		data, err := io.ReadAll(io.LimitReader(f, int64(left)+1))
		if err != nil {
			return err
		}
		left -= len(data)
		if left < 0 {
			return fmt.Errorf("ui: package exceeds %d bytes", MaxFrontendBytes)
		}
		if (strings.HasPrefix(typ, "text/") || typ == "image/svg+xml") && !utf8.Valid(data) {
			return fmt.Errorf("%s: expected UTF-8 text", name)
		}
		files[name] = Asset{MIME: typ, Data: data}
		return nil
	}
	if err := read("ui"); err != nil {
		return nil, fmt.Errorf("frontend: %w", err)
	}
	for _, s := range m.Surfaces {
		if s.Entry != "" && len(files[s.Entry].Data) == 0 {
			return nil, fmt.Errorf("frontend: missing or empty entry %q", s.Entry)
		}
	}
	return files, nil
}
