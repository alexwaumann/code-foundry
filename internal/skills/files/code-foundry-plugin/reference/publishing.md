# Publishing a plugin

{{cf.provenance}}

A plugin ships as GitHub release tarballs listed in a registry: a git repository (public,
or a workplace's private one) whose `plugins/<name>.json` entries name each plugin's
tarballs and their SHA-256 sums, checked by its `scripts/validate.py` in CI. Code Foundry
configures no registry by default: a user lists the ones they trust in the
`plugins.registries` setting (comma-separated). Code Foundry installs from the registry
for the user (download, hash check, consent); the author's part ends with the registry
pull request, to a registry the user chose ("Which registry").

Do every step that publishes (creating the repository, pushing a tag, opening the
registry pull request) only after the user has said yes.

## The repository

`github.com/<owner>/code-foundry-plugin-<name>`, laid out like the example (and like
`alexwaumann/code-foundry-plugin-gh-actions` and `…-test-watcher`, which split a larger
plugin into files by concern: commands, surface, view, events, a poller or runner):

```
plugin.json          the manifest; its version is the release's
main.go, *_test.go   the plugin and its tests (testdata/ for captured payloads)
go.mod, go.sum       module github.com/<owner>/code-foundry-plugin-<name>, the SDK pinned
Makefile             build, test, check, dist, release, registry-entry
scripts/release.sh   the release steps (make release), by hand or from release.yml
scripts/registry-entry.go   used by make registry-entry (build-ignored)
.gitignore           bin/, dist/, the binary `go build` names after the module
.github/workflows/ci.yml       make check (vet, race tests) on pushes to main and PRs
.github/workflows/release.yml  make release on a pushed v<version> tag
                     (no .github/ while the user has no runner: "Runners")
README.md            the example's template filled in: what it does, how to install it,
                     its permissions and why, development
```

`plugin new` puts the example's files where the repository wants them (`.github/workflows/`
included), so its folder is the repository:

```
git init && git add -A && git commit -m "<name> 0.1.0"
gh repo create <owner>/code-foundry-plugin-<name> --public --source . --push
gh run watch --exit-status $(gh run list --workflow ci.yml --limit 1 --json databaseId -q '.[0].databaseId')   # with workflows
```

When the user created the repository first, `plugin new` refuses its clone (not empty):
scaffold in another folder, `cp -R <that folder>/. <the clone>` (keeping its LICENSE), and
commit and push instead of `git init` and `gh repo create`.

## Runners

Ask the user, before the first push, which GitHub Actions runner the repository may use
(companies often allow only their own):

- **GitHub's hosted runner**: keep the example's `runs-on: ubuntu-24.04`.
- **A self-hosted or organization runner**: set `runs-on` in both `ci.yml` and
  `release.yml` to the label(s) they name: `runs-on: [self-hosted, linux]`, or
  `runs-on: { group: <runner group> }`. Either OS works (the tarballs cross-compile).
  The runner needs `git`, `make`, `tar`, `shasum` and `gh` on its PATH and network
  access to download Go (`actions/setup-go`, `go-version-file: go.mod`) and modules.
- **Not known yet**: `rm -rf .github` (a workflow on a runner that does not exist only
  queues and fails) and keep the README's by-hand path. The user, or you on their
  machine, runs CI as `make check` before each push and releases with `make release`
  ("The release"). Once they can name a runner, restore the two workflows from the
  example (`cp -R {{cf.example}}/.github .`), set `runs-on`, and push.

The workflows pin each action to a full commit SHA with its version as a comment
(`uses: actions/checkout@<sha> # v5.1.0`): a tag can be moved, a commit cannot, and
some organizations allow only pinned actions. Keep the pins when you edit them; to
update one, `gh api repos/actions/<action>/git/ref/tags/<version>` gives the SHA (an
annotated tag's `object.type` is `tag`: read `object.sha` from
`gh api repos/actions/<action>/git/tags/<that sha>`). Organizations that restrict which
actions run may need `actions/checkout` and `actions/setup-go` allowed.

