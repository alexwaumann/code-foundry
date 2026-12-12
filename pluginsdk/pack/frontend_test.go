package pack_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pack"
)

func TestFrontendAssets(t *testing.T) {
	for _, tc := range []string{"valid", "missing", "link", "oversize", "unknown", "invalid UTF8", "directory link"} {
		t.Run(tc, func(t *testing.T) {
			dir := t.TempDir()
			write := func(name, data string) {
				t.Helper()
				path := filepath.Join(dir, name)
				if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(data), 0644); err != nil {
					t.Fatal(err)
				}
			}
			write("plugin.json", `{"name":"demo","protocol":1,"version":"1.0.0","surfaces":[{"id":"main","title":"Demo","entry":"ui/index.html"}]}`)
			write("private.txt", "not in the document")
			if tc != "missing" {
				write("ui/index.html", "<main>Hello</main>")
			}
			write("ui/dist/app.js", "export {}")
			write("ui/logo.png", "\xff")
			switch tc {
			case "link", "directory link":
				target := "../private.txt"
				if tc == "directory link" {
					target = "../"
				}
				if err := os.Symlink(target, filepath.Join(dir, "ui/link.js")); err != nil {
					t.Fatal(err)
				}
			case "oversize":
				write("ui/app.css", strings.Repeat("a", pack.MaxFrontendBytes))
			case "unknown":
				write("ui/test.go", "package main")
			case "invalid UTF8":
				write("ui/test.js", "\xff")
			}
			m, err := pack.Check(dir)
			if tc != "valid" {
				if err == nil {
					t.Fatal("accepted invalid package")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			files, err := pack.ReadFrontend(dir, m)
			if err != nil || len(files) != 3 || files["ui/logo.png"].MIME != "image/png" || string(files["ui/dist/app.js"].Data) != "export {}" {
				t.Fatalf("snapshot: %v, %v", files, err)
			}
			if _, err := pack.Tarball(dir, t.TempDir(), "darwin/arm64"); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestHybridPackage(t *testing.T) {
	dir := t.TempDir()
	write := func(name, content string) {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0755); err != nil {
			t.Fatal(err)
		}
	}
	write("plugin.json", `{"name":"demo","protocol":1,"version":"1.0.0","exec":["bin/demo"],"surfaces":[
		{"id":"overview","title":"Overview","scope":"global"},
		{"id":"detail","title":"Detail","scope":"thread","entry":"ui/index.html"}]}`)
	write("ui/index.html", "<main>Details</main>")
	if _, err := pack.Check(dir); err == nil || !strings.Contains(err.Error(), "bin/demo") {
		t.Fatalf("missing executable: %v", err)
	}
	write("bin/demo", "#!/bin/sh")
	write("ui/index.html", "")
	if _, err := pack.Check(dir); err == nil || !strings.Contains(err.Error(), "ui/index.html") {
		t.Fatalf("empty entry: %v", err)
	}
	write("ui/index.html", "<main>Details</main>")
	if _, err := pack.Tarball(dir, t.TempDir(), "darwin/arm64"); err != nil {
		t.Fatal(err)
	}
}
