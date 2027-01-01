# code-foundry build entry points.

SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c

# buf and wails3 are installed with `go install` into GOPATH/bin. macOS's make 3.81
# ignores an exported PATH when it looks up recipe commands itself, so reference the
# tools through variables; the export still covers child processes (wails3 -> task).
GOBIN_DIR := $(shell go env GOPATH)/bin
export PATH := $(GOBIN_DIR):$(PATH)
BUF    ?= $(shell command -v buf 2>/dev/null || echo $(GOBIN_DIR)/buf)
WAILS3 ?= $(shell command -v wails3 2>/dev/null || echo $(GOBIN_DIR)/wails3)

# One macOS deployment target for every cgo object we link, so the linker does not warn
# "built for newer macOS version". The prebuilt libghostty-vt targets macOS 13.0, so Go
# builds target 13.0. (The Wails Taskfile still builds the GUI binary for 12.0; it does
# not link libghostty-vt.)
export MACOSX_DEPLOYMENT_TARGET := 13.0
export CGO_CFLAGS  := -mmacosx-version-min=13.0
export CGO_LDFLAGS := -mmacosx-version-min=13.0

# libghostty-vt (static) is the official prebuilt release, fetched into a per-user cache
# shared by all worktrees (scripts/ghostty-vt.sh holds the pin and the cache layout;
# override the root with GHOSTTY_VT_CACHE). The Go bindings find it via pkg-config. The
# .pc hardcodes this absolute prefix, so the directory cannot be moved.
GHOSTTY_VT_PREFIX := $(shell ./scripts/ghostty-vt.sh --print-prefix)
# Go's build cache keys a cgo package on its CGO_* flags but not on pkg-config's output, so
# a package compiled against one library pin would be reused, link path and all, by a
# worktree on another pin sharing the cache. Naming each pin in CGO_CPPFLAGS (defines no
# code reads) gives every pin its own cache entries.
export CGO_CPPFLAGS := -DCODE_FOUNDRY_GHOSTTY_VT=$(shell ./scripts/ghostty-vt.sh --print-key) -DCODE_FOUNDRY_WHISPER_CPP=$(shell ./scripts/whisper-cpp.sh --print-key)
# whisper.cpp (static, Metal embedded) for code-foundry-dictate, built from source with
# cmake into its own per-user cache (scripts/whisper-cpp.sh; override the root with WHISPER_CPP_CACHE).
WHISPER_CPP_PREFIX := $(shell ./scripts/whisper-cpp.sh --print-prefix)
# ripgrep (the official release binary, sha256-pinned) for text search, fetched into its own
# per-user cache (scripts/ripgrep.sh; override the root with RIPGREP_CACHE) and shipped as
# code-foundry-rg.
RIPGREP_BIN := $(shell ./scripts/ripgrep.sh --print-bin)
export PKG_CONFIG_PATH := $(GHOSTTY_VT_PREFIX)/lib/pkgconfig:$(WHISPER_CPP_PREFIX)/share/pkgconfig$(if $(PKG_CONFIG_PATH),:$(PKG_CONFIG_PATH))

VERSION  ?= dev
# GitHub repository the in-app updater and install.sh download releases from.
RELEASE_REPO ?= alexwaumann/code-foundry
# The commit, for builds Go cannot stamp (a git worktree's .git is a file): the plugin
# skill pins the SDK at it. "-dirty" when the tree has changes.
COMMIT   ?= $(shell git rev-parse HEAD 2>/dev/null)$(shell [ -n "$$(git status --porcelain 2>/dev/null)" ] && echo -dirty)
# The newest pluginsdk/vX.Y.Z tag on HEAD, if any: the plugin skill then pins the SDK at
# that version instead of the commit (a release built from a tagged main commit; the
# release workflow fetches the tags).
PLUGINSDK_TAG ?= $(shell git tag --points-at HEAD --list 'pluginsdk/v*' --sort=-v:refname 2>/dev/null | head -n 1)
# One set of version ldflags for every binary (the CLI and the dictation engine here, the
# GUI via scripts/package.sh; Commit and PluginSDKTag are the CLI's only).
LDFLAGS  := -X github.com/alexwaumann/code-foundry/internal/version.Version=$(VERSION) \
            -X github.com/alexwaumann/code-foundry/internal/version.ReleaseRepo=$(RELEASE_REPO) \
            -X github.com/alexwaumann/code-foundry/internal/version.Commit=$(COMMIT) \
            -X github.com/alexwaumann/code-foundry/internal/version.PluginSDKTag=$(PLUGINSDK_TAG)
