# Pruning low-value tests (2026-12-06)

Full audit of all 1,973 test files (385,634 lines, 11,442 top-level tests) across Go,
Vitest, and Playwright E2E to test whether 50% of the suite could be removed safely.

## Finding: 50% is not safely removable

Roughly 85–90% of the suite tests real invariants: Go store state machines, fake-claude
subprocess lifecycles, git/worktree/FSEvents races, SQLite migrations and query plans,
sandbox/path/Keychain/supply-chain security boundaries, public `pluginsdk` wire contracts,
frontend layout/streaming/reconnect state machines, and browser-only WebKit geometry,
scroll, ProseMirror, and xterm flows.

After an initial pruning pass (~12.8% of lines) and an adversarial coverage-backed review
that caught real regressions (destructive command confirmation tests, `ARCHITECTURE.md`
guard lists, `pluginsdk` public SDK tests, version-skew and Reduce Motion coverage deleted
across layers, `WebLink.test.tsx`, mock-vs-Go drift guards, and browser-only E2E specs),
the verified safe cut removes **245 whole files (-12.4%)**, **35,646 lines (-9.2%)**, and
**1,391 top-level tests (-12.2%)**, plus one dead 4-line production wrapper
`(*Git).readRevSide` in `internal/store/project/compare.go` only called by a deleted
benchmark:

| Layer | Files | Lines | Top-level tests |
|---|---|---|---|
| Go (`*_test.go`) | 1,002 → 920 (-8.2%) | 218,964 → 205,115 (-6.3%) | 3,902 → 3,511 (-10.0%) |
| Vitest (`*.test.ts/tsx`) | 759 → 628 (-17.3%) | 134,773 → 120,508 (-10.6%) | 6,613 → 5,821 (-12.0%) |
| Playwright E2E (`*.spec.ts`) | 212 → 180 (-15.1%) | 31,897 → 24,365 (-23.6%) | 927 → 719 (-22.4%) |
| **Total** | **1,973 → 1,728 (-12.4%)** | **385,634 → 349,988 (-9.2%)** | **11,442 → 10,051 (-12.2%)** |

Post-review Go statement coverage stays intact (`internal/command` 89.0%, `internal/api`
81.4%, `pluginsdk` 86.3% vs 87.7% on `main`). Playwright E2E keeps all 179 mock specs
(681 running tests via `playwright test --list`) plus `e2e/live.spec.ts` (180 spec files
total) with zero `SHOTS` references remaining.

## What was removed

- **Dead `SHOTS=<dir>` PR screenshot harnesses in E2E**: 19 whole 100%-skipped files plus
  ~130 trailing `SHOTS` blocks, helpers, and stale `SHOTS=<dir>` doc comments across
  surviving specs.
- **Rotted / opt-in `live-*.spec.ts` files**: 4 verified broken against deleted
  pre-window-shell DOM testids (`bottom-panel`, `bottom-terminal-host`, `bottom-empty`,
  `panel-tabs`), `live-stall.spec.ts`, and 7 single-feature opt-in scripts (kept
  `e2e/live.spec.ts`).
- **Verified E2E duplicates**: `put-away-chords.spec.ts` (duplicates `put-away-undo`) and
  copy-paste duplicate tests in `file-finder`, `move-no-project`, `terminal-tabs`, and
  `server-rollup`.
- **Mock-testing-mock**: 23 pure `gui/frontend/mock/*.test.ts` files (kept the 3 Go-drift
  guards: `mock/keymap.test.ts`, `mock/palette.test.ts`, `mock/layout.test.ts`) and Go
  fake self-tests (`projecttest/fake_test.go`, `layouttest/fake_test.go`,
  `terminaltest/fake_test.go`, `fakestream_test.go:TestDiffScans`).
- **One-off PR perf/dump scripts**: `internal/store/gh/perf_bench_test.go`,
  `queries_dump_test.go`, `internal/store/project/{b1,c6}_bench_test.go`, `poll_cost_test.go`
  (relocated shared helpers `countingDB`, `sampleDashboard`, `side`/`checkSide`, `testClock`),
  and the 130ms wall-clock sleep subtest in `keepwarm_test.go`.
- **Demo plugin micro-tests**: 10 feature micro-test files in `plugins/examples/hello/`
  (kept `main_test.go`, `surface_test.go`, `minimal/main_test.go`, `plugins/embed_test.go`).
- **Redundant daemon-boot CLI E2E duplicates** (`cmd/code-foundry/{capabilities,memory,settings}_e2e_test.go`),
  1:1 proto field dumps, ShowView static-metadata tests, Tailwind/CSS/icon/prose
  change-detectors, store-layer prose/duplicate trims, and `pluginsdk/ui` builder-setter
  boilerplate.

## What was explicitly preserved (including post-review restorations)

- All 23 `Fuzz*` targets in `Makefile` (`FUZZ_TARGETS`) and all fuzz seed helpers.
- All `internal/db/*_migration_test.go` upgrade migration tests and settings upgrade/fallback tests.
- All `internal/skills/` registry/verb/rule/removal contract guards, `src/design/guards.test.ts`,
  `internal/command/{palette,index,keybindings,readonly}_test.go`, and `mock/{keymap,palette,layout}.test.ts`.
- All public `pluginsdk/` wire/removal contract tests and `pluginsdk/plugintest/*_test.go`.
- Destructive/outward-facing command tests, `internal/api` handler & error-code coverage,
  version-skew and Reduce Motion coverage, `WebLink.test.tsx`, pure-logic Vitest tables,
  all browser-only E2E specs, and every behavioral unit test cited by surviving E2E specs.
