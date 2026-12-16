package fsx

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

// Probe uses the viewer's guarded open and bounded type sniff. Only a missing
// path may be inferred. Never substitute another file for an unreadable target.
func (r ReadRoots) Probe(base, path string) (viewable, missing bool) {
	f, err := ReadFile(r, base, path, 1)
	if err != nil || f.IsDir || f.NotFound {
		return false, err == nil && f.NotFound
	}
	picture := strings.HasPrefix(f.MIMEType, "image/") || f.MIMEType == "application/pdf"
	return f.Media || !f.Binary || (picture && f.Size <= MaxBinaryReadBytes), false
}

// InferFiles scans the finder's cached file paths once per tier. A local
// ambiguity is a result, so only actual misses advance to other checkouts.
// Each result row corresponds to the same position in paths.
func (x *FileIndex) InferFiles(ctx context.Context, roots ReadRoots, sources []Source, paths []string, offset, limit int) ([][]Match, error) {
	out := make([][]Match, len(paths))
	if len(sources) == 0 {
		return out, nil
	}
	for _, tier := range []struct{ start, end int }{{0, 1}, {1, len(sources)}} {
		if tier.start == tier.end {
			break
		}
		todo := make(map[string][]int, len(paths))
		for i, p := range paths {
			if len(out[i]) == 0 {
				name := filepath.Base(p)
				todo[name] = append(todo[name], i)
			}
		}
		if len(todo) == 0 {
			break
		}
		pending := make([]*listing, tier.end-tier.start)
		for i := range pending {
			pending[i] = x.start(ctx, sources[tier.start+i])
		}
		skipped := 0
		for j, l := range pending {
			select {
			case <-l.done:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			if l.err != nil {
				return nil, l.err
			}
			c := l.c
			source := tier.start + j
			if c.includeCapped || len(c.filePaths) >= MaxGitFiles || (!sources[source].Git && len(c.files) >= MaxWalkEntries) {
				return nil, errors.New("incomplete file index")
			}
			hides := sources[source].Hides()
			for pos, p := range c.filePaths {
				if pos%1024 == 0 && ctx.Err() != nil {
					return nil, ctx.Err()
				}
				name := p[strings.LastIndexByte(p, '/')+1:]
				for _, i := range todo[name] {
					if len(out[i]) >= limit || (p != paths[i] && !strings.HasSuffix(p, "/"+paths[i])) || !utf8.ValidString(p) {
						continue
					}
					if hides(p) {
						continue
					}
					if ok, _ := roots.Probe(sources[source].Dir, p); !ok {
						continue
					}
					if skipped < offset {
						skipped++
						continue
					}
					out[i] = append(out[i], Match{Source: source, FileEntry: c.files[c.fileIdx[pos]]})
				}
			}
		}
		// Offset applies only to a single query. A stale page must never jump tiers.
		if skipped > 0 {
			break
		}
	}
	return out, nil
}