FRONTEND := gui/frontend
# `bun run --cwd` runs a package.json script there; `bun install --cwd` installs there. The
# flag goes after the subcommand: `bun --cwd <dir> install` would look for a script "install".
BUN      := bun run --cwd $(FRONTEND)
# `bun check` (the TypeScript checker the frontend scripts use) arrived in Bun 1.4.3.
BUN_MIN  := 1.4.3

.PHONY: plugins

## plugins: build example executables in place and stage each example in
## bin/plugins/<name> with its manifest, executable and any web assets.
plugins:
	@for dir in plugins/examples/*/; do \
		name=$$(basename "$$dir"); \
		echo "plugin $$name"; \
		mkdir -p "bin/plugins/$$name" && cp "$$dir/plugin.json" "bin/plugins/$$name/" || exit 1; \
		if [ -d "$$dir/ui" ]; then \
			cp -R "$$dir/ui" "bin/plugins/$$name/" || exit 1; \
		fi; \
		if [ -f "$$dir/main.go" ]; then \
			go build -trimpath -o "$$dir/bin/$$name" "./$$dir" && \
			mkdir -p "bin/plugins/$$name/bin" && \
			cp "$$dir/bin/$$name" "bin/plugins/$$name/bin/$$name" || exit 1; \
		fi; \
	done

.PHONY: all gen build check check-unlocked attest go-check go-lint go-test frontend-check frontend-test frontend-deps bun-version gui-dist-stub pagelib pagelib-check \
        dev drive try try-list try-remove gui-build gui-drive gui-dev gui-e2e gui-mock icons mockgen mockgen-check ghostty-vt whisper-cpp ripgrep package release promote clean fuzz \
        guide-eval guide-eval-compare sweep-install sweep-uninstall sweep-status starve

all: build

## gen: regenerate protobuf/Connect code (Go + TS), Wails bindings and the page library.
## Commit the result.
gen: frontend-deps
	$(BUF) lint
	$(BUF) generate
	go run ./cmd/pageactiongen
	go run ./cmd/pageapigen
	$(MAKE) --no-print-directory pagelib
	cd gui && $(WAILS3) generate bindings -clean=true -ts -i
	$(MAKE) --no-print-directory mockgen

## mockgen: write what the frontend copies from the Go code. The page actions that commands
## declare (Command.Page) are written into pluginsdk/pageapi and internal/pageop first
## (cmd/pageactiongen). The command registry and the
## settings schema, as the daemon answers them, go into gui/frontend/mock/gen for the mock
## daemon (cmd/mockgen), and each command's argument names into gui/frontend/src/api/commandArgs.ts
## for the frontend's calls; the page operations' types and table go into gui/frontend/src
## (cmd/pageapigen), and `make pagelib` then publishes the types in the page SDK; the views a
## plugin can draw go there too (cmd/viewrolegen). Committed like generated code.
mockgen: ghostty-vt whisper-cpp
	go run ./cmd/pageactiongen
	go run ./cmd/pageapigen
	go run ./cmd/viewrolegen
	go run ./cmd/mockgen -out gui/frontend/mock/gen

# mockgen-check: regenerate and fail when the result differs from what git has (a command,
# a setting or a page operation changed without `make mockgen`). Staged counts.
MOCKGEN_FILES := pluginsdk/pageapi/actions_gen.go internal/pageop/actions_gen.go gui/frontend/mock/gen gui/frontend/src/api/commandArgs.ts gui/frontend/src/pagelib/operations.ts gui/frontend/src/api/pageOperations.ts gui/frontend/src/api/viewRoles.ts
mockgen-check: mockgen
	@if ! git diff --quiet -- $(MOCKGEN_FILES) || [ -n "$$(git ls-files --others --exclude-standard -- $(MOCKGEN_FILES))" ]; then \
		echo "the generated files differ from what the daemon declares: run make mockgen and commit them"; \
		git status --short -- $(MOCKGEN_FILES); exit 1; \
	fi

## pagelib: build the page library (React, @cf/ui, @cf/icons, the TSX loader, the Tailwind
## runtime) from the GUI's sources into internal/pagelib/dist, which the daemon embeds.
## Committed like generated code.
pagelib: frontend-deps
	$(BUN) pagelib

# pagelib-check: rebuild the page library and fail when it differs from what git has (a
# component, index.css or a dependency changed without `make pagelib`). Staged counts.
pagelib-check: pagelib
	@if ! git diff --quiet -- internal/pagelib/dist || [ -n "$$(git ls-files --others --exclude-standard -- internal/pagelib/dist)" ]; then \
		echo "internal/pagelib/dist differs from its rebuild: run make pagelib and commit it"; \
		git status --short -- internal/pagelib/dist; exit 1; \
	fi

## build: build the CLI/daemon binary to ./bin/code-foundry and the dictation engine to
## ./bin/code-foundry-dictate, and copy ripgrep to ./bin/code-foundry-rg.
build: ghostty-vt whisper-cpp ripgrep
	go build -trimpath -ldflags "$(LDFLAGS)" -o bin/code-foundry ./cmd/code-foundry
	go build -trimpath -ldflags "$(LDFLAGS)" -o bin/code-foundry-dictate ./cmd/code-foundry-dictate
	install -m 755 "$(RIPGREP_BIN)" bin/code-foundry-rg

## check: everything the sweep on main runs. On success it records the working tree's hash so that
## `make attest` can vouch for it once committed and pushed (scripts/attest.sh); a tree
## edited while the checks ran is not recorded.
##
## Up to CHECK_SLOTS checks (1) run at once on this machine, across worktrees; a later one waits
## for a slot, first come first served, and says so (cmd/checkslot). One at a time is the default
## because one check keeps most of the cores busy: three at once finished no sooner than three in a
## row, and each waited longer. CHECK_SLOTS=3 still runs three at once. The slots are the kernel's
## locks (flock), so a killed check frees its slot. CHECK_LOCK= (empty) runs without them.
##
## A check's TMPDIR and GOTMPDIR are $TMPDIR/cf-check/slot-<n>, emptied when the check takes it
## and removed when it ends however it ends: a test binary that is killed runs no t.Cleanup, and
## stopped checks had left some 100,000 files in $TMPDIR. The name stays the same so that go
## test's cache, which keys on TMPDIR, holds from check to check (cmd/checkslot/tmp.go). Nothing
## a check keeps to look at afterwards is there.
##
## Each check is sized when it takes its slot: the cores divided by the slots held at that
## moment, its own included (CHECK_CORES: 18 alone; with more slots, 9 beside one other, 6 beside
## two on 18 cores), for go's processes, go-test.sh's groups, vitest's workers, the type checker's and
## oxlint's threads. A CHECK_CORES you set wins. Sized from the whole machine, three checks made a
## load average of 135 on 18 cores. Without slots, and in the sweep, which runs the targets
## directly, a check uses the whole machine.
CHECK_LOCK  ?= $(HOME)/Library/Caches/code-foundry/check.lock
CHECK_SLOTS ?= 1
check:
ifeq ($(strip $(CHECK_LOCK)),)
	@$(MAKE) --no-print-directory check-unlocked
else
	@mkdir -p "$(dir $(CHECK_LOCK))"
	@go run ./cmd/checkslot -lock "$(CHECK_LOCK)" -slots $(CHECK_SLOTS) -cores "$(or $(CHECK_CORES),0)" -- \
		$(MAKE) --no-print-directory check-unlocked
endif

# Within a check (CHECK_CORES set) every Go process (the go command and the compiler, vet,
# staticcheck, the test binaries) runs on that many threads, and go runs that many packages
# at once (its -p is GOMAXPROCS); scripts/go-test.sh and the frontend's checks size themselves
# by it too (scripts/check-side.sh). Run on their own (a target by hand), the targets use the
# whole machine.
ifneq ($(CHECK_CORES),)
export GOMAXPROCS := $(CHECK_CORES)
export CHECK_CORES
endif

check-unlocked:
	@scripts/check-commits.sh
	@scripts/check-oldest-daemon.sh
	@scripts/attest.sh start
	@$(MAKE) --no-print-directory fsevents-test
	@$(MAKE) --no-print-directory go-lint mockgen-check
	@if scripts/check-scope.sh frontend; then \
		$(MAKE) --no-print-directory pagelib-check && FSEVENTS_RAN=1 scripts/check-side.sh "$(MAKE)"; \
	else FSEVENTS_RAN=1 $(MAKE) --no-print-directory go-test; fi
	@scripts/attest.sh record

## starve: the whole check, round after round, on a machine slowed on purpose, to find a test that
## fails only on a slow machine. Not part of check: it takes no slot and is sized as if it had the machine.
## STARVE_ROUNDS=3 (stops at the first red), STARVE_LOGS=<dir>, STARVE_LOAD=4.
starve:
	@scripts/starve-check.sh

## attest: post a "local-check" commit status on the pushed HEAD, provided its tree is the
## one `make check` last passed on and every commit the branch adds has a conventional
## subject (scripts/check-commits.sh: the check ran before the commit existed). That
## status is what turns a pull request's only check (`attested`) green; the suite itself
## does not run on a pull request.
attest:
	@scripts/check-commits.sh
	@scripts/check-oldest-daemon.sh
	@scripts/attest.sh post

## guide-eval: run the agent guide and skill eval on a scratch home and write a scored report
## (scripts/guide-eval/README.md). It spends real money and is not part of check.
##   make guide-eval MODEL=opus|sonnet [EFFORT=medium] [RUNS=3] [BIN=path] [LABEL=x] [TASKS=a,b] [MAX_COST=26]
## guide-eval-compare: compare two reports and apply the merge gate.
##   make guide-eval-compare BEFORE=<dir> AFTER=<dir>
MODEL    ?= opus
EFFORT   ?= medium
RUNS     ?= 3
MAX_COST ?= 26
LABEL    ?= eval
guide-eval: $(if $(BIN),,build)
	python3 scripts/guide-eval/eval.py --bin $(or $(BIN),bin/code-foundry) --model $(MODEL) --effort $(EFFORT) \
		--runs $(RUNS) --max-cost $(MAX_COST) --label $(LABEL) $(if $(TASKS),--tasks $(TASKS))

guide-eval-compare:
	python3 scripts/guide-eval/score.py compare $(BEFORE) $(AFTER)

# gui/main.go embeds gui/frontend/dist, which only exists after a frontend build. Go
# vet/staticcheck/test compile the gui package, so give them a placeholder if needed.
gui-dist-stub:
	@if [ -z "$$(ls -A $(FRONTEND)/dist 2>/dev/null)" ]; then \
		mkdir -p $(FRONTEND)/dist; \
		echo '<!doctype html><p>Frontend not built. Run <code>wails3 build</code> in gui/.</p>' > $(FRONTEND)/dist/index.html; \
	fi

go-check: go-lint go-test mockgen-check

# pluginsdk/ is its own module (stdlib only, replaced into this one), so ./... does not
# reach it: vet, staticcheck and test it from its own directory. Its go.mod names an older Go
# and no toolchain, so on its own it is checked by whichever Go is installed, and the newer vet
# of the sweep could refuse what passed here: GOTOOLCHAIN makes it the Go of this module.
go-lint: gui-dist-stub ghostty-vt whisper-cpp
	@unformatted=$$(gofmt -l cmd internal gui/*.go pluginsdk plugins scripts docs 2>/dev/null); if [ -n "$$unformatted" ]; then echo "gofmt needed:" $$unformatted; exit 1; fi
	go vet ./...
	go tool staticcheck ./...
	go vet -tags mcp ./gui
	go vet -tags cftry ./internal/daemon ./internal/store/gh
	go run ./cmd/contractlint
	go run ./cmd/codelint
	go run ./cmd/namelint
	export GOTOOLCHAIN="$$(go env GOVERSION)" && cd pluginsdk && go vet ./... && "$$(cd .. && go tool -n staticcheck)" ./...

## sdk-api: write what the packages of pluginsdk/ export to pluginsdk/api/*.txt, after a change that
## adds to them. The tests hold the packages to the files. BREAKING=1 also takes lines out, which
## breaks plugins (docs/CONTRACT.md).
sdk-api:
	cd pluginsdk && go test . -run '^TestAPI$$' -count 1 -update $(if $(BREAKING),-breaking)

## fuzz: run every plugin fuzz target for FUZZTIME each (default 30s), one after
## another. Not part of check. A failing input lands in the package's
## testdata/fuzz/<target>/: name it and commit it as a regression seed.
FUZZTIME ?= 30s
FUZZ_TARGETS := \
	pluginsdk:./unstable/hostkit:FuzzSplitter pluginsdk:./unstable/hostkit:FuzzConn pluginsdk:.:FuzzParseManifest \
	.:./internal/store/plugin:FuzzDecodePage .:./internal/store/plugin:FuzzPredicate \
	.:./internal/store/plugin:FuzzValidateEnvironment .:./internal/store/plugin:FuzzManifestCommands .:./internal/store/plugin:FuzzOwnedParams \
	.:./internal/store/plugin/registry:FuzzParseIndex .:./internal/store/plugin/registry:FuzzVersion \
	.:./internal/store/plugin/registry:FuzzParseLocation .:./internal/store/plugin/registry:FuzzFindChecksum \
	.:./internal/store/plugin/registry:FuzzExtract .:./internal/store/plugin/registry:FuzzExtractBytes
# Go's fuzz engine sometimes fails a clean run with "context deadline exceeded" as
# FUZZTIME ends; that (without a failing input) is reported and skipped.
fuzz:
	@for t in $(FUZZ_TARGETS); do \
		mod=$${t%%:*}; rest=$${t#*:}; pkg=$${rest%%:*}; name=$${rest#*:}; \
		echo "fuzz $$name ($$pkg, $(FUZZTIME))"; \
		if out=$$(cd $$mod && go test -run '^$$' -fuzz "^$$name\$$" -fuzztime $(FUZZTIME) $$pkg 2>&1); then \
			echo "$$out" | tail -1; \
		elif ! echo "$$out" | grep -q "Failing input" && echo "$$out" | grep -q "context deadline exceeded"; then \
			echo "  the fuzz engine timed out as FUZZTIME ended (no failing input)"; \
		else \
			echo "$$out"; exit 1; \
		fi; \
	done

# The tests on a real FSEvents stream (TestFSEvents…), which make check runs first and alone.
# fseventsd serves the whole Mac, and the check's own builds and tests keep it so busy that an
# event comes minutes late: alone, a machine whose service is behind costs a check those minutes,
# not the whole run. requireFSEvents waits up to five minutes for the service to deliver at all,
# and says so if it does not. The tests' waits have no limit of their own: the step's -timeout
# (scripts/go-test.sh) ends one that never comes. go-test leaves them out after this step
# (FSEVENTS_RAN); run by hand, it and go test run them with the rest.
fsevents-test:
	@scripts/go-test.sh fsevents

# go test -race over both modules, the slow packages split into groups that run side by
# side (scripts/go-test.sh). GO_TEST_SPLIT= runs them whole. The text search tests run
# the pinned ripgrep (ripgreptest.Real).
go-test: gui-dist-stub ghostty-vt whisper-cpp ripgrep
	@CODE_FOUNDRY_RG_BIN="$(RIPGREP_BIN)" scripts/go-test.sh

frontend-deps: bun-version
	bun install --cwd $(FRONTEND) --frozen-lockfile

bun-version:
	@v=$$(bun --version 2>/dev/null) || { echo "bun not found: install Bun $(BUN_MIN) or newer (https://bun.sh)"; exit 1; }; \
	if [ "$$(printf '%s\n%s\n' "$(BUN_MIN)" "$$v" | sort -V | head -1)" != "$(BUN_MIN)" ]; then \
		echo "bun $$v is too old: the frontend needs $(BUN_MIN) or newer (bun upgrade)"; exit 1; fi

frontend-check: frontend-deps pagelib-check
	@$(MAKE) --no-print-directory frontend-test

# frontend-test: the frontend's checks after the page library's (frontend-check, or make check,
# which runs them beside the Go tests: scripts/check-side.sh). FRONTEND_CORES sizes their
# threads and workers: the check's share when unset, all the machine outside a check.
FRONTEND_CORES ?= $(CHECK_CORES)
frontend-test:
	bash scripts/bundled-plugins.sh
	bash scripts/sdk-examples.sh
	$(BUN) typecheck $(if $(FRONTEND_CORES),--threads=$(FRONTEND_CORES))
	$(BUN) lint $(if $(FRONTEND_CORES),--threads=$(FRONTEND_CORES))
	@# gui-e2e is not part of check, so at least load every spec: one import Node refuses stops the whole suite.
	@out=$$($(BUN) e2e:list 2>&1) || { echo "$$out"; exit 1; }
	$(BUN) test $(if $(FRONTEND_CORES),--maxWorkers=$(FRONTEND_CORES))

## dev: run the daemon in the foreground with text logs on stderr.
# Builds then execs the binary (not `go run`, which exits 1 on Ctrl-C).
dev: build
	exec ./bin/code-foundry daemon --dev

## gui-build: build the Wails GUI as the bare executable "gui/bin/Code Foundry", which is
## what `code-foundry gui` launches from a dev CLI. No .app bundle (managed Macs often block
## unsigned bundles).
gui-build: build
	cd gui && $(WAILS3) build

## icons: regenerate gui/build/dockicon.png, darwin/icons.icns and darwin/Assets.car after
## gui/build/appicon.png changed (docs/brand/README.md). Commit the result. A build never does
## this: Assets.car, and the icns that goes with it, need Xcode 26's actool, and without it
## wails3 writes a different icns from the PNG, so the files would change with the Mac.
icons:
	@/usr/bin/actool --version >/dev/null 2>&1 || { echo "make icons needs Xcode 26 or later: without actool, wails3 makes icons.icns from appicon.png and leaves Assets.car as it was, so the two would not match." >&2; exit 1; }
	cd gui/build && sips -Z 512 appicon.png --out dockicon.png
	cd gui && $(WAILS3) task common:generate:icons

## gui-e2e: Playwright (WebKit, one mock daemon per worker; E2E_WORKERS=4) against the mock
## daemon. Not part of `check`: it needs the browser (`bunx --cwd gui/frontend playwright install webkit`).
gui-e2e: frontend-deps
	$(BUN) e2e

## drive: serve the GUI for an agent to drive with `playwright cli` (.claude/skills/drive-app):
## the mock daemon + Vite on free loopback ports, or DAEMON=dev for a real `daemon --dev` on a
## scratch home (DRIVE_HOME, else a new /tmp dir), or TRY=<name> for a try build's own daemon (make try).
## Foreground; prints the URL and writes gui/frontend/.playwright/drive.env.
drive: frontend-deps $(if $(filter dev,$(DAEMON)),build)
	$(if $(TRY),DRIVE_TRY="$(TRY)" )scripts/drive.sh $(or $(DAEMON),$(if $(TRY),try),mock)

## try: build what is checked out into a try build, an app of its own to hand to the user beside
## theirs, in ~/Code Foundry Builds/NAME, filled by seeds (scripts/try/try.sh; the skill
## try-build): NAME=... [SEED=a,b|all] [SEED_FILE=my-seed.sh] [FRESH=1] [CLAUDE=real] [PR=N]. A NAME
## that exists gets the new build and keeps its data, unless FRESH=1.
try: ghostty-vt whisper-cpp ripgrep frontend-deps
	TRY_LDFLAGS="$(LDFLAGS)" RIPGREP_BIN="$(RIPGREP_BIN)" WAILS3="$(WAILS3)" scripts/try/try.sh make "$(NAME)" \
		$(if $(SEED),--seed "$(SEED)") $(if $(SEED_FILE),--seed-file "$(SEED_FILE)") $(if $(FRESH),--fresh) \
		$(if $(CLAUDE),--claude "$(CLAUDE)") $(if $(PR),--pr "$(PR)")

## try-list: the try builds, each with its size, branch, age and whether it runs.
try-list:
	@scripts/try/try.sh list

## try-remove: remove try builds and all they keep on this Mac: NAME='a b'.
try-remove:
	scripts/try/try.sh remove $(NAME)

## gui-mock: run the mock daemon on :7788 (token dev-mock-token); pair with `bun run dev:mock`.
gui-mock: frontend-deps
	$(BUN) mock

## gui-drive: run the real Wails GUI for an agent to drive (.claude/skills/drive-app, "The real
## window"): gui/bin/drive/Code Foundry, built with Wails's `mcp` tag (an in-app server that
## evaluates JS and sets native zoom; gui/drive_darwin.go for input and pages), on a scratch home (DRIVE_HOME, else a new
## /tmp dir), its window behind the user's. Foreground; scripts/gui-drive.sh call|eval|shot talk to it. Never a release build.
gui-drive: build
	cd gui && $(WAILS3) build EXTRA_TAGS=mcp OUTPUT="bin/drive/Code Foundry"
	scripts/gui-drive.sh

## gui-dev: run the GUI with hot reload (auto-starts ./bin/code-foundry daemon if needed).
gui-dev: build
	cd gui && $(WAILS3) dev

## package: release assets in dist/ (VERSION=vX.Y.Z required): the app tarball
## (code-foundry, "Code Foundry", code-foundry-dictate, code-foundry-rg,
## THIRD-PARTY-NOTICES.txt, VERSION), install.sh, checksums.txt. See scripts/package.sh.
package: ghostty-vt whisper-cpp ripgrep frontend-deps
	VERSION=$(VERSION) RELEASE_REPO=$(RELEASE_REPO) WAILS3=$(WAILS3) MAKE=$(MAKE) ./scripts/package.sh

## release: manual fallback for .github/workflows/release.yml, stable channel. Next version
## from conventional commits unless VERSION=vX.Y.Z is given; DRY_RUN=1 prints the commands.
release:
	./scripts/release.sh $(if $(DRY_RUN),--dry-run) $(filter-out dev,$(VERSION))

## promote: publish a stable release through the release workflow (channel=stable). The
## workflow tags the newest commit on main whose local sweep is green (scripts/sweep-green.sh),
## which is the commit the newest tip was built from; a head of main the sweep has not passed
## is not promoted. VERSION=vX.Y.Z overrides the computed version. Prints the commit and the
## run URL.
promote:
	@sha="$$(scripts/sweep-green.sh)"; \
	if [ -z "$$sha" ]; then echo "promote: no green sweep on main; nothing to promote" >&2; exit 1; fi; \
	ahead="$$(gh api "repos/{owner}/{repo}/compare/$$sha...main" --jq .ahead_by)"; \
	echo "promoting $$sha, the newest commit on main with a green sweep ($$ahead newer on main not included)"
	gh workflow run release.yml --ref main -f channel=stable $(if $(filter-out dev,$(VERSION)),-f version=$(VERSION))
	@sleep 5
	@gh run list --workflow release.yml --event workflow_dispatch --limit 1 --json url --jq '.[0].url'

## sweep-install: build the local sweep (cmd/sweep) and install it as a launchd agent that
## sweeps origin/main after every merge on this Mac, and make its coordinator thread in T3 Code
## if there is none. Run it from a checkout of main; run it again after cmd/sweep changes.
## SWEEP_FLAGS passes flags to `sweep install` (-h lists them).
## sweep-uninstall: unload and remove the agent; the logs, the state and the clone stay.
## sweep-status: the last sweep, where its log is, its tip release, and the coordinator.
SWEEP_BIN ?= $(HOME)/Library/Application Support/code-foundry/sweep/bin/code-foundry-sweep
sweep-install:
	go build -o "$(SWEEP_BIN)" ./cmd/sweep
	"$(SWEEP_BIN)" install -bin "$(SWEEP_BIN)" $(SWEEP_FLAGS)

sweep-uninstall:
	go run ./cmd/sweep uninstall $(SWEEP_FLAGS)

sweep-status:
	@go run ./cmd/sweep status $(SWEEP_FLAGS)

## ghostty-vt: fetch the pinned official prebuilt libghostty-vt (sha256-checked) into the
## shared per-user cache (~/Library/Caches/code-foundry/ghostty-vt/<key>/, override with
## GHOSTTY_VT_CACHE): one download per machine, installed atomically. No-op once the
## pkg-config file exists.
ghostty-vt:
	@./scripts/ghostty-vt.sh

## whisper-cpp: build whisper.cpp's static libraries (Metal shaders embedded) from the
## pinned tag with cmake into the shared per-user cache
## (~/Library/Caches/code-foundry/whisper-cpp/<key>/, override with WHISPER_CPP_CACHE).
## Needs cmake (brew install cmake). No-op once the pkg-config file exists.
whisper-cpp:
	@./scripts/whisper-cpp.sh

## ripgrep: fetch the pinned official ripgrep release binary (darwin arm64, sha256-checked)
## into the shared per-user cache (~/Library/Caches/code-foundry/ripgrep/<key>/rg, override
## with RIPGREP_CACHE). No-op once it is there.
ripgrep:
	@./scripts/ripgrep.sh

clean:
	rm -rf bin gui/bin dist $(FRONTEND)/dist
