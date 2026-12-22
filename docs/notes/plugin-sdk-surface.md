# What the plugin SDK exports

After its first stable release, every exported name of the Go packages that a plugin imports is
there for good. `pluginsdk` had 319 of them, and more than a third were the app's own machinery:
the connection, a table of all methods, the names of settings. Now it has 194, each with a doc, and
nothing on the wire or in a manifest changed.

## Who needs what

Every name was sorted by who uses it, read from the type-checked source of both modules, the
examples, the bundled plugins and the skills.

* **Authors**: `pluginsdk`, `plugintest`, `pageapi`, and the command `pluginpack`.
* **The app and the SDK, but no author**: `pluginsdk/unstable`. `hostkit` has the JSON-RPC
  connection, the names of the methods, the messages that no author sees and the rules that both
  sides have to judge alike (names, arguments, a page's request). `pack` is `pluginpack` as a
  package, which the app reads a package's public files with.
* **Only the app**: `internal/pluginproto` (every method with its types, and `CheckParams`),
  `internal/pluginskills` (names and limits of skills), `internal/publicvalue` (`CheckProvider`) and
  `internal/store/plugin` (what it asks a manifest, `manifest.go`).
* **Nobody**: `CodeParseError` and `WakeTarget` are gone. What only the SDK used is unexported.

## Decisions

* **No second Go module.** The shared part needs `pageapi`, and `pluginsdk` and `plugintest` need the
  shared part, so the modules would need each other and could only be released together. A module of
  its own would not hold the promise better either: a plugin could import it as easily. What holds it
  is that the path says `unstable`, and the test that lets none of its types show in an author's
  package.
* **`Error` is declared in `hostkit`** and is an alias in `pluginsdk`, because the connection makes
  and reads it and is below `pluginsdk`. It is under the promise, and `api/pluginsdk.txt` lists its
  fields. The codes and the three `Err…` values have the same names in both.
* **The promise is in files.** `pluginsdk/api/*.txt` has each exported name with its declaration, and
  `TestAPI` compares. The test reads the source with `go/ast`, not a tool's output, so it says the
  same with every Go version, and the module stays without dependencies. A word that a closed set
  gains is a new line, while a method that an interface gains changes its line, since a plugin that
  implements the interface does not build any more.
* **No variables**: `ReservedNames`, `ReservedArgNames`, `ViewRoles`, `pageapi.ErrorCodes` are functions
  that give a copy. The variables left are errors to compare with, and the operations of `pageapi`.
* **`pageapi`** has the promise as a rule in its package doc: an operation that the app stops serving
  keeps its declaration, marked Deprecated, and fails with `unavailable`. Its file holds that too,
  since the line of an operation cannot go. How the app reads the declarations (`Operation`,
  `Field`, …) could not move: the declarations are made of it, with fields that are not exported. Each
  such name has "Outside the promise" in its doc, and the file lists those apart.
* **One major version, one protocol**: v1 of the module is for protocol 2. `TestModuleVersion` reads
  `go.mod`, so that a protocol 3 cannot come in an update that says it breaks nothing.

## Gotchas

* `contractlint` reads `pluginsdk/unstable/hostkit` as well: names on the wire are held to the rules
  wherever their type is declared.
* `make sdk-api` after a new name. It refuses to take a line out, which `BREAKING=1` allows; before
  the first stable release that is a decision, after it a major version.
* A doc tag is not in the files, so its text can change freely.
* The skills are read by a test that knows what the SDK declares (`internal/skills`), so a name that
  moved and is still in a skill fails there.
