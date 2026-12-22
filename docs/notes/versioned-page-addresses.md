# Versioned page addresses, promised tokens, theme file keys

Before 1.0: what a page loads, and what a theme file holds, must be able to change later without
breaking the files that people already have.

## Addresses

- Everything a page loads is under `/cf/v1/`: `jsx.js`, `tailwind.js`, `ui.css`, `theme.css`,
  `theme.json`, the module files and the fonts. v1 is the bridge's contract 1 with React 19,
  Radix 1, lucide 1, sonner 2 and Tailwind 4 (`pagelib.Contains`, held to `package.json` by a test:
  a major update of one fails it, and is the moment to add v2).
- The addresses without a version serve v1 for good. They are not deprecated in the page: no notice,
  no refusal. Only `view.inline` and `view.open.page` name them, so that a new page gets the new ones.
- A module's identity in the browser is its URL, and a redirect does not merge two. So `/cf/react.js`
  is a line that re-exports `./v1/react.js`, not the same bytes: a page that mixes both addresses (an
  old import map, a component copied from a new page) has one React and one `@cf/ui`. Scripts,
  stylesheets and fonts are the same bytes at both. The hashed chunks have no old address; nothing
  names them but the modules.
- `/cf/bridge.js` stays the exception. It is not an alias of v1: its results had another shape
  (ARCHITECTURE §13).
- `e2e/page-update.spec.ts` keeps the old addresses on purpose, as `mock/pagelib/old.html` and
  `mixed.html` do.
- When driving the app with `playwright cli`, a React page fails with "Importing a module script
  failed" until `blob:` is let through (the drive-app skill has the line). It is not the addresses.

## Self-contained pages

- New ones are refused by `view.inline`, `view.open.page` and named by `page.check`, with what to write
  instead. "New" is not in the file, so it is recorded: a page that an agent's Write creates gets
  `ordinary: true` in its trust record. A record without it, an answer of the user, or a thread that
  showed or wrote the page says that it is from before. No stored data is rewritten.
- The user's own trust counts as "from before", since the page may come from another Mac.
- Known edges. A page made by a shell command, not by Write, has no record: the verbs refuse it, but
  opened from Files it still draws as a self-contained one once trusted. An old page that nobody ever
  showed or trusted is refused by the verbs too; trusting it in the app is the way in.

## Tokens

- `theme.PageTokens` is the list, `docs/THEMES.md` its one document (the help skill's
  `reference/themes.md`), and `daemon capabilities` prints it from the code. A test compares it with
  what the bundled plugins, the examples and the skills use, by name (`--cf-x`) and by utility
  (`bg-cf-x`).
- The other slots, the shadcn names and the radii are served as before. `--font-sans`, `--font-mono`
  and the type roles are on the list, since the bundled plugins and the skills use them.
- Adding a name is easy and removing one is not, so terminal, shell and `update` colours are left out.

## Theme files

- `createdBy` is written, `created_by` is read, also in the theme cards that transcripts hold
  (`File.UnmarshalJSON`).
- A theme's version is a hash that names its history files and that cards hold. It still hashes the
  form with `created_by` (`versionForm`): otherwise every Undo of an existing card would miss.
- In a stored file a key that this version does not know is ignored with a note in the log, and written
  back on the next save (`unknown.go`); so is a pin shaped like a slot it does not have. `theme show`
  leaves them out, as `theme save` refuses them. They do not count in the version.
- Before this a misspelt pin in an old file was dropped on its next save; it now stays, ignored. The
  daemon cannot tell it from a slot of a later release.
- A save by id keeps the unknown keys of the file it replaces, even when the new content came from
  elsewhere. A file that would pass 64 KiB with them goes without.
