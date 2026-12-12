# Build, test and package the plugin. NAME and VERSION are read from plugin.json's
# top-level "name" and "version" lines (keep them on lines of their own, two-space
# indented).
NAME    := $(shell sed -n 's/^  "name": "\(.*\)",$$/\1/p' plugin.json)
VERSION := $(shell sed -n 's/^  "version": "\(.*\)",$$/\1/p' plugin.json)

# The GitHub repository (owner/name) the releases are in: the current checkout's.
REPO    ?= $(shell gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null)

.PHONY: build test check dist release registry-entry clean

## build: the executable plugin.json's exec names, for `code-foundry plugin dev`.
build:
	go build -trimpath -o bin/$(NAME) .

## test: the unit tests (plugintest).
test:
	go test ./...

## check: what CI runs on every push (ci.yml), or you by hand without it: vet and the
## race-enabled tests.
check:
	go vet ./...
	go test -race ./...

## dist: one release tarball per macOS architecture with plugin.json, bin/<name> and optional ui/ at
## its root, and their SHA-256 sums: dist/<name>-<version>-darwin-<arch>.tar.gz,
## dist/SHA256SUMS.
dist:
	rm -rf dist && mkdir -p dist
	for arch in arm64 amd64; do \
		pkg=dist/pkg-$$arch && mkdir -p $$pkg/bin && cp plugin.json $$pkg/ && chmod 0644 $$pkg/plugin.json && \
		if [ -d ui ]; then cp -R ui $$pkg/; fi && \
		GOOS=darwin GOARCH=$$arch CGO_ENABLED=0 go build -trimpath -ldflags=-s -o $$pkg/bin/$(NAME) . && \
		go run github.com/alexwaumann/code-foundry/pluginsdk/cmd/pluginpack -out dist darwin/$$arch=$$pkg && \
		rm -rf $$pkg || exit 1; \
	done
	mv dist/checksums.txt dist/SHA256SUMS

## release: the GitHub release v<version> from the tag on HEAD (pushed first), then the
## registry entry: scripts/release.sh, which release.yml runs too. DRY_RUN=1 stops
## before publishing (tag check, tests and make dist only).
release:
	sh scripts/release.sh

## registry-entry: dist/<name>.json, the plugin's entry for a registry
## (its plugins/<name>.json), from plugin.json and the
## SHA256SUMS of the GitHub release v<version> (not a local make dist: CI's tarballs
## differ byte for byte). make release ends with it; run it alone to redo the entry.
registry-entry:
	@[ -n "$(REPO)" ] || { echo "registry-entry: set REPO=owner/name (gh repo view found none)" >&2; exit 1; }
	mkdir -p dist
	gh release download v$(VERSION) -R $(REPO) -p SHA256SUMS -O dist/SHA256SUMS.release --clobber
	go run scripts/registry-entry.go -repo $(REPO) -sums dist/SHA256SUMS.release -out dist/$(NAME).json
	@cat dist/$(NAME).json

clean:
	rm -rf bin dist
