# Reader

Shows `Code`, `Markdown` and `copyText` from `@cf/view` on three files that ship with it:
a TypeScript file, a README with links to the others, and a file of 30,000 lines. It asks
the app for nothing and needs no build step. Link it from this folder.

```sh
code-foundry plugin install "$PWD" --watch --follow=false
code-foundry plugin reader show files
```

One `Code` draws every file. It keeps the place in each, so change tabs, reload the page
or come back to it, and the same line is at the top. **Edit** adds lines above the one you
read; it stays where it is. Select lines by their numbers or their text, then copy them.

Links in the README are relative, as in a repository. `resolveLink` turns each into a click
that opens the file, at a line if the link names one. `resolveImage` finds the logo.
