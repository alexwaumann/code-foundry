# Resolving shortened file references

ViewableFiles distinguishes missing paths from folders, unsupported binaries
and read errors. Only a confirmed miss in relative markdown is eligible. The
original text stays visible during both requests. An older daemon leaves the
missing field empty. Absolute paths, home paths, parent traversal and tool
inputs never trigger a project search.

InferFiles uses the same checkout sources, ignored-file exceptions and cached
file lists as the file finder. It compares names exactly, including case, and
requires any supplied parent suffix to match at a segment boundary. For each
query, any verified hit in the primary checkout wins over every other member.
With no local hit, all remaining workspace members have equal priority. The
result carries its project, named checkout and relative path, so selecting a
file opens it at the original line in the right worktree.

The GUI coalesces up to 64 queries per ordered set of checkouts. Separate
queues let exact matches proceed during a cold listing. Remounts reuse
inferred results for five seconds and misses for two. No second index is
built. The automatic pass stops verifying a name after two viewable hits.
Opening the menu rechecks candidates in pages of 50. A file removed between
verification and clicking can still give the File tab's missing-file state.

Run the warm scan benchmark with
`go test ./internal/fsx -run '^$' -bench BenchmarkInferFiles -benchmem`.
It seeds the finder lists with synthetic paths, opens real matches and
resolves 16 names in the last of 1, 4 and 10 checkouts.
