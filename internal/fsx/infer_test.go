package fsx

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestInferFiles(t *testing.T) {
	a, b, c := gitRepo(t), gitRepo(t), gitRepo(t)
	roots := ReadRoots{Home: a, Temp: []string{b, c}}
	for _, d := range []string{b, c} {
		write(t, filepath.Join(d, "src", "shared.ts"), "ok")
	}
	write(t, filepath.Join(b, "src", "only.ts"), "ok")
	write(t, filepath.Join(c, "src", "only.ts"), "x\x00")
	write(t, filepath.Join(a, "src", "components", "index.ts"), "x")
	sources := []Source{{Dir: a, Git: true}, {Dir: b, Git: true, Include: []string{"build/"}}, {Dir: c, Git: true}}
	idx := NewFileIndex(nil)
	queries := []string{"index.ts", "components/index.ts", "only.ts", "shared.ts", "out.js", "debug.log", "Composer.tsx", "ponents/Composer.tsx", "absent.ts", "README.md"}
	rows, err := idx.InferFiles(t.Context(), roots, sources, queries, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	want := [][]string{
		{"0:src/components/index.ts", "0:src/index.ts"}, {"0:src/components/index.ts"}, {"1:src/only.ts"}, {"1:src/shared.ts", "2:src/shared.ts"}, {"1:build/out.js"}, {}, {"0:src/components/Composer.tsx"}, {}, {}, {"0:README.md"},
	}
	for i, row := range rows {
		var got []string
		for _, m := range row {
			got = append(got, fmt.Sprintf("%d:%s", m.Source, m.Path))
		}
		slices.Sort(got)
		if !slices.Equal(got, want[i]) {
			t.Errorf("%s: got %v, want %v", queries[i], got, want[i])
		}
	}
	// A stale name in the cached listing cannot become a live chip.
	if err := os.Remove(filepath.Join(b, "src", "only.ts")); err != nil {
		t.Fatal(err)
	}
	stale, err := idx.InferFiles(t.Context(), roots, sources, []string{"only.ts"}, 0, 2)
	if err != nil || len(stale[0]) != 0 {
		t.Fatalf("stale hit: %v %v", stale, err)
	}
}

func TestInferenceStopsInPrimary(t *testing.T) {
	dir := realTemp(t)
	for i := range 4 {
		d := filepath.Join(dir, fmt.Sprint(i))
		mkdir(t, d)
		write(t, filepath.Join(d, "entry.ts"), "x")
	}
	x := NewFileIndex(nil)
	orig := x.list
	x.list = func(ctx context.Context, d string, g bool, inc []string) ([]FileEntry, bool, error) {
		if d != dir {
			t.Errorf("listed unrelated checkout %s", d)
		}
		return orig(ctx, d, g, inc)
	}
	for _, tc := range []struct{ offset, limit, want int }{{0, 2, 2}, {0, 51, 4}, {3, 51, 1}, {4, 51, 0}} {
		rows, err := x.InferFiles(t.Context(), ReadRoots{Home: dir}, []Source{{Dir: dir}, {Dir: "unused"}}, []string{"entry.ts"}, tc.offset, tc.limit)
		if err != nil || len(rows[0]) != tc.want {
			t.Fatalf("%+v: %v, %v", tc, rows, err)
		}
	}
}

func BenchmarkInferFiles(b *testing.B) {
	root, err := filepath.EvalSymlinks(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	var queries []string
	for i := range 16 {
		queries = append(queries, fmt.Sprintf("hit%d.ts", i))
	}
	for _, n := range []int{1, 4, 10} {
		b.Run(fmt.Sprintf("%dx10000", n), func(b *testing.B) {
			var sources []Source
			for i := range n {
				d := filepath.Join(root, fmt.Sprint(i))
				if err := os.MkdirAll(filepath.Join(d, "src"), 0755); err != nil {
					b.Fatal(err)
				}
				sources = append(sources, Source{Dir: d})
			}
			last := sources[n-1].Dir
			for _, q := range queries {
				if err := os.WriteFile(filepath.Join(last, "src", q), []byte("x"), 0600); err != nil {
					b.Fatal(err)
				}
			}
			idx := NewFileIndex(nil)
			idx.list = func(_ context.Context, d string, _ bool, _ []string) ([]FileEntry, bool, error) {
				entries := make([]FileEntry, 10000)
				for i := range entries {
					entries[i].Path = fmt.Sprintf("packages/components/widget%d.ts", i)
				}
				if d == last {
					for i, q := range queries {
						entries[i].Path = "src/" + q
					}
				}
				return entries, false, nil
			}
			check := func() {
				rows, err := idx.InferFiles(b.Context(), ReadRoots{Home: root}, sources, queries, 0, 2)
				if err != nil {
					b.Fatal(err)
				}
				for _, row := range rows {
					if len(row) != 1 {
						b.Fatal(row)
					}
				}
			}
			check()
			for b.Loop() {
				check()
			}
		})
	}
}
