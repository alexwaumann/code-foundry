# A setting's value is JSON

`settings.get` gave every value as text: `"13"`, `"true"`, and six lists as one text, two of them
with spaces between the items and four with commas. A page had to know each setting to read it.

## What is public now

* `settings.get`, `settings.schema` and the `--json` of `settings set` and `settings reset` give a
  value, a default, an option and `dependsOnValue` as JSON: a number for an `int`, true or false for
  a `bool`, an array of texts for a `list`, else a text (`pageapi.SettingData`).
* `list` is a type of its own: `threads.snooze_events`, `files.include_ignored`,
  `appearance.font_family`, `ember.worker_models`, `plugins.registries`,
  `plugins.paused_background`.
* `min` and `max` are there for an `int` only, so 0 is a bound. `dependsOnValue` is there whenever
  `dependsOn` is, `true` for a switch. A setting that holds a secret has no `value`.
* `settings get` lists `key = <JSON>`. With one `--keys` it prints that value as `settings set`
  takes it, for a shell.

## Lists on a command line

One rule for all: `settings set <key> "a, b"`, the items in one argument with commas between, all of
them each time. `""` is the empty list. A repeated flag was the other way; the value is positional
and one text, and a list with spaces in its items (fonts) needs quotes either way. JSON is refused
with a hint, so that `["a"]` is never a font. `none` is no word for empty any more. A setting that
is no list refuses an empty value and names `settings reset`. A list that must have an item (fonts,
worker models) refuses the empty one.

`project.files.include` keeps `none`: it is an argument of a project's command, no setting.

## Pages

No page operation writes a setting; a page runs `cf.run("settings.set", {key, value})`. `cf.run`
took a text, a number or a boolean and now also a list of these, which travels as a repeated flag
does, one line for each item. So a page gives back what `settings.get` gave it.

## Inside

Store, proto and the app's frontend keep values as text by type, since "" means "back to the
default" in all of them. A list's text is a JSON array, so that `[]` and "" are two things.
`internal/settingvalue` turns one form into another; the frontend's is `lib/settingList.ts`.

## The file

It is not migrated, and not rewritten by being read.

* Reading takes what it took: a text with commas (or spaces, for the snooze events and the
  registries), a TOML array, `none` where it meant empty. `""` and `[]` still mean unset, also
  where a list could be empty: a file that has one must not change what it does.
* Writing keeps the old form, a list as one text and an empty one as `none`. An older app reads
  only that. An empty `plugins.paused_background` is not written, since it is the default.
* `dictation.other_audio = "do_nothing"` reads as `do-nothing`, without an issue, and becomes that
  at the next change of a setting. An older app does not know the new word, says so, and uses its
  default, which is the same behaviour.

`do_nothing` was the only value of a setting with an underscore. contractlint now reads the
settings' values too. Setting keys keep their underscores: they are the names in the file.
