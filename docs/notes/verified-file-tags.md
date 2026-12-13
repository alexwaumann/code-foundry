# Verified file tags

Thread markdown, streamed blocks and File tab markdown keep the original text or
inline code until a candidate resolves. Relative links that look like files retain the target as plain text while
unverified. Find and citations index the full token even after the label shortens.
The filename filter includes named files such as Makefile. Slashes alone, folders
and archive extensions no longer qualify. Explicit tool targets already have a
path, so they go straight to verification and keep their row layout.

ViewableFiles checks the same resolved target the click will open. It uses
ReadFile with a one-byte limit to reuse the root, symlink, regular file and MIME
checks. This still sniffs up to 8,000 bytes locally. Only successful paths cross
the wire. It does not decode pictures, parse PDFs, search for missing paths or
watch the filesystem. A file removed after verification can still fail on open.

Mounted rows share one request at a time, up to 64 distinct paths per batch.
The 1,024-entry cache reuses successes for 30 seconds and misses for two seconds
when remounting. An older daemon leaves the text alone. Only verified names
compete for the shortest unique suffix within a markdown reply.

Run the loopback benchmark with the repo's normal Go build environment using
`go test ./internal/api -run '^$' -bench ViewableFiles -benchmem -count=3`.
The 16 and 64 path cases mix three 16 KiB source files for every missing file.
The individual case sends the same 16 paths sequentially over a reused connection.