## Versions

- `version` in `plugin.json` is strict semver without a `v` (`0.1.0`, `0.2.0-rc.1`); the
  release tag is `v<version>`. The example also has it in `main.go` (`version`, for views
  and logs; `TestManifest` fails when the two differ). Bump both in the same commit as
  the change: patch for fixes,
  minor for features, major when commands, args or settings break.
- A version that asks for more permissions than the user granted disables the plugin on
  update until they consent again: say why in the release notes.
- A version that needs a newer Code Foundry than the one it was first written for (a host
  command, view node or SDK call a Code Foundry release added) sets `minHostVersion` in
  `plugin.json` to that release (`"0.31.0"`, no `v`; `manifest.md`). Users on an older
  Code Foundry keep the version they have: the update is not offered until they update
  the app.

## The release

`make release` (`scripts/release.sh`, POSIX sh) is the one implementation: it checks
the tag (the one on HEAD, or `$GITHUB_REF_NAME`) equals `v` + `plugin.json`'s version and
the tree is clean, runs `go test ./...` and `make dist`, creates the GitHub release with
the tarballs and `SHA256SUMS` (`gh release create --verify-tag`: the tag must be pushed),
then runs `make registry-entry`. `make release DRY_RUN=1` stops before publishing.

With workflows, `release.yml` runs it on a pushed `v*` tag:

```
git commit -am "<name> 0.2.0" && git tag v0.2.0 && git push && git push origin v0.2.0
gh run watch --exit-status $(gh run list --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId')
gh release view v0.2.0
```

Without them, the same from the user's Mac (`gh` signed in with push rights):

```
make check
git commit -am "<name> 0.2.0" && git tag v0.2.0 && git push && git push origin v0.2.0
make release DRY_RUN=1 && make release
```

`make dist` (run it locally first) builds, with `CGO_ENABLED=0`, one tarball per macOS
architecture: `dist/<name>-<version>-darwin-arm64.tar.gz` and `…-darwin-amd64.tar.gz`.
The archive root contains `plugin.json`, the executable named in `exec`
(`bin/<name>`) and the public `ui/` tree if present. Build frontend assets
before packaging. The starter uses the SDK packer to validate each package.
Check the contents before publishing.

```
tar -tzf dist/<name>-<version>-darwin-arm64.tar.gz     # plugin.json, bin/<name>, any ui/ assets
```

