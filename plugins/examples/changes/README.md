# Changes

Shows `useComparison` and `Diff` from `@cf/view`: everything that a thread's branch changed,
committed or not, kept up to date while the thread works. It needs no build step. Link it from
this folder.

```sh
code-foundry plugin install "$PWD" --watch --follow=false
code-foundry plugin changes show diff
```

`useComparison` lists the files and compares again after each change. `Diff` draws them, and has
the contents of each read when it comes into view. Fold files, select lines by their numbers or
their text, and switch to another tab and back: the place stays.