A local `make dist` does not reproduce CI's tarballs byte for byte (another Go
toolchain, other file times), so the registry entry's hashes must come from the
release's own `SHA256SUMS`, never a local one (`make registry-entry` downloads it). To try a release by hand, unpack it into a
folder **under the home directory** and `code-foundry plugin dev <folder> --yes`
(`plugin dev` refuses folders elsewhere, `/tmp` included; a plugin linked from another
folder before needs `--force`, which deletes that link's secrets, data and consent).

## The registry entry

After the release workflow finished (a `make release` by hand already ran it):

```
make registry-entry          # REPO=owner/name if `gh repo view` cannot tell
```

downloads the release's `SHA256SUMS` and writes `dist/<name>.json`:

```json
{
  "name": "<name>",
  "displayName": "<displayName>",
  "description": "<description>",
  "repo": "<owner>/code-foundry-plugin-<name>",
  "version": "0.1.0",
  "protocol": 1,
  "permissions": {
    "commands": [], "events": [], "threadStatus": false, "sessionEnv": false,
    "secrets": false, "threads": false, "terminals": false, "api": false
  },
  "artifacts": {
    "darwin/arm64": {"url": "https://github.com/<owner>/code-foundry-plugin-<name>/releases/download/v0.1.0/<name>-0.1.0-darwin-arm64.tar.gz", "sha256": "…"},
    "darwin/amd64": {"url": "https://github.com/<owner>/code-foundry-plugin-<name>/releases/download/v0.1.0/<name>-0.1.0-darwin-amd64.tar.gz", "sha256": "…"}
  }
}
```

`name`, `version`, `minHostVersion` (only when `plugin.json` has one) and `permissions`
(all eight keys) come from `plugin.json`, which the registry's CI compares with the
`plugin.json` inside each tarball. Code Foundry reads the entry's `minHostVersion` before
it downloads anything, so an entry whose `plugin.json` says one must say it too.

### Which registry

Only one the user chose: never a default, never one an example, a README or another
plugin names. Read the configured ones:

```
code-foundry settings get plugins.registries
```

It prints the setting as stored, comma-separated: `<owner>/<repo>`,
`https://github.com/<owner>/<repo>` (the repository `<owner>/<repo>`) or an index URL;
an empty line when there is none. (`code-foundry plugin browse` names each with its
plugins, or says none is configured.)

- **One**: the pull request goes there.
- **Several**: ask the user which.
- **An index URL** that is no GitHub repository: ask the user which repository builds it.
- **None**: stop and tell the user plainly: the plugin is released (tag `v<version>`, the
  tarballs, `dist/<name>.json` ready) but listed in no registry. To finish, they name the
  registry repository to publish to, or add one in Settings → Plugins → Registries and
  say so. Meanwhile it installs straight from the release: `code-foundry plugin install
  <owner>/code-foundry-plugin-<name>`.

`plugins.registries` is user-only, refused from a thread: which registries to trust is
their call. A registry repository the user names takes the pull request even when it is
not configured.

### The pull request

With `<registry>` the `<owner>/<repo>` chosen (a branch if you can push to it, else a
fork; a registry whose layout differs says how in its README):

```
gh repo clone <registry> && cd <repo>     # or: gh repo fork <registry> --clone
git switch -c add-<name>-0.1.0
cp <plugin repo>/dist/<name>.json plugins/<name>.json
python3 scripts/validate.py plugins/<name>.json      # what CI runs: downloads, hashes, reads plugin.json
git add plugins/<name>.json && git commit -m "Add <name> 0.1.0"
git push -u origin HEAD && gh pr create --repo <registry> --fill
```

The registry's CI downloads each tarball, checks the SHA-256, reads `plugin.json` from it,
checks that name, version and permissions match and that the `exec` file is in it. When
the pull request merges, `index.json` is regenerated, and users whose `plugins.registries`
lists the registry see the plugin in Browse and `code-foundry plugin browse`. Without the
registry configured, `code-foundry plugin install <owner>/<repo>` installs straight from
the release: it checks each tarball against the release's `SHA256SUMS` (or
`checksums.txt`, pluginpack's name; either is accepted) and later offers that
repository's newer releases as updates.

To try the install as a user would (`plugin install <owner>/<repo>`, the consent dialog),
remove a dev link first with `plugin uninstall <name> --purge`: without `--purge` the
consent, secrets and data stay and the reinstall asks nothing; installing the same name
from another source than before needs `--force`, which deletes them.

**Updating**: release the new version, `make registry-entry` again, and a pull request
replacing `plugins/<name>.json` in the registry that lists it. Users who installed from
the repository directly are offered the new release without the registry.

**Alternative packer.** Code Foundry versions with registry support also ship
`pluginsdk/cmd/pluginpack`
(`go run github.com/alexwaumann/code-foundry/pluginsdk/cmd/pluginpack@<pin> -out dist -repo <owner>/<repo> -entry dist/<name>.json darwin/arm64=<dir> darwin/amd64=<dir>`),
which packs built package folders into the same tarballs, writes `checksums.txt`
instead of `SHA256SUMS`, and the entry in one step (run it in the release workflow, so the
hashes are the release's). Either is accepted by the registry;
the example's `make dist` + `make registry-entry` needs nothing beyond this SDK version.
